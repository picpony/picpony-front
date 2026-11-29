/**
 * Shared TypeScript / TSX / React Compiler VM loaders and lightweight React hooks test harness.
 *
 * Centralises the transpilation and module resolution previously duplicated across 27+ test files,
 * normalizing cache keys to POSIX slashes so Windows `path.join` never instantiates the same module
 * twice in one loader context.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
import { REPO_ROOT, flush } from './env.mjs';

const hostRequire = createRequire(import.meta.url);

const isFile = (filePath) => existsSync(filePath) && statSync(filePath).isFile();

function normalizeRepoKey(file) {
  return file.replace(/\\/g, '/').replace(/^\.\//, '');
}

function resolveTsFile(root, baseKey) {
  const clean = normalizeRepoKey(baseKey);
  if (isFile(path.join(root, clean))) return clean;
  for (const suffix of ['.ts', '.tsx', '.mjs', '.js', '/index.ts', '/index.tsx']) {
    const candidate = clean + suffix;
    if (isFile(path.join(root, candidate))) return candidate;
  }
  return clean;
}

const DEFAULT_VM_GLOBALS = {
  console,
  Error,
  TypeError,
  RangeError,
  Response,
  Request,
  Headers,
  File,
  Blob,
  FormData,
  URL,
  URLSearchParams,
  AbortController,
  AbortSignal,
  DOMException,
  TextEncoder,
  TextDecoder,
  Uint8Array,
  ReadableStream,
  TransformStream,
  Set,
  Map,
  crypto: webcrypto,
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
  queueMicrotask,
  performance,
  process: { env: {} },
};

/**
 * Creates a CommonJS VM loader for `.ts`/`.tsx` repository modules with `@/` and relative
 * resolution, normalized cross-platform cache keys, and optional dependency overrides.
 */
export function createTsLoader({
  root = REPO_ROOT,
  overrides = {},
  globals = {},
  jsx = true,
  fallbackProxy = false,
  resolveImports = !fallbackProxy,
  cache = new Map(),
} = {}) {
  const load = (file, extraOverrides, extraGlobals, expose = '') => {
    const key = resolveTsFile(root, file);
    const mergedOverrides = extraOverrides ? { ...overrides, ...extraOverrides } : overrides;
    const mergedGlobals = extraGlobals ? { ...globals, ...extraGlobals } : globals;
    const useCache = !extraOverrides && !extraGlobals && !expose;
    if (useCache && cache.has(key)) return cache.get(key);

    const exports = {};
    const mod = { exports };
    if (useCache) cache.set(key, exports);

    const source = readFileSync(path.join(root, key), 'utf8');
    const code = ts.transpileModule(source, {
      fileName: path.basename(key),
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.CommonJS,
        ...(jsx ? { jsx: ts.JsxEmit.ReactJSX } : {}),
      },
    }).outputText;

    const requireFn = (name) => {
      if (name in mergedOverrides) return mergedOverrides[name];
      if (fallbackProxy && name === 'next/dynamic') return { default: () => 'DynamicComponent' };
      if (resolveImports && (name.startsWith('@/') || name.startsWith('./') || name.startsWith('../'))) {
        const target = name.startsWith('@/')
          ? name.slice(2)
          : path.posix.normalize(path.posix.join(path.posix.dirname(key), name));
        const resolved = resolveTsFile(root, target);
        if (isFile(path.join(root, resolved))) {
          return load(resolved, extraOverrides, extraGlobals);
        }
      }
      if (fallbackProxy) {
        return new Proxy({}, { get: (_, prop) => (prop === '__esModule' ? true : `${name}:${String(prop)}`) });
      }
      throw new Error(`Unexpected dependency ${name} imported from ${key}`);
    };

    vm.runInNewContext(
      code + (expose ? `\nexports.testComponent = ${expose};` : ''),
      {
        ...DEFAULT_VM_GLOBALS,
        ...mergedGlobals,
        exports,
        module: mod,
        require: requireFn,
      },
      { filename: key },
    );

    if (useCache && mod.exports !== exports) cache.set(key, mod.exports);
    return mod.exports;
  };
  return load;
}

/** One-shot helper for loading a single `.ts`/`.tsx` module in an isolated VM context. */
export function loadTsModule(file, options = {}) {
  const { expose = '', ...loaderOptions } = options;
  return createTsLoader(loaderOptions)(file, undefined, undefined, expose);
}

let cachedBabel;
function getBabelAndCompiler() {
  if (!cachedBabel) {
    const { transformSync } = hostRequire('@babel/core');
    const compiler = hostRequire('babel-plugin-react-compiler');
    cachedBabel = { transformSync, compiler: compiler.default ?? compiler };
  }
  return cachedBabel;
}

const compiledReactCache = new Map();

/**
 * Compiles a `.tsx` file through Babel + `babel-plugin-react-compiler` (target 19) and
 * TypeScript CJS emission, caching the compiled JS by `(root, key)`.
 */
export function compileWithReactCompiler(file, { root = REPO_ROOT } = {}) {
  const key = normalizeRepoKey(file);
  const cacheKey = `${root}\0${key}`;
  if (compiledReactCache.has(cacheKey)) return compiledReactCache.get(cacheKey);
  const { transformSync, compiler } = getBabelAndCompiler();
  const source = readFileSync(path.join(root, key), 'utf8');
  const compiled = transformSync(source, {
    filename: path.basename(key),
    configFile: false,
    babelrc: false,
    parserOpts: { plugins: ['typescript', 'jsx'] },
    plugins: [[compiler, { target: '19' }]],
  }).code;
  const code = ts.transpileModule(compiled, {
    fileName: path.basename(key),
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  const result = { key, source, code };
  compiledReactCache.set(cacheKey, result);
  return result;
}

/**
 * Compiles and evaluates a `.tsx` module through Babel + `babel-plugin-react-compiler` (target 19)
 * and TypeScript CJS emission — matching the production Next.js compilation pipeline.
 *
 * When `context` is omitted, evaluates in the host realm (`vm.runInThisContext`) so `react` and
 * `react-dom/server` share the same React instance. When `context` is provided, runs inside an
 * isolated VM context (`vm.runInNewContext`).
 */
export function loadWithReactCompiler(file, imports = {}, { root = REPO_ROOT, context } = {}) {
  const { key, code } = compileWithReactCompiler(file, { root });

  const mod = { exports: {} };
  const resolve = (specifier) => {
    if (specifier in imports) return imports[specifier];
    if (specifier === 'react' || specifier.startsWith('react/') || specifier.startsWith('react-compiler-runtime')) {
      return hostRequire(specifier);
    }
    throw new Error(`${key} imports ${specifier}, which this test does not provide`);
  };

  if (context) {
    vm.runInNewContext(
      code,
      {
        ...DEFAULT_VM_GLOBALS,
        ...context,
        exports: mod.exports,
        module: mod,
        require: resolve,
      },
      { filename: key },
    );
  } else {
    vm.runInThisContext(`(function (exports, require, module) {${code}\n})`, { filename: key })(
      mod.exports,
      resolve,
      mod,
    );
  }
  return mod.exports;
}

/**
 * Minimal React hooks + JSX test harness for exercising client components and hooks in Node
 * without a DOM.
 */
export function createReactHarness({ extraDependencies = {} } = {}) {
  const slots = [];
  const cleanups = [];
  let cursor = 0;
  let pendingEffects = [];

  const react = {
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
      return [
        slots[index],
        (next) => {
          slots[index] = typeof next === 'function' ? next(slots[index]) : next;
        },
      ];
    },
    useRef(initial) {
      const index = cursor++;
      return (slots[index] ??= { current: initial });
    },
    useCallback: (callback) => callback,
    useMemo: (factory) => factory(),
    useId: () => 'test-id',
    useEffect(callback, deps) {
      const index = cursor++;
      const previous = slots[index];
      const changed = !previous || !deps || deps.some((value, offset) => !Object.is(value, previous[offset]));
      if (changed) {
        slots[index] = deps;
        pendingEffects.push(() => {
          cleanups[index]?.();
          cleanups[index] = callback();
        });
      }
    },
    forwardRef: (fn) => fn,
    memo: (fn) => fn,
    createContext: (defaultValue) => ({ _defaultValue: defaultValue, Provider: 'ContextProvider' }),
    useContext: (ctx) => ctx?._defaultValue,
    use: (usable) => {
      if (usable && typeof usable === 'object') {
        if ('_defaultValue' in usable) return usable._defaultValue;
        if ('status' in usable && usable.status === 'fulfilled') return usable.value;
      }
      return usable;
    },
    Fragment: 'Fragment',
  };
  react.useLayoutEffect = react.useEffect;

  const jsx = (type, props, key) => (key === undefined ? { type, props } : { type, props, key });
  const jsxRuntime = { jsx, jsxs: jsx, Fragment: 'Fragment' };

  return {
    react,
    jsx,
    jsxRuntime,
    dependencies: {
      react,
      'react/jsx-runtime': jsxRuntime,
      ...extraDependencies,
    },
    render(component) {
      cursor = 0;
      return component();
    },
    async effects() {
      const pending = pendingEffects;
      pendingEffects = [];
      for (const effect of pending) effect();
      await flush();
    },
    dispose() {
      for (const cleanup of cleanups) cleanup?.();
      cleanups.length = 0;
      slots.length = 0;
      pendingEffects = [];
    },
  };
}

/** Depth-first search for the first JSX element node matching `predicate` across children and slot props. */
export function findElement(tree, predicate) {
  if (!tree || typeof tree !== 'object') return undefined;
  if (Array.isArray(tree)) {
    for (const item of tree) {
      const hit = findElement(item, predicate);
      if (hit !== undefined) return hit;
    }
    return undefined;
  }
  if (predicate(tree)) return tree;
  for (const value of Object.values(tree.props ?? {})) {
    const hit = findElement(value, predicate);
    if (hit !== undefined) return hit;
  }
  return undefined;
}

/** Depth-first search collecting all JSX element nodes matching `predicate` across children and slot props. */
export function findAllElements(tree, predicate, out = []) {
  if (!tree || typeof tree !== 'object') return out;
  if (Array.isArray(tree)) {
    for (const item of tree) findAllElements(item, predicate, out);
    return out;
  }
  if (predicate(tree)) out.push(tree);
  for (const value of Object.values(tree.props ?? {})) {
    findAllElements(value, predicate, out);
  }
  return out;
}
