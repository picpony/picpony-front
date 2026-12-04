/**
 * Pure-Node regression checks for BBCode attribute/URL injection, nesting, literal code blocks,
 * protocol-relative URL handling, and the public badge-claim request contract.
 * Browser DOM parsing & Tiptap roundtrips live in `tests/browser/security.mjs`.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
import { BBCODE_ATTACKS, BBCODE_SAMPLES } from '../helpers/securityFixtures.mjs';

requireTypeStripping('bbcodeSecurity.test');

const { bbcodeToHtml, bbcodeToSafeHtml, safeUrl } = await import('@/lib/bbcode');
const { claimBadge } = await import('@/lib/api/badges');

test('BBCode attacks and samples render safely without injected tags, styles, or stack overflow', () => {
  const outputs = [...BBCODE_ATTACKS, ...BBCODE_SAMPLES].map((input) => ({
    input,
    html: bbcodeToSafeHtml(input),
    editorHtml: bbcodeToHtml(input),
  }));

  assert.equal(bbcodeToSafeHtml(''), '');
  assert.equal(bbcodeToHtml(''), '<p><br></p>');
  assert.equal(
    bbcodeToSafeHtml('[b]outer[b]inner[/b]tail[/b]'),
    '<p><strong>outer<strong>inner</strong>tail</strong></p>',
  );
  assert.equal(
    bbcodeToSafeHtml('[code][b]literal[/b]\n\n<script>x</script>[/code]'),
    '<pre><code>[b]literal[/b]\n\n&lt;script&gt;x&lt;/script&gt;</code></pre>',
  );
  assert.equal(bbcodeToSafeHtml('line 1\nline 2\n\nparagraph 2'), '<p>line 1<br />line 2</p><p>paragraph 2</p>');
  assert.equal(bbcodeToSafeHtml('[list][*]first[*]second[/list]'), '<ul><li>first</li><li>second</li></ul>');
  assert.doesNotMatch(outputs[0].html, /<a\b/);
  assert.doesNotMatch(bbcodeToSafeHtml('[color=red;position:fixed]safe[/color]'), /style=/);
  assert.doesNotThrow(() => bbcodeToSafeHtml('[quote]'.repeat(10_000) + 'text' + '[/quote]'.repeat(10_000)));
  assert.match(bbcodeToSafeHtml('[quote="Alice"]body[/quote]'), /<cite>Alice<\/cite><p>body<\/p>/);
  assert.equal(bbcodeToHtml('[quote="Alice"]body[/quote]'), '<blockquote>body</blockquote>');
});

test('P2-F5 follow-up: a backslash-led address is emitted as the protocol-relative one it is', () => {
  assert.equal(safeUrl('/\\evil.example/login'), '//evil.example/login');
  assert.equal(safeUrl('\\\\evil.example'), '//evil.example');
  assert.equal(safeUrl('///evil.example'), '//evil.example');
  assert.equal(safeUrl('/forum/1'), '/forum/1');
  assert.equal(safeUrl('javascript:alert(1)'), null);
});

test('public badge-claim request encodes the path segment and distinguishes refusal from outage', async () => {
  const realFetch = globalThis.fetch;
  try {
    const calls = [];
    globalThis.fetch = async (url, init) => {
      calls.push({ url, init });
      return Response.json({ id: 7, name: 'Test badge' });
    };
    /* `POST /me/badges/claims/{token}`: the link token is a path segment, encoded; no body. */
    assert.deepEqual(await claimBadge('session-token', 'link-token&value'), {
      success: true,
      badge_name: 'Test badge',
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, '/api/v1/me/badges/claims/link-token%26value');
    assert.equal(calls[0].init.method, 'POST');
    assert.equal(new Headers(calls[0].init.headers).get('Authorization'), 'Bearer session-token');
    assert.equal(calls[0].init.body, undefined);

    globalThis.fetch = async () =>
      Response.json({ error: { code: 'CLAIM_EXPIRED', message: '领取链接已失效' } }, { status: 410 });
    assert.deepEqual(await claimBadge('session-token', 'expired'), {
      success: false,
      error: '领取链接已失效',
    });

    globalThis.fetch = async () => new Response('<html>502 Bad Gateway</html>', { status: 502 });
    await assert.rejects(
      claimBadge('session-token', 'link-token'),
      (error) => error?.name === 'ApiError' && error.kind === 'http' && error.status === 502,
      'an outage is unknown, never a refusal',
    );

    globalThis.fetch = async () => new Response('<html>ok</html>', { status: 200 });
    await assert.rejects(
      claimBadge('session-token', 'link-token'),
      (error) => error?.name === 'ApiError' && error.kind === 'invalid',
      'an unreadable claim response is unknown, never a refusal',
    );

    const failure = new TypeError('Failed to fetch');
    globalThis.fetch = async () => {
      throw failure;
    };
    await assert.rejects(
      claimBadge('session-token', 'link-token'),
      (error) => error?.name === 'ApiError' && error.kind === 'network' && error.cause === failure,
    );
  } finally {
    globalThis.fetch = realFetch;
  }
});
