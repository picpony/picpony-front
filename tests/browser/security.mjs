/**
 * Browser regression checks for BBCode rendering safety and editor roundtrips.
 * Parses every attack and sample fixture in a real Chromium/Edge DOM and roundtrips
 * toolbar constructs through the installed editor engine (no Next build or live API).
 */
import '../../scripts/lib/tsResolve.mjs';
import assert from 'node:assert/strict';
import path from 'node:path';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
import {
  BBCODE_ATTACKS,
  BBCODE_EDITOR_SOURCES,
  BBCODE_HTML_CONVERSIONS,
  BBCODE_SAMPLES,
} from '../helpers/securityFixtures.mjs';
import { bundleComponentEntry, runPythonJson } from './lib/harness.mjs';
import { EDITOR_PACKAGES } from './lib/editorPackages.mjs';

requireTypeStripping('test:security');

const { bbcodeToHtml, bbcodeToSafeHtml, htmlToBBCode } = await import('@/lib/bbcode.ts');

const outputs = [...BBCODE_ATTACKS, ...BBCODE_SAMPLES].map((input) => ({
  input,
  html: bbcodeToSafeHtml(input),
  editorHtml: bbcodeToHtml(input),
}));

const { data: browser } = await runPythonJson(path.join(import.meta.dirname, 'security.py'), {
  outputs,
  conversions: BBCODE_HTML_CONVERSIONS,
  samples: outputs.slice(BBCODE_ATTACKS.length),
  editorSources: BBCODE_EDITOR_SOURCES.map((input) => ({ input, html: bbcodeToHtml(input) })),
  converter: htmlToBBCode.toString(),
  editorBundle: bundleComponentEntry({
    entry: `
      import { Editor } from '@tiptap/core';
      import { richTextExtensions } from '@/components/richTextExtensions';
      window.createRichEditor = (html) =>
        new Editor({ extensions: richTextExtensions(() => ''), content: html, editable: true });
    `,
    packages: EDITOR_PACKAGES,
    filename: 'editor-engine-bundle',
  }),
});

for (const item of browser.editor.slice(0, -1)) {
  assert.equal(
    bbcodeToSafeHtml(item.bbcode),
    bbcodeToSafeHtml(item.input),
    `Published content survives an editor round trip: ${item.input}`,
  );
  assert.equal(
    bbcodeToHtml(item.bbcode),
    bbcodeToHtml(item.input),
    `Editor paragraph boundaries survive serialization: ${item.input}`,
  );
}
// Citation metadata is outside the editor schema. Do not turn that existing
// limitation into the author's name being inserted into quoted text.
assert.equal(browser.editor.at(-1).bbcode, '[quote]body[/quote]');
assert.match(bbcodeToSafeHtml(BBCODE_EDITOR_SOURCES.at(-1)), /<cite>Alice<\/cite><p>body<\/p>/);
for (const { html, expected, actual } of browser.conversions) {
  assert.equal(actual, expected, `The editor's HTML serialises as written: ${html}`);
}
assert.match(browser.roundtrips[5].roundtrip, /\[quote="Alice"\]/);
assert.match(browser.roundtrips[5].roundtrip, /\[code\]\[b\]literal\[\/b\]\n\n<script>x<\/script>\[\/code\]/);
/* A row ends its line, as the original front end writes it; the renderer reads both. */
assert.match(
  browser.roundtrips[8].roundtrip,
  /\[table\]\[tr\]\[th\]heading\[\/th\]\[td\]\[b\]cell\[\/b\]\[\/td\]\[\/tr\]\n?\[\/table\]/,
);
console.log(
  `Browser parsed both presentations of ${outputs.length} BBCode cases safely; ${browser.editor.length} complete editor roundtrips passed.`,
);
