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
    // Client-side Chrome 109 / Edge 109 API and syntax guardrail.
    // Excludes server-only modules (`*.server.*`) and API route handlers (`app/api/**`), which run on Node >= 22.18.
    files: ['app/**/*.{ts,tsx,js,jsx}', 'components/**/*.{ts,tsx,js,jsx}', 'lib/**/*.{ts,tsx,js,jsx}'],
    ignores: ['**/*.server.{ts,tsx,js,jsx}', 'app/api/**'],
    rules: {
      'no-restricted-properties': [
        'error',
        { property: 'toSorted', message: 'Array.prototype.toSorted requires Chrome 110+; copy and sort instead.' },
        {
          property: 'toReversed',
          message: 'Array.prototype.toReversed requires Chrome 110+; copy and reverse instead.',
        },
        { property: 'toSpliced', message: 'Array.prototype.toSpliced requires Chrome 110+; copy and splice instead.' },
        { property: 'isWellFormed', message: 'String.prototype.isWellFormed requires Chrome 111+.' },
        { property: 'toWellFormed', message: 'String.prototype.toWellFormed requires Chrome 111+.' },
        { object: 'Object', property: 'groupBy', message: 'Object.groupBy requires Chrome 117+.' },
        { object: 'Map', property: 'groupBy', message: 'Map.groupBy requires Chrome 117+.' },
        { object: 'Promise', property: 'withResolvers', message: 'Promise.withResolvers requires Chrome 119+.' },
        { object: 'Promise', property: 'try', message: 'Promise.try requires Chrome 128+.' },
        {
          object: 'AbortSignal',
          property: 'any',
          message: 'AbortSignal.any requires Chrome 116+; compose listeners manually or use deadlineSignal.',
        },
        { object: 'URL', property: 'parse', message: 'URL.parse requires Chrome 126+; use try/catch with new URL().' },
        { object: 'Array', property: 'fromAsync', message: 'Array.fromAsync requires Chrome 121+.' },
        { object: 'Iterator', property: 'from', message: 'Iterator.from requires Chrome 122+.' },
        { object: 'Error', property: 'isError', message: 'Error.isError requires Chrome 134+.' },
        { object: 'Uint8Array', property: 'fromBase64', message: 'Uint8Array.fromBase64 requires Chrome 140+.' },
        { object: 'Uint8Array', property: 'fromHex', message: 'Uint8Array.fromHex requires Chrome 140+.' },
        { object: 'scheduler', property: 'yield', message: 'scheduler.yield requires Chrome 129+.' },
        { property: 'showPopover', message: 'Popover API (showPopover) requires Chrome 114+.' },
        { property: 'hidePopover', message: 'Popover API (hidePopover) requires Chrome 114+.' },
        { property: 'togglePopover', message: 'Popover API (togglePopover) requires Chrome 114+.' },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: 'Literal[regex.flags=/v/]',
          message: 'RegExp /v flag requires Chrome 112+; use /u instead.',
        },
        {
          selector: 'NewExpression[callee.name="RegExp"] > Literal.arguments:nth-child(2)[value=/v/]',
          message: 'RegExp /v flag requires Chrome 112+; use /u instead.',
        },
        {
          selector: 'Identifier[name="Float16Array"]',
          message: 'Float16Array requires Chrome 135+.',
        },
        {
          selector:
            'MemberExpression[property.name="size"][object.type="MemberExpression"][object.property.name="searchParams"]',
          message: 'URLSearchParams.prototype.size requires Chrome 113+; use toString() instead.',
        },
        {
          selector:
            'MemberExpression[property.name="size"][object.type="NewExpression"][object.callee.name="URLSearchParams"]',
          message: 'URLSearchParams.prototype.size requires Chrome 113+; use toString() instead.',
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
  ]),
]);

export default eslintConfig;
