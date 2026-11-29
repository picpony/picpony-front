/**
 * `bun run format:whitespace`: rejects whitespace errors on every line changed since the base
 * commit (committed or uncommitted locally, or `<base>..<head>` in CI).
 *
 * Options:
 *   --base <ref> / --base=<ref>      base commit (overrides `FORMAT_BASE`)
 *   --head <ref> / --head=<ref>      end commit (when omitted, checks the working tree)
 *   --range <base>..<head>           shorthand for `--base <base> --head <head>`
 *
 * Invalid or all-zero base refs (new branches, force pushes, shallow clones) fall back to
 * `origin/dev`/`dev` merge-base, else `HEAD^`, else `HEAD`.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { REPO_ROOT } from '../lib/tsResolve.mjs';

function git(args) {
  try {
    return execFileSync('git', args, {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
}

function isCommit(ref) {
  if (!ref || /^0+$/.test(ref)) return false;
  return Boolean(git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]));
}

function parseCliArgs(argv) {
  let baseRef = process.env.FORMAT_BASE ?? '';
  let headRef = '';
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--base') {
      baseRef = argv[++i] ?? '';
    } else if (arg.startsWith('--base=')) {
      baseRef = arg.slice('--base='.length);
    } else if (arg === '--head') {
      headRef = argv[++i] ?? '';
    } else if (arg.startsWith('--head=')) {
      headRef = arg.slice('--head='.length);
    } else if (arg === '--range' || arg.startsWith('--range=')) {
      const spec = arg === '--range' ? (argv[++i] ?? '') : arg.slice('--range='.length);
      const sep = spec.indexOf('..');
      if (sep < 0) {
        console.error(`format:whitespace: bad --range ${JSON.stringify(spec)} (expected <base>..<head>)`);
        process.exit(1);
      }
      baseRef = spec.slice(0, sep);
      headRef = spec.slice(sep + 2);
    } else {
      console.error(`format:whitespace: unknown option ${JSON.stringify(arg)}`);
      process.exit(1);
    }
  }
  return { baseRef: baseRef.trim(), headRef: headRef.trim() };
}

function resolveBase(requested, headRef) {
  if (isCommit(requested)) return requested;
  const target = headRef || 'HEAD';
  if (!headRef) {
    for (const ref of ['origin/dev', 'dev']) {
      if (!isCommit(ref)) continue;
      const mergeBase = git(['merge-base', target, ref]);
      /* On dev itself the merge-base is HEAD: fall through to the last commit instead. */
      if (mergeBase && mergeBase !== git(['rev-parse', target])) return mergeBase;
    }
  }
  return git(['rev-parse', '--verify', '--quiet', `${target}^`]) || target;
}

const { baseRef, headRef } = parseCliArgs(process.argv.slice(2));
const from = resolveBase(baseRef, headRef);
const diffRange = headRef ? [from, headRef] : [from];
const result = spawnSync(
  'git',
  [
    '-c',
    'core.whitespace=blank-at-eol,blank-at-eof,space-before-tab,cr-at-eol',
    'diff',
    '--check',
    ...diffRange,
    '--',
    '.',
    ':(exclude)public/companions/browserponies.js',
  ],
  { cwd: REPO_ROOT, stdio: 'inherit' },
);
if (result.status === 0) {
  const scope = headRef ? `${from.slice(0, 12)}..${headRef.slice(0, 12)}` : `since ${from.slice(0, 12)}`;
  console.log(`format:whitespace: no whitespace errors (${scope})`);
}
process.exit(result.status ?? 1);
