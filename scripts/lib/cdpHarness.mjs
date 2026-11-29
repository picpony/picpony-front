/**
 * Cross-platform headless Chromium/Edge launcher and CDP client for audits, probes and browser tests.
 *
 * Discovers browsers via `PICPONY_BROWSER` first, then standard Windows/macOS/Linux Edge & Chrome
 * locations, manages temporary profiles, installs optional `Fetch.requestPaused` fixture stubs,
 * and cleans up cleanly on completion or SIGINT/SIGTERM/SIGHUP.
 */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { stubFor } from './fixtures.mjs';
import { freePort } from './nextServer.mjs';

const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'];
const DEFAULT_CDP_SEND_TIMEOUT_MS = 60_000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function browserCandidates(preferred) {
  const candidates = [];
  if (preferred) candidates.push(preferred);

  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA;
    candidates.push(
      'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
      'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
      'C:/Program Files/Google/Chrome/Application/chrome.exe',
      'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    );
    if (localAppData) {
      candidates.push(
        path.join(localAppData, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      );
    }
  } else if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    );
  } else {
    candidates.push(
      '/usr/bin/microsoft-edge',
      '/usr/bin/microsoft-edge-stable',
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
    );
    const pathDirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
    for (const bin of ['microsoft-edge', 'google-chrome', 'chromium', 'chromium-browser']) {
      for (const dir of pathDirs) candidates.push(path.join(dir, bin));
    }
  }
  return [...new Set(candidates)];
}

/** Finds an installed Edge/Chrome/Chromium executable, honoring `PICPONY_BROWSER` first. */
export function findBrowserExecutable(preferred = process.env.PICPONY_BROWSER) {
  const candidates = browserCandidates(preferred);
  const found = candidates.find((candidate) => existsSync(candidate));
  if (!found) {
    throw new Error(
      `No Chromium/Edge browser found. Set PICPONY_BROWSER or install Edge/Chrome. Looked in:\n  ${candidates.join('\n  ')}`,
    );
  }
  return found;
}

/** Minimal WebSocket-backed Chrome DevTools Protocol client built on Node's global `WebSocket`. */
export class CdpClient {
  constructor(socket, { timeoutMs = DEFAULT_CDP_SEND_TIMEOUT_MS } = {}) {
    this.socket = socket;
    this.timeoutMs = timeoutMs;
    this.nextId = 1;
    this.pending = new Map();
    this.rawHandlers = new Set();
    this.eventHandlers = new Map();

    socket.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      if (message.id !== undefined) {
        const entry = this.pending.get(message.id);
        if (!entry) return;
        this.pending.delete(message.id);
        if (message.error) entry.reject(new Error(`${entry.method}: ${message.error.message}`));
        else entry.resolve(message.result);
        return;
      }
      for (const handler of this.rawHandlers) handler(message);
      if (message.method) {
        const listeners = this.eventHandlers.get(message.method);
        if (listeners) {
          for (const handler of listeners) handler(message.params, message);
        }
      }
    });

    socket.addEventListener('close', () => {
      const waiting = [...this.pending.values()];
      this.pending.clear();
      for (const entry of waiting) {
        entry.reject(new Error(`${entry.method}: CDP socket closed`));
      }
    });
  }

  static async connect(wsUrl, options = {}) {
    const socket = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', () => reject(new Error(`CDP socket failed: ${wsUrl}`)), { once: true });
    });
    return new CdpClient(socket, options);
  }

  send(method, params = {}, { timeoutMs = this.timeoutMs } = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.delete(id)) return;
        reject(new Error(`${method}: no CDP response in ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, {
        method,
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  /**
   * Subscribes to CDP events. Accepts either `(handler)` receiving `{ method, params }`
   * or `(eventName, handler)` receiving `(params, rawMessage)`. Returns an unsubscribe function.
   */
  on(eventOrHandler, maybeHandler) {
    if (typeof eventOrHandler === 'function') {
      this.rawHandlers.add(eventOrHandler);
      return () => this.rawHandlers.delete(eventOrHandler);
    }
    let set = this.eventHandlers.get(eventOrHandler);
    if (!set) {
      set = new Set();
      this.eventHandlers.set(eventOrHandler, set);
    }
    set.add(maybeHandler);
    return () => set.delete(maybeHandler);
  }

  async evaluate(expression, { awaitPromise = true } = {}) {
    const result = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise,
    });
    if (result.exceptionDetails) {
      const desc = result.exceptionDetails.exception?.description ?? result.exceptionDetails.text ?? 'evaluate threw';
      throw new Error(desc);
    }
    return result.result?.value;
  }

  /** Intercepts matching browser requests via CDP `Fetch` and answers from `stub(url, method)`. */
  async installStubs({ stub = stubFor, latencyMs = 0, patterns = [{ urlPattern: '*' }] } = {}) {
    const off = this.on('Fetch.requestPaused', async ({ requestId, request }) => {
      const answer = stub(request.url, request.method);
      try {
        if (!answer) {
          await this.send('Fetch.continueRequest', { requestId });
          return;
        }
        if (latencyMs > 0) await sleep(latencyMs);
        await this.send('Fetch.fulfillRequest', {
          requestId,
          responseCode: answer.status ?? 200,
          responseHeaders: [
            { name: 'content-type', value: answer.contentType },
            { name: 'cache-control', value: 'no-store' },
            { name: 'access-control-allow-origin', value: '*' },
          ],
          body: answer.binary ? answer.body : Buffer.from(answer.body, 'utf8').toString('base64'),
        });
      } catch {
        /* A paused request whose frame navigated away is gone; nothing left to answer. */
      }
    });
    await this.send('Fetch.enable', { patterns });
    return off;
  }

  close() {
    if (this.socket.readyState === WebSocket.OPEN || this.socket.readyState === WebSocket.CONNECTING) {
      this.socket.close();
    }
  }
}

/**
 * Launches headless Edge/Chrome, attaches `CdpClient` to the initial page target, enables
 * `Page` + `Network`, applies optional viewport/touch/SW-bypass/Fetch-stubbing, and returns
 * `{ browser, cdp, debugPort, profileDir, executablePath, close }`.
 */
export async function launchCdpBrowser({
  executablePath,
  width = 1440,
  height = 900,
  deviceScaleFactor = 1,
  mobile = false,
  touch = false,
  headless = true,
  disableGpu = true,
  args = [],
  keepProfile = false,
  profilePrefix = 'picpony-cdp-',
  bypassServiceWorker = true,
  stub = stubFor,
  stubLatencyMs = 0,
  timeoutMs = 30_000,
  sendTimeoutMs = DEFAULT_CDP_SEND_TIMEOUT_MS,
} = {}) {
  const binary = executablePath ?? findBrowserExecutable();
  const debugPort = await freePort();
  const profileDir = mkdtempSync(path.join(tmpdir(), profilePrefix));

  const launchArgs = [
    ...(headless ? ['--headless=new'] : []),
    ...(disableGpu ? ['--disable-gpu'] : []),
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${profileDir}`,
    `--window-size=${width},${height}`,
    '--no-first-run',
    '--no-default-browser-check',
    ...args,
    'about:blank',
  ];

  const browser = spawn(binary, launchArgs, { windowsHide: true, stdio: 'ignore' });
  let cdp = null;
  let closed = false;

  const removeProfile = () => {
    if (keepProfile) return;
    try {
      rmSync(profileDir, { recursive: true, force: true });
    } catch {
      /* Windows may hold the profile briefly; it resides in the OS temp directory either way. */
    }
  };

  const close = async () => {
    if (closed) return;
    closed = true;
    cdp?.close();
    if (browser.exitCode === null) {
      browser.kill();
      await Promise.race([once(browser, 'exit'), sleep(3000)]);
    }
    removeProfile();
  };

  try {
    const deadline = Date.now() + timeoutMs;
    let wsUrl = null;
    while (Date.now() < deadline && browser.exitCode === null) {
      try {
        const res = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
        const list = await res.json();
        wsUrl = list.find((target) => target.type === 'page')?.webSocketDebuggerUrl ?? null;
        if (wsUrl) break;
      } catch {
        /* browser starting */
      }
      await sleep(200);
    }
    if (!wsUrl) throw new Error(`CDP target did not appear within ${timeoutMs}ms`);

    cdp = await CdpClient.connect(wsUrl, { timeoutMs: sendTimeoutMs });
    await cdp.send('Page.enable');
    await cdp.send('Network.enable');
    if (bypassServiceWorker) {
      await cdp.send('Network.setBypassServiceWorker', { bypass: true });
    }
    if (width && height) {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor,
        mobile,
      });
    }
    if (touch) {
      await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    }
    if (stub) {
      await cdp.installStubs({ stub, latencyMs: stubLatencyMs });
    }

    return { browser, cdp, debugPort, profileDir, executablePath: binary, close };
  } catch (error) {
    await close();
    throw error;
  }
}

/**
 * Runs `fn(session)` against a managed CDP browser session with guaranteed `try/finally`
 * and `SIGINT`/`SIGTERM`/`SIGHUP` teardown.
 */
export async function withCdpSession(optsOrFn, maybeFn) {
  const opts = typeof optsOrFn === 'function' ? {} : (optsOrFn ?? {});
  const fn = typeof optsOrFn === 'function' ? optsOrFn : maybeFn;
  if (typeof fn !== 'function') throw new Error('withCdpSession requires a callback function');

  const session = await launchCdpBrowser(opts);
  const onSignal = () => {
    session.cdp?.close();
    session.browser?.kill();
    if (!opts.keepProfile) {
      try {
        rmSync(session.profileDir, { recursive: true, force: true });
      } catch {
        /* best effort */
      }
    }
    process.exit(130);
  };
  for (const signal of SIGNALS) process.on(signal, onSignal);

  try {
    return await fn(session);
  } finally {
    for (const signal of SIGNALS) process.off(signal, onSignal);
    await session.close();
  }
}
