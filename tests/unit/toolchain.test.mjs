/** Toolchain, build plugin, generator CLI and CI workflow invariants. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import legacyDefault, { minimatch, Minimatch } from 'minimatch';
import { REPO_ROOT, resolveRepoPath } from '../../scripts/lib/tsResolve.mjs';

const require = createRequire(import.meta.url);
const legacyRequire = require('minimatch');
const readRepo = (...parts) => readFileSync(resolveRepoPath(...parts), 'utf8');

test('legacy and named glob calls preserve lint file selection and ignore behavior', () => {
  const cases = [
    ['components/HeroStage.tsx', '**/*.{ts,tsx}', {}, true],
    ['components/HeroStage.css', '**/*.{ts,tsx}', {}, false],
    ['.next/server.js', '**/*', {}, false],
    ['.next/server.js', '**/*', { dot: true }, true],
    ['app/page.test.tsx', '!**/*.test.tsx', {}, false],
    ['app/page.tsx', '!**/*.test.tsx', {}, true],
    ['app/page.tsx', '*.tsx', { matchBase: true }, true],
    ['app/PAGE.TSX', '**/*.tsx', { nocase: true }, true],
  ];
  for (const match of [legacyRequire, legacyDefault, minimatch]) {
    for (const [file, pattern, options, expected] of cases) {
      assert.equal(match(file, pattern, options), expected, `${file} against ${pattern}`);
    }
  }
  // Config-array and eslintrc construct matchers; plugins also retain defaults on the callable.
  for (const Matcher of [legacyRequire.Minimatch, legacyDefault.Minimatch, Minimatch]) {
    const matcher = new Matcher('**/*.tsx', { dot: true });
    assert.equal(matcher.match('.hidden/page.tsx'), true);
    assert.equal(matcher.match('app/page.css'), false);
  }
  assert.equal(legacyRequire.defaults({ dot: true })('.hidden/page.tsx', '**/*.tsx'), true);
});

test('both compatibility entries retain the upstream pattern-length limit', () => {
  const excessive = 'a'.repeat(65_537);
  for (const match of [legacyRequire, legacyDefault, minimatch]) {
    assert.throws(() => match('a', excessive), /pattern is too long/);
  }
});

test('a React lint rule still honours glob exceptions without hiding real violations', async () => {
  const { ESLint } = require('eslint');
  const react = require('eslint-plugin-react');
  const eslint = new ESLint({
    overrideConfigFile: true,
    overrideConfig: {
      files: ['**/*.jsx'],
      languageOptions: {
        ecmaVersion: 'latest',
        sourceType: 'module',
        parserOptions: { ecmaFeatures: { jsx: true } },
      },
      plugins: { react },
      rules: { 'react/jsx-pascal-case': ['error', { ignore: ['Ignored_*'] }] },
    },
  });
  const [result] = await eslint.lintText('const allowed = <Ignored_name />; const rejected = <Broken_name />;', {
    filePath: 'toolchain-fixture.jsx',
  });
  assert.equal(result.errorCount, 1);
  assert.equal(result.messages[0].ruleId, 'react/jsx-pascal-case');
  assert.match(result.messages[0].message, /Broken_name/);
});

test('postcssChrome109 guards uninitialized --tw-* @property rules while leaving initialized and custom ones intact', async () => {
  const postcss = require('postcss');
  const chrome109 = require(resolveRepoPath('scripts', 'build', 'postcssChrome109.cjs'));
  const input = [
    '@property --tw-ring-inset { syntax: "*"; inherits: false; }',
    '@property --tw-scale-x { syntax: "*"; inherits: false; initial-value: 1; }',
    '@property --custom-var { syntax: "*"; inherits: false; }',
    '.ring { box-shadow: var(--tw-ring-inset,) 0 0 0 1px red; }',
  ].join('\n');

  const { css } = await postcss([chrome109()]).process(input, { from: undefined });
  assert.match(css, /^@layer properties;/);
  assert.match(css, /@supports \(color: color-mix\(in srgb, currentColor, transparent\)\)/);
  assert.match(css, /@supports not \(color: color-mix\(in srgb, currentColor, transparent\)\)/);
  assert.match(css, /--tw-ring-inset:\s*initial/);
  // Initialized --tw-* and non---tw-* rules stay untouched outside the guard.
  assert.doesNotMatch(css, /--tw-scale-x:\s*initial/);
  assert.doesNotMatch(css, /--custom-var:\s*initial/);

  const passthrough = '@property --tw-scale-x { syntax: "*"; inherits: false; initial-value: 1; }';
  const unchanged = (await postcss([chrome109()]).process(passthrough, { from: undefined })).css;
  assert.doesNotMatch(unchanged, /@supports/);
});

test('postcss.config.mjs resolves postcssChrome109.cjs without import.meta.dirname (Turbopack-safe)', async () => {
  const source = readRepo('postcss.config.mjs');
  const code = source.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
  assert.doesNotMatch(code, /\bimport\.meta\.(?:dirname|filename)\b/);
  assert.match(code, /scripts\/build\/postcssChrome109\.cjs/);

  const { default: postcssConfig } = await import(pathToFileURL(resolveRepoPath('postcss.config.mjs')).href);
  const pluginKeys = Object.keys(postcssConfig.plugins ?? {});
  const expected = path.resolve(REPO_ROOT, 'scripts/build/postcssChrome109.cjs');
  assert.ok(pluginKeys.includes(expected), `expected ${expected} in ${JSON.stringify(pluginKeys)}`);
  assert.ok(existsSync(expected), `${expected} must exist`);
});

test('generator scripts reject unknown options and conflicting --check/--write flags', () => {
  const generators = [
    'scripts/gen/palette.mjs',
    'scripts/gen/motionTokens.mjs',
    'scripts/gen/emoji.mjs',
    'scripts/gen/pwaIcons.mjs',
    'scripts/gen/heroPath.mjs',
  ];
  for (const script of generators) {
    const unknown = spawnSync(process.execPath, [resolveRepoPath(script), '--definitely-not-a-flag'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    assert.notEqual(unknown.status, 0, `${script} should reject unknown options`);
    assert.match(unknown.stderr, /unknown option/i, `${script} should explain unknown option`);
  }
  for (const script of generators.slice(0, 4)) {
    const conflict = spawnSync(process.execPath, [resolveRepoPath(script), '--check', '--write'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    assert.notEqual(conflict.status, 0, `${script} should reject --check with --write`);
    assert.match(conflict.stderr, /not both/i, `${script} should explain conflicting flags`);
  }
});

test('P1-F3 / P7-N1: one lockfile, reproduced by CI, and a package.json npm can install', () => {
  const pkg = JSON.parse(readRepo('package.json'));
  /* `sharp` is both a direct dependency (P1-F8) and an override on dev; npm refuses an override
     that differs from the direct spec (EOVERRIDE), so the two must be the same pin. */
  if (pkg.overrides?.sharp) assert.equal(pkg.dependencies.sharp, pkg.overrides.sharp);
  assert.match(readRepo('bun.lock'), /"sharp": "0\.35\.5"/);

  const setupAction = readRepo('.github', 'actions', 'setup', 'action.yml');
  assert.match(setupAction, /bun install --frozen-lockfile/);
  assert.doesNotMatch(setupAction, /npm install/);

  for (const workflow of [
    '.github/workflows/ci.yml',
    '.github/workflows/browser.yml',
    '.github/workflows/deploy.yml',
  ]) {
    const text = readRepo(workflow);
    assert.match(text, /uses:\s*\.\/\.github\/actions\/setup/, workflow);
    assert.doesNotMatch(text, /npm install/, workflow);
  }
});

test('P1-F14 / P6-O12: the Windows suites skip documentation-only changes and drafts, and run the profile gallery', () => {
  const browser = readRepo('.github', 'workflows', 'browser.yml');
  assert.match(browser, /paths-ignore:/);
  assert.match(browser, /pull_request\.draft/);
  assert.match(browser, /bun run test:profile-gallery/);
  assert.equal(
    JSON.parse(readRepo('package.json')).scripts['test:profile-gallery'],
    'node tests/browser/run.mjs --profile-gallery',
  );
});
