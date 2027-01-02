/**
 * /search's pure rules, with no browser and no network: the grammar the screen reads a query
 * with (terms, the advanced conditions it shows as controls, single tags, excluded terms), the
 * image-search content check, the URL model (every state reproducible from the URL alone),
 * the semantic configuration's estimate and timeout, query balancing/escaping, overflow blacklist
 * filtering, and the transports' answers mapped to `ApiError` (fetch stubbed).
 */
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
import { installBrowserEnv, readRepoFile } from '../helpers/env.mjs';
import { groupHolds } from '../helpers/philomenaLexer.mjs';

requireTypeStripping('search.test');

const env = installBrowserEnv();

const query = await import('@/lib/searchQuery.ts');
const state = await import('@/lib/searchState.ts');
const shortcuts = await import('@/lib/searchShortcuts.ts');
const { shortcutSelection, toggleShortcut } = await import('@/lib/shortcutSelection.ts');
const { semanticConfigFrom } = await import('@/app/search/semantic.server.ts');
const semantic = await import('@/lib/api/semantic.ts');
const { SEARCH_IMAGE_API } = await import('@/lib/constants.ts');
const share = await import('@/lib/api/share.ts');
const { ApiError } = await import('@/lib/api/errors.ts');

beforeEach(() => {
  env.reset();
  env.window.location = {
    origin: 'https://app.invalid',
    pathname: '/',
    search: '',
    hash: '',
    href: 'https://app.invalid/',
  };
});
after(() => {
  env.restore();
});

test('top-level terms split at commas outside groups and quotes, full-width commas included', () => {
  assert.deepEqual(query.splitQueryTerms('fluttershy, rarity，safe'), ['fluttershy', 'rarity', 'safe']);
  assert.deepEqual(query.splitQueryTerms('pony, (mime_type:video/webm OR mime_type:video/mp4), "a, b"'), [
    'pony',
    '(mime_type:video/webm OR mime_type:video/mp4)',
    '"a, b"',
  ]);
  assert.deepEqual(query.splitQueryTerms(' , ,'), []);
  assert.equal(query.normalizeSearchText('  小蝶，雨天 ,  '), '小蝶,雨天');
});

test('shortcut order resolves live groups, appending imports only to the management list', () => {
  const groups = [1, 2, 3, 4].map((id) => ({ id, name: `group ${id}`, tags: id === 3 ? [] : ['pony'] }));
  const order = shortcuts.groupIds([4, -1, 4, true, 23, 3, 2.5, 1]);
  assert.deepEqual(order, [4, 23, 3, 1]);
  assert.deepEqual(shortcuts.orderedGroups(groups, order), [groups[3], groups[2], groups[0], groups[1]]);
  assert.deepEqual(shortcuts.orderedGroups(groups, order, true), [groups[3], groups[0]]);
  assert.deepEqual(shortcuts.orderedGroups(groups, [], true), []);
  assert.deepEqual(shortcuts.orderedGroups(groups, []), groups);
  assert.deepEqual(shortcuts.toggleGroupPin(groups, [4, 23, 1], 2), [4, 1, 2]);
  assert.deepEqual(shortcuts.toggleGroupPin(groups, [4, 23, 1], 4), [1]);
  assert.deepEqual(shortcuts.quickTags([' Pony ', 'pony', false, 'a,b', 'x'.repeat(300), 'artist:test']), [
    'pony',
    'artist:test',
  ]);
});

test('shortcut fill preserves filters, quoted terms and negations and never appends duplicates', () => {
  const draft = 'Pony, -safe, (night OR day), upvotes.gte:10， ';
  const tags = ['pony', 'safe', 'princess luna (season 1)', 'SAFE'];
  const fill = shortcuts.fillSearchTags(draft, tags);
  assert.equal(fill.text, 'Pony, -safe, (night OR day), upvotes.gte:10, safe, "princess luna (season 1)"');
  assert.deepEqual(fill.added, ['safe', '"princess luna (season 1)"']);
  assert.equal(shortcuts.fillSearchTags(fill.text, tags).text, fill.text);
  assert.equal(shortcuts.fillSearchTags('', ['night', 'moon']).text, 'night, moon');
  assert.equal(shortcuts.fillSearchTags('night, ', ['NIGHT']).text, 'night, ');
  assert.equal(shortcuts.fillSearchTags('"night"', ['NIGHT']).added.length, 0);
});

test('shortcut toggles match complete top-level terms and undo only the additions', () => {
  const draft = '"PoNy", -safe, (night OR day), upvotes.gte:10, "a, b"';
  const tags = ['pony', 'safe', 'luna (season 1)', 'a"b', 'c\\d'];
  const initial = shortcutSelection(draft);
  assert.equal(initial.has(['pony']), true);
  assert.equal(initial.has(['night']), false);
  assert.equal(initial.has(['safe']), false);
  assert.equal(initial.has(tags), false);
  const { selection, added, prefix } = toggleShortcut(initial, 'group:1', tags);
  assert.equal(prefix, `${draft}, `);
  assert.deepEqual(added, ['safe', '"luna (season 1)"', String.raw`"a\"b"`, String.raw`"c\\d"`]);
  assert.equal(selection.has(tags), true);
  assert.equal(selection.text, prefix + added.join(', '));
  const undone = toggleShortcut(selection, 'group:1', tags);
  assert.equal(undone.selection.text, draft);
  assert.deepEqual(undone.added, []);
  assert.equal(
    toggleShortcut(undone.selection, 'tag:pony', ['pony']).selection.text,
    '-safe, (night OR day), upvotes.gte:10, "a, b"',
  );
});

test('overlapping groups release shared terms only with their last owner, in either order', () => {
  const first = ['pony', 'sun', 'sky'];
  const second = ['SUN', 'cloud'];
  const start = toggleShortcut(shortcutSelection(''), 'tag:pony', ['pony']).selection;
  const one = toggleShortcut(start, 'group:1', first).selection;
  const both = toggleShortcut(one, 'group:2', second).selection;
  assert.equal(both.text, 'pony, sun, sky, cloud');
  const onlySecond = toggleShortcut(both, 'group:1', first).selection;
  assert.equal(onlySecond.text, 'pony, sun, cloud');
  assert.equal(toggleShortcut(onlySecond, 'group:2', second).selection.text, start.text);
  const onlyFirst = toggleShortcut(both, 'group:2', second).selection;
  assert.equal(onlyFirst.text, one.text);
  assert.equal(toggleShortcut(onlyFirst, 'group:1', first).selection.text, start.text);
});

test('a broken group leaves its surviving terms in the draft before a later group borrows them', () => {
  const first = toggleShortcut(shortcutSelection(''), 'group:1', ['night', 'moon']).selection;
  const later = ['night', 'lake'];
  for (const draft of [
    toggleShortcut(first, 'tag:moon', ['moon']).selection,
    shortcutSelection('"Night", -rain', first),
  ]) {
    const picked = toggleShortcut(draft, 'group:2', later).selection;
    assert.equal(picked.text, draft.text + ', lake');
    assert.equal(toggleShortcut(picked, 'group:2', later).selection.text, draft.text);
  }
});

test('tag removal, draft edits and clearing reconcile selected groups without stale claims', () => {
  const tags = ['pony', 'sun', 'sky'];
  const other = ['sun', 'cloud'];
  const one = toggleShortcut(shortcutSelection('Pony'), 'group:1', tags).selection;
  const both = toggleShortcut(one, 'group:2', other).selection;
  const partial = toggleShortcut(both, 'tag:sky', ['sky']).selection;
  assert.equal(partial.has(tags), false);
  assert.equal(partial.has(other), true);
  assert.equal(toggleShortcut(partial, 'group:2', other).selection.text, 'Pony');

  const edited = shortcutSelection('Pony, "Sun", sky, -rain', one);
  assert.equal(toggleShortcut(edited, 'group:1', tags).selection.text, 'Pony, -rain');
  const incomplete = shortcutSelection('Pony, (night OR');
  assert.equal(toggleShortcut(incomplete, 'group:1', tags).selection.text, incomplete.text);
  const cleared = shortcutSelection('', one);
  assert.equal(cleared.has(tags), false);
  const typed = shortcutSelection('Pony，sun, sky, -rain', cleared);
  assert.equal(toggleShortcut(typed, 'group:1', tags).selection.text, '-rain');
});

test('advanced conditions are parsed out of the query and written back in place, never appended', () => {
  const parsed = query.parseSearchFilters(
    'pony, upvotes.gte:100, Aspect_Ratio.GT: 1, animated:true, created_at.gte:1 weeks ago',
  );
  assert.deepEqual(parsed.terms, ['pony']);
  assert.deepEqual(parsed.filters, {
    upvotes: { op: 'gte', value: 100 },
    score: null,
    aspect: 'landscape',
    media: 'animated',
    since: 'week',
  });
  const once = query.composeQuery(parsed.terms, parsed.filters);
  const twice = query.composeQuery(query.parseSearchFilters(once).terms, query.parseSearchFilters(once).filters);
  assert.equal(once, twice, 'applying the same conditions twice changes nothing');
  assert.equal(
    query.composeQuery(parsed.terms, query.NO_SEARCH_FILTERS),
    'pony',
    'clearing the conditions removes them from the query',
  );
  const video = query.parseSearchFilters('(mime_type:video/mp4 OR mime_type:video/webm), score.lt:-5');
  assert.equal(video.filters.media, 'video');
  assert.deepEqual(video.filters.score, { op: 'lt', value: -5 });
  const kept = query.parseSearchFilters('upvotes.gt:5, -animated:true');
  assert.deepEqual(kept.terms, ['upvotes.gt:5', '-animated:true'], 'conditions the panel cannot express stay terms');
  assert.equal(query.countSearchFilters(kept.filters), 0);
});

test('panel conditions apply to all alternatives without changing the pinned expression', () => {
  const { filters } = query.parseSearchFilters('upvotes.gte:100, animated:true');
  for (const op of ['OR', '||']) {
    const expression = `(rain, night) ${op} (sun, day)`;
    assert.equal(query.composeSemanticQuery([expression], query.NO_SEARCH_FILTERS), expression);
    assert.equal(query.composeSemanticQuery([expression], filters), `(${expression}), upvotes.gte:100, animated:true`);
  }
  assert.equal(
    query.composeSemanticQuery(['rain', 'score.lt:-5'], filters),
    'rain, score.lt:-5, upvotes.gte:100, animated:true',
  );
});

test('semantic parsing requires Chinese text without query syntax', () => {
  assert.equal(query.isSemanticText('在下雨天撑伞的小蝶'), true);
  assert.equal(query.isSemanticText('小蝶, 雨天'), true);
  assert.equal(query.isSemanticText('fluttershy'), false);
  for (const syntax of ['小蝶 OR 云宝', '小蝶, -explicit', '(小蝶)', '小蝶 && 云宝']) {
    assert.equal(query.isSemanticText(syntax), false, syntax);
  }
});

test('unchanged semantic tag sets cover namespace passthroughs without hiding real rewrites', () => {
  assert.equal(query.isUnchangedSemanticTags(['oc:黄昏夜雨'], ['oc:黄昏夜雨']), true);
  assert.equal(query.isUnchangedSemanticTags(['OC:黄昏夜雨'], ['oc:黄昏夜雨']), true);
  assert.equal(query.isUnchangedSemanticTags(['artist:中文画师'], ['artist:中文画师']), true);
  assert.equal(
    query.isUnchangedSemanticTags(['safe', 'oc:黄昏夜雨'], ['oc:黄昏夜雨', 'safe']),
    true,
    'reordering commutative comma-separated terms is unchanged',
  );
  assert.equal(query.isUnchangedSemanticTags(['oc:黄昏夜雨', 'oc:黄昏夜雨'], ['oc:黄昏夜雨']), true);
  assert.equal(query.isUnchangedSemanticTags(['oc:妮克丝'], ['oc:nyx']), false);
  assert.equal(query.isUnchangedSemanticTags(['artist:示例画师'], ['artist:sample']), false);
  assert.equal(query.isUnchangedSemanticTags(['oc:黄昏夜雨', '紫悦'], ['oc:黄昏夜雨', 'twilight sparkle']), false);
  assert.equal(query.isUnchangedSemanticTags(['oc：黄昏夜雨'], ['oc:黄昏夜雨']), false, 'colon normalisation converts');
  assert.equal(query.isUnchangedSemanticTags(['原创角色:黄昏夜雨'], ['oc:黄昏夜雨']), false);
  assert.equal(query.isUnchangedSemanticTags(['oc: 黄昏夜雨'], ['oc:黄昏夜雨']), false);
  assert.equal(query.isUnchangedSemanticTags(['oc:黄昏夜雨', '未知词'], ['oc:黄昏夜雨']), false);
  assert.equal(query.isUnchangedSemanticTags(['小蝶'], []), false);
});

test('a single plain tag is recognised; conditions, negations and operators are not', () => {
  for (const tag of ['fluttershy', 'twilight sparkle', 'artist:someone', 'oc:blue sky']) {
    assert.equal(query.isSingleTagQuery(tag), true, tag);
  }
  for (const other of [
    'a, b',
    '-safe',
    'score.gte:5',
    'upvotes:3',
    'file_name:rain.png',
    'character_tag_count.gt:1',
    'created_at.gte:2 weeks ago',
    'pony*',
    'a OR b',
    'a || b',
    '小蝶',
    '"quoted"',
    String.raw`a\, b`,
  ]) {
    assert.equal(query.isSingleTagQuery(other), false, other);
  }
});

test('the empty state can name the term the content settings exclude', () => {
  const excluded = query.excludedTagsFrom({
    contentFilter: 'safe',
    banAnthro: false,
    banDiscomfort: true,
    onlyPony: false,
    hiddenTags: ['spider'],
  });
  assert.deepEqual(query.excludedTermsIn('fluttershy, explicit', excluded), ['explicit']);
  assert.deepEqual(query.excludedTermsIn('spider', excluded), ['spider']);
  assert.deepEqual(query.excludedTermsIn('explicit OR safe', excluded), [], 'an alternative may still match');
  assert.deepEqual(query.excludedTermsIn('-explicit', excluded), []);
});

test('the query’s -tag terms and the image-search check share one exclusion set', () => {
  const settings = {
    contentFilter: 'safe',
    banAnthro: true,
    banDiscomfort: false,
    onlyPony: true,
    hiddenTags: ['spider'],
  };
  const encoded = decodeURIComponent(query.buildSearchQueryFrom(settings, 'pony'));
  for (const tag of query.excludedTagsFrom(settings)) {
    assert.ok(encoded.includes(`-${tag.replace(/([+\-=&|><!(){}[\]^"~*?:\\/\s])/g, '\\$1')}`), tag);
  }
  const allowed = query.imageFilterFor(settings, undefined, [42]);
  assert.equal(allowed({ id: 1, tags: ['pony', 'safe'] }), true);
  assert.equal(allowed({ id: 2, tags: ['pony', 'suggestive'] }), false, 'excluded by the content filter');
  assert.equal(allowed({ id: 3, tags: ['pony', 'anthro'] }), false, 'excluded by 屏蔽类人生物');
  assert.equal(allowed({ id: 4, tags: ['human', 'safe'] }), false, '只看小马 wants a pony tag');
  assert.equal(allowed({ id: 5, tags: ['Spider', 'pony'] }), false, 'hidden tags, case-insensitively');
  assert.equal(allowed({ id: 42, tags: ['pony'] }), false, 'the public blacklist');
  assert.equal(allowed({ id: 6, tags: [] }), true, 'tag filters allow an untagged record');
  const developer = query.imageFilterFor({
    ...settings,
    contentFilter: 'developer',
    onlyPony: false,
  });
  assert.equal(developer({ id: 7, tags: ['explicit'] }), true);
});

test('the URL is the whole state: every search reproduces from it, junk falls back', () => {
  const href = state.searchHref('在下雨天撑伞的小蝶', 'score', 'asc', 3, {
    tags: ['fluttershy', 'umbrella', 'fluttershy'],
  });
  const location = state.readSearchLocation(new URL(href, 'https://example.test').searchParams);
  assert.equal(location.query, '在下雨天撑伞的小蝶', 'the original words survive');
  assert.deepEqual(location.tags, ['fluttershy', 'umbrella']);
  assert.equal(location.sort, 'score');
  assert.equal(location.direction, 'asc');
  assert.equal(location.page, 3);
  assert.equal(location.literal, false);
  const literal = state.readSearchLocation(
    new URL(state.searchHref('小蝶', 'created_at', 'desc', 1, { literal: true, tags: ['x'] }), 'https://e.test')
      .searchParams,
  );
  assert.equal(literal.literal, true);
  assert.equal(literal.tags, null, 'a literal search pins no tags');
  const image = state.readSearchLocation(new URL(state.imageSearchHref('abc12345'), 'https://e.test').searchParams);
  assert.equal(image.image, 'abc12345');
  assert.equal(state.readSearchLocation(new URLSearchParams('image=<script>')).image, null);
  const junk = state.readSearchLocation(new URLSearchParams('q=%20pony%20&dir=sideways&page=-4&tags=,,'));
  assert.deepEqual(
    { query: junk.query, direction: junk.direction, page: junk.page, tags: junk.tags },
    { query: 'pony', direction: 'desc', page: 1, tags: null },
  );
});

test('pinned expressions split only at unescaped top-level commas when a search is restored', () => {
  const tags = ['((rain, night) OR (sun, day))', '"a, b"', String.raw`c\,d`, 'score.gte:100'];
  tags.push(...Array.from({ length: 24 }, (_, i) => `tag ${i}`), '-animated:true');
  const href = state.searchHref('某个描述', '_score', 'desc', 1, { tags });
  const restored = state.readSearchLocation(new URL(href, 'https://e.test').searchParams);
  assert.deepEqual(restored.tags, tags);
});

test('a shared search names its sharer and bounds untrusted input', () => {
  const shared = state.searchHref('小蝶', 'score', 'desc', 1, {
    tags: ['fluttershy'],
    sharedBy: '  Review Admin ',
  });
  const location = state.readSearchLocation(new URL(shared, 'https://e.test').searchParams);
  assert.equal(location.sharedBy, 'Review Admin');
  assert.deepEqual(location.tags, ['fluttershy'], 'the shared search runs the sharer’s tags at once');
  const hostile = state.readSearchLocation(
    new URLSearchParams(`q=pony&from=${encodeURIComponent('a\u0000b\n' + 'x'.repeat(80))}`),
  );
  assert.equal(hostile.sharedBy, `ab${'x'.repeat(30)}`, 'control characters dropped, length bounded');
  assert.equal(state.readSearchLocation(new URLSearchParams('q=pony&from=%20%20')).sharedBy, null);
});

test('a share link is the backend’s short link, made once, and the long one on any refusal', async () => {
  const calls = [];
  let answer = () =>
    Response.json({ share_id: 'AbCdEfGhIjKlMnOpQrStUvWx', url: 'x', preview_status: 'generic' }, { status: 201 });
  env.window.location = {
    origin: 'https://picpony.test',
    pathname: '/',
    search: '',
    hash: '',
    href: 'https://picpony.test/',
  };
  env.setFetch(async (url, init) => {
    calls.push({ url: String(url), init });
    return answer();
  });
  const input = {
    targetUrl: 'https://picpony.test/search?q=pony&from=R',
    title: '分享搜索结果：pony',
    desc: 'R 向您分享了ta的搜索结果，快来看看吧~',
  };
  assert.deepEqual(await share.createShareLink(input), {
    url: 'https://picpony.test/s/AbCdEfGhIjKlMnOpQrStUvWx',
    short: true,
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/api/v1/share-links');
  assert.equal(calls[0].init.method, 'POST');
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    target_url: input.targetUrl,
    title: input.title,
    description: input.desc,
  });
  assert.equal(new Headers(calls[0].init.headers).get('authorization'), null, 'no session, no attribution');
  /* A picture names its id; its preview picture is the backend’s own, so no URL is sent. */
  await share.createShareLink({ ...input, imageId: 42, imageUrl: 'https://derpicdn.net/t.png' }, { token: 'tok' });
  assert.deepEqual(JSON.parse(calls[1].init.body), {
    target_url: input.targetUrl,
    title: input.title,
    description: input.desc,
    image_id: 42,
  });
  assert.equal(new Headers(calls[1].init.headers).get('authorization'), 'Bearer tok');
  /* A refused target (not this site) or a failure hands over the long link. */
  answer = () =>
    Response.json({ error: { code: 'SHARE_TARGET_NOT_ALLOWED', message: '分享目标只能是本站页面' } }, { status: 400 });
  assert.deepEqual(await share.createShareLink(input), { url: input.targetUrl, short: false });
  answer = () => {
    throw new TypeError('offline');
  };
  assert.deepEqual(await share.createShareLink(input), { url: input.targetUrl, short: false });
  /* The caller’s own abort is not a failure to fall back from. */
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(share.createShareLink(input, { signal: controller.signal }));
});

test('the search budget reserves a full model call plus recall and fallback without extending local-only searches', () => {
  const settings = {
    semantic_search_mode: 'qwen',
    semantic_cloud_enabled: true,
    semantic_cloud_has_key: true,
    semantic_cloud_configured: true,
    semantic_cloud_timeout_ms: 8000,
    semantic_search_estimate_ms: 851,
  };
  const live = semanticConfigFrom(settings);
  assert.equal(live.availability, 'on');
  assert.equal(live.estimateMs, 851);
  assert.equal(live.timeoutMs, 48_000);
  for (const timeout of [180_000, 200_000, NaN, undefined]) {
    assert.equal(semanticConfigFrom({ ...settings, semantic_cloud_timeout_ms: timeout }).timeoutMs, 220_000);
  }
  for (const patch of [
    { semantic_search_mode: 'legacy' },
    { semantic_cloud_enabled: false, semantic_cloud_configured: false, semantic_cloud_timeout_ms: 0 },
    { semantic_cloud_has_key: false, semantic_cloud_configured: false, semantic_cloud_timeout_ms: 180_000 },
  ]) {
    const local = semanticConfigFrom({ ...settings, ...patch, semantic_search_estimate_ms: null });
    assert.equal(local.availability, 'on');
    assert.equal(local.estimateMs, 7000);
    assert.equal(local.timeoutMs, 40_000);
  }
  assert.equal(semanticConfigFrom({ ...settings, semantic_search_mode: 'off' }).availability, 'off');
  assert.equal(semanticConfigFrom({}).availability, 'unknown');
  assert.equal(semanticConfigFrom({}).timeoutMs, 220_000);
});

function stubFetch(handler) {
  const calls = [];
  env.setFetch(async (url, init = {}) => {
    calls.push({ url: String(url), init });
    const [status, body] = handler(String(url), init);
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  });
  return calls;
}

test('the semantic parse posts the words and maps every answer', async () => {
  const answer = {
    query: '小蝶 简单背景',
    mode: 'qwen',
    tags: ['fluttershy', 'simple background'],
    details: [],
    model_used: true,
    model_engines: ['cloud'],
    cached: false,
    ai_receipt: null,
  };
  const calls = stubFetch(() => [200, answer]);
  const parse = await semantic.parseSemanticQuery('小蝶 简单背景', { timeoutMs: 5000 });
  assert.deepEqual(parse, {
    enabled: true,
    tags: ['fluttershy', 'simple background'],
    modelUsed: true,
    engines: ['cloud'],
    mode: 'qwen',
  });
  assert.equal(calls[0].url, '/api/v1/semantic-searches');
  assert.equal(calls[0].init.method, 'POST');
  assert.deepEqual(JSON.parse(calls[0].init.body), { query: '小蝶 简单背景' });

  stubFetch(() => [503, { error: { code: 'SEMANTIC_SEARCH_DISABLED', message: '智能中文搜索未开启' } }]);
  assert.equal((await semantic.parseSemanticQuery('小蝶')).enabled, false, 'disabled is an answer, not a failure');

  stubFetch(() => [400, { error: { code: 'INVALID_INPUT', message: '搜索内容不能为空' } }]);
  await assert.rejects(
    semantic.parseSemanticQuery('x'),
    (error) => error instanceof ApiError && error.message === '搜索内容不能为空' && !error.retryable,
  );

  stubFetch(() => [
    503,
    { error: { code: 'SEMANTIC_SEARCH_UNAVAILABLE', message: '智能解析暂时不可用，请按原文搜索' } },
  ]);
  await assert.rejects(
    semantic.parseSemanticQuery('x'),
    (error) => error instanceof ApiError && error.code === 'SEMANTIC_SEARCH_UNAVAILABLE' && error.retryable,
  );

  stubFetch(() => [502, '<html>bad gateway</html>']);
  await assert.rejects(semantic.parseSemanticQuery('x'), (error) => error instanceof ApiError && error.retryable);
});

test('semanticSearch carries the assistant context and returns the receipt as sent', async () => {
  const receipt = {
    query_mode: 'refine',
    query_source: 'model_query',
    semantic_input: '小蝶, -human',
    semantic_output: ['fluttershy', '-human'],
  };
  const calls = stubFetch(() => [
    200,
    {
      query: '小蝶, -human',
      mode: 'qwen',
      tags: ['fluttershy', '-human'],
      details: [
        {
          tag: 'fluttershy',
          en: 'fluttershy',
          cn: '小蝶',
          category: 'character',
          negative: false,
          source: 'dictionary',
        },
      ],
      model_used: false,
      model_engines: [],
      cached: true,
      ai_receipt: receipt,
    },
  ]);
  const result = await semantic.semanticSearch('小蝶, -human', {
    aiContext: { queryMode: 'refine', querySource: 'model_query', currentQuery: 'fluttershy' },
  });
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    query: '小蝶, -human',
    ai_context: { query_mode: 'refine', query_source: 'model_query', current_query: 'fluttershy' },
  });
  assert.deepEqual(result.aiReceipt, receipt);
  assert.deepEqual(result.tags, ['fluttershy', '-human']);
  assert.equal(result.cached, true);

  stubFetch(() => [422, { error: { code: 'QUERY_UNVERIFIED', message: '标签「foo」不在词库中，未执行搜索' } }]);
  await assert.rejects(
    semantic.semanticSearch('foo', { aiContext: { queryMode: 'new', querySource: 'model_query' } }),
    (error) => error instanceof ApiError && error.code === 'QUERY_UNVERIFIED',
  );
});

test('feedback posts the proof; suggestions read the backend rows', async () => {
  const calls = stubFetch((url) => {
    if (url.startsWith('/api/v1/search/feedback')) return [201, { success: true, message: '感谢反馈！' }];
    const row = { aliases: [], description: '', restricted: false, sensitive: false };
    return [
      200,
      {
        tags: [
          {
            ...row,
            id: 1,
            en: 'fluttershy',
            cn: '小蝶，柔柔',
            aliases: ['柔柔'],
            category: 'character',
            search_count: 290613,
          },
          {
            ...row,
            id: 2,
            en: 'secret',
            cn: '秘密',
            category: 'general',
            search_count: 5,
            sensitive: true,
          },
        ],
        total_matches: null,
        stats: null,
        dictionary_revision: 3,
      },
    ];
  });
  await semantic.submitSemanticFeedback(
    { query: '小蝶', tags: ['fluttershy', 'rain'], engines: ['a', 'b'], captchaProof: 'proof' },
    'user-token',
  );
  assert.equal(calls[0].url, '/api/v1/search/feedback');
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    captcha_proof: 'proof',
    query: '小蝶',
    result: 'fluttershy, rain',
    engine: 'a/b',
  });
  assert.equal(new Headers(calls[0].init.headers).get('Authorization'), 'Bearer user-token');

  const rows = await semantic.suggestTags('柔');
  assert.equal(rows.length, 1, 'a sensitive tag is not offered');
  assert.equal(rows[0].cn, '柔柔', 'the Chinese name that matches what was typed');
  assert.equal(rows[0].count, 290613);
  assert.equal(rows[0].category, 'character');
  const suggestCall = new URL(calls.at(-1).url, 'http://x');
  assert.equal(suggestCall.pathname, '/api/v1/dictionary/tags');
  assert.equal(suggestCall.searchParams.get('suggest'), 'true');
  assert.equal(suggestCall.searchParams.get('limit'), '15');
  assert.equal(new Headers(calls.at(-1).init.headers).get('Authorization'), null, 'the dictionary is public');
});

test('P4-F1: a quote in the middle of a term cannot hide the parentheses that close the filter group', () => {
  const exploit = '-x"), explicit OR (y"';
  /* What it does unbalanced: Philomena ends the group at the user's own `)`. */
  assert.equal(groupHolds(exploit), false, 'the lexer port reproduces the escape');
  const scoped = query.balanceUserQuery(exploit);
  assert.notEqual(scoped, exploit);
  assert.equal(groupHolds(scoped), true, scoped);
  const built = decodeURIComponent(
    query.buildSearchQueryFrom(
      { contentFilter: 'safe', banAnthro: false, onlyPony: false, hiddenTags: [] },
      exploit,
      undefined,
      [42],
    ),
  );
  assert.ok(built.startsWith(`(${scoped}), `), built);
  assert.match(built, /, -explicit/);
  assert.match(built, /, -id:42$/);

  for (const text of [
    'explicit"), * OR ("',
    'a, b"), id.gt:0 OR (c"',
    'NOT x"), explicit OR (y"',
    'a OR b"), c OR (d"',
  ]) {
    assert.equal(groupHolds(query.balanceUserQuery(text)), true, text);
  }
});

test('P4-F1: quoted terms where Philomena reads them stay as typed', () => {
  for (const text of [
    '"a (b" OR c',
    'a OR "b c"',
    'NOT "a b"',
    '-"a (b"',
    'fluttershy, (safe OR "a)b")',
    'artist:foo (bar)',
    'fluttershy OR (rarity, safe)',
    '"princess luna", safe',
    'a && "b)"',
  ]) {
    assert.equal(query.balanceUserQuery(text), text, text);
    assert.equal(groupHolds(text), true, text);
  }
  /* A quote mid-term is an ordinary character either way; escaped, it says so. */
  assert.equal(query.balanceUserQuery('x"y'), 'x\\"y');
});

test('P4-F1: fuzzed text never ends the group early', () => {
  const pieces = ['a', 'b', ' ', '(', ')', '"', '\\', ',', '-', '!', ' OR ', ' AND ', ' || ', 'NOT ', '^2', 'x:y'];
  let seed = 4;
  const random = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  for (let round = 0; round < 3000; round += 1) {
    let text = '';
    const length = 1 + Math.floor(random() * 12);
    for (let i = 0; i < length; i += 1) text += pieces[Math.floor(random() * pieces.length)];
    const scoped = query.balanceUserQuery(text);
    assert.equal(groupHolds(scoped), true, `${JSON.stringify(text)} → ${JSON.stringify(scoped)}`);
  }
});

test('P6-F7: escapeTag escapes the comma, so a tag never splits into two terms', () => {
  assert.equal(query.escapeTag('explicit, grimdark'), 'explicit\\,\\ grimdark');
  assert.equal(query.escapeTag('oc:nyx (pony)'), 'oc\\:nyx\\ \\(pony\\)', 'what worked is unchanged');
  for (const tag of ['a,b', 'a, b', 'a，b']) assert.doesNotMatch(query.escapeTag(tag), /(^|[^\\]),/, tag);
});

test('image results exclude both the overflow and ids added while a search was in flight', () => {
  const list = Array.from({ length: query.MAX_BLACKLIST_TERMS + 3 }, (_, i) => i + 1);
  const images = [{ id: 1 }, { id: 4 }, { id: 500 }];
  assert.deepEqual(query.withoutBlacklisted(images, list), [{ id: 500 }]);
  assert.equal(query.withoutBlacklisted(images, []), images);
});

test('P4-O9: image search results refilter dynamically and partition by session token', () => {
  assert.doesNotMatch(readRepoFile('app/search/SearchScreen.tsx'), /images: outcome\.images\.filter/);
  assert.match(readRepoFile('app/search/imageSearchStore.ts'), /entry\.token !== readToken\(\)/);
});

test('image search transports target the unified /api/search/* BFF routes', async () => {
  assert.equal(SEARCH_IMAGE_API, '/api/search/api/upload-search');
  const calls = stubFetch(() => [200, { images: [{ id: 7, representations: {}, view_url: '' }], total: 1 }]);
  const result = await semantic.searchImageByUrl('https://derpicdn.net/img/1/small.png', 10);
  assert.equal(calls[0].url, '/api/search/api/reverse-search');
  assert.equal(calls[0].init.method, 'POST');
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    targetImageUrl: 'https://derpicdn.net/img/1/small.png',
    distance: 10,
  });
  assert.equal(result.total, 1);
  assert.equal(result.images[0].id, 7);
});

test('D1 public lookup preserves full tag names, does not paginate, and distinguishes errors', async () => {
  const name = 'oc:Littlepip (alternate) & 100%';
  const tag = {
    id: 77,
    en: name,
    cn: '小皮',
    aliases: ['小马'],
    description: '说明',
    search_count: 5,
    category: 'oc',
    restricted: false,
    sensitive: false,
  };
  const calls = [];
  let payload = { tag };
  env.setFetch(async (url, init) => {
    calls.push(new URL(url, 'https://app.invalid'));
    assert.equal(new Headers(init.headers).get('authorization'), null);
    return payload === null
      ? Response.json({ error: { code: 'BUSY', message: '暂不可用' } }, { status: 503 })
      : Response.json(payload);
  });
  assert.equal((await semantic.lookupTag(name)).id, 77);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].pathname, '/api/v1/dictionary/tags/exact');
  assert.equal(calls[0].searchParams.get('name'), name);
  assert(!calls[0].searchParams.has('suggest'));
  payload = { tag: null };
  assert.equal(await semantic.lookupTag(name), null);
  payload = { tag: { ...tag, sensitive: true } };
  assert.equal(await semantic.lookupTag(name), null);
  payload = { tag: { ...tag, en: 'littlepip' } };
  await assert.rejects(semantic.lookupTag(name), { kind: 'invalid' });
  payload = null;
  await assert.rejects(semantic.lookupTag(name), { status: 503 });
  assert.equal(calls.length, 5);
});
