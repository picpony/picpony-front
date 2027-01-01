import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderAnnouncement } from '../helpers/renderAnnouncement.mjs';
import { ANNOUNCEMENT_ATTACKS, ANNOUNCEMENT_MARKDOWN } from '../helpers/securityFixtures.mjs';

test('announcement Markdown renders formatting and protected links but never interprets embedded HTML', () => {
  const article = renderAnnouncement(ANNOUNCEMENT_MARKDOWN);
  assert.match(article, /<h2>公告<\/h2>/);
  assert.match(article, /<strong>重点<\/strong>/);
  assert.match(article, /<table>/);
  assert.match(article, /rel="noopener noreferrer"/);
  assert.match(article, /href="mailto:hi@picpony\.top"/);
  assert.doesNotMatch(renderAnnouncement('<b>文字</b>'), /<b>/);
  assert.match(renderAnnouncement('`<img>`'), /<code>&lt;img&gt;<\/code>/);
});

test('announcement content cannot introduce active elements, event handlers or unsafe URLs', () => {
  for (const attack of ANNOUNCEMENT_ATTACKS) {
    const output = renderAnnouncement(attack);
    assert.doesNotMatch(
      output,
      /<(?:script|style|iframe|object|embed|form|svg|math|img|video|template|input)\b/i,
      attack,
    );
    assert.doesNotMatch(output, /<[^>]*\s(?:on\w+|style|srcdoc|id|name)\s*=/i, attack);
    assert.doesNotMatch(output, /<[^>]*\s(?:href|src)="(?:javascript:|data:|\/\/|\\|\/\\)/i, attack);
  }
});
