import { defineConfig, globalIgnores } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTs from 'eslint-config-next/typescript';

const disabledAppRules = Object.fromEntries(
  [...nextVitals, ...nextTs]
    .flatMap((config) => Object.keys(config.rules ?? {}))
    .filter((rule) => /^(?:@next\/next|react|react-hooks|jsx-a11y)\//.test(rule))
    .map((rule) => [rule, 'off']),
);

const nodeScriptGlobals = {
  ...(nextVitals[0]?.languageOptions?.globals ?? {}),
  globalThis: 'readonly',
  AbortController: 'readonly',
  AbortSignal: 'readonly',
  Blob: 'readonly',
  Buffer: 'readonly',
  CustomEvent: 'readonly',
  Event: 'readonly',
  EventTarget: 'readonly',
  FormData: 'readonly',
  Headers: 'readonly',
  Request: 'readonly',
  Response: 'readonly',
  TextDecoder: 'readonly',
  TextEncoder: 'readonly',
  URL: 'readonly',
  URLSearchParams: 'readonly',
  WebSocket: 'readonly',
  atob: 'readonly',
  btoa: 'readonly',
  clearImmediate: 'readonly',
  clearInterval: 'readonly',
  clearTimeout: 'readonly',
  console: 'readonly',
  crypto: 'readonly',
  fetch: 'readonly',
  performance: 'readonly',
  process: 'readonly',
  queueMicrotask: 'readonly',
  setImmediate: 'readonly',
  setInterval: 'readonly',
  setTimeout: 'readonly',
  structuredClone: 'readonly',
};

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    files: ['**/*.ts', '**/*.tsx'],
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    rules: {
      '@typescript-eslint/consistent-type-imports': [
        'error',
        {
          prefer: 'type-imports',
          fixStyle: 'inline-type-imports',
          // Lazy facades use typeof import() to describe modules without loading them.
          disallowTypeAnnotations: false,
        },
      ],
      'no-duplicate-imports': ['error', { allowSeparateTypeImports: true }],
    },
  },
  {
    // Client-side browser compatibility guardrail (Chrome 109 / Edge 109 ∩ Firefox 115 ESR ∩ Safari 16.4).
    // Excludes server-only modules (`*.server.*`) and API route handlers (`app/api/**`), which run on Node >= 22.18.
    files: ['app/**/*.{ts,tsx,js,jsx}', 'components/**/*.{ts,tsx,js,jsx}', 'lib/**/*.{ts,tsx,js,jsx}'],
    ignores: ['**/*.server.{ts,tsx,js,jsx}', 'app/api/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'next/form',
              message:
                'next/form relies on URLSearchParams.prototype.size (Chrome 113+ / Safari 17+); use a plain <form> or router navigation.',
            },
            {
              name: 'gsap/SplitText',
              message: 'gsap/SplitText relies on Intl.Segmenter (Firefox 125+); do not import it into client bundles.',
            },
          ],
        },
      ],
      'no-restricted-properties': [
        'error',
        { property: 'toSorted', message: 'Array.prototype.toSorted requires Chrome 110+; copy and sort instead.' },
        {
          property: 'toReversed',
          message: 'Array.prototype.toReversed requires Chrome 110+; copy and reverse instead.',
        },
        { property: 'toSpliced', message: 'Array.prototype.toSpliced requires Chrome 110+; copy and splice instead.' },
        { property: 'isWellFormed', message: 'String.prototype.isWellFormed requires Chrome 111+ / Firefox 119+.' },
        { property: 'toWellFormed', message: 'String.prototype.toWellFormed requires Chrome 111+ / Firefox 119+.' },
        {
          object: 'Object',
          property: 'groupBy',
          message: 'Object.groupBy requires Chrome 117+ / Firefox 119+ / Safari 17.4+.',
        },
        {
          object: 'Map',
          property: 'groupBy',
          message: 'Map.groupBy requires Chrome 117+ / Firefox 119+ / Safari 17.4+.',
        },
        {
          object: 'Promise',
          property: 'withResolvers',
          message: 'Promise.withResolvers requires Chrome 119+ / Firefox 121+ / Safari 17.4+.',
        },
        {
          object: 'Promise',
          property: 'try',
          message: 'Promise.try requires Chrome 128+ / Firefox 134+ / Safari 18.2+.',
        },
        {
          object: 'AbortSignal',
          property: 'any',
          message:
            'AbortSignal.any requires Chrome 116+ / Firefox 124+ / Safari 17.4+; compose listeners manually or use deadlineSignal.',
        },
        {
          object: 'URL',
          property: 'parse',
          message: 'URL.parse requires Chrome 126+ / Firefox 126+ / Safari 18+; use try/catch with new URL().',
        },
        { object: 'Array', property: 'fromAsync', message: 'Array.fromAsync requires Chrome 121+.' },
        {
          object: 'Iterator',
          property: 'from',
          message: 'Iterator.from requires Chrome 122+ / Firefox 131+ / Safari 18.4+.',
        },
        { object: 'Error', property: 'isError', message: 'Error.isError requires Chrome 134+.' },
        { object: 'Uint8Array', property: 'fromBase64', message: 'Uint8Array.fromBase64 requires Chrome 140+.' },
        { object: 'Uint8Array', property: 'fromHex', message: 'Uint8Array.fromHex requires Chrome 140+.' },
        { object: 'Intl', property: 'Segmenter', message: 'Intl.Segmenter requires Firefox 125+.' },
        { object: 'CSS', property: 'registerProperty', message: 'CSS.registerProperty requires Firefox 128+.' },
        {
          object: 'scheduler',
          property: 'yield',
          message: 'scheduler.yield requires Chrome 129+ and is unsupported in Safari.',
        },
        {
          object: 'scheduler',
          property: 'postTask',
          message: 'scheduler.postTask requires Firefox 142+ and is unsupported in Safari.',
        },
        {
          object: 'Document',
          property: 'parseHTMLUnsafe',
          message: 'Document.parseHTMLUnsafe requires Chrome 124+ / Firefox 123+ / Safari 17.4+.',
        },
        {
          property: 'setHTMLUnsafe',
          message: 'Element.prototype.setHTMLUnsafe requires Chrome 124+ / Firefox 123+ / Safari 17.4+.',
        },
        {
          property: 'scrollIntoViewIfNeeded',
          message: 'Element.prototype.scrollIntoViewIfNeeded is unsupported in Firefox; use scrollIntoView().',
        },
        {
          property: 'devicePixelContentBoxSize',
          message: 'ResizeObserverEntry.devicePixelContentBoxSize is unsupported in Safari.',
        },
        {
          property: 'showPopover',
          message: 'Popover API (showPopover) requires Chrome 114+ / Firefox 125+ / Safari 17+.',
        },
        {
          property: 'hidePopover',
          message: 'Popover API (hidePopover) requires Chrome 114+ / Firefox 125+ / Safari 17+.',
        },
        {
          property: 'togglePopover',
          message: 'Popover API (togglePopover) requires Chrome 114+ / Firefox 125+ / Safari 17+.',
        },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: 'Literal[regex.flags=/v/]',
          message: 'RegExp /v flag requires Chrome 112+ / Firefox 116+ / Safari 17+; use /u instead.',
        },
        {
          selector: 'NewExpression[callee.name="RegExp"] > Literal.arguments:nth-child(2)[value=/v/]',
          message: 'RegExp /v flag requires Chrome 112+ / Firefox 116+ / Safari 17+; use /u instead.',
        },
        {
          selector: 'Identifier[name="Float16Array"]',
          message: 'Float16Array requires Chrome 135+ / Firefox 129+ / Safari 18.2+.',
        },
        {
          selector: 'Identifier[name="ClipboardItem"]',
          message: 'ClipboardItem requires Firefox 127+; use navigator.clipboard.writeText() with fallback.',
        },
        {
          selector:
            'MemberExpression[object.type="MemberExpression"][object.property.name="clipboard"][property.name=/^(?:read|write)$/]',
          message: 'navigator.clipboard.read/write require Firefox 127+; use writeText() with fallback.',
        },
        {
          selector:
            'ForOfStatement[await=true][right.type="MemberExpression"][right.property.name=/^(?:body|readable)$/]',
          message: 'ReadableStream async iteration (for await) is unsupported in Safari 16.4; use getReader().',
        },
        {
          selector: 'ForOfStatement[await=true][right.type="NewExpression"][right.callee.name="ReadableStream"]',
          message: 'ReadableStream async iteration (for await) is unsupported in Safari 16.4; use getReader().',
        },
        {
          selector:
            'MemberExpression[property.name="size"][object.type="MemberExpression"][object.property.name="searchParams"]',
          message: 'URLSearchParams.prototype.size requires Chrome 113+ / Safari 17+; use toString() instead.',
        },
        {
          selector:
            'MemberExpression[property.name="size"][object.type="NewExpression"][object.callee.name="URLSearchParams"]',
          message: 'URLSearchParams.prototype.size requires Chrome 113+ / Safari 17+; use toString() instead.',
        },
      ],
    },
  },
  {
    files: ['scripts/**/*.{mjs,cjs}', 'tests/**/*.{mjs,cjs}'],
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    languageOptions: {
      globals: nodeScriptGlobals,
    },
    rules: {
      ...disabledAppRules,
      'no-undef': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
        },
      ],
    },
  },
  {
    files: ['scripts/**/*.cjs', 'tests/**/*.cjs'],
    languageOptions: {
      sourceType: 'commonjs',
    },
    rules: {
      '@typescript-eslint/no-require-imports': 'off',
    },
  },
  globalIgnores([
    '.next/**',
    'out/**',
    'build/**',
    // `bun run package:standalone` stages the standalone build here; its chunks and bundled
    // `browserponies.js` are build output, not source.
    'dist/**',
    'next-env.d.ts',
    // Git-ignored screenshots, measurement harnesses and generated browser bundles.
    '.workbuddy/**',
    '.claude/**',
    '.agents/worktrees/**',
  ]),
]);

export default eslintConfig;
