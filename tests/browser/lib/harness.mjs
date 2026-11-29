/**
 * Shared in-memory TS-to-CJS React component bundler and Python Playwright runner
 * for build-free browser suites (`primitives`, `presenceFocus`, `drawerSwipe`,
 * `uiForms`, `overlays`, `security`, `sanitizeHtml`).
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { Script } from 'node:vm';
import ts from 'typescript';

export const REPO_ROOT = path.resolve(import.meta.dirname, '../../..');
export const BROWSER_LIB_DIR = import.meta.dirname;

export const REACT_PACKAGES = {
  react: 'react/cjs/react.production.js',
  'react/jsx-runtime': 'react/cjs/react-jsx-runtime.production.js',
  'react-dom': 'react-dom/cjs/react-dom.production.js',
  'react-dom/client': 'react-dom/cjs/react-dom-client.production.js',
  scheduler: 'scheduler/cjs/scheduler.production.js',
};

export function pythonEnv(extra = {}) {
  const existing = process.env.PYTHONPATH;
  const pythonPath = existing ? `${BROWSER_LIB_DIR}${path.delimiter}${existing}` : BROWSER_LIB_DIR;
  return {
    ...process.env,
    PYTHONDONTWRITEBYTECODE: '1',
    PYTHONUTF8: '1',
    PYTHONIOENCODING: 'utf-8',
    PYTHONPATH: pythonPath,
    ...extra,
  };
}

export function pythonExecutable() {
  return process.env.PYTHON || 'python';
}

export function bundleComponentEntry({
  entry,
  virtual = {},
  packages = {},
  ignoreCssAndJson = true,
  root = REPO_ROOT,
  filename = 'component-bundle',
}) {
  const packageFiles = { ...REACT_PACKAGES, ...packages };
  const virtualMap = { empty: '', ...virtual };
  const modules = new Map();

  function resolve(specifier, parent) {
    if (ignoreCssAndJson && /\.(css|json)$/.test(specifier)) return 'virtual:empty';
    if (Object.hasOwn(virtualMap, specifier)) return `virtual:${specifier}`;
    if (Object.hasOwn(packageFiles, specifier)) return path.join(root, 'node_modules', packageFiles[specifier]);
    let file = specifier.startsWith('@/')
      ? path.join(root, specifier.slice(2))
      : specifier.startsWith('.')
        ? path.resolve(path.dirname(parent), specifier)
        : null;
    if (!file) throw new Error(`Unmapped dependency ${specifier} from ${parent}`);
    if (!path.extname(file)) {
      file = ['.tsx', '.ts', '.js', '/index.js'].map((ext) => file + ext).find(existsSync);
    }
    if (!file || !existsSync(file)) throw new Error(`Missing dependency ${specifier} from ${parent}`);
    return file;
  }

  function bundle(id, source) {
    if (modules.has(id)) return;
    modules.set(id, '');
    let code = source ?? (id.startsWith('virtual:') ? virtualMap[id.slice(8)] : readFileSync(id, 'utf8'));
    if (source !== undefined || /\.tsx?$/.test(id)) {
      code = ts.transpileModule(code, {
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          jsx: ts.JsxEmit.ReactJSX,
          target: ts.ScriptTarget.ES2022,
          esModuleInterop: true,
        },
      }).outputText;
    }
    code = code.replace(/require\(["']([^"']+)["']\)/g, (_, specifier) => {
      const child = resolve(specifier, id);
      bundle(child);
      return `require(${JSON.stringify(child)})`;
    });
    modules.set(id, code);
  }

  bundle('entry', entry);
  const entries = [...modules].map(([id, code]) => `${JSON.stringify(id)}:(module,exports,require)=>{${code}\n}`);
  const js = `(()=>{const process={env:{NODE_ENV:'production'}};const modules={${entries.join(',')}};const cache={};function require(id){if(cache[id])return cache[id].exports;const m={exports:{}};cache[id]=m;modules[id](m,m.exports,require);return m.exports;}require('entry')})();`;
  new Script(js, { filename });
  return js;
}

export function runPythonScript(scriptPath, args = [], options = {}) {
  const { cwd = REPO_ROOT, env = {}, stdio = 'inherit' } = options;
  return new Promise((resolve, reject) => {
    const child = spawn(pythonExecutable(), ['-B', '-X', 'utf8', scriptPath, ...args], {
      cwd,
      stdio,
      windowsHide: true,
      env: pythonEnv(env),
    });
    child.on('error', reject);
    child.on('exit', (code) => resolve(code ?? 1));
  });
}

export function runPythonJson(scriptPath, payload, options = {}) {
  const { cwd = REPO_ROOT, env = {}, args = [], timeoutMs = 45_000 } = options;
  return new Promise((resolve, reject) => {
    const child = spawn(pythonExecutable(), ['-B', '-X', 'utf8', scriptPath, ...args], {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: pythonEnv(env),
    });
    let stdout = '';
    let stderr = '';
    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            child.kill();
            reject(new Error(`Python script timed out after ${timeoutMs}ms: ${scriptPath}\n${stderr}`));
          }, timeoutMs)
        : null;
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', (error) => {
      if (timer) clearTimeout(timer);
      reject(error);
    });
    child.on('exit', (code) => {
      if (timer) clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(stderr || `Python script exited with status ${code}: ${scriptPath}`));
        return;
      }
      try {
        resolve({ data: JSON.parse(stdout), stdout, stderr });
      } catch (error) {
        reject(new Error(`Invalid JSON from ${scriptPath}: ${error.message}\nstdout: ${stdout}\nstderr: ${stderr}`));
      }
    });
    child.stdin.end(JSON.stringify(payload));
  });
}

export async function runComponentBrowserTest({
  entry,
  virtual = {},
  packages = {},
  ignoreCssAndJson = true,
  html,
  routes = {},
  pyScript,
  pyArgs = [],
  filename = 'component-bundle',
}) {
  const js = bundleComponentEntry({ entry, virtual, packages, ignoreCssAndJson, filename });
  const server = createServer((req, res) => {
    if (req.url === '/app.js') {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' }).end(js);
      return;
    }
    if (req.url && Object.hasOwn(routes, req.url)) {
      const handler = routes[req.url];
      const answer = typeof handler === 'function' ? handler(req) : handler;
      res.writeHead(answer.status ?? 200, { 'content-type': answer.contentType }).end(answer.body);
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    const code = await runPythonScript(pyScript, [origin, ...pyArgs]);
    if (code !== 0) process.exitCode = code;
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}
