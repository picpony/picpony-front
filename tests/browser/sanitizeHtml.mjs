/**
 * Browser DOM regression checks for both Node (`lib/sanitizeHtml.ts`) and browser
 * (`lib/sanitizeHtml.browser.ts`) announcement HTML sanitizers (no Next build or live API).
 */
import '../../scripts/lib/tsResolve.mjs';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { REPO_ROOT, requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
import { HTML_ARTICLE, HTML_ATTACKS } from '../helpers/securityFixtures.mjs';
import { runPythonJson } from './lib/harness.mjs';

requireTypeStripping('test:sanitize');

const { sanitizeHtml } = await import('@/lib/sanitizeHtml.ts');

const inputs = [...HTML_ATTACKS, HTML_ARTICLE];
const outputs = inputs.map((input) => ({ input, html: sanitizeHtml(input) }));
const browserSanitizerCode = ts.transpileModule(
  readFileSync(path.join(REPO_ROOT, 'lib/sanitizeHtml.browser.ts'), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
).outputText;

const { data } = await runPythonJson(path.join(import.meta.dirname, 'sanitizeHtml.py'), {
  outputs,
  inputs,
  article: HTML_ARTICLE,
  browserSanitizerCode,
});

console.log(
  `Browser HTML sanitization passed: ${data.cases} Node outputs and ${data.browserCases} browser outputs verified.`,
);
