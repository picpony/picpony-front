/**
 * Static guards on colour-token definitions and utility call sites:
 *   1. `@theme` resets Tailwind's stock colour scale (`--color-*: initial`) and every `--color-*`
 *      declaration across `@theme` blocks maps to a `--md-sys-color-*` token defined in `:root`.
 *   2. Every `var(--md-sys-color-*)` reference across stylesheets and source resolves to a token
 *      declared in `:root` of `app/globals.css`.
 *   3. Source files under `app/`, `components/` and `lib/` contain no Tailwind stock palette
 *      utilities, no call-site alpha modifiers on colour tokens, no arbitrary colour literals in
 *      Tailwind brackets, no `dark:` colour utility pairs (scanned on raw source, matching
 *      Tailwind's extractor), and no undefined colour-family utilities in code/JSX.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative } from 'node:path';
import { test } from 'node:test';
import ts from 'typescript';
import { REPO_ROOT } from '../../scripts/lib/tsResolve.mjs';
import { readRepoFile } from '../helpers/env.mjs';

const SOURCE_DIRS = ['app', 'components', 'lib'];
const CODE_EXTENSIONS = new Set(['.ts', '.tsx', '.mjs', '.js']);

function walkFiles(dir, extensions, out = []) {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'generated' || entry.startsWith('.')) continue;
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) walkFiles(full, extensions, out);
    else if (extensions.has(extname(full))) out.push(full);
  }
  return out;
}

/** Quote-aware CSS block-comment stripper preserving exact line numbers (`//` is not a CSS comment). */
function stripCssComments(source) {
  let out = '';
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (ch === "'" || ch === '"') {
      const quote = ch;
      out += ch;
      i += 1;
      while (i < source.length) {
        const c = source[i];
        out += c;
        i += 1;
        if (c === '\\' && i < source.length) {
          out += source[i];
          i += 1;
        } else if (c === quote) {
          break;
        }
      }
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2);
      const stop = end < 0 ? source.length : end + 2;
      for (let k = i; k < stop; k += 1) out += source[k] === '\n' ? '\n' : ' ';
      i = stop;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/** AST-backed JS/TS/JSX comment stripper (`accept="image/*"`, regexes and templates stay intact). */
const strippedCache = new Map();
function stripTsComments(source, filename) {
  const cached = strippedCache.get(filename);
  if (cached !== undefined) return cached;
  const kind = filename.endsWith('.tsx')
    ? ts.ScriptKind.TSX
    : filename.endsWith('.ts')
      ? ts.ScriptKind.TS
      : ts.ScriptKind.JS;
  const sf = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true, kind);
  const ranges = [];
  const seen = new Set();
  const collect = (list) => {
    if (!list) return;
    for (const r of list) {
      const key = `${r.pos}:${r.end}`;
      if (!seen.has(key)) {
        seen.add(key);
        ranges.push(r);
      }
    }
  };
  const visit = (node) => {
    if (node.getChildCount(sf) === 0) {
      collect(ts.getLeadingCommentRanges(source, node.pos));
      collect(ts.getTrailingCommentRanges(source, node.end));
      return;
    }
    for (const child of node.getChildren(sf)) visit(child);
  };
  visit(sf);
  if (ranges.length === 0) {
    strippedCache.set(filename, source);
    return source;
  }
  const chars = source.split('');
  for (const { pos, end } of ranges) {
    for (let i = pos; i < end; i += 1) {
      if (chars[i] !== '\n' && chars[i] !== '\r') chars[i] = ' ';
    }
  }
  const result = chars.join('');
  strippedCache.set(filename, result);
  return result;
}

const globalsRaw = readRepoFile('app/globals.css');
const globalsClean = stripCssComments(globalsRaw);
const darkBlockAt = globalsClean.indexOf('.dark {');
assert.ok(darkBlockAt > 0, 'expected `.dark {` in app/globals.css');

const definedRootMdSysTokens = new Set(
  [...globalsClean.slice(0, darkBlockAt).matchAll(/(--md-sys-color-[a-z0-9-]+)\s*:/g)].map((m) => m[1]),
);

const themeBlocks = [...globalsClean.matchAll(/@theme(?:\s+inline)?\s*\{([\s\S]*?)\n\}/g)];
const themeColors = new Map();
let sawWildcardReset = false;
const badThemeDeclarations = [];
for (const [, body] of themeBlocks) {
  for (const m of body.matchAll(/--color-([a-z0-9*-]+)\s*:\s*([^;]+);/g)) {
    const name = m[1];
    const value = m[2].trim();
    if (name === '*' && value === 'initial') {
      sawWildcardReset = true;
      continue;
    }
    const varMatch = /^var\((--md-sys-color-[a-z0-9-]+)\)$/.exec(value);
    if (!varMatch) {
      badThemeDeclarations.push(`--color-${name}: ${value}`);
      continue;
    }
    if (!definedRootMdSysTokens.has(varMatch[1])) {
      badThemeDeclarations.push(`--color-${name} -> undefined :root token ${varMatch[1]}`);
      continue;
    }
    themeColors.set(name, varMatch[1]);
  }
}

test('globals.css resets Tailwind stock colours and maps every --color-* declaration to a :root token', () => {
  const resetAt = globalsClean.search(/@theme\s*\{\s*--color-\*\s*:\s*initial\s*;\s*\}/);
  const inlineAt = globalsClean.indexOf('@theme inline');
  assert.ok(resetAt >= 0 && resetAt < inlineAt, 'missing `@theme { --color-*: initial; }` before `@theme inline`');
  assert.equal(sawWildcardReset, true, 'expected `--color-*: initial;` inside `@theme`');
  assert.deepEqual(badThemeDeclarations, []);
  assert.ok(themeColors.size >= 70, `expected ≥ 70 --color-* utilities, found ${themeColors.size}`);
});

test('every var(--md-sys-color-*) reference resolves to a token defined in :root of app/globals.css', () => {
  const allFiles = SOURCE_DIRS.flatMap((d) =>
    walkFiles(join(REPO_ROOT, d), new Set(['.css', '.ts', '.tsx', '.mjs', '.js'])),
  );
  const undefinedRefs = [];
  for (const file of allFiles) {
    const raw = readFileSync(file, 'utf8');
    const clean = file.endsWith('.css') ? stripCssComments(raw) : stripTsComments(raw, file);
    const lines = clean.split(/\r?\n/);
    lines.forEach((line, idx) => {
      for (const m of line.matchAll(/var\(\s*(--md-sys-color-[a-z0-9-]+)\b/g)) {
        if (!definedRootMdSysTokens.has(m[1])) {
          undefinedRefs.push(`${relative(REPO_ROOT, file)}:${idx + 1} -> ${m[1]}`);
        }
      }
    });
  }
  assert.deepEqual(undefinedRefs, []);
});

const UTILITY_PREFIX =
  '(?:bg|text|border|border-[xytrblse]|ring|ring-offset|inset-ring|outline|fill|stroke|divide|decoration|accent|caret|placeholder|shadow|inset-shadow|from|via|to)';

const TAILWIND_STOCK_COLOR =
  /^(?:(?:slate|gray|zinc|neutral|stone|mauve|olive|mist|taupe|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-(?:50|100|200|300|400|500|600|700|800|900|950)|white|black)$/;

const TOKEN_FAMILY_HEAD =
  /^(?:primary|secondary|tertiary|surface|on-|outline|error|success|warning|info|inverse|scrim|crop-mask|media|accent-|chip-|link|glass|focus)(?:$|-)/;

/** Non-colour utilities sharing a prefix with `outline-*`, `shadow-*` or project route slugs. */
const NON_COLOR_UTILITIES = new Set([
  'outline-hidden',
  'outline-none',
  'outline-solid',
  'outline-dashed',
  'outline-dotted',
  'outline-double',
  'outline-0',
  'outline-1',
  'outline-2',
  'outline-4',
  'outline-8',
  'outline-offset-0',
  'outline-offset-1',
  'outline-offset-2',
  'outline-offset-4',
  'outline-offset-8',
  'text-translation',
]);

/** Safelisted template-interpolated categorical prefixes in `lib/tagCategories.ts`. */
const DYNAMIC_ACCENT_PREFIXES = new Set(['bg-accent-', 'text-on-accent-', 'bg-on-accent-']);

test('source call sites use owned colour utilities without stock palettes, alpha, raw brackets, typos or dark: pairs', () => {
  const codeFiles = SOURCE_DIRS.flatMap((d) => walkFiles(join(REPO_ROOT, d), CODE_EXTENSIONS));
  const utilityRe = new RegExp(
    String.raw`(?<![\w$-])((?:(?:[a-z0-9@&*>_.-]|\[[^\]]*\])+:)*)!?(` +
      UTILITY_PREFIX +
      String.raw`)-([a-z][a-z0-9-]*)(\/[\w.[\]%]+)?`,
    'g',
  );
  const rawBracketRe =
    /(?<![\w$-])(?:bg|text|border|border-[xytrblse]|ring|inset-ring|outline|fill|stroke|decoration|from|via|to)-\[(?:#|rgba?\(|hsla?\(|oklch\(|color-mix\()/g;

  const stockViolations = [];
  const alphaViolations = [];
  const rawBracketViolations = [];
  const unknownTokenViolations = [];
  const darkColorViolations = [];

  for (const file of codeFiles) {
    const rel = relative(REPO_ROOT, file).replace(/\\/g, '/');
    const raw = readFileSync(file, 'utf8');
    const rawLines = raw.split(/\r?\n/);

    /* Raw source pass — matches Tailwind's extractor (`docs/css-traps.md#utility-extraction`). */
    rawLines.forEach((line, idx) => {
      for (const bm of line.matchAll(rawBracketRe)) {
        rawBracketViolations.push(`${rel}:${idx + 1} (${bm[0]})`);
      }
      for (const m of line.matchAll(utilityRe)) {
        const [full, variants = '', , name, alphaMod] = m;
        const where = `${rel}:${idx + 1} (${full})`;
        if (TAILWIND_STOCK_COLOR.test(name)) {
          stockViolations.push(where);
          continue;
        }
        if (themeColors.has(name)) {
          if (alphaMod) alphaViolations.push(where);
          if (/(?:^|:)dark:(?:$|:)/.test(variants)) darkColorViolations.push(where);
        }
      }
    });

    /* Comment-stripped pass — checks code/JSX class strings for unknown/misspelled token names. */
    const cleanLines = stripTsComments(raw, file).split(/\r?\n/);
    cleanLines.forEach((line, idx) => {
      for (const m of line.matchAll(utilityRe)) {
        const [full, , prefix, name] = m;
        const after = line.slice(m.index + full.length, m.index + full.length + 2);
        const fullUtility = `${prefix}-${name}`;
        if (after === '${' && DYNAMIC_ACCENT_PREFIXES.has(fullUtility)) continue;
        if (TAILWIND_STOCK_COLOR.test(name) || themeColors.has(name) || NON_COLOR_UTILITIES.has(fullUtility)) continue;
        if (TOKEN_FAMILY_HEAD.test(name)) {
          unknownTokenViolations.push(`${rel}:${idx + 1} (${full})`);
        }
      }
    });
  }

  assert.deepEqual(stockViolations, [], 'Tailwind stock palette utilities are forbidden');
  assert.deepEqual(alphaViolations, [], 'call-site alpha modifiers on colour tokens are forbidden');
  assert.deepEqual(rawBracketViolations, [], 'arbitrary raw colour brackets are forbidden');
  assert.deepEqual(unknownTokenViolations, [], 'unrecognised colour-token utility names');
  assert.deepEqual(darkColorViolations, [], 'component colour utilities must not pair with `dark:`');
});

test('interface styles use type roles and scoped motion instead of local overrides', () => {
  const files = ['app', 'components'].flatMap((d) => walkFiles(join(REPO_ROOT, d), CODE_EXTENSIONS));
  const overrides = [];
  const fallback =
    /(?<![\w-])(?:text-(?:xs|sm|base|lg|xl|[2-9]xl)|font-(?:thin|extralight|light|normal|medium|semibold|bold|extrabold|black)|transition-all)(?![\w-])/;
  for (const file of files) {
    const path = relative(REPO_ROOT, file).replaceAll('\\', '/');
    const rows = stripTsComments(readFileSync(file, 'utf8'), file).split('\n');
    rows.forEach((line, index) => {
      const found = line.match(fallback);
      if (found) overrides.push(`${path}:${index + 1} (${found[0]})`);
      if (line.includes('animate-page-transition') && path !== 'components/AppLayout.tsx') {
        overrides.push(`${path}:${index + 1} (use the local list, overlay or feedback clock)`);
      }
    });
  }
  assert.deepEqual(overrides, []);
});
