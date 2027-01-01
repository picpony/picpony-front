/** Check the HTML produced by the Markdown announcement renderer in a real browser DOM. */
import path from 'node:path';
import { renderAnnouncement } from '../helpers/renderAnnouncement.mjs';
import { ANNOUNCEMENT_ATTACKS, ANNOUNCEMENT_MARKDOWN } from '../helpers/securityFixtures.mjs';
import { runPythonJson } from './lib/harness.mjs';

const { data } = await runPythonJson(path.join(import.meta.dirname, 'sanitizeHtml.py'), {
  outputs: [...ANNOUNCEMENT_ATTACKS, ANNOUNCEMENT_MARKDOWN].map((input) => ({
    input,
    html: renderAnnouncement(input),
  })),
});

console.log(`Browser announcement security passed: ${data.cases} Markdown outputs verified.`);
