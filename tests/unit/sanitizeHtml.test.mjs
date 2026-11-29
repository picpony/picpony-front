/**
 * Pure-Node regression checks for announcement HTML sanitization (`lib/sanitizeHtml.ts`) and the
 * browser sanitizer's URL / attribute validators (`lib/sanitizeHtml.browser.ts`).
 * Browser DOM parsing checks live in `tests/browser/sanitizeHtml.mjs`.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
import { HTML_ARTICLE, HTML_ATTACKS } from '../helpers/securityFixtures.mjs';

requireTypeStripping('sanitizeHtml.test');

const { sanitizeHtml } = await import('@/lib/sanitizeHtml');
const { sanitizeAnnouncementUrl, sanitizeAnnouncementAttr } = await import('@/lib/sanitizeHtml.browser');

test('sanitizeHtml preserves safe article markup and strips active/clobbering payloads', () => {
  assert.equal(sanitizeHtml(''), '');
  const clean = sanitizeHtml(HTML_ARTICLE);
  assert.match(clean, /<h2>公告<\/h2>/);
  assert.match(clean, /<strong>重点<\/strong>/);
  assert.match(clean, /<table>/);
  assert.match(clean, /rel="noopener noreferrer"/);
  assert.match(clean, /href="mailto:hi@picpony\.top\?subject=Hello World"/);
  assert.match(clean, /colspan="2"/);
  assert.doesNotMatch(clean, /\+2/);
  assert.equal(sanitizeHtml('<script>bad()</script><p>visible</p>'), '<p>visible</p>');
  assert.equal(sanitizeHtml('<title>a</title><textarea>b</textarea><xmp>c</xmp><p>ok</p>'), '<p>ok</p>');
  assert.doesNotMatch(sanitizeHtml('<a href="//evil.test/x">a</a><a href="/\\evil.test/x">b</a>'), /evil\.test/);
  assert.doesNotMatch(
    sanitizeHtml('<a id="location" name="document" href="https://example.test">link</a>'),
    /\b(?:id|name)=/i,
  );

  for (const attack of HTML_ATTACKS) {
    const out = sanitizeHtml(attack);
    assert.doesNotMatch(out, /<script\b|<iframe\b|<object\b|<embed\b|<form\b|<style\b/i, attack);
    assert.doesNotMatch(out, /\bon[a-z]+\s*=/i, attack);
  }
});

test('browser sanitizer URL and attribute validators enforce safe schemes and bounded colspan', () => {
  assert.equal(sanitizeAnnouncementUrl('href', 'https://example.test/?a=1&b=2'), 'https://example.test/?a=1&b=2');
  assert.equal(sanitizeAnnouncementUrl('href', 'mailto:hi@picpony.top'), 'mailto:hi@picpony.top');
  assert.equal(
    sanitizeAnnouncementUrl('href', ' mailto:hi@picpony.top?subject=Hello World '),
    'mailto:hi@picpony.top?subject=Hello World',
  );
  assert.equal(sanitizeAnnouncementUrl('href', 'tel:12345'), null);
  assert.equal(sanitizeAnnouncementUrl('href', 'java\tscript:alert(1)'), null);
  assert.equal(sanitizeAnnouncementUrl('href', 'java script:alert(1)'), null);
  assert.equal(sanitizeAnnouncementUrl('href', '//evil.test/x'), null);
  assert.equal(sanitizeAnnouncementUrl('href', '/\\evil.test/x'), null);
  assert.equal(sanitizeAnnouncementUrl('src', 'https://picpony.top/a.png'), 'https://picpony.top/a.png');
  assert.equal(sanitizeAnnouncementUrl('src', '/api/v1/media/a'), '/api/v1/media/a');
  assert.equal(sanitizeAnnouncementUrl('src', 'mailto:a@b.c'), null);
  assert.equal(sanitizeAnnouncementUrl('src', 'data:image/svg+xml,<svg/>'), null);
  assert.equal(sanitizeAnnouncementUrl('src', ''), null);
  assert.equal(sanitizeAnnouncementAttr('a', 'id', 'location'), null);
  assert.equal(sanitizeAnnouncementAttr('a', 'name', 'document'), null);
  assert.equal(sanitizeAnnouncementAttr('p', 'style', 'color:red'), null);
  assert.equal(sanitizeAnnouncementAttr('img', 'onerror', 'alert(1)'), null);
  assert.equal(sanitizeAnnouncementAttr('td', 'colspan', '02'), '2');
  assert.equal(sanitizeAnnouncementAttr('td', 'colspan', ' 2 '), '2');
  assert.equal(sanitizeAnnouncementAttr('td', 'colspan', '+2'), null);
  assert.equal(sanitizeAnnouncementAttr('td', 'colspan', '0'), null);
  assert.equal(sanitizeAnnouncementAttr('td', 'colspan', '1001'), null);
});
