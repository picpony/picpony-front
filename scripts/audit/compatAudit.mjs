/**
 * Post-build browser compatibility gate for the declared floor:
 * Chrome 109 / Edge 109 ∩ Firefox 115 ESR ∩ Safari 16.4 (macOS & iOS).
 *
 * Audits all emitted `.next/static/chunks/*.css` stylesheets via PostCSS AST,
 * all emitted `.next/static/chunks/*.js` client chunks (excluding the legacy
 * `nomodule` polyfill bundle from `.next/build-manifest.json`), `public/sw.js`,
 * `public/companions/ponies-frame.js`, and the inline `<script>` boot strings
 * emitted from `app/layout.tsx`, `lib/motionPreferences.ts`, and
 * `lib/route.server.ts`.
 *
 * Exports pure `auditCssText` and `auditJsText` helpers for unit testing.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import ts from 'typescript';
import { REPO_ROOT, resolveRepoPath } from '../lib/tsResolve.mjs';

const require = createRequire(import.meta.url);
const postcss = require('postcss');

/* -------------------------------------------------------------------------- */
/*  CSS AST helpers                                                           */
/* -------------------------------------------------------------------------- */

const MODERN_COLOR_CHECKS = [
  { id: 'color-mix', re: /(?<![-\w])color-mix\s*\(/i, supportsRe: /color-mix\s*\(/i },
  { id: 'oklch', re: /(?<![-\w])oklch\s*\(/i, supportsRe: /(?<![-\w])(?:oklch|oklab|lab|lch)\s*\(/i },
  { id: 'oklab', re: /(?<![-\w])oklab\s*\(/i, supportsRe: /(?<![-\w])(?:oklch|oklab|lab|lch)\s*\(/i },
  { id: 'lab', re: /(?<![-\w])lab\s*\(/i, supportsRe: /(?<![-\w])(?:oklch|oklab|lab|lch)\s*\(/i },
  { id: 'lch', re: /(?<![-\w])lch\s*\(/i, supportsRe: /(?<![-\w])(?:oklch|oklab|lab|lch)\s*\(/i },
  { id: 'light-dark', re: /(?<![-\w])light-dark\s*\(/i, supportsRe: /(?<![-\w])light-dark\s*\(/i },
  {
    id: 'relative-color',
    re: /(?<![-\w])(?:rgb|rgba|hsl|hsla|hwb|lab|lch|oklab|oklch|color)\s*\(\s*from\s+/i,
    supportsRe: /(?<![-\w])(?:rgb|rgba|hsl|hsla|hwb|lab|lch|oklab|oklch|color)\s*\(\s*from\s+/i,
  },
  {
    id: 'in-oklab-oklch',
    re: /\bin\s+ok(?:lab|lch)\b/i,
    supportsRe: /\bin\s+ok(?:lab|lch)\b|color-mix\s*\(/i,
  },
];

const LINEAR_EASING_RE = /(?<![-\w])linear\s*\(/i;
const NTH_OF_RE = /:nth-(?:last-)?child\([^)]*\bof\s+([^)]+)\)/gi;
const UNPREFIXED_MASK_PROPS = new Set(['mask', 'mask-image', 'mask-size', 'mask-position', 'mask-repeat']);
const SAFARI164_PREFIX_PROPS = new Set([
  'backdrop-filter',
  'user-select',
  'hyphens',
  'box-decoration-break',
  'print-color-adjust',
  'text-size-adjust',
  'text-decoration-skip-ink',
]);
const DIRECTIONAL_TOUCH_ACTION_RE = /\bpan-(?:up|down|left|right)\b/i;
const IMAGE_SET_RE = /(?<![-\w])image-set\s*\(/i;
const WEBKIT_IMAGE_SET_RE = /(?<![-\w])-webkit-image-set\s*\(/i;
const SCROLLBAR_PROPS = new Set(['scrollbar-width', 'scrollbar-color']);
const CONTAINER_KEYWORDS = new Set(['none', 'initial', 'inherit', 'unset', 'revert', 'revert-layer']);

function splitTopLevelCommas(input) {
  const parts = [];
  let depthParen = 0;
  let depthBracket = 0;
  let quote = '';
  let start = 0;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (quote) {
      if (ch === '\\') {
        i += 1;
      } else if (ch === quote) {
        quote = '';
      }
      continue;
    }
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '(') {
      depthParen += 1;
    } else if (ch === ')') {
      depthParen = Math.max(0, depthParen - 1);
    } else if (ch === '[') {
      depthBracket += 1;
    } else if (ch === ']') {
      depthBracket = Math.max(0, depthBracket - 1);
    } else if (ch === ',' && depthParen === 0 && depthBracket === 0) {
      parts.push(input.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(input.slice(start));
  return parts.map((s) => s.trim()).filter(Boolean);
}

function normalizeSelector(selector) {
  return selector
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/\s*([>+~])\s*/g, '$1')
    .replace(/(?<!:):(before|after)\b/gi, '::$1');
}

function stripEscapesAndAttributes(selector) {
  let out = '';
  let depthBracket = 0;
  let quote = '';
  for (let i = 0; i < selector.length; i += 1) {
    const ch = selector[i];
    if (quote) {
      if (ch === '\\') i += 1;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '\\') {
      // Skip CSS escape sequence (`\&` or `\26 `).
      if (/[0-9a-fA-F]/.test(selector[i + 1] ?? '')) {
        let j = i + 1;
        while (j < selector.length && j - i <= 6 && /[0-9a-fA-F]/.test(selector[j])) j += 1;
        if (selector[j] === ' ') j += 1;
        i = j - 1;
      } else {
        i += 1;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '[') {
      depthBracket += 1;
      continue;
    }
    if (ch === ']') {
      depthBracket = Math.max(0, depthBracket - 1);
      continue;
    }
    if (depthBracket === 0) out += ch;
  }
  return out;
}

function getSupportsAncestors(node) {
  const list = [];
  let cur = node.parent;
  while (cur && cur.type !== 'root') {
    if (cur.type === 'atrule' && cur.name.toLowerCase() === 'supports') {
      const params = cur.params.trim();
      list.push({ params, negated: /^not\b/i.test(params) });
    }
    cur = cur.parent;
  }
  return list;
}

function hasPositiveSupports(node, regex) {
  return getSupportsAncestors(node).some((s) => !s.negated && regex.test(s.params));
}

function isNthOfSupportsNot(node) {
  return getSupportsAncestors(node).some(
    (s) => s.negated && /selector\s*\([^)]*:nth-(?:last-)?child\([^)]*\bof\b/i.test(s.params),
  );
}

function unwrapOuterParens(input) {
  let s = input.trim();
  while (s.startsWith('(') && s.endsWith(')')) {
    let depth = 0;
    let balanced = true;
    for (let i = 0; i < s.length - 1; i += 1) {
      if (s[i] === '(') depth += 1;
      else if (s[i] === ')') {
        depth -= 1;
        if (depth === 0) {
          balanced = false;
          break;
        }
      }
    }
    if (!balanced) break;
    s = s.slice(1, -1).trim();
  }
  return s;
}

function splitTopLevelOr(params) {
  const s = unwrapOuterParens(params);
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (ch === '(') depth += 1;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (depth === 0 && /^or\b/i.test(s.slice(i))) {
      const prev = i > 0 ? s[i - 1] : '';
      if (!prev || /[\s)]/.test(prev)) {
        parts.push(unwrapOuterParens(s.slice(start, i)));
        i += 1;
        start = i + 1;
      }
    }
  }
  parts.push(unwrapOuterParens(s.slice(start)));
  return parts.filter(Boolean);
}

function supportsMatchesChrome109Reset(params) {
  return splitTopLevelOr(params).some((branch) => /^not\b/i.test(branch) && /color-mix\s*\(/i.test(branch));
}

function supportsMatchesFf115PropertyFallback(params) {
  return splitTopLevelOr(params).some(
    (branch) =>
      (/-moz-orient\s*:\s*inline/i.test(branch) && !/not\s*\(\s*-moz-orient\b/i.test(branch)) ||
      /^not\s*\(?\s*color\s*:\s*rgb\s*\(\s*from\b/i.test(branch),
  );
}

function supportsMatchesSafari164PropertyFallback(params) {
  return splitTopLevelOr(params).some(
    (branch) =>
      (/-webkit-hyphens\s*:\s*none/i.test(branch) || /-webkit-touch-callout\s*:\s*none/i.test(branch)) &&
      !/not\s*\(\s*-webkit-hyphens\b/i.test(branch) &&
      !/not\s*\(\s*margin-trim\s*:\s*inline\s*\)/i.test(branch) &&
      !/not\s*\(\s*color\s*:\s*color-mix/i.test(branch),
  );
}

function isPureCompoundSuffix(suffix) {
  if (!suffix || (suffix[0] !== ':' && suffix[0] !== '[' && suffix[0] !== '.')) return false;
  let paren = 0;
  let bracket = 0;
  for (let i = 0; i < suffix.length; i += 1) {
    const ch = suffix[i];
    if (ch === '(') paren += 1;
    else if (ch === ')') paren = Math.max(0, paren - 1);
    else if (ch === '[') bracket += 1;
    else if (ch === ']') bracket = Math.max(0, bracket - 1);
    else if (paren === 0 && bracket === 0 && (ch === ' ' || ch === '>' || ch === '+' || ch === '~')) {
      return false;
    }
  }
  return true;
}

function hasChrome110PositiveSupports(node) {
  return getSupportsAncestors(node).some(
    (s) =>
      !s.negated &&
      (MODERN_COLOR_CHECKS.some((c) => c.supportsRe.test(s.params)) ||
        LINEAR_EASING_RE.test(s.params) ||
        /\bsubgrid\b/i.test(s.params)),
  );
}

function getContainerAncestors(node) {
  const names = [];
  let cur = node.parent;
  while (cur && cur.type !== 'root') {
    if (cur.type === 'atrule' && cur.name.toLowerCase() === 'container') {
      const m = cur.params.trim().match(/^([a-zA-Z_-][a-zA-Z0-9_-]*)\b/);
      if (m && !/^(?:not|and|or|style|scroll-state)$/i.test(m[1])) {
        names.push(m[1]);
      }
    }
    cur = cur.parent;
  }
  return names;
}

function extractDeclaredContainerNames(prop, value) {
  const clean = value.replace(/!important\s*$/i, '').trim();
  const raw = prop === 'container' ? clean.split('/')[0].trim() : clean;
  return raw.split(/\s+/).filter((name) => name && !CONTAINER_KEYWORDS.has(name.toLowerCase()));
}

function isModernColorOrLinearValue(value) {
  return MODERN_COLOR_CHECKS.some((c) => c.re.test(value)) || LINEAR_EASING_RE.test(value);
}

function hasEarlierSafeSiblingDecl(decl) {
  if (decl.prop.startsWith('--')) return false;
  const nodes = decl.parent?.nodes;
  if (!nodes) return false;
  const idx = nodes.indexOf(decl);
  for (let i = idx - 1; i >= 0; i -= 1) {
    const prev = nodes[i];
    if (prev.type === 'decl' && prev.prop === decl.prop && !isModernColorOrLinearValue(prev.value)) {
      return true;
    }
  }
  return false;
}

function clip(text, max = 140) {
  const compact = String(text).replace(/\s+/g, ' ').trim();
  return compact.length > max ? `${compact.slice(0, max - 1)}…` : compact;
}

/** Collects container-name declarations and whether each is guarded by `@supports (...subgrid...)`. */
export function collectContainerDeclarations(css) {
  const root = postcss.parse(css);
  const map = new Map();
  root.walkDecls((decl) => {
    const prop = decl.prop.toLowerCase();
    if (prop !== 'container' && prop !== 'container-name') return;
    const guarded = hasPositiveSupports(decl, /\bsubgrid\b/i);
    for (const name of extractDeclaredContainerNames(prop, decl.value)) {
      const entry = map.get(name) ?? { total: 0, guarded: 0 };
      entry.total += 1;
      if (guarded) entry.guarded += 1;
      map.set(name, entry);
    }
  });
  return map;
}

/**
 * Pure PostCSS AST compatibility audit (Chrome 109 / Edge 109 ∩ Firefox 115 ESR ∩ Safari 16.4)
 * for a single CSS stylesheet.
 *
 * @param {string} css
 * @param {{
 *   file?: string,
 *   hasNoscriptPageHeld?: boolean,
 *   containerDeclarations?: Map<string, { total: number, guarded: number }>,
 * }} [options]
 */
export function auditCssText(css, options = {}) {
  const file = options.file ?? '<css>';
  const hasNoscriptPageHeld = options.hasNoscriptPageHeld ?? true;
  const violations = [];
  const allowlisted = [];

  let root;
  try {
    root = postcss.parse(css, { from: file });
  } catch (error) {
    violations.push({
      file,
      rule: 'css-parse',
      message: `PostCSS parse failure: ${error instanceof Error ? error.message : String(error)}`,
      snippet: clip(css),
    });
    return { violations, allowlisted };
  }

  const push = (rule, message, snippet) => {
    violations.push({ file, rule, message, snippet: clip(snippet) });
  };

  /* ---- Pass 1: index base fallbacks, @supports not overrides, webkit scrollbars, containers ---- */
  const baseSafeProps = new Map(); // normalized selector -> Set<prop>
  const supportsNotLinearOverrides = new Map(); // normalized selector -> Set<prop>
  const supportsNotContentVisibilitySelectors = new Set(); // normalized selector
  const webkitScrollbarSelectors = new Set(); // normalized base selector
  const nthFallbackSelectors = []; // raw selectors inside `@supports not selector(:nth-... of ...)`
  let hasNthSupportsNotBlock = false;
  const containerDecls = options.containerDeclarations ? new Map(options.containerDeclarations) : new Map();
  const allProperties = [];
  const uninitializedTwProperties = [];

  const hasBaseSafeProp = (sel, prop) => {
    const norm = normalizeSelector(sel);
    if (baseSafeProps.get(norm)?.has(prop)) return true;
    const withoutDark = norm
      .replace(/^(?:html)?\.dark\s+/i, '')
      .replace(/^:(?:where|is)\(\.dark,\s*\.dark\s*\*\)\s+/i, '')
      .replace(/:(?:where|is)\(\.dark,\s*\.dark\s*\*\)/gi, '')
      .trim();
    return withoutDark !== norm && Boolean(baseSafeProps.get(withoutDark)?.has(prop));
  };

  const isCoveredByContentVisibilityFallback = (sel) => {
    const norm = normalizeSelector(sel);
    for (const fb of supportsNotContentVisibilitySelectors) {
      if (norm === fb) return true;
      if (norm.startsWith(fb) && isPureCompoundSuffix(norm.slice(fb.length))) return true;
    }
    return false;
  };

  root.walkAtRules((atRule) => {
    const name = atRule.name.toLowerCase();
    if (name === 'supports') {
      const params = atRule.params.trim();
      if (/^not\s+\(?\s*selector\s*\([^)]*:nth-(?:last-)?child\([^)]*\bof\b/i.test(params)) {
        hasNthSupportsNotBlock = true;
        atRule.walkRules((rule) => {
          nthFallbackSelectors.push(rule.selector);
        });
      }
      if (/^not\b/i.test(params) && LINEAR_EASING_RE.test(params)) {
        atRule.walkDecls((decl) => {
          if (decl.parent?.type !== 'rule') return;
          for (const sel of splitTopLevelCommas(decl.parent.selector)) {
            const norm = normalizeSelector(sel);
            const set = supportsNotLinearOverrides.get(norm) ?? new Set();
            set.add(decl.prop);
            supportsNotLinearOverrides.set(norm, set);
          }
        });
      }
      if (/^not\b/i.test(params) && /\bcontent-visibility\s*:\s*hidden\b/i.test(params)) {
        atRule.walkDecls((decl) => {
          if (decl.parent?.type !== 'rule') return;
          const p = decl.prop.toLowerCase();
          const v = decl.value.trim().toLowerCase();
          if ((p === 'display' && v === 'none') || (p === 'visibility' && v === 'hidden')) {
            for (const sel of splitTopLevelCommas(decl.parent.selector)) {
              supportsNotContentVisibilitySelectors.add(normalizeSelector(sel));
            }
          }
        });
      }
    }
    if (name === 'property') {
      const propName = atRule.params.trim();
      const hasInit = atRule.nodes?.some((n) => n.type === 'decl' && n.prop.toLowerCase() === 'initial-value');
      allProperties.push({ name: propName, hasInit: Boolean(hasInit), node: atRule });
      if (propName.startsWith('--tw-') && !hasInit) {
        uninitializedTwProperties.push({ name: propName, node: atRule });
      }
    }
  });

  root.walkRules((rule) => {
    const selectors = splitTopLevelCommas(rule.selector);
    for (const sel of selectors) {
      const webkitMatch = sel.match(/^(.*)::-webkit-scrollbar(?:-[a-z-]+)?$/i);
      if (webkitMatch) {
        webkitScrollbarSelectors.add(normalizeSelector(webkitMatch[1]));
      }
    }
    if (!hasChrome110PositiveSupports(rule)) {
      rule.each((child) => {
        if (child.type !== 'decl') return;
        if (isModernColorOrLinearValue(child.value)) return;
        for (const sel of selectors) {
          const norm = normalizeSelector(sel);
          const set = baseSafeProps.get(norm) ?? new Set();
          set.add(child.prop);
          baseSafeProps.set(norm, set);
        }
      });
    }
  });

  if (!options.containerDeclarations) {
    root.walkDecls((decl) => {
      const prop = decl.prop.toLowerCase();
      if (prop !== 'container' && prop !== 'container-name') return;
      const guarded = hasPositiveSupports(decl, /\bsubgrid\b/i);
      for (const name of extractDeclaredContainerNames(prop, decl.value)) {
        const entry = containerDecls.get(name) ?? { total: 0, guarded: 0 };
        entry.total += 1;
        if (guarded) entry.guarded += 1;
        containerDecls.set(name, entry);
      }
    });
  }

  /* ---- Pass 2: verify @property Chrome 109, FF 115–127 & Safari 16.4–18.x fallbacks ---- */
  if (allProperties.length > 0) {
    const firstLayer = root.nodes?.find((n) => n.type === 'atrule' && n.name.toLowerCase() === 'layer');
    const firstLayerName = firstLayer ? firstLayer.params.split(',')[0].trim() : '';
    if (firstLayerName !== 'properties') {
      push(
        'css-layer-properties-order',
        `Expected @layer properties at layer index 0 when @property rules exist (found: ${firstLayerName || 'none'})`,
        firstLayer ? firstLayer.toString() : '@layer missing',
      );
    }

    const chrome109ResetProps = new Set();
    const ff115ResetProps = new Set();
    const safari164ResetProps = new Set();

    root.walkAtRules('layer', (layer) => {
      if (layer.params.trim() !== 'properties') return;
      layer.walkDecls((decl) => {
        if (!decl.prop.startsWith('--')) return;
        const isInitial = decl.value.trim().toLowerCase() === 'initial';
        const supportsAncestors = getSupportsAncestors(decl);
        if (supportsAncestors.length === 0) {
          ff115ResetProps.add(decl.prop);
          if (isInitial) {
            chrome109ResetProps.add(decl.prop);
            safari164ResetProps.add(decl.prop);
          }
          return;
        }
        if (supportsAncestors.every((s) => supportsMatchesFf115PropertyFallback(s.params))) {
          ff115ResetProps.add(decl.prop);
        }
        if (isInitial && supportsAncestors.every((s) => supportsMatchesChrome109Reset(s.params))) {
          chrome109ResetProps.add(decl.prop);
        }
        if (isInitial && supportsAncestors.every((s) => supportsMatchesSafari164PropertyFallback(s.params))) {
          safari164ResetProps.add(decl.prop);
        }
      });
    });

    const missingFf115 = allProperties.map((p) => p.name).filter((name) => !ff115ResetProps.has(name));
    if (missingFf115.length > 0) {
      push(
        'css-property-ff115-and-safari-fallback',
        `Missing @layer properties Firefox 115–127 (-moz-orient: inline) fallback for ${missingFf115.length} @property rule(s)`,
        missingFf115.slice(0, 8).join(', '),
      );
    }

    if (uninitializedTwProperties.length > 0) {
      for (const { name, node } of uninitializedTwProperties) {
        if (!hasPositiveSupports(node, /color-mix\s*\(/i)) {
          push(
            'css-tw-property-guard',
            `Uninitialized Tailwind @property ${name} is not wrapped in @supports (color: color-mix(...))`,
            node.toString(),
          );
        }
      }

      const missingChrome109 = uninitializedTwProperties
        .map((p) => p.name)
        .filter((name) => !chrome109ResetProps.has(name));
      if (missingChrome109.length > 0) {
        push(
          'css-tw-property-reset',
          `Missing @layer properties Chrome 109 @supports not initial reset for ${missingChrome109.length} --tw-* properties`,
          missingChrome109.slice(0, 8).join(', '),
        );
      }

      const missingSafari164 = uninitializedTwProperties
        .map((p) => p.name)
        .filter((name) => !safari164ResetProps.has(name));
      if (missingSafari164.length > 0) {
        push(
          'css-property-ff115-and-safari-fallback',
          `Missing @layer properties Safari 16.4–18.x (-webkit-hyphens: none or unconditional layer-0) reset for ${missingSafari164.length} uninitialized --tw-* properties`,
          missingSafari164.slice(0, 8).join(', '),
        );
      }
    }
  }

  /* ---- Pass 3: audit at-rules (@scope, @starting-style, @media scripting, @container style) ---- */
  root.walkAtRules((atRule) => {
    const name = atRule.name.toLowerCase();
    if (atRule.parent?.type === 'rule') {
      push(
        'css-nesting',
        `Unlowered nested @${name} inside style rule "${atRule.parent.selector}" (Chrome 112+ / FF 117+)`,
        `${atRule.parent.selector} { @${name} ${atRule.params} ... }`,
      );
    }
    if (name === 'scope') {
      push('css-scope', '@scope is unsupported in Chrome 109 / Firefox 115 / Safari 16.4', atRule.toString());
    }
    if (
      name === 'container' &&
      /(?<![-\w])style\s*\(/i.test(atRule.params) &&
      !hasPositiveSupports(atRule, /style\s*\(/i)
    ) {
      push(
        'css-container-style-query',
        '@container style(...) is unsupported in Firefox and Safari 16.4–17.x',
        `@container ${atRule.params}`,
      );
    }
    if (name === 'starting-style') {
      const childSelectors = [];
      atRule.walkRules((r) => childSelectors.push(...splitTopLevelCommas(r.selector)));
      const isAllowedTooltip =
        childSelectors.length > 0 && childSelectors.every((s) => /^\.m3-tooltip\b/.test(s.trim()));
      /* Progressive only: an engine without `@starting-style` paints the row open at once, which
         is the pre-animation answer, so no runtime guard is needed (BannerAnnouncementBar.tsx). */
      const isEnterCollapse =
        childSelectors.length > 0 &&
        childSelectors.every((s) => /^\.m3-collapse\[data-collapse-enter\]/.test(s.trim()));
      if (isAllowedTooltip || isEnterCollapse) {
        allowlisted.push({
          file,
          rule: 'css-starting-style',
          detail: isAllowedTooltip
            ? `@starting-style on ${childSelectors.join(', ')} (runtime-guarded by CSSStartingStyleRule in Tooltip.tsx)`
            : `@starting-style on ${childSelectors.join(', ')} (progressive entry in BannerAnnouncementBar.tsx; unsupported engines paint the row open)`,
        });
      } else {
        push(
          'css-starting-style',
          '@starting-style is unsupported in Chrome 109 / Firefox 115 / Safari 16.4 and not in runtime-guarded allowlist',
          atRule.toString(),
        );
      }
    }
    if (name === 'media' && /\bscripting\s*:\s*none\b/i.test(atRule.params)) {
      const childSelectors = [];
      atRule.walkRules((r) => childSelectors.push(...splitTopLevelCommas(r.selector)));
      const targetsPageHeld =
        childSelectors.length > 0 && childSelectors.every((s) => /\.page-chrome\[data-page-held\]/.test(s));
      if (targetsPageHeld && hasNoscriptPageHeld) {
        allowlisted.push({
          file,
          rule: 'css-media-scripting',
          detail: '@media (scripting: none) on .page-chrome[data-page-held] (mirrored in <noscript> in app/layout.tsx)',
        });
      } else {
        push(
          'css-media-scripting',
          targetsPageHeld
            ? '@media (scripting: none) lacks matching .page-chrome[data-page-held] fallback in app/layout.tsx <noscript>'
            : '@media (scripting: none) is unsupported in Chrome 109 / Safari 16.4',
          atRule.toString(),
        );
      }
    }
  });

  /* ---- Pass 4: audit rules (nesting, :has(), :nth-child of S, :popover-open, ::view-transition) ---- */
  root.walkRules((rule) => {
    if (rule.parent?.type === 'rule') {
      push(
        'css-nesting',
        `Unlowered nested rule "${rule.selector}" inside "${rule.parent.selector}" (Chrome 112+ / FF 117+)`,
        `${rule.parent.selector} { ${rule.selector} { ... } }`,
      );
    }

    const structuralSelector = stripEscapesAndAttributes(rule.selector);
    if (structuralSelector.includes('&')) {
      push('css-nesting', `Unlowered CSS nesting selector "&" (Chrome 112+ / FF 117+)`, rule.selector);
    }

    if (/:has\s*\(/i.test(structuralSelector)) {
      const guardedByHasSupports = hasPositiveSupports(rule, /selector\s*\([^)]*:has\s*\(/i);
      const guardedByNthFallback = isNthOfSupportsNot(rule);
      if (!guardedByHasSupports && !guardedByNthFallback) {
        push('css-unguarded-has', 'Unguarded :has() selector requires Firefox 121+', rule.selector);
      }
    }

    if (/:popover-open\b/i.test(structuralSelector) && !hasPositiveSupports(rule, /:popover-open/i)) {
      push(
        'css-popover-open',
        'Unguarded :popover-open pseudo-class (Chrome 114+ / FF 125+ / Safari 17+)',
        rule.selector,
      );
    }

    if (/::view-transition(?:-[a-z-]+)?/i.test(structuralSelector)) {
      const selectors = splitTopLevelCommas(rule.selector);
      const isThemeVt =
        selectors.length > 0 && selectors.every((s) => /^html\[data-theme-vt\]::view-transition/.test(s));
      if (isThemeVt) {
        allowlisted.push({
          file,
          rule: 'css-view-transition',
          detail: `${rule.selector} (runtime-guarded by startViewTransition in lib/motion/theme.ts)`,
        });
      } else {
        push(
          'css-view-transition',
          'Unscoped ::view-transition-* rule outside html[data-theme-vt] allowlist (Chrome 111+ / FF 144+ / Safari 18+)',
          rule.selector,
        );
      }
    }

    NTH_OF_RE.lastIndex = 0;
    let nthMatch;
    while ((nthMatch = NTH_OF_RE.exec(rule.selector)) !== null) {
      if (hasPositiveSupports(rule, /selector\s*\([^)]*:nth-(?:last-)?child/i)) continue;
      const ofTarget = nthMatch[1].trim();
      const classToken = ofTarget.match(/\.[a-zA-Z_-][a-zA-Z0-9_-]*/)?.[0] ?? ofTarget;
      const covered =
        hasNthSupportsNotBlock && nthFallbackSelectors.some((fallbackSel) => fallbackSel.includes(classToken));
      if (!covered) {
        push(
          'css-nth-of-s',
          `Selector "${nthMatch[0]}" requires Chrome 111+ without a matching @supports not selector(:nth-child(1 of ...)) fallback covering "${classToken}"`,
          rule.selector,
        );
      }
    }
  });

  /* ---- Pass 5: audit declarations ---- */
  root.walkDecls((decl) => {
    const prop = decl.prop.toLowerCase();
    const value = decl.value;
    if (prop === 'content') return;
    if (decl.parent?.type !== 'rule') return;
    const rule = decl.parent;
    const ruleSelectors = splitTopLevelCommas(rule.selector);

    // 1. Modern colour syntax (`color-mix`, `oklch`, `oklab`, `lab`, `lch`, `light-dark`, `from`, `in oklab/oklch`).
    let reportedColorViolation = false;
    for (const check of MODERN_COLOR_CHECKS) {
      if (reportedColorViolation || !check.re.test(value)) continue;
      const guardedBySupports = hasPositiveSupports(decl, check.supportsRe);
      if (!guardedBySupports) {
        if (hasEarlierSafeSiblingDecl(decl)) continue;
        push(
          `css-unguarded-${check.id}`,
          `Unguarded ${check.id} in "${decl.prop}" (Chrome 111+)`,
          `${rule.selector} { ${decl.prop}: ${value} }`,
        );
        reportedColorViolation = true;
      } else {
        // Guarded by @supports: also ensure a Chrome 109 base fallback exists for the same selector + prop.
        const missingBase = ruleSelectors.filter((sel) => !hasBaseSafeProp(sel, decl.prop));
        if (missingBase.length > 0 && !hasEarlierSafeSiblingDecl(decl)) {
          push(
            `css-missing-fallback-${check.id}`,
            `@supports-guarded ${check.id} in "${decl.prop}" has no base fallback for ${missingBase.join(', ')}`,
            `${rule.selector} { ${decl.prop}: ${value} }`,
          );
          reportedColorViolation = true;
        }
      }
    }

    // 2. `linear()` easing (Chrome 113+ / Safari 17.2+).
    if (LINEAR_EASING_RE.test(value)) {
      const guardedBySupports = hasPositiveSupports(decl, LINEAR_EASING_RE);
      const overriddenBySupportsNot =
        ruleSelectors.some((sel) => supportsNotLinearOverrides.get(normalizeSelector(sel))?.has(decl.prop)) &&
        ruleSelectors.every((sel) => {
          const norm = normalizeSelector(sel);
          return norm === ':host' || supportsNotLinearOverrides.get(norm)?.has(decl.prop);
        });
      if (!guardedBySupports && !overriddenBySupportsNot && !hasEarlierSafeSiblingDecl(decl)) {
        push(
          'css-unguarded-linear',
          `Unguarded linear() easing in "${decl.prop}" (Chrome 113+ / Safari 17.2+)`,
          `${rule.selector} { ${decl.prop}: ${value} }`,
        );
      }
    }

    // 3. Unprefixed `mask` / `mask-*` without sibling `-webkit-mask*` (Chrome 120+).
    if (UNPREFIXED_MASK_PROPS.has(prop)) {
      const webkitProp = `-webkit-${prop}`;
      const hasWebkitSibling = rule.nodes?.some((n) => n.type === 'decl' && n.prop.toLowerCase() === webkitProp);
      if (!hasWebkitSibling && !hasPositiveSupports(decl, new RegExp(`(?<![-\\w])${prop}\\s*:`, 'i'))) {
        push(
          'css-unprefixed-mask',
          `Unprefixed "${prop}" missing sibling "${webkitProp}" declaration (Chrome 120+)`,
          `${rule.selector} { ${decl.prop}: ${value} }`,
        );
      }
    }

    // 3b. Required Safari 16.4 / iOS 16.4 `-webkit-*` sibling prefixes.
    if (SAFARI164_PREFIX_PROPS.has(prop)) {
      const webkitProp = `-webkit-${prop}`;
      const hasWebkitSibling = rule.nodes?.some((n) => n.type === 'decl' && n.prop.toLowerCase() === webkitProp);
      if (!hasWebkitSibling && !hasPositiveSupports(decl, new RegExp(`(?<![-\\w])${prop}\\s*:`, 'i'))) {
        push(
          'css-safari164-prefixes',
          `Unprefixed "${prop}" missing sibling "${webkitProp}" declaration (Safari / iOS 16.4)`,
          `${rule.selector} { ${decl.prop}: ${value} }`,
        );
      }
    }
    if (prop === 'background-clip' && /\btext\b/i.test(value)) {
      const hasWebkitSibling = rule.nodes?.some(
        (n) => n.type === 'decl' && n.prop.toLowerCase() === '-webkit-background-clip' && /\btext\b/i.test(n.value),
      );
      if (!hasWebkitSibling && !hasPositiveSupports(decl, /background-clip\s*:\s*text/i)) {
        push(
          'css-safari164-prefixes',
          'Unprefixed "background-clip: text" missing sibling "-webkit-background-clip: text" (Safari 16.4)',
          `${rule.selector} { ${decl.prop}: ${value} }`,
        );
      }
    }
    if (IMAGE_SET_RE.test(value)) {
      const hasWebkitSibling = rule.nodes?.some(
        (n) => n.type === 'decl' && n.prop.toLowerCase() === prop && WEBKIT_IMAGE_SET_RE.test(n.value),
      );
      if (!hasWebkitSibling && !hasPositiveSupports(decl, IMAGE_SET_RE)) {
        push(
          'css-safari164-prefixes',
          `Unprefixed image-set() in "${prop}" missing sibling -webkit-image-set() (Safari 16.4)`,
          `${rule.selector} { ${decl.prop}: ${value} }`,
        );
      }
    }

    // 4. `subgrid` (Chrome 117+): allowed only inside `@supports (...subgrid...)` or a container query whose
    //    named container is declared exclusively inside `@supports (grid-template-columns: subgrid)`.
    if ((prop === 'grid-template-columns' || prop === 'grid-template-rows') && /\bsubgrid\b/i.test(value)) {
      const directSupports = hasPositiveSupports(decl, /\bsubgrid\b/i);
      if (!directSupports) {
        const containers = getContainerAncestors(decl);
        const gatedByContainer =
          containers.length > 0 &&
          containers.some((name) => {
            const info = containerDecls.get(name);
            return info && info.total > 0 && info.guarded === info.total;
          });
        if (!gatedByContainer) {
          push(
            'css-unguarded-subgrid',
            `Unguarded "${prop}: ${value}" (Chrome 117+): must be inside @supports (grid-template-columns: subgrid) or a container gated exclusively by it`,
            `${rule.selector} { ${decl.prop}: ${value} }`,
          );
        }
      }
    }

    // 5. `transition-behavior: allow-discrete` (Chrome 117+ / FF 129+ / Safari 18+).
    if (
      prop === 'transition-behavior' &&
      /\ballow-discrete\b/i.test(value) &&
      !hasPositiveSupports(decl, /transition-behavior/i)
    ) {
      push(
        'css-transition-behavior',
        'Unguarded transition-behavior: allow-discrete (Chrome 117+ / FF 129+ / Safari 18+)',
        `${rule.selector} { ${decl.prop}: ${value} }`,
      );
    }

    // 6. `interpolate-size` & `calc-size()` (Chrome 129+ / unsupported in FF & Safari).
    if (prop === 'interpolate-size' && !hasPositiveSupports(decl, /interpolate-size/i)) {
      push(
        'css-interpolate-size',
        'Unguarded interpolate-size (Chrome 129+ / unsupported in FF & Safari)',
        `${rule.selector} { ${decl.prop}: ${value} }`,
      );
    }
    if (/(?<![-\w])calc-size\s*\(/i.test(value) && !hasPositiveSupports(decl, /calc-size\s*\(/i)) {
      push(
        'css-calc-size',
        'Unguarded calc-size() (Chrome 129+ / unsupported in FF & Safari)',
        `${rule.selector} { ${decl.prop}: ${value} }`,
      );
    }

    // 7. CSS Anchor Positioning (`anchor-name`, `position-anchor`, Chrome 125+).
    if ((prop === 'anchor-name' || prop === 'position-anchor') && !hasPositiveSupports(decl, new RegExp(prop, 'i'))) {
      push(
        'css-anchor-positioning',
        `Unguarded ${prop} (Chrome 125+ / unsupported in FF 115 & Safari 16.4)`,
        `${rule.selector} { ${decl.prop}: ${value} }`,
      );
    }

    // 8. `field-sizing: content` (Chrome 123+ / unsupported in FF & Safari).
    if (prop === 'field-sizing' && !hasPositiveSupports(decl, /field-sizing/i)) {
      const isAllowlisted =
        value.trim().toLowerCase() === 'content' &&
        ruleSelectors.every((s) => /field-sizing\\:content|\[data-field-sizing\]/.test(s));
      if (isAllowlisted) {
        allowlisted.push({
          file,
          rule: 'css-field-sizing',
          detail: `${rule.selector} { field-sizing: content } (runtime-guarded by CSS.supports in AssistantPanel.tsx)`,
        });
      } else {
        push(
          'css-field-sizing',
          `Unguarded field-sizing: ${value} (Chrome 123+ / unsupported in FF & Safari)`,
          `${rule.selector} { ${decl.prop}: ${value} }`,
        );
      }
    }

    // 9. `scrollbar-width` / `scrollbar-color` (Chrome 121+ / Safari unsupported) without `::-webkit-scrollbar` fallback.
    if (SCROLLBAR_PROPS.has(prop) && !hasPositiveSupports(decl, /scrollbar-(?:width|color)/i)) {
      const missingFallback = ruleSelectors.filter((sel) => !webkitScrollbarSelectors.has(normalizeSelector(sel)));
      if (missingFallback.length > 0) {
        push(
          'css-scrollbar-fallback',
          `${prop} lacks ::-webkit-scrollbar fallback for ${missingFallback.join(', ')} (Chrome 121+ / Safari)`,
          `${rule.selector} { ${decl.prop}: ${value} }`,
        );
      }
    }

    // 10. Directional `touch-action` tokens (`pan-up`, `pan-down`, `pan-left`, `pan-right`, Chromium-only).
    if (
      prop === 'touch-action' &&
      DIRECTIONAL_TOUCH_ACTION_RE.test(value) &&
      !hasPositiveSupports(decl, /touch-action\s*:[^)]*\bpan-(?:up|down|left|right)\b/i)
    ) {
      push(
        'css-touch-action-directional',
        `Unguarded directional touch-action "${value}" is unsupported in Firefox and Safari`,
        `${rule.selector} { ${decl.prop}: ${value} }`,
      );
    }

    // 11. `overflow-clip-margin` (unsupported in Safari 16.4–18.x).
    if (prop === 'overflow-clip-margin' && !hasPositiveSupports(decl, /overflow-clip-margin\s*:/i)) {
      push(
        'css-overflow-clip-margin',
        'Unguarded overflow-clip-margin is unsupported in Safari 16.4–18.x',
        `${rule.selector} { ${decl.prop}: ${value} }`,
      );
    }

    // 12. `content-visibility: hidden` (FF 125+ / Safari 18+) requires `@supports not (content-visibility: hidden)`.
    if (
      prop === 'content-visibility' &&
      value.trim().toLowerCase() === 'hidden' &&
      !hasPositiveSupports(decl, /content-visibility\s*:\s*hidden/i)
    ) {
      const missingFallback = ruleSelectors.filter((sel) => !isCoveredByContentVisibilityFallback(sel));
      if (missingFallback.length > 0) {
        push(
          'css-content-visibility-fallback',
          `content-visibility: hidden lacks @supports not (content-visibility: hidden) fallback for ${missingFallback.join(', ')} (FF 125+ / Safari 18+)`,
          `${rule.selector} { ${decl.prop}: ${value} }`,
        );
      }
    }

    // 13. `zoom` (Firefox 126+).
    if (prop === 'zoom' && !hasPositiveSupports(decl, /(?<![-\w])zoom\s*:/i)) {
      push('css-zoom', 'Unguarded zoom requires Firefox 126+', `${rule.selector} { ${decl.prop}: ${value} }`);
    }

    // 14. `::backdrop` referencing `var(--...)` (Firefox 120+ / Safari 17.4+ inherit custom properties).
    if (
      ruleSelectors.some((s) => /::backdrop\b/i.test(stripEscapesAndAttributes(s))) &&
      /(?<![-\w])var\s*\(/i.test(value) &&
      !hasPositiveSupports(decl, /::backdrop/i)
    ) {
      push(
        'css-backdrop-custom-prop',
        '::backdrop cannot inherit custom properties via var() in Firefox 115–119 and Safari 16.4–17.3',
        `${rule.selector} { ${decl.prop}: ${value} }`,
      );
    }

    // 15. `backdrop-filter: url(#...)` (Chromium-only SVG filter reference).
    if (
      (prop === 'backdrop-filter' || prop === '-webkit-backdrop-filter') &&
      /(?<![-\w])url\s*\(/i.test(value) &&
      !hasPositiveSupports(decl, /backdrop-filter\s*:[^)]*url\s*\(/i)
    ) {
      push(
        'css-backdrop-filter-svg-url',
        `Unguarded ${prop}: url(...) is Chromium-only`,
        `${rule.selector} { ${decl.prop}: ${value} }`,
      );
    }

    // 16. `scrollbar-gutter` (Safari 18.2+).
    if (prop === 'scrollbar-gutter' && !hasPositiveSupports(decl, /scrollbar-gutter\s*:/i)) {
      push(
        'css-scrollbar-gutter',
        'Unguarded scrollbar-gutter requires Safari 18.2+',
        `${rule.selector} { ${decl.prop}: ${value} }`,
      );
    }
  });

  return { violations, allowlisted };
}

/* -------------------------------------------------------------------------- */
/*  JS / TypeScript AST helpers                                               */
/* -------------------------------------------------------------------------- */

const BANNED_PROTOTYPE_METHODS = new Map([
  ['toSorted', 'Array.prototype.toSorted (Chrome 110+)'],
  ['toReversed', 'Array.prototype.toReversed (Chrome 110+)'],
  ['toSpliced', 'Array.prototype.toSpliced (Chrome 110+)'],
  ['isWellFormed', 'String.prototype.isWellFormed (Chrome 111+)'],
  ['toWellFormed', 'String.prototype.toWellFormed (Chrome 111+)'],
  ['showPopover', 'HTMLElement.prototype.showPopover (Chrome 114+)'],
  ['hidePopover', 'HTMLElement.prototype.hidePopover (Chrome 114+)'],
  ['togglePopover', 'HTMLElement.prototype.togglePopover (Chrome 114+)'],
]);

const BANNED_STATIC_METHODS = new Map([
  ['Object.groupBy', 'Object.groupBy (Chrome 117+)'],
  ['Map.groupBy', 'Map.groupBy (Chrome 117+)'],
  ['Promise.withResolvers', 'Promise.withResolvers (Chrome 119+)'],
  ['Promise.try', 'Promise.try (Chrome 128+)'],
  ['AbortSignal.any', 'AbortSignal.any (Chrome 116+)'],
  ['URL.parse', 'URL.parse (Chrome 126+)'],
  ['Array.fromAsync', 'Array.fromAsync (Chrome 121+)'],
  ['Iterator.from', 'Iterator.from (Chrome 122+)'],
  ['Error.isError', 'Error.isError (Chrome 134+)'],
  ['Uint8Array.fromBase64', 'Uint8Array.fromBase64 (Chrome 140+)'],
  ['Uint8Array.fromHex', 'Uint8Array.fromHex (Chrome 140+)'],
]);

const SET_METHODS_UNCONDITIONAL = new Set(['symmetricDifference', 'isSubsetOf', 'isSupersetOf', 'isDisjointFrom']);
const SET_METHODS_SINGLE_ARG = new Set(['union', 'intersection', 'difference']);

function inspectRegexPattern(pattern, flags) {
  const issues = [];
  if (flags.includes('v')) {
    issues.push({ rule: 'js-regex-v-flag', message: 'RegExp /v (unicodeSets) flag is Chrome 112+' });
  }
  const groupNames = new Set();
  let inCharClass = false;
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (inCharClass) {
      if (ch === ']') inCharClass = false;
      continue;
    }
    if (ch === '[') {
      inCharClass = true;
      continue;
    }
    if (ch === '(' && pattern[i + 1] === '?') {
      const rest = pattern.slice(i + 2);
      // Inline modifiers: `(?i:...)`, `(?-i:...)`, `(?im-s:...)` (Chrome 125+).
      const modMatch = rest.match(/^(?:[ims]*-[ims]+|[ims]+):/);
      if (modMatch) {
        issues.push({
          rule: 'js-regex-modifiers',
          message: `RegExp inline modifier "(?${modMatch[0]}...)" is Chrome 125+`,
        });
      }
      // Named capture groups: `(?<name>...)` (duplicate names are Chrome 125+; lookbehind is `(?<=` / `(?<!`).
      const nameMatch = rest.match(/^<([A-Za-z_$][\w$]*)>/);
      if (nameMatch) {
        const name = nameMatch[1];
        if (groupNames.has(name)) {
          issues.push({
            rule: 'js-regex-duplicate-group',
            message: `Duplicate RegExp named capture group "(?<${name}>...)" is Chrome 125+`,
          });
        } else {
          groupNames.add(name);
        }
      }
    }
  }
  return issues;
}

function isFeatureDetectContext(node) {
  const parent = node.parent;
  if (!parent) return false;
  if (ts.isTypeOfExpression(parent)) return true;
  if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.InKeyword && parent.right === node) {
    return true;
  }
  if (ts.isIfStatement(parent) && parent.expression === node) return true;
  if (ts.isConditionalExpression(parent) && parent.condition === node) return true;
  if (ts.isPrefixUnaryExpression(parent) && parent.operator === ts.SyntaxKind.ExclamationToken) return true;
  if (
    ts.isBinaryExpression(parent) &&
    (parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
      parent.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
      parent.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken ||
      parent.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken ||
      parent.operatorToken.kind === ts.SyntaxKind.EqualsEqualsToken ||
      parent.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsToken)
  ) {
    return true;
  }
  return false;
}

function isUrlSearchParamsExpr(expr) {
  if (!expr) return false;
  if (ts.isParenthesizedExpression(expr)) return isUrlSearchParamsExpr(expr.expression);
  if (ts.isNewExpression(expr)) {
    const target = expr.expression;
    if (ts.isIdentifier(target) && target.text === 'URLSearchParams') return true;
    if (ts.isPropertyAccessExpression(target) && target.name.text === 'URLSearchParams') return true;
  }
  if (ts.isPropertyAccessExpression(expr) && expr.name.text === 'searchParams') return true;
  return false;
}

function isSchedulerExpr(expr) {
  if (!expr) return false;
  if (ts.isParenthesizedExpression(expr)) return isSchedulerExpr(expr.expression);
  if (ts.isIdentifier(expr) && expr.text === 'scheduler') return true;
  if (ts.isPropertyAccessExpression(expr) && expr.name.text === 'scheduler') return true;
  return false;
}

function isGlobalContainer(expr) {
  if (ts.isIdentifier(expr)) return expr.text;
  if (
    ts.isPropertyAccessExpression(expr) &&
    ts.isIdentifier(expr.expression) &&
    (expr.expression.text === 'globalThis' || expr.expression.text === 'window' || expr.expression.text === 'self')
  ) {
    return expr.name.text;
  }
  return null;
}

function isWindowLike(expr) {
  if (!expr) return false;
  if (ts.isParenthesizedExpression(expr)) return isWindowLike(expr.expression);
  if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
    return isWindowLike(expr.right);
  }
  return ts.isIdentifier(expr) && (expr.text === 'window' || expr.text === 'globalThis' || expr.text === 'self');
}

function isClipboardExpr(expr) {
  if (!expr) return false;
  if (ts.isParenthesizedExpression(expr)) return isClipboardExpr(expr.expression);
  return ts.isPropertyAccessExpression(expr) && expr.name.text === 'clipboard';
}

function isReadableStreamExpr(expr) {
  if (!expr) return false;
  if (ts.isParenthesizedExpression(expr)) return isReadableStreamExpr(expr.expression);
  if (ts.isNewExpression(expr)) {
    const target = expr.expression;
    if (ts.isIdentifier(target) && target.text === 'ReadableStream') return true;
    if (ts.isPropertyAccessExpression(target) && target.name.text === 'ReadableStream') return true;
  }
  if (ts.isPropertyAccessExpression(expr)) {
    const name = expr.name.text;
    if (name === 'body' || name === 'readable') return true;
  }
  if (ts.isCallExpression(expr) && ts.isPropertyAccessExpression(expr.expression)) {
    const method = expr.expression.name.text;
    if (method === 'pipeThrough' || method === 'tee') return true;
  }
  if (ts.isElementAccessExpression(expr) && isReadableStreamExpr(expr.expression)) {
    return true;
  }
  return false;
}

function exprMentionsAny(expr, names) {
  if (!expr) return false;
  let found = false;
  const walk = (n) => {
    if (found || !n) return;
    if (ts.isFunctionLike(n) || ts.isClassLike(n)) return;
    if (ts.isIdentifier(n) && names.has(n.text)) {
      found = true;
      return;
    }
    if (ts.isPropertyAccessExpression(n) && names.has(n.name.text)) {
      found = true;
      return;
    }
    if (ts.isStringLiteralLike(n) && names.has(n.text)) {
      found = true;
      return;
    }
    ts.forEachChild(n, walk);
  };
  walk(expr);
  return found;
}

function statementExitsBlock(stmt) {
  if (!stmt) return false;
  if (
    ts.isReturnStatement(stmt) ||
    ts.isThrowStatement(stmt) ||
    ts.isContinueStatement(stmt) ||
    ts.isBreakStatement(stmt)
  ) {
    return true;
  }
  if (ts.isBlock(stmt) && stmt.statements.length > 0) {
    return statementExitsBlock(stmt.statements[stmt.statements.length - 1]);
  }
  return false;
}

function isGuardedByFeatureCheck(node, guardNames) {
  if (node.questionDotToken) return true;
  if (ts.isCallExpression(node.parent) && node.parent.expression === node && node.parent.questionDotToken) {
    return true;
  }
  if (ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node && node.parent.questionDotToken) {
    return true;
  }

  let cur = node;
  let parent = node.parent;
  while (parent) {
    if (
      ts.isIfStatement(parent) &&
      (cur === parent.thenStatement || cur === parent.elseStatement) &&
      exprMentionsAny(parent.expression, guardNames)
    ) {
      return true;
    }
    if (
      ts.isConditionalExpression(parent) &&
      (cur === parent.whenTrue || cur === parent.whenFalse) &&
      exprMentionsAny(parent.condition, guardNames)
    ) {
      return true;
    }
    if (
      ts.isBinaryExpression(parent) &&
      (parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
        parent.operatorToken.kind === ts.SyntaxKind.BarBarToken) &&
      cur === parent.right &&
      exprMentionsAny(parent.left, guardNames)
    ) {
      return true;
    }
    if (ts.isBlock(parent) || ts.isSourceFile(parent) || ts.isCaseClause(parent)) {
      const statements = parent.statements;
      const idx = statements.indexOf(cur);
      if (idx > 0) {
        for (let i = idx - 1; i >= 0; i -= 1) {
          const prev = statements[i];
          if (
            ts.isIfStatement(prev) &&
            exprMentionsAny(prev.expression, guardNames) &&
            statementExitsBlock(prev.thenStatement)
          ) {
            return true;
          }
        }
      }
    }
    cur = parent;
    parent = parent.parent;
  }
  return false;
}

function isInsideConditionalBranch(node) {
  let cur = node;
  let parent = node.parent;
  while (parent) {
    if (ts.isIfStatement(parent) && (cur === parent.thenStatement || cur === parent.elseStatement)) return true;
    if (ts.isConditionalExpression(parent) && (cur === parent.whenTrue || cur === parent.whenFalse)) return true;
    if (
      ts.isBinaryExpression(parent) &&
      parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken &&
      cur === parent.right
    ) {
      return true;
    }
    if (ts.isFunctionLike(parent)) return false;
    cur = parent;
    parent = parent.parent;
  }
  return false;
}

function scopeHasFeatureCheckFor(node, featureName) {
  const names = new Set([featureName]);
  let scope = node.parent;
  while (scope && !ts.isSourceFile(scope)) {
    if (ts.isFunctionLike(scope)) {
      let found = false;
      const scan = (n) => {
        if (found) return;
        if (
          (ts.isIfStatement(n) && exprMentionsAny(n.expression, names)) ||
          (ts.isConditionalExpression(n) && exprMentionsAny(n.condition, names)) ||
          (ts.isBinaryExpression(n) &&
            (n.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
              n.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
              n.operatorToken.kind === ts.SyntaxKind.InKeyword) &&
            exprMentionsAny(n, names)) ||
          (ts.isTypeOfExpression(n) && exprMentionsAny(n, names)) ||
          (ts.isVariableDeclaration(n) && n.initializer && exprMentionsAny(n.initializer, names))
        ) {
          found = true;
          return;
        }
        ts.forEachChild(n, scan);
      };
      scan(scope);
      if (found) return true;
    }
    scope = scope.parent;
  }
  return false;
}

function isPropertyOrBindingKey(node) {
  const parent = node.parent;
  if (!parent) return false;
  return (
    (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
    (ts.isPropertyAssignment(parent) && parent.name === node) ||
    (ts.isMethodDeclaration(parent) && parent.name === node) ||
    (ts.isBindingElement(parent) && parent.propertyName === node)
  );
}

function isDirectAliasRead(node) {
  const parent = node.parent;
  if (!parent) return false;
  if (ts.isVariableDeclaration(parent) && parent.initializer === node) return true;
  if (
    ts.isBinaryExpression(parent) &&
    parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    parent.right === node
  ) {
    return true;
  }
  return false;
}

function hasWebpMimeVerification(rootNode) {
  let verified = false;
  const isWebpStr = (n) => ts.isStringLiteralLike(n) && n.text.toLowerCase() === 'image/webp';
  const isTypeProp = (n) => ts.isPropertyAccessExpression(n) && (n.name.text === 'type' || n.name.text === 'mimeType');

  const scan = (n) => {
    if (verified || !n) return;
    if (ts.isBinaryExpression(n)) {
      const k = n.operatorToken.kind;
      if (
        k === ts.SyntaxKind.EqualsEqualsEqualsToken ||
        k === ts.SyntaxKind.ExclamationEqualsEqualsToken ||
        k === ts.SyntaxKind.EqualsEqualsToken ||
        k === ts.SyntaxKind.ExclamationEqualsToken
      ) {
        if ((isWebpStr(n.left) && isTypeProp(n.right)) || (isWebpStr(n.right) && isTypeProp(n.left))) {
          verified = true;
          return;
        }
      }
    }
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
      const method = n.expression.name.text;
      if (
        (method === 'startsWith' || method === 'includes') &&
        isTypeProp(n.expression.expression) &&
        n.arguments.some(isWebpStr)
      ) {
        verified = true;
        return;
      }
      if (method === 'test' && ts.isRegularExpressionLiteral(n.expression.expression)) {
        if (/image\\?\/webp/i.test(n.expression.expression.text) && n.arguments.some(isTypeProp)) {
          verified = true;
          return;
        }
      }
    }
    ts.forEachChild(n, scan);
  };
  scan(rootNode);
  return verified;
}

function findEnclosingWebpCheckScope(callNode) {
  let cur = callNode.parent;
  while (cur) {
    if (ts.isFunctionLike(cur)) {
      // Skip immediate `new Promise((resolve) => canvas.toBlob(resolve, 'image/webp'))` executor so we inspect
      // the surrounding function where `.then(...)` or `await` handles the resulting Blob.
      const p = cur.parent;
      const isPromiseExecutor =
        p &&
        ts.isNewExpression(p) &&
        ts.isIdentifier(p.expression) &&
        p.expression.text === 'Promise' &&
        p.arguments?.[0] === cur;
      if (!isPromiseExecutor) return cur;
    }
    cur = cur.parent;
  }
  return callNode.getSourceFile();
}

/**
 * Pure TypeScript AST compatibility audit (Chrome 109 / Edge 109 ∩ Firefox 115 ESR ∩ Safari 16.4)
 * for a single JS source string.
 *
 * @param {string} code
 * @param {{ file?: string }} [options]
 */
export function auditJsText(code, options = {}) {
  const file = options.file ?? '<js>';
  const violations = [];

  const sourceFile = ts.createSourceFile(file, code, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
  const parseDiagnostics = sourceFile.parseDiagnostics ?? [];
  for (const diag of parseDiagnostics) {
    const start = diag.start ?? 0;
    const msg = ts.flattenDiagnosticMessageText(diag.messageText, ' ');
    violations.push({
      file,
      rule: 'js-parse',
      message: `JS parse error: ${msg}`,
      snippet: clip(code.slice(Math.max(0, start - 20), start + 80)),
    });
  }

  const push = (rule, message, node) => {
    const start = node.getStart(sourceFile);
    const end = Math.min(code.length, Math.max(node.getEnd(), start + 1));
    const snippet = code.slice(Math.max(0, start - 24), Math.min(code.length, end + 36));
    violations.push({ file, rule, message, snippet: clip(snippet) });
  };

  // Lexical scope stacks tracking URLSearchParams instances, ReadableStream instances, and guarded API aliases.
  const uspScopes = [new Set()];
  const streamScopes = [new Set()];
  const aliasScopes = [new Map()]; // identifier -> apiKey

  const hasUspBinding = (name) => {
    for (let i = uspScopes.length - 1; i >= 0; i -= 1) {
      if (uspScopes[i].has(name)) return true;
    }
    return false;
  };
  const recordUspBinding = (name) => {
    uspScopes[uspScopes.length - 1].add(name);
  };

  const hasStreamBinding = (name) => {
    for (let i = streamScopes.length - 1; i >= 0; i -= 1) {
      if (streamScopes[i].has(name)) return true;
    }
    return false;
  };
  const recordStreamBinding = (name) => {
    streamScopes[streamScopes.length - 1].add(name);
  };

  const getAliasApi = (name) => {
    for (let i = aliasScopes.length - 1; i >= 0; i -= 1) {
      if (aliasScopes[i].has(name)) return aliasScopes[i].get(name);
    }
    return null;
  };
  const recordAlias = (name, apiKey) => {
    aliasScopes[aliasScopes.length - 1].set(name, apiKey);
  };
  const collectAliasesFor = (apiKey) => {
    const names = new Set();
    for (let i = aliasScopes.length - 1; i >= 0; i -= 1) {
      for (const [id, key] of aliasScopes[i]) {
        if (key === apiKey) names.add(id);
      }
    }
    return names;
  };

  const classifyAliasedApi = (expr) => {
    if (!expr) return null;
    if (ts.isParenthesizedExpression(expr)) return classifyAliasedApi(expr.expression);
    if (ts.isIdentifier(expr)) {
      if (expr.text === 'requestIdleCallback' || expr.text === 'cancelIdleCallback' || expr.text === 'ClipboardItem') {
        return expr.text;
      }
      return null;
    }
    if (ts.isPropertyAccessExpression(expr)) {
      const prop = expr.name.text;
      if (
        (prop === 'requestIdleCallback' || prop === 'cancelIdleCallback' || prop === 'ClipboardItem') &&
        isWindowLike(expr.expression)
      ) {
        return prop;
      }
      const owner = isGlobalContainer(expr.expression);
      if (owner === 'Intl' && prop === 'Segmenter') return 'Segmenter';
      if (owner === 'CSS' && prop === 'registerProperty') return 'registerProperty';
      if (isSchedulerExpr(expr.expression) && prop === 'postTask') return 'postTask';
      if (prop === 'devicePixelContentBoxSize') return 'devicePixelContentBoxSize';
    }
    return null;
  };

  const isGuardedApi = (node, baseNames, aliasKey) => {
    const names = new Set(baseNames);
    if (aliasKey) {
      for (const alias of collectAliasesFor(aliasKey)) names.add(alias);
    }
    return isGuardedByFeatureCheck(node, names);
  };

  function visit(node) {
    const opensScope =
      ts.isBlock(node) ||
      ts.isFunctionLike(node) ||
      ts.isForStatement(node) ||
      ts.isForInStatement(node) ||
      ts.isForOfStatement(node) ||
      ts.isCatchClause(node);
    if (opensScope) {
      uspScopes.push(new Set());
      streamScopes.push(new Set());
      aliasScopes.push(new Map());
    }

    // 1. Explicit resource management (`using` / `await using`, Chrome 134+).
    if (ts.isVariableDeclarationList(node)) {
      const isUsing = (node.flags & ts.NodeFlags.Using) !== 0;
      const isAwaitUsing = (node.flags & ts.NodeFlags.AwaitUsing) === ts.NodeFlags.AwaitUsing;
      if (isUsing || isAwaitUsing) {
        push('js-using-declaration', 'Explicit resource management (`using` / `await using`) is Chrome 134+', node);
      }
    }

    // 2. Import / export attributes (`with { type: 'json' }`, Chrome 123+).
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.attributes) {
      push('js-import-attributes', 'Import attributes (`with { ... }`) are Chrome 123+', node);
    }

    // 3. Track `URLSearchParams`, `ReadableStream`, and guarded Web API alias bindings.
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      if (isUrlSearchParamsExpr(node.initializer)) recordUspBinding(node.name.text);
      if (isReadableStreamExpr(node.initializer)) recordStreamBinding(node.name.text);
      const aliased = classifyAliasedApi(node.initializer);
      if (aliased) recordAlias(node.name.text, aliased);
    }
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(node.left)
    ) {
      if (isUrlSearchParamsExpr(node.right)) recordUspBinding(node.left.text);
      if (isReadableStreamExpr(node.right)) recordStreamBinding(node.left.text);
      const aliased = classifyAliasedApi(node.right);
      if (aliased) recordAlias(node.left.text, aliased);
    }

    // 3b. `for await (... of readableStream)` (Safari 16.4 lacks ReadableStream[Symbol.asyncIterator]).
    if (ts.isForOfStatement(node) && node.awaitModifier) {
      const target = node.expression;
      const isStream = isReadableStreamExpr(target) || (ts.isIdentifier(target) && hasStreamBinding(target.text));
      if (isStream && !isGuardedByFeatureCheck(node, new Set(['asyncIterator']))) {
        push(
          'js-readable-stream-async-iter',
          'for-await iteration on ReadableStream is unsupported in Safari 16.4; use getReader()',
          node,
        );
      }
    }

    // 4. RegExp literal checks (`/v`, inline modifiers, duplicate named capture groups).
    if (ts.isRegularExpressionLiteral(node)) {
      const raw = node.text;
      const lastSlash = raw.lastIndexOf('/');
      if (lastSlash > 0) {
        const pattern = raw.slice(1, lastSlash);
        const flags = raw.slice(lastSlash + 1);
        for (const issue of inspectRegexPattern(pattern, flags)) {
          push(issue.rule, issue.message, node);
        }
      }
    }

    // 5. `new RegExp(pattern, flags)` / `RegExp(pattern, flags)` with string literal arguments.
    if (
      (ts.isNewExpression(node) || ts.isCallExpression(node)) &&
      isGlobalContainer(node.expression) === 'RegExp' &&
      node.arguments &&
      node.arguments.length > 0
    ) {
      const patArg = node.arguments[0];
      const flagArg = node.arguments[1];
      const pattern = ts.isStringLiteralLike(patArg) ? patArg.text : '';
      const flags = flagArg && ts.isStringLiteralLike(flagArg) ? flagArg.text : '';
      if (pattern || flags) {
        for (const issue of inspectRegexPattern(pattern, flags)) {
          push(issue.rule, issue.message, node);
        }
      }
    }

    // 6. Global identifiers (`Float16Array`, `ClipboardItem`).
    if (ts.isIdentifier(node)) {
      if (node.text === 'Float16Array' && !isPropertyOrBindingKey(node) && !isFeatureDetectContext(node)) {
        push('js-float16array', 'Float16Array is Chrome 135+', node);
      }
      if (
        node.text === 'ClipboardItem' &&
        !isPropertyOrBindingKey(node) &&
        !isFeatureDetectContext(node) &&
        !isDirectAliasRead(node) &&
        !isGuardedApi(node, ['ClipboardItem'], 'ClipboardItem')
      ) {
        push('js-ff-clipboard-item', 'Unguarded ClipboardItem requires Firefox 127+', node);
      }
    }

    // 7. Property access checks (Chrome 110+ / FF 115 / Safari 16.4 static & property APIs).
    if (ts.isPropertyAccessExpression(node)) {
      const prop = node.name.text;
      const owner = isGlobalContainer(node.expression);

      // Static methods like `Object.groupBy`, `Promise.withResolvers`, `AbortSignal.any`, `URL.parse`, etc.
      if (owner) {
        const key = `${owner}.${prop}`;
        const staticDesc = BANNED_STATIC_METHODS.get(key);
        if (staticDesc && !isFeatureDetectContext(node)) {
          push('js-chrome110-api', `Unguarded ${staticDesc}`, node);
        }
        if ((owner === 'window' || owner === 'globalThis' || owner === 'self') && prop === 'Float16Array') {
          if (!isFeatureDetectContext(node)) {
            push('js-float16array', 'Float16Array is Chrome 135+', node);
          }
        }
        if (owner === 'Intl' && prop === 'Segmenter') {
          if (
            !isFeatureDetectContext(node) &&
            !isDirectAliasRead(node) &&
            !isGuardedApi(node, ['Segmenter'], 'Segmenter')
          ) {
            push('js-ff-intl-segmenter', 'Unguarded Intl.Segmenter requires Firefox 125+', node);
          }
        }
        if (owner === 'CSS' && prop === 'registerProperty') {
          if (
            !isFeatureDetectContext(node) &&
            !isDirectAliasRead(node) &&
            !isGuardedApi(node, ['registerProperty'], 'registerProperty')
          ) {
            push('js-ff-register-property', 'Unguarded CSS.registerProperty requires Firefox 128+', node);
          }
        }
        if ((owner === 'Document' || owner === 'document') && prop === 'parseHTMLUnsafe') {
          if (!isFeatureDetectContext(node) && !isGuardedApi(node, ['parseHTMLUnsafe'])) {
            push(
              'js-compat-html-unsafe',
              'Unguarded Document.parseHTMLUnsafe requires Chrome 124+ / Firefox 123+ / Safari 17.4+',
              node,
            );
          }
        }
        if ((owner === 'window' || owner === 'globalThis' || owner === 'self') && prop === 'ClipboardItem') {
          if (
            !isFeatureDetectContext(node) &&
            !isDirectAliasRead(node) &&
            !isGuardedApi(node, ['ClipboardItem'], 'ClipboardItem')
          ) {
            push('js-ff-clipboard-item', 'Unguarded ClipboardItem requires Firefox 127+', node);
          }
        }
      }

      // `scheduler.yield` (Chrome 129+) and `scheduler.postTask` (FF 142+ / Safari unsupported).
      if (prop === 'yield' && isSchedulerExpr(node.expression) && !isFeatureDetectContext(node)) {
        push('js-chrome110-api', 'Unguarded scheduler.yield (Chrome 129+)', node);
      }
      if (prop === 'postTask' && isSchedulerExpr(node.expression)) {
        if (
          !isFeatureDetectContext(node) &&
          !isDirectAliasRead(node) &&
          !isGuardedApi(node, ['postTask'], 'postTask')
        ) {
          push(
            'js-compat-scheduler-posttask',
            'Unguarded scheduler.postTask requires Firefox 142+ and is unsupported in Safari',
            node,
          );
        }
      }

      // `navigator.clipboard.read` / `navigator.clipboard.write` (FF 127+; `writeText`/`readText` are allowed).
      if ((prop === 'read' || prop === 'write') && isClipboardExpr(node.expression)) {
        if (!isFeatureDetectContext(node) && !isGuardedApi(node, [prop, 'ClipboardItem'])) {
          push('js-ff-clipboard-item', `Unguarded navigator.clipboard.${prop} requires Firefox 127+`, node);
        }
      }

      // `ResizeObserverEntry.devicePixelContentBoxSize` (unsupported in Safari).
      if (prop === 'devicePixelContentBoxSize') {
        if (
          !isFeatureDetectContext(node) &&
          !isDirectAliasRead(node) &&
          !isGuardedApi(node, ['devicePixelContentBoxSize'], 'devicePixelContentBoxSize')
        ) {
          push(
            'js-safari-device-pixel-box',
            'Unguarded ResizeObserverEntry.devicePixelContentBoxSize is unsupported in Safari',
            node,
          );
        }
      }

      // `Element.prototype.setHTMLUnsafe` (Chrome 124+ / FF 123+ / Safari 17.4+).
      if (prop === 'setHTMLUnsafe' && !isFeatureDetectContext(node) && !isGuardedApi(node, ['setHTMLUnsafe'])) {
        push(
          'js-compat-html-unsafe',
          'Unguarded Element.setHTMLUnsafe requires Chrome 124+ / Firefox 123+ / Safari 17.4+',
          node,
        );
      }

      // `URLSearchParams.prototype.size` (Chrome 113+ / Safari 17+). Unlike method feature-checks (`if (el.showPopover)`),
      // reading `params.size` in a condition (`if (params.size)` / `params.size ? ... : ...`) is real usage.
      if (prop === 'size') {
        const target = node.expression;
        if (isUrlSearchParamsExpr(target) || (ts.isIdentifier(target) && hasUspBinding(target.text))) {
          if (!ts.isTypeOfExpression(node.parent)) {
            push(
              'js-urlsearchparams-size',
              'Unguarded URLSearchParams.prototype.size (Chrome 113+ / Safari 17+)',
              node,
            );
          }
        }
      }

      // Banned prototype methods (`.toSorted`, `.toReversed`, `.toSpliced`, `.isWellFormed`, `.toWellFormed`, `.showPopover`, etc.).
      const protoDesc = BANNED_PROTOTYPE_METHODS.get(prop);
      if (protoDesc && !isFeatureDetectContext(node)) {
        push('js-chrome110-api', `Unguarded ${protoDesc}`, node);
      }
    }

    // 8. Call-expression checks (ES2025 Set, Response.bytes, FF 115 / Safari 16.4 guarded Web APIs, toBlob WebP).
    if (ts.isCallExpression(node)) {
      const callee = node.expression;

      // Bare global or aliased calls: `requestIdleCallback(...)`, `cancelIdleCallback(...)`, `alias(...)`.
      if (ts.isIdentifier(callee)) {
        const name = callee.text;
        const apiKey = name === 'requestIdleCallback' || name === 'cancelIdleCallback' ? name : getAliasApi(name);
        if (apiKey === 'requestIdleCallback') {
          if (!node.questionDotToken && !isGuardedApi(node, ['requestIdleCallback'], 'requestIdleCallback')) {
            push('js-safari-idle-callback', 'Unguarded requestIdleCallback is unsupported in Safari', node);
          }
        } else if (apiKey === 'cancelIdleCallback') {
          const guarded =
            Boolean(node.questionDotToken) ||
            isGuardedApi(node, ['cancelIdleCallback', 'requestIdleCallback'], 'cancelIdleCallback') ||
            (isInsideConditionalBranch(node) && scopeHasFeatureCheckFor(node, 'requestIdleCallback'));
          if (!guarded) {
            push('js-safari-idle-callback', 'Unguarded cancelIdleCallback is unsupported in Safari', node);
          }
        } else if (
          apiKey === 'registerProperty' &&
          !node.questionDotToken &&
          !isGuardedApi(node, ['registerProperty'], 'registerProperty')
        ) {
          push('js-ff-register-property', 'Unguarded CSS.registerProperty requires Firefox 128+', node);
        } else if (apiKey === 'postTask' && !node.questionDotToken && !isGuardedApi(node, ['postTask'], 'postTask')) {
          push(
            'js-compat-scheduler-posttask',
            'Unguarded scheduler.postTask requires Firefox 142+ and is unsupported in Safari',
            node,
          );
        }
      }

      // Aliased `.call(...)` / `.apply(...)` invocations (e.g., `ric.call(window, cb)`).
      if (
        ts.isPropertyAccessExpression(callee) &&
        (callee.name.text === 'call' || callee.name.text === 'apply') &&
        ts.isIdentifier(callee.expression)
      ) {
        const aliasApi = getAliasApi(callee.expression.text);
        if (aliasApi === 'requestIdleCallback') {
          if (!isGuardedApi(node, ['requestIdleCallback'], 'requestIdleCallback')) {
            push('js-safari-idle-callback', 'Unguarded requestIdleCallback is unsupported in Safari', node);
          }
        } else if (aliasApi === 'cancelIdleCallback') {
          const guarded =
            isGuardedApi(node, ['cancelIdleCallback', 'requestIdleCallback'], 'cancelIdleCallback') ||
            (isInsideConditionalBranch(node) && scopeHasFeatureCheckFor(node, 'requestIdleCallback'));
          if (!guarded) {
            push('js-safari-idle-callback', 'Unguarded cancelIdleCallback is unsupported in Safari', node);
          }
        }
      }

      if (ts.isPropertyAccessExpression(callee)) {
        const prop = callee.name.text;
        const argCount = node.arguments.length;

        // `window.requestIdleCallback(...)` / `window.cancelIdleCallback(...)` (Safari unsupported).
        if (prop === 'requestIdleCallback') {
          if (!node.questionDotToken && !isGuardedApi(node, ['requestIdleCallback'], 'requestIdleCallback')) {
            push('js-safari-idle-callback', 'Unguarded requestIdleCallback is unsupported in Safari', node);
          }
        }
        if (prop === 'cancelIdleCallback') {
          const guarded =
            Boolean(node.questionDotToken) ||
            isGuardedApi(node, ['cancelIdleCallback', 'requestIdleCallback'], 'cancelIdleCallback') ||
            (isInsideConditionalBranch(node) && scopeHasFeatureCheckFor(node, 'requestIdleCallback'));
          if (!guarded) {
            push('js-safari-idle-callback', 'Unguarded cancelIdleCallback is unsupported in Safari', node);
          }
        }

        // `Element.prototype.checkVisibility(...)` (Safari 17.4+).
        if (prop === 'checkVisibility') {
          if (!node.questionDotToken && !isGuardedApi(node, ['checkVisibility'])) {
            push('js-safari-check-visibility', 'Unguarded Element.checkVisibility requires Safari 17.4+', node);
          }
        }

        // `HTMLVideoElement.prototype.requestVideoFrameCallback(...)` (Firefox 132+).
        if (prop === 'requestVideoFrameCallback') {
          if (!node.questionDotToken && !isGuardedApi(node, ['requestVideoFrameCallback'])) {
            push('js-ff-video-frame-callback', 'Unguarded requestVideoFrameCallback requires Firefox 132+', node);
          }
        }
        if (prop === 'cancelVideoFrameCallback') {
          const guarded =
            Boolean(node.questionDotToken) ||
            isGuardedApi(node, ['cancelVideoFrameCallback', 'requestVideoFrameCallback']) ||
            (isInsideConditionalBranch(node) && scopeHasFeatureCheckFor(node, 'requestVideoFrameCallback'));
          if (!guarded) {
            push('js-ff-video-frame-callback', 'Unguarded cancelVideoFrameCallback requires Firefox 132+', node);
          }
        }

        // `Element.prototype.scrollIntoViewIfNeeded(...)` (unsupported in Firefox).
        if (prop === 'scrollIntoViewIfNeeded') {
          if (!node.questionDotToken && !isGuardedApi(node, ['scrollIntoViewIfNeeded'])) {
            push(
              'js-ff-scroll-into-view-if-needed',
              'Unguarded Element.scrollIntoViewIfNeeded is unsupported in Firefox',
              node,
            );
          }
        }

        // `canvas.toBlob(cb, 'image/webp', ...)` without verifying `blob.type === 'image/webp'` (Safari encodes PNG).
        if (prop === 'toBlob' && argCount >= 2) {
          const mimeArg = node.arguments[1];
          if (ts.isStringLiteralLike(mimeArg) && mimeArg.text.toLowerCase() === 'image/webp') {
            const checkScope = findEnclosingWebpCheckScope(node);
            if (!hasWebpMimeVerification(checkScope)) {
              push(
                'js-canvas-toblob-webp',
                'canvas.toBlob(..., "image/webp") falls back to image/png on Safari; verify blob.type === "image/webp"',
                node,
              );
            }
          }
        }

        // `Response.prototype.bytes()` / `Blob.prototype.bytes()` take 0 arguments; custom ZIP writer `.bytes(buf)` takes 1.
        if (prop === 'bytes' && argCount === 0) {
          push('js-chrome110-api', 'Unguarded Response/Blob.prototype.bytes() (Chrome 132+)', node);
        }

        // ES2025 Set methods (Chrome 122+). Slate's `Range.intersection(a, b)` takes 2 arguments, while
        // `Set.prototype.{union,intersection,difference}(other)` always takes 1 argument.
        if (SET_METHODS_UNCONDITIONAL.has(prop)) {
          push('js-set-es2025', `Unguarded Set.prototype.${prop}() (Chrome 122+)`, node);
        } else if (SET_METHODS_SINGLE_ARG.has(prop) && argCount === 1) {
          const calleeObj = callee.expression;
          const isSlateRange = ts.isIdentifier(calleeObj) && calleeObj.text === 'Range';
          if (!isSlateRange) {
            push('js-set-es2025', `Unguarded Set.prototype.${prop}() (Chrome 122+)`, node);
          }
        }
      }
    }

    // 8b. `new Alias(...)` when `Alias` was bound to `Intl.Segmenter` or `ClipboardItem`.
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression)) {
      const aliasApi = getAliasApi(node.expression.text);
      if (aliasApi === 'Segmenter' && !isGuardedApi(node, ['Segmenter'], 'Segmenter')) {
        push('js-ff-intl-segmenter', 'Unguarded Intl.Segmenter requires Firefox 125+', node);
      } else if (aliasApi === 'ClipboardItem' && !isGuardedApi(node, ['ClipboardItem'], 'ClipboardItem')) {
        push('js-ff-clipboard-item', 'Unguarded ClipboardItem requires Firefox 127+', node);
      }
    }

    ts.forEachChild(node, visit);

    if (opensScope) {
      uspScopes.pop();
      streamScopes.pop();
      aliasScopes.pop();
    }
  }

  visit(sourceFile);

  return { violations };
}

/* -------------------------------------------------------------------------- */
/*  Inline boot script extraction                                             */
/* -------------------------------------------------------------------------- */

function renderTemplateExpression(tpl, resolveExpr) {
  if (ts.isNoSubstitutionTemplateLiteral(tpl)) return tpl.text;
  if (!ts.isTemplateExpression(tpl)) return null;
  let out = tpl.head.text;
  for (const span of tpl.templateSpans) {
    out += resolveExpr(span.expression);
    out += span.literal.text;
  }
  return out;
}

/**
 * Extracts the runtime inline `<script>` boot payloads from `app/layout.tsx`,
 * `lib/motionPreferences.ts`, and `lib/route.server.ts`, plus verifies whether
 * `app/layout.tsx`'s `<noscript>` block mirrors `.page-chrome[data-page-held]`.
 */
export async function extractInlineBootScripts(rootDir = REPO_ROOT) {
  const motionPrefsPath = path.join(rootDir, 'lib/motionPreferences.ts');
  const layoutPath = path.join(rootDir, 'app/layout.tsx');
  const routeServerPath = path.join(rootDir, 'lib/route.server.ts');

  const motionSrc = readFileSync(motionPrefsPath, 'utf8');
  const motionCjs = ts.transpileModule(motionSrc, {
    fileName: 'motionPreferences.ts',
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const motionExports = {};
  vm.runInNewContext(motionCjs, { exports: motionExports, module: { exports: motionExports } });
  const motionBoot = String(motionExports.motionCustomBootScript);

  // 1. Extract `prePaint` template literal from `app/layout.tsx` and check `<noscript>` fallback.
  const layoutSrc = readFileSync(layoutPath, 'utf8');
  const layoutSf = ts.createSourceFile(layoutPath, layoutSrc, ts.ScriptTarget.ESNext, true, ts.ScriptKind.TSX);
  let prePaintScript = null;
  const findPrePaint = (node) => {
    if (prePaintScript !== null) return;
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === 'prePaint') {
      const init = node.initializer;
      if (init && ts.isArrowFunction(init)) {
        const body = ts.isParenthesizedExpression(init.body) ? init.body.expression : init.body;
        prePaintScript = renderTemplateExpression(body, (expr) => {
          const text = expr.getText(layoutSf);
          if (text.includes('barColors')) return JSON.stringify({ default: ['#000000', '#ffffff'] });
          if (text.includes('seasonalState') || text.includes('seasonalPrePaintState')) return '[]';
          if (text.includes('skyPrePaintSchedule')) return JSON.stringify([[0, 'night', true, '#000000']]);
          if (text.includes('SKY_PALETTE')) return 'sky';
          if (text.includes('motionCustomBootScript')) return motionBoot;
          return '""';
        });
      }
    }
    ts.forEachChild(node, findPrePaint);
  };
  findPrePaint(layoutSf);
  if (prePaintScript === null) {
    throw new Error('Could not extract prePaint template from app/layout.tsx');
  }

  const noscriptMatch = layoutSrc.match(/<noscript>[\s\S]*?<\/noscript>/i);
  const hasNoscriptPageHeld = Boolean(noscriptMatch && /\.page-chrome\[data-page-held\]/.test(noscriptMatch[0]));

  // 2. Extract and run `inlineRoutePolicyScript` from `lib/route.server.ts` in an isolated VM.
  const routeServerSrc = readFileSync(routeServerPath, 'utf8');
  const routeSf = ts.createSourceFile(routeServerPath, routeServerSrc, ts.ScriptTarget.ESNext, true, ts.ScriptKind.TS);
  let routeFnSource = null;
  const findRouteFn = (node) => {
    if (routeFnSource !== null) return;
    if (ts.isFunctionDeclaration(node) && node.name?.text === 'inlineRoutePolicyScript') {
      routeFnSource = node.getText(routeSf).replace(/^export\s+/, '');
    }
    ts.forEachChild(node, findRouteFn);
  };
  findRouteFn(routeSf);
  if (routeFnSource === null) {
    throw new Error('Could not extract inlineRoutePolicyScript from lib/route.server.ts');
  }
  const transpiledRouteFn = ts.transpileModule(routeFnSource, {
    fileName: 'inlineRoutePolicyScript.ts',
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
  }).outputText;
  const routePolicyScript = vm.runInNewContext(`${transpiledRouteFn}\ninlineRoutePolicyScript(sample);`, {
    sample: {
      api: 'auto',
      thirdPartyUrl: 'https://example.test/</script>',
      thirdPartyPassApiKey: false,
      blockFilters: { versions: [] },
      blacklist: [1],
    },
  });

  return {
    hasNoscriptPageHeld,
    scripts: [
      { file: 'app/layout.tsx#prePaint', code: prePaintScript },
      { file: 'lib/motionPreferences.ts#motionCustomBootScript', code: motionBoot },
      { file: 'lib/route.server.ts#inlineRoutePolicyScript', code: String(routePolicyScript) },
    ],
  };
}

/* -------------------------------------------------------------------------- */
/*  Post-build audit runner                                                   */
/* -------------------------------------------------------------------------- */

function readPolyfillChunkNames(nextDir) {
  const manifestPath = path.join(nextDir, 'build-manifest.json');
  if (!existsSync(manifestPath)) return new Set();
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  return new Set((manifest.polyfillFiles ?? []).map((entry) => path.basename(entry)));
}

export async function runCompatAudit(options = {}) {
  const rootDir = options.rootDir ?? REPO_ROOT;
  const nextDir = path.join(rootDir, '.next');
  const chunksDir = path.join(nextDir, 'static', 'chunks');

  if (!existsSync(chunksDir)) {
    throw new Error(`Missing ${path.relative(rootDir, chunksDir)}; run "bun run build" before "bun run compat:audit".`);
  }

  const chunkEntries = readdirSync(chunksDir).sort();
  const cssFiles = chunkEntries.filter((name) => name.endsWith('.css')).map((name) => path.join(chunksDir, name));
  const polyfills = readPolyfillChunkNames(nextDir);
  const jsFiles = chunkEntries
    .filter((name) => name.endsWith('.js') && !polyfills.has(name))
    .map((name) => path.join(chunksDir, name));

  if (cssFiles.length === 0 || jsFiles.length === 0) {
    throw new Error(
      `Incomplete .next/static/chunks (${cssFiles.length} CSS, ${jsFiles.length} JS); run "bun run build" first.`,
    );
  }

  const staticJsFiles = ['public/sw.js', 'public/companions/ponies-frame.js'].map((rel) => path.join(rootDir, rel));
  for (const staticFile of staticJsFiles) {
    if (!existsSync(staticFile)) {
      throw new Error(`Expected static browser script missing: ${path.relative(rootDir, staticFile)}`);
    }
  }

  const { hasNoscriptPageHeld, scripts: inlineScripts } = await extractInlineBootScripts(rootDir);

  // Merge container declarations across all emitted CSS chunks so container-gated subgrid checks stay accurate
  // even if Next ever splits globals and component CSS across chunks.
  const cssContents = cssFiles.map((filePath) => ({
    filePath,
    rel: path.relative(rootDir, filePath).replace(/\\/g, '/'),
    css: readFileSync(filePath, 'utf8'),
  }));
  const mergedContainers = new Map();
  for (const entry of cssContents) {
    for (const [name, info] of collectContainerDeclarations(entry.css)) {
      const current = mergedContainers.get(name) ?? { total: 0, guarded: 0 };
      current.total += info.total;
      current.guarded += info.guarded;
      mergedContainers.set(name, current);
    }
  }

  const violations = [];
  const allowlisted = [];

  for (const entry of cssContents) {
    const result = auditCssText(entry.css, {
      file: entry.rel,
      hasNoscriptPageHeld,
      containerDeclarations: mergedContainers,
    });
    violations.push(...result.violations);
    allowlisted.push(...result.allowlisted);
  }

  for (const filePath of [...jsFiles, ...staticJsFiles]) {
    const rel = path.relative(rootDir, filePath).replace(/\\/g, '/');
    const result = auditJsText(readFileSync(filePath, 'utf8'), { file: rel });
    violations.push(...result.violations);
  }

  for (const script of inlineScripts) {
    const result = auditJsText(script.code, { file: script.file });
    violations.push(...result.violations);
  }

  return {
    counts: {
      cssChunks: cssFiles.length,
      jsChunks: jsFiles.length,
      excludedPolyfills: polyfills.size,
      staticScripts: staticJsFiles.length,
      inlineScripts: inlineScripts.length,
    },
    violations,
    allowlisted,
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  try {
    const report = await runCompatAudit({ rootDir: resolveRepoPath() });
    const { cssChunks, jsChunks, excludedPolyfills, staticScripts, inlineScripts } = report.counts;
    const summary = `${cssChunks} CSS chunks, ${jsChunks} JS chunks (${excludedPolyfills} nomodule polyfill excluded), ${staticScripts} static scripts, ${inlineScripts} inline boot scripts`;

    if (report.allowlisted.length > 0) {
      console.log(`compat:audit: ${report.allowlisted.length} allowlisted runtime-guarded CSS rule(s):`);
      for (const item of report.allowlisted) {
        console.log(`  - [${item.rule}] ${item.file}: ${item.detail}`);
      }
    }

    if (report.violations.length > 0) {
      console.error(`compat:audit: FAILED with ${report.violations.length} compatibility violation(s) (${summary}):`);
      for (const v of report.violations) {
        console.error(`  - [${v.rule}] ${v.file}: ${v.message}`);
        if (v.snippet) console.error(`      ${v.snippet}`);
      }
      process.exit(1);
    }

    console.log(`compat:audit: PASS (${summary})`);
  } catch (error) {
    console.error(`compat:audit: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
