/**
 * Lets plain `.mjs` scripts and tests import the app's `.ts` / `.tsx` modules with no build step.
 *
 * Uses Node's synchronous `module.registerHooks` (22.15+) and unflagged type stripping (22.18+)
 * to resolve `@/*` aliases and extensionless/TS-mapped relative imports, while leaving bare package
 * specifiers and `node_modules` relative imports to Node's native resolver.
 */
import { existsSync, statSync } from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REQUIRED_NODE = [22, 18];

function findRepoRoot(startDir) {
  let dir = path.resolve(startDir);
  for (;;) {
    if (existsSync(path.join(dir, 'package.json'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return path.resolve(startDir, '../..');
    dir = parent;
  }
}

/** Absolute path to the repository root, independent of script directory depth. */
export const REPO_ROOT = findRepoRoot(import.meta.dirname);

/** Resolve path segments relative to the repository root. */
export function resolveRepoPath(...parts) {
  return path.join(REPO_ROOT, ...parts);
}

/** Exits with a readable message rather than a `SyntaxError` inside a stripped `.ts` file. */
export function requireTypeStripping(commandName = 'script') {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < REQUIRED_NODE[0] || (major === REQUIRED_NODE[0] && minor < REQUIRED_NODE[1])) {
    console.error(
      `${commandName} needs Node ${REQUIRED_NODE.join('.')}+ for synchronous module hooks and ` +
        `type stripping; this is ${process.versions.node}.`,
    );
    process.exit(1);
  }
}

function isFile(filePath) {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

const JS_EXTENSION_RE = /\.[cm]?jsx?$/;
const TS_CANDIDATES = ['.ts', '.tsx', '.mts', '.cts'];
const EXTENSION_CANDIDATES = [
  '.ts',
  '.tsx',
  '.mts',
  '.mjs',
  '.cjs',
  '.js',
  '/index.ts',
  '/index.tsx',
  '/index.mts',
  '/index.mjs',
  '/index.cjs',
  '/index.js',
];

function withExtension(filePath) {
  if (isFile(filePath)) return filePath;
  if (JS_EXTENSION_RE.test(filePath)) {
    const stem = filePath.replace(JS_EXTENSION_RE, '');
    for (const ext of TS_CANDIDATES) {
      if (isFile(stem + ext)) return stem + ext;
    }
  }
  for (const candidate of EXTENSION_CANDIDATES) {
    if (isFile(filePath + candidate)) return filePath + candidate;
  }
  return filePath;
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    const isAlias = specifier.startsWith('@/');
    const isRelative = specifier.startsWith('./') || specifier.startsWith('../');
    if (!isAlias && !isRelative) return nextResolve(specifier, context);
    if (!isAlias && context.parentURL?.includes('/node_modules/')) {
      return nextResolve(specifier, context);
    }
    const base = isAlias
      ? path.join(REPO_ROOT, specifier.slice(2))
      : path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier);
    const resolved = withExtension(base);
    const url = pathToFileURL(resolved).href;
    const isTs = resolved.endsWith('.ts') || resolved.endsWith('.tsx') || resolved.endsWith('.mts');
    return {
      url,
      shortCircuit: true,
      format: isTs ? 'module-typescript' : undefined,
    };
  },
});
