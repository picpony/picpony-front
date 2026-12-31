/**
 * Shared Node test environment helpers: repo paths, browser global mocks (`window`, `document`,
 * `localStorage`, `sessionStorage`, `fetch`), and async timing utilities (`flush`, `deferred`, `plain`).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

export const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');

/** Resolves a path relative to the repository root. */
export function resolveRepoPath(...parts) {
  return path.join(REPO_ROOT, ...parts);
}

/** Reads a UTF-8 file relative to the repository root. */
export function readRepoFile(relativePath) {
  return readFileSync(path.join(REPO_ROOT, relativePath), 'utf8');
}

/** Creates an in-memory Web Storage implementation backed by a `Map`. */
export function createStorage(initial = {}) {
  const values = new Map(Object.entries(initial).map(([k, v]) => [k, String(v)]));
  const storage = {
    get length() {
      return values.size;
    },
    key(index) {
      return [...values.keys()][index] ?? null;
    },
    getItem(key) {
      return values.has(key) ? values.get(key) : null;
    },
    setItem(key, value) {
      values.set(String(key), String(value));
    },
    removeItem(key) {
      values.delete(String(key));
    },
    clear() {
      values.clear();
    },
  };
  return { storage, values };
}

/** Minimal synchronous `EventTarget`-like listener registry for `window` / `document` mocks. */
export function createEventTarget(onDispatch) {
  const listeners = new Map();
  return {
    listeners,
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(listener);
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    },
    dispatchEvent(event) {
      onDispatch?.(event);
      for (const listener of [...(listeners.get(event.type) ?? [])]) listener(event);
      return true;
    },
    clear() {
      listeners.clear();
    },
  };
}

/**
 * Installs configurable browser globals (`localStorage`, `window`, `document`, `fetch`, and
 * optional `sessionStorage` / `requestAnimationFrame`) on `globalThis`, returning `reset()` and
 * `restore()` hooks so tests never leak state across cases or files.
 */
export function installBrowserEnv(options = {}) {
  const saved = new Map();
  const defineGlobal = (key, value) => {
    if (!saved.has(key)) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      enumerable: true,
      value,
    });
  };

  const { storage: localStorage, values } = createStorage();
  const { storage: sessionStorage, values: sessionValues } = createStorage();
  const cookies = new Map();
  const events = [];
  const frames = [];
  const styles = new Map();
  const classes = new Set();
  const cssProps = new Map();
  let frameId = 0;

  const windowTarget = createEventTarget((event) => events.push(event.type));
  const documentTarget = createEventTarget();

  const rafQueue = options.raf === 'queue';
  const requestAnimationFrame = rafQueue
    ? (callback) => {
        frames.push(callback);
        return ++frameId;
      }
    : (callback) => setTimeout(callback, 0);
  const cancelAnimationFrame = rafQueue
    ? (id) => {
        void id;
      }
    : (id) => clearTimeout(id);

  const root = {
    dataset: {},
    classList: {
      contains: (name) => classes.has(name),
      add: (...names) => {
        for (const name of names) classes.add(name);
      },
      remove: (...names) => {
        for (const name of names) classes.delete(name);
      },
      toggle: (name, force) => {
        const next = force === undefined ? !classes.has(name) : Boolean(force);
        if (next) classes.add(name);
        else classes.delete(name);
        return next;
      },
    },
    style: {
      setProperty: (prop, val) => cssProps.set(prop, val),
      removeProperty: (prop) => cssProps.delete(prop),
      getPropertyValue: (prop) => cssProps.get(prop) ?? '',
    },
  };

  const windowMock = {
    addEventListener: windowTarget.addEventListener,
    removeEventListener: windowTarget.removeEventListener,
    dispatchEvent: windowTarget.dispatchEvent,
    setTimeout: (...args) => setTimeout(...args),
    clearTimeout: (...args) => clearTimeout(...args),
    setInterval: (...args) => setInterval(...args),
    clearInterval: (...args) => clearInterval(...args),
    requestAnimationFrame,
    cancelAnimationFrame,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    location: { origin: 'https://app.invalid', pathname: '/', search: '', hash: '', href: 'https://app.invalid/' },
    ...(options.routePolicy ? { __picponyRoutePolicy: options.routePolicy } : {}),
    ...(options.history ? { history: options.history } : {}),
  };
  if (options.window) {
    Object.defineProperties(windowMock, Object.getOwnPropertyDescriptors(options.window));
  }

  const documentMock = {
    addEventListener: documentTarget.addEventListener,
    removeEventListener: documentTarget.removeEventListener,
    dispatchEvent: documentTarget.dispatchEvent,
    visibilityState: 'visible',
    hidden: false,
    activeElement: null,
    documentElement: root,
    get cookie() {
      return [...cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    },
    set cookie(line) {
      const pair = String(line).split(';', 1)[0];
      const at = pair.indexOf('=');
      if (at < 0) return;
      const key = pair.slice(0, at).trim();
      const val = pair.slice(at + 1);
      if (/max-age=0/i.test(String(line))) cookies.delete(key);
      else cookies.set(key, val);
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    getElementById: (id) => styles.get(id) ?? null,
    createElement: () => ({ id: '', textContent: '', setAttribute() {} }),
    head: {
      append(node) {
        if (node?.id) styles.set(node.id, node);
      },
      appendChild(node) {
        if (node?.id) styles.set(node.id, node);
      },
    },
  };
  if (options.document) {
    Object.defineProperties(documentMock, Object.getOwnPropertyDescriptors(options.document));
  }

  const defaultFetch =
    options.fetch ??
    (async (url) => {
      throw new Error(`Unexpected network request: ${url}`);
    });
  let currentFetch = defaultFetch;

  defineGlobal('localStorage', localStorage);
  if (options.sessionStorage) defineGlobal('sessionStorage', sessionStorage);
  defineGlobal('window', windowMock);
  defineGlobal('document', documentMock);
  if (options.rafGlobals) {
    defineGlobal('requestAnimationFrame', requestAnimationFrame);
    defineGlobal('cancelAnimationFrame', cancelAnimationFrame);
  }
  if (options.installFetch !== false) {
    defineGlobal('fetch', (...args) =>
      options.galleryState && String(args[0]).endsWith('/api/v1/routing-state')
        ? Promise.resolve(Response.json({ now: Date.now(), until: 0, revision: 0, plan: null }))
        : currentFetch(...args),
    );
  }

  const flushFrames = async () => {
    await flush();
    while (frames.length) frames.shift()();
    await flush();
  };

  const reset = ({ listeners: clearListeners = false } = {}) => {
    values.clear();
    sessionValues.clear();
    cookies.clear();
    events.length = 0;
    frames.length = 0;
    styles.clear();
    classes.clear();
    cssProps.clear();
    root.dataset = {};
    documentMock.visibilityState = 'visible';
    documentMock.hidden = false;
    documentMock.activeElement = null;
    currentFetch = defaultFetch;
    if (clearListeners) {
      windowTarget.clear();
      documentTarget.clear();
    }
  };

  const restore = () => {
    for (const [key, desc] of saved) {
      if (desc) Object.defineProperty(globalThis, key, desc);
      else delete globalThis[key];
    }
    saved.clear();
  };

  return {
    values,
    sessionValues,
    cookies,
    events,
    frames,
    styles,
    classes,
    cssProps,
    root,
    localStorage,
    sessionStorage,
    window: windowMock,
    document: documentMock,
    setFetch(fn) {
      currentFetch = fn ?? defaultFetch;
    },
    defineGlobal,
    flushFrames,
    reset,
    restore,
  };
}

/** Yields one macrotask tick (`setImmediate`). */
export const flush = () => new Promise((resolve) => setImmediate(resolve));

/** Flushes macrotasks and drains any queued animation frames. */
export async function tick(frames) {
  await flush();
  if (frames) {
    while (frames.length) frames.shift()();
  }
}

/** Creates an externally resolvable/rejectable Promise. */
export function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

/** Strips VM realm prototypes by round-tripping through JSON. */
export const plain = (value) => JSON.parse(JSON.stringify(value));
