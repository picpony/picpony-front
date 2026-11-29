/**
 * Shared production Next.js server and fixture-upstream harness for browser tests, audits and probes.
 *
 * Keeps `PICPONY_UPSTREAM_ORIGIN`, `PICPONY_DERPI_ORIGIN` (with `/api/v1/json` rewrite), and
 * `PICPONY_SERVER_MEMO_TTL_MS=0` aligned in one place with guaranteed signal & `try/finally` cleanup.
 */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import path from 'node:path';
import { stubFor } from './fixtures.mjs';
import { REPO_ROOT } from './tsResolve.mjs';

const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Allocates an ephemeral TCP port bound on loopback `127.0.0.1`. */
export function freePort() {
  return new Promise((resolve, reject) => {
    const server = createNetServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

/** Throws if `.next/BUILD_ID` is absent so scripts fail fast instead of hanging on `next start`. */
export function assertNextBuild(root = REPO_ROOT, label = 'this command') {
  const buildIdPath = path.join(root, '.next', 'BUILD_ID');
  if (!existsSync(buildIdPath)) {
    throw new Error(`${label} needs a production build. Run \`bun run build\` first.`);
  }
}

/**
 * Starts an HTTP server answering backend `/api/v1/...` and Derpibooru `/api/v1/json/...` calls
 * from the shared fixture table (with optional custom routes/overrides/recording).
 */
export async function startFixtureUpstream({
  host = '127.0.0.1',
  port = 0,
  stub = stubFor,
  onRequest,
  onStubHit,
} = {}) {
  let origin = '';
  const server = createHttpServer((req, res) => {
    const reqPath = req.url ?? '/';
    const url = new URL(reqPath, origin || 'http://127.0.0.1');
    if (onRequest && onRequest(req, res, url) === true) return;

    const asUpstream = reqPath.startsWith('/api/v1/json') ? `https://trixiebooru.org${reqPath}` : `${origin}${reqPath}`;
    const answer = stub(asUpstream, req.method ?? 'GET', req);
    if (!answer) {
      res.writeHead(404).end();
      return;
    }
    if (onStubHit) onStubHit({ req, url, asUpstream, stub: answer });
    res.writeHead(answer.status ?? 200, {
      'content-type': answer.contentType,
      'cache-control': 'no-store',
    });
    res.end(answer.binary ? Buffer.from(answer.body, 'base64') : answer.body);
  });

  server.listen(port, host);
  await once(server, 'listening');
  const boundPort = server.address().port;
  origin = `http://${host}:${boundPort}`;

  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  };

  return { server, port: boundPort, origin, url: origin, close };
}

/**
 * Starts `next start` against the built `.next` output and waits until `readyPath` answers.
 * Invokes Next's JS binary via `process.execPath` to avoid Windows `.cmd` / shell issues.
 */
export async function startNextServer({
  root = REPO_ROOT,
  port,
  upstreamOrigin,
  derpiOrigin,
  env = {},
  live = false,
  checkBuild = true,
  label = 'next start',
  readyPath = '/manifest.webmanifest',
  readyTimeoutMs = 40_000,
  stdio = ['ignore', 'ignore', 'pipe'],
} = {}) {
  if (checkBuild) assertNextBuild(root, label);
  const listenPort = port ?? (await freePort());
  const origin = `http://127.0.0.1:${listenPort}`;
  const nextBin = path.join(root, 'node_modules', 'next', 'dist', 'bin', 'next');

  const mergedEnv = live
    ? { ...process.env, ...env }
    : {
        ...process.env,
        ...(upstreamOrigin ? { PICPONY_UPSTREAM_ORIGIN: upstreamOrigin } : {}),
        ...(derpiOrigin
          ? { PICPONY_DERPI_ORIGIN: derpiOrigin }
          : upstreamOrigin
            ? { PICPONY_DERPI_ORIGIN: `${upstreamOrigin}/api/v1/json` }
            : {}),
        PICPONY_SERVER_MEMO_TTL_MS: '0',
        ...env,
      };

  const child = spawn(process.execPath, [nextBin, 'start', '-p', String(listenPort)], {
    cwd: root,
    windowsHide: true,
    stdio,
    env: mergedEnv,
  });

  let stderr = '';
  child.stderr?.on('data', (chunk) => {
    stderr = (stderr + chunk).slice(-5000);
  });

  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    if (child.exitCode === null) {
      child.kill();
      await Promise.race([once(child, 'exit'), sleep(3000)]);
    }
  };

  const deadline = Date.now() + readyTimeoutMs;
  let ready = false;
  while (Date.now() < deadline && child.exitCode === null) {
    try {
      const response = await fetch(`${origin}${readyPath}`, { redirect: 'manual' });
      if (response.status < 500) {
        ready = true;
        break;
      }
    } catch {
      /* starting */
    }
    await sleep(200);
  }
  if (!ready) {
    await close();
    throw new Error(`Production server did not start within ${readyTimeoutMs}ms${stderr ? `: ${stderr}` : ''}`);
  }

  return { process: child, port: listenPort, origin, url: origin, stderr: () => stderr, close };
}

/**
 * Runs `fn({ origin, port, fixtureOrigin, upstream, server })` against a managed fixture upstream
 * and `next start` server, tearing both down on completion, error, or SIGINT/SIGTERM/SIGHUP.
 */
export async function withNextFixtureServer(optsOrFn, maybeFn) {
  const opts = typeof optsOrFn === 'function' ? {} : (optsOrFn ?? {});
  const fn = typeof optsOrFn === 'function' ? optsOrFn : maybeFn;
  if (typeof fn !== 'function') throw new Error('withNextFixtureServer requires a callback function');

  let upstream = null;
  let server = null;
  let cleaned = false;

  const cleanupSync = () => {
    if (cleaned) return;
    cleaned = true;
    server?.process?.kill();
    upstream?.server?.closeAllConnections?.();
    upstream?.server?.close();
  };

  const onSignal = () => {
    cleanupSync();
    process.exit(130);
  };
  for (const signal of SIGNALS) process.on(signal, onSignal);

  try {
    if (!opts.live) {
      upstream = await startFixtureUpstream(opts.upstream);
    }
    server = await startNextServer({
      root: opts.root,
      port: opts.port,
      upstreamOrigin: upstream?.origin,
      derpiOrigin: opts.derpiOrigin,
      env: opts.env,
      live: Boolean(opts.live),
      checkBuild: opts.checkBuild,
      label: opts.label,
      readyPath: opts.readyPath,
      readyTimeoutMs: opts.readyTimeoutMs,
      stdio: opts.stdio,
    });
    return await fn({
      origin: server.origin,
      port: server.port,
      fixtureOrigin: upstream?.origin ?? null,
      upstream,
      server,
    });
  } finally {
    for (const signal of SIGNALS) process.off(signal, onSignal);
    cleaned = true;
    await server?.close();
    await upstream?.close();
  }
}
