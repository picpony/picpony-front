/**
 * The gallery's pure contracts, with no browser and no live service: the image ladder (the
 * optimizer rung, the backoff, the give-up), the rendition an animated card takes, a card's
 * name, the banner's teaser and filter verdict, the card `sizes` arithmetic, the shared seed
 * keys, the two decision-15 adapters and the server's featured seed.
 */
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { blockFiltersFixture, publicBlacklistPage } from '../../scripts/lib/fixtures.mjs';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
import { installBrowserEnv } from '../helpers/env.mjs';
import { createReactHarness, findElement, loadTsModule } from '../helpers/vmLoader.mjs';

requireTypeStripping('gallery.test');

const env = installBrowserEnv({ galleryState: true });

const loader = await import('@/lib/imageLoader.ts');
const mediaSize = await import('@/lib/mediaSize.ts');
const mediaSizeStore = await import('@/lib/mediaSizeStore.ts');
const detail = await import('@/lib/detail.ts');
const { describeImage } = await import('@/lib/imageDescription.ts');
const { descriptionTeaser } = await import('@/lib/plainText.ts');
const { isWithheldBy } = await import('@/lib/imageFilters.ts');
const masonry = await import('@/lib/masonry.ts');
const paneVisibility = await import('@/lib/tabPaneVisibility.ts');
const { featuredKey, homeFeedKey } = await import('@/lib/feedKeys.ts');
const gallery = await import('@/lib/api/gallery.ts');
const { ApiError } = await import('@/lib/api/errors.ts');
const { DEFAULT_BLOCK_FILTERS } = await import('@/lib/blockFilters.ts');
const catalogue = await import('@/lib/resources.ts');
const feedServer = await import('@/lib/feed.server.ts');
const { clearBlockFiltersMemo } = await import('@/lib/blockFilters.server.ts');
const { COOKIE_KEYS, LS_KEYS } = await import('@/lib/constants.ts');

const json = (data, init) => Response.json(data, init);
const RAW = 'https://derpicdn.net/img/2026/9/25/3901421/medium.png';

beforeEach(() => {
  env.reset();
  mediaSizeStore.resetMediaSizeStoreForTests();
});
after(() => {
  env.restore();
});

// --- lib/imageLoader.ts -------------------------------------------------------------------

test('the first attempt is the optimizer on the raw URL, deterministic across server and client', () => {
  assert.equal(loader.OPTIMIZER_ACTIVE, true, 'outside development the optimizer is live');
  const first = loader.createInitialAttempt(RAW);
  assert.deepEqual(
    { url: first.url, optimized: first.optimized, delayMs: first.delayMs, giveUp: first.giveUp },
    { url: RAW, optimized: true, delayMs: 0, giveUp: false },
    'only the raw derpicdn URL reaches the optimizer (R8-026)',
  );
  const direct = loader.createInitialAttempt(RAW, { optimize: false });
  assert.equal(direct.optimized, false);
  assert.equal(direct.url, RAW, 'an unoptimized start requests canonical derpicdn directly');
});

test('an optimizer failure is not retried on the same URL: it steps directly to derpicdn without wait', () => {
  const next = loader.resolveNextAttempt(RAW, loader.createInitialAttempt(RAW));
  assert.equal(next.optimized, false);
  assert.equal(next.delayMs, 0, 'stepping from optimizer to direct needs no wait');
  assert.equal(next.url, RAW);
});

test('an optional proxy and two direct requests exhaust the image budget', () => {
  const optimized = loader.createInitialAttempt(RAW);
  const direct = loader.resolveNextAttempt(RAW, optimized);
  const cachedSrc = `${RAW}?retry=123`;
  const cached = loader.createInitialAttempt(RAW, { cachedSrc });
  assert.equal(cached.url, cachedSrc);
  for (const first of [direct, cached, loader.createInitialAttempt(RAW, { optimize: false })]) {
    assert.equal(first.optimized, false);
    assert.equal(first.directAttempts, 1);
    const retry = loader.resolveNextAttempt(RAW, first);
    assert.equal(retry.directAttempts, 2);
    assert.match(retry.url, /[?]retry=\d+$/);
    assert.equal(loader.getRawImageUrl(retry.url), RAW);
    assert.ok(retry.delayMs >= 375 && retry.delayMs <= 625);
    const stop = loader.resolveNextAttempt(RAW, retry);
    assert.equal(stop.giveUp, true);
    assert.equal(loader.resolveNextAttempt(RAW, stop), stop);
  }
});

test('a 404 size switch counts as a direct request and never starts another retry budget', () => {
  const small = RAW.replace('medium.png', 'small.png');
  const image = { representations: { medium: RAW, small } };
  const fallback = mediaSize.galleryStillFallback(image, 'medium');
  assert.equal(fallback, small);
  assert.equal(mediaSize.galleryStillFallback(image, 'small'), null);
  const optimized = loader.createInitialAttempt(RAW);
  const direct = loader.resolveNextAttempt(RAW, optimized);
  const firstSmall = loader.resolveNextAttempt(RAW, optimized, fallback);
  const lastSmall = loader.resolveNextAttempt(RAW, direct, fallback);
  for (const attempt of [firstSmall, lastSmall]) {
    assert.equal(attempt.url, small);
    assert.equal(attempt.optimized, false);
    assert.equal(attempt.delayMs, 0);
    assert.equal(loader.resolveNextAttempt(RAW, attempt, fallback).giveUp, true);
  }
  const retry = loader.resolveNextAttempt(RAW, firstSmall);
  assert.ok(retry.url.startsWith(`${small}?retry=`));
  assert.equal(loader.resolveNextAttempt(RAW, retry).giveUp, true);
  assert.equal(loader.resolveNextAttempt(RAW, lastSmall).giveUp, true);
  const lastMedium = loader.resolveNextAttempt(RAW, direct);
  assert.equal(loader.resolveNextAttempt(RAW, lastMedium, fallback).giveUp, true);
  assert.equal(loader.resolveNextAttempt(RAW, optimized, null).giveUp, true);
});

test('a cached small URL with a retry parameter cannot restart medium or switch size again', () => {
  const small = RAW.replace('medium.png', 'small.png');
  const cached = loader.createInitialAttempt(RAW, { cachedSrc: `${small}?retry=123` });
  assert.equal(loader.resolveNextAttempt(RAW, cached, small).giveUp, true);
  const retry = loader.resolveNextAttempt(RAW, cached);
  assert.equal(loader.getRawImageUrl(retry.url), small);
  assert.equal(loader.resolveNextAttempt(RAW, retry).giveUp, true);
});

test('a missing or aliased small thumbnail never falls back to thumb, full or another picture', () => {
  const thumb = RAW.replace('medium.png', 'thumb.png');
  for (const small of [undefined, RAW, thumb, RAW.replace('medium.png', 'full.png'), 'https://example.org/small.png']) {
    assert.equal(mediaSize.galleryStillFallback({ representations: { medium: RAW, small, thumb } }, 'medium'), null);
  }
});

test('an animated card takes the smallest rendition wide enough, not the 800px medium (R12-001)', () => {
  const reps = Object.fromEntries(
    ['thumb_small', 'thumb', 'small', 'medium', 'large'].map((name) => [
      name,
      `https://derpicdn.net/img/1/${name}.gif`,
    ]),
  );
  /* The R12 evidence: a 749×421 GIF in a 256px desktop column. */
  assert.equal(mediaSize.pickRendition(reps, 749, 421, 256), reps.thumb, '250px wide is within 10% of 256');
  assert.equal(mediaSize.pickRendition(reps, 749, 421, 256 * 1.5), reps.medium);
  /* Portrait: `small` is a 320×240 box, so a tall picture gets narrower there than in `thumb`. */
  assert.equal(mediaSize.renditionWidth('small', 600, 800), 180);
  assert.equal(mediaSize.renditionWidth('thumb', 600, 800), 188);
  assert.equal(mediaSize.pickRendition(reps, 600, 800, 256), reps.medium);
  assert.equal(mediaSize.pickRendition({ thumb: reps.thumb }, 3000, 2000, 900), reps.thumb, 'the largest there is');
  assert.equal(mediaSize.renditionWidth('medium', 300, 200), 300, 'never upscaled past the original');
});

test('getRawImageUrl strips only retry cache-busters and retired proxy hosts are not resilient media', () => {
  assert.equal(loader.getRawImageUrl(`${RAW}?retry=123`), RAW);
  assert.equal(loader.getRawImageUrl(`${RAW}?a=1&retry=456`), `${RAW}?a=1`);
  assert.equal(loader.isResilientImageUrl(RAW), true);
  assert.equal(loader.isResilientImageUrl(`https://example.org/?url=${RAW}`), false);
  assert.equal(loader.isResilientImageUrl('https://derpicdn.net.example/img/1.jpg'), false);
  assert.equal(loader.isResilientImageUrl('https://147052.xyz/?url=x'), false);
  assert.equal(loader.isResilientImageUrl('https://wsrv.nl/?url=x'), false);
});

// --- names, teasers, verdicts -----------------------------------------------------------------

test('a card is named by its content, never by the upload’s file name (R11-002)', () => {
  assert.equal(
    describeImage({
      id: 1,
      name: 'GOAwF74aMAAC6KH.jpg?name=orig',
      tags: ['earth pony', 'female', 'g4', 'pinkie pie', 'safe', 'solo', 'artist:floratavy'],
    }),
    'pinkie pie，作者 floratavy',
  );
  assert.equal(
    describeImage({
      id: 2,
      tags: ['anthro', 'belly', 'bracelet', 'clothes', 'sweetie belle', 'artist:a', 'artist:b', 'artist:c'],
    }),
    'sweetie belle、anthro、belly，作者 a、b',
    'characters first, three subjects, two artists',
  );
  assert.equal(describeImage({ id: 3, tags: ['safe', 'g4', 'solo'] }), '图片 #3');
  assert.equal(describeImage({ id: 4, tags: ['safe', 'artist:only'] }), '图片 #4，作者 only');
  assert.equal(
    describeImage({ id: 5, tags: ['oc:fluffy', 'oc only', 'series:x', 'twilight sparkle'] }),
    'fluffy、twilight sparkle',
  );
  assert.equal(describeImage({ id: 6 }), '图片 #6');
});

test('P3-O6: x-faces are emoticons, short x-words are not', () => {
  const alt = describeImage({ id: 1, tags: ['xbox', 'x3', 'xd', 'safe'] });
  assert.match(alt, /xbox/);
  assert.doesNotMatch(alt, /\bx3\b|\bxd\b/);
});

test('a description teaser is plain text: markup removed, spoilers dropped, cut with an ellipsis (R4-054)', () => {
  assert.equal(
    descriptionTeaser('> **Commission** for [someone](https://x.y) ||big spoiler|| done!\n\nsecond'),
    'Commission for someone done!',
  );
  assert.equal(
    descriptionTeaser('\\#mlp #mylittlepony\n\nArt by me #mlp #scitwi'),
    'Art by me',
    'a paragraph of hashtags is skipped',
  );
  assert.equal(
    descriptionTeaser('Use `code` and _italic_ and snake_case_name and 2*3*4'),
    'Use code and italic and snake_case_name and 2*3*4',
  );
  assert.equal(descriptionTeaser('```\ncode\n```\n\nReal &amp; more &#65;'), 'Real & more A');
  assert.equal(descriptionTeaser('"Textile":https://e.x and [spoiler]x[/spoiler]ok'), 'Textile and ok');
  assert.equal(descriptionTeaser('  \n  '), '');
  assert.equal(descriptionTeaser(null), '');
  const long = descriptionTeaser('字'.repeat(300));
  assert.equal(Array.from(long).length, 150);
  assert.ok(long.endsWith('…'));
});

test('a description teaser drops raw machine ISO timestamps while keeping human dates and prose', () => {
  assert.equal(
    descriptionTeaser(
      '2013-07-12T15:16:06Z\r\nThe Pink Aisle is published on YouTube 10 years ago today.\r\n[deviantART](https://www.deviantart.com/x) ([Flash download](https://example.com))\r\n',
    ),
    'The Pink Aisle is published on YouTube 10 years ago today. deviantART (Flash download)',
  );
  assert.equal(
    descriptionTeaser('2023-07-12T15:16:06.123+00:00\n\nReal second paragraph'),
    'Real second paragraph',
    'a standalone timestamp paragraph is skipped',
  );
  assert.equal(
    descriptionTeaser('> **2023-07-12 15:16:06 UTC**\nCaption line'),
    'Caption line',
    'quoted or styled UTC timestamps are stripped too',
  );
  assert.equal(
    descriptionTeaser('2013-07-12T15:16:06Z - The Pink Aisle'),
    'The Pink Aisle',
    'a leading ISO timestamp before prose is stripped',
  );
  assert.equal(descriptionTeaser('2013-07-12T15:16:06Z'), '', 'a timestamp-only description produces no teaser');
  assert.equal(
    descriptionTeaser('2013-07-12 Happy anniversary!\nPublished on 2013-07-12'),
    '2013-07-12 Happy anniversary! Published on 2013-07-12',
    'plain calendar dates remain intact',
  );
  assert.equal(
    descriptionTeaser('活动时间：\n2026-04-01 18:30:00'),
    '活动时间： 2026-04-01 18:30:00',
    'non-leading and local schedule timestamps stay intact',
  );
  assert.equal(
    descriptionTeaser('活动时间：\n2026-04-01T18:30:00Z'),
    '活动时间： 2026-04-01T18:30:00Z',
    'mid-paragraph ISO timestamps after prose stay intact',
  );
});

test('the banner is judged by the feed’s own rules (R4-025)', () => {
  const settings = {
    contentFilter: 'safe',
    banAnthro: false,
    banDiscomfort: true,
    onlyPony: false,
    hiddenTags: [],
  };
  const f = DEFAULT_BLOCK_FILTERS;
  assert.equal(isWithheldBy(['pony', 'suggestive'], settings, f), true, 'the safe filter’s own tags');
  assert.equal(isWithheldBy(['pony', 'suggestive'], { ...settings, contentFilter: 'developer' }, f), false);
  assert.equal(isWithheldBy(['pony', 'safe'], settings, f), false);
  assert.equal(isWithheldBy(['anthro', 'safe'], { ...settings, banAnthro: true }, f), true);
  assert.equal(isWithheldBy(['obese', 'safe'], settings, f), true, 'the discomfort toggle is on by default');
  assert.equal(isWithheldBy(['obese', 'safe'], { ...settings, banDiscomfort: false }, f), false);
  assert.equal(isWithheldBy(['Guitar', 'safe'], { ...settings, hiddenTags: ['guitar'] }, f), true, 'case-insensitive');
  assert.equal(
    isWithheldBy(['human', 'safe'], { ...settings, onlyPony: true }, f),
    true,
    'only-pony requires a pony tag',
  );
  assert.equal(isWithheldBy(['pony', 'safe'], { ...settings, onlyPony: true }, f), false);
});

// --- sizes -----------------------------------------------------------------------------------

test('a card’s width follows the container column thresholds beside the docked drawer', () => {
  assert.equal(masonry.estimateCardWidth(390), 175);
  // At 768px with the 288px drawer + shell margins (360px chrome), the 408px container stays 2 cols (~200px) instead of collapsing to 125px.
  assert.equal(Math.round(masonry.estimateCardWidth(768)), 200);
  assert.equal(Math.round(masonry.estimateCardWidth(1024)), 211);
  assert.equal(masonry.estimateCardWidth(1440), 258);
  assert.equal(masonry.estimateCardWidth(1920), 308, 'the 1280px column caps it');
  assert.match(masonry.MASONRY_CARD_SIZES, /^\(max-width: 551px\) calc\(\(100vw - 40px\) \/ 2\)/);
  assert.match(masonry.MASONRY_CARD_SIZES, /\(max-width: 879px\) calc\(\(100vw - 368px\) \/ 2\)/);
  assert.match(masonry.MASONRY_CARD_SIZES, /\(max-width: 1179px\) calc\(\(100vw - 392px\) \/ 3\)/);
  assert.match(masonry.MASONRY_CARD_SIZES, /\(max-width: 1639px\) calc\(\(100vw - 408px\) \/ 4\), 308px$/);
  assert.match(masonry.GALLERY_BLOCK_SIZES, /\(max-width: 1639px\) calc\(100vw - 360px\), 1280px$/);
  assert.equal(masonry.clampedCardAspect(100, 1000), masonry.MASONRY_MAX_RATIO);
  assert.equal(masonry.clampedCardAspect(1000, 100), masonry.MASONRY_MIN_RATIO);
});

function gridFixture(useDeferredValue = (value) => value) {
  const harness = createReactHarness();
  const { default: Grid } = loadTsModule('components/MasonryGrid.tsx', {
    fallbackProxy: true,
    globals: { window: env.window, document: env.document },
    overrides: {
      ...harness.dependencies,
      react: { ...harness.react, useDeferredValue, startTransition: (run) => run() },
      '@/lib/appearance': { motionTier: () => 'standard' },
      '@/lib/appScroller': { getAppScroller: () => null },
      '@/lib/imageSequence': { createPagedSequence: () => null },
      '@/lib/masonry': masonry,
      '@/lib/overlay': { useMounted: () => true },
      '@/lib/resource': { useResource: () => ({}) },
      '@/lib/tabPaneVisibility': paneVisibility,
      '@/lib/utils': { cn: () => '' },
    },
  });
  return { harness, Grid };
}

test('retained search cards are inert only while a different page is rendering', () => {
  let retained;
  const { harness, Grid } = gridFixture((next) => (retained ??= next));
  const render = (page, id) => {
    const tree = harness.render(() => Grid({ page, images: [{ id }], listKey: 'pony' }));
    return findElement(tree, (node) => node.props?.['data-masonry-grid']).props;
  };
  assert.ok(!render(1, 17).inert);
  assert.ok(!render(1, 17).inert, 'refreshing the current page must not steal focus');
  const pending = render(2, 92);
  assert.equal(pending.children[0].props['data-masonry-id'], 17);
  assert.equal(pending.inert, true);
  retained = undefined;
  assert.ok(!render(2, 92).inert);
});

test('a concealed or boxless grid releases its height and drops every leaver without waiting for fades', async () => {
  const { harness, Grid } = gridFixture();
  const flags = new Set(['data-tab-pane', 'data-tab-pane-active', 'data-tab-pane-done']);
  const grid = {
    parentElement: { hasAttribute: (name) => flags.has(name) },
    hasAttribute: () => false,
    closest: () => null,
    children: [],
    style: { minHeight: '600px', setProperty: (key, value) => (grid.style[key] = value) },
    getBoundingClientRect() {
      assert.equal(flags.has('data-tab-pane-done'), false, 'never lay out the concealed pane');
      return { width: 0 };
    },
    get offsetHeight() {
      assert.fail('no layout flush without geometry');
    },
  };
  const render = async (images) => {
    const tree = harness.render(() => Grid({ images }));
    const list = findElement(tree, (node) => node.props?.['data-masonry-grid']);
    grid.children = list.props.children;
    list.props.ref.current = grid;
    await harness.effects();
    return list.props.children.length;
  };
  const all = [1, 2, 3, 4].map((id) => ({ id }));
  await render(all);
  for (const remaining of [all.slice(0, 2), all.slice(0, 1)]) {
    assert.ok((await render(remaining)) > remaining.length);
    assert.equal(await render(remaining), remaining.length);
    assert.equal(grid.style.minHeight, '');
    for (const [key, value] of Object.entries(masonry.masonryLayout(remaining).grid)) {
      assert.equal(grid.style[key], value);
    }
    flags.delete('data-tab-pane-done');
  }
  harness.dispose();
});

test('a skipped cascade in a retained pane never measures or queries its next page', async () => {
  const harness = createReactHarness();
  const { useStaggerGridOn } = loadTsModule('lib/motion/grid.ts', {
    fallbackProxy: true,
    overrides: {
      react: harness.react,
      '@/lib/appearance': { useMotionTier: () => 'standard', useEntranceMotion: () => true },
      '@/lib/tabPaneVisibility': paneVisibility,
    },
  });
  let hidden = true;
  const root = {
    hasAttribute: (name) => hidden && name === 'data-tab-pane',
    querySelector() {
      assert.ok(hidden);
      return {};
    },
    querySelectorAll() {
      assert.fail('never scan a skipped or previously settled page');
    },
  };
  for (const page of [1, 2]) {
    harness.render(() => useStaggerGridOn({ current: root }, '.image-card', [page]));
    await harness.effects();
    hidden = false;
  }
  harness.dispose();
});

// --- keys ------------------------------------------------------------------------------------

test('the server’s seeds and the client’s resources build one key', () => {
  assert.equal(
    catalogue.homeFeed.keyOf({ page: 3, sort: 'score', fp: 'safe|-|d|-|' }),
    homeFeedKey(3, 'score', 'safe|-|d|-|'),
  );
  assert.equal(catalogue.featuredImage.keyOf({ contentFilter: 'developer' }), featuredKey('developer'));
  assert.equal(catalogue.featuredImage.keyOf({ contentFilter: 'safe' }), featuredKey('safe'));
  assert.notEqual(featuredKey('safe'), featuredKey('developer'));
});

// --- decision 15 adapters --------------------------------------------------------------------

test('本站讨论: a page of ids with PicPony’s counts, read from /api/v1', async () => {
  let asked;
  env.setFetch(async (url) => {
    asked = new URL(String(url), 'https://app.invalid');
    return json({
      images: [
        { image_id: 922467, comment_count: 3, last_commented_at: '2026-09-23T06:01:48Z' },
        { image_id: 3898930, comment_count: 1, last_commented_at: '2026-09-22T06:01:48Z' },
      ],
      total: 248,
      total_pages: 5,
    });
  });
  const page = await gallery.getDiscussedImages(2);
  assert.equal(asked.pathname, '/api/v1/images/discussed');
  assert.equal(asked.searchParams.get('limit'), '50');
  assert.equal(asked.searchParams.get('page'), '2');
  assert.deepEqual(
    page.images.map((row) => [row.imageId, row.comments]),
    [
      [922467, 3],
      [3898930, 1],
    ],
  );
  assert.equal(page.total, 248);
  assert.equal(page.totalPages, 5);
  env.setFetch(async () => json({ error: { code: 'UNAVAILABLE', message: '服务不可用' } }, { status: 503 }));
  await assert.rejects(gallery.getDiscussedImages(1), ApiError, 'a refusal is a failure, not an empty page');
});

test('PicPony comment counts: one POST per page', async () => {
  let body;
  env.setFetch(async (url, init) => {
    body = JSON.parse(init.body);
    assert.equal(new URL(String(url), 'https://app.invalid').pathname, '/api/v1/images/comment-counts');
    assert.equal(init.method, 'POST');
    return json({ counts: { 1: 2, 3: 4 } });
  });
  assert.deepEqual(await gallery.getBatchCommentCounts([1, 2, 3]), { 1: 2, 3: 4 });
  assert.deepEqual(body, { image_ids: [1, 2, 3] });
  assert.deepEqual(await gallery.getBatchCommentCounts([]), {}, 'nothing to ask, nothing sent');
});

// --- lib/feed.server.ts ----------------------------------------------------------------------

test('direct details never serialize restricted records, even for a privileged browsing cookie', async () => {
  const { readImageDetailSeed } = await import('@/lib/detail.server');
  clearBlockFiltersMemo();
  const rules = blockFiltersFixture();
  const rows = { 71: ['pony', ' EXPLICIT '], 72: ['suggestive'], 73: ['safe', 'pony'], 74: [], 75: ['pony'] };
  env.setFetch(async (url) => {
    const { pathname } = new URL(String(url));
    if (pathname.endsWith('/filters/block-tags')) return json(rules);
    if (pathname.endsWith('/dictionary/translations')) return json({ translations: {} });
    const id = Number(pathname.split('/').at(-1));
    if (!rows[id]) return json({}, { status: 404 });
    return json({
      image: { id, tags: rows[id], view_url: RAW, representations: { large: RAW }, description: 'private' },
    });
  });
  for (const fp of [undefined, 'spoilers|-|d|-|', 'developer|-|d|-|']) {
    assert.deepEqual(await readImageDetailSeed(71, fp), { id: 71, requiredFilter: 'developer' });
    assert.deepEqual(await readImageDetailSeed(72, fp), { id: 72, requiredFilter: 'spoilers' });
    assert.deepEqual(await readImageDetailSeed(74, fp), { id: 74, requiredFilter: 'unrated' });
    assert.deepEqual(await readImageDetailSeed(75, fp), { id: 75, requiredFilter: 'unrated' });
  }
  assert.equal((await readImageDetailSeed(73)).image.view_url, RAW);
  assert.equal(await readImageDetailSeed(73, 'safe|-|d|-|pony'), null);
  assert.equal(await readImageDetailSeed(73, 'unmirrorable'), null);
  assert.equal((await readImageDetailSeed(76)).image, null, '404 is distinct from a gate');
  rules.filters.safe.push('pony');
  clearBlockFiltersMemo();
  assert.deepEqual(await readImageDetailSeed(73), { id: 73, requiredFilter: 'spoilers' });
  clearBlockFiltersMemo();
});

test('detail warmups need verified eligibility, not cached profile fields or local flags', async () => {
  const { canWarmDetail } = await import('@/lib/detailAccess');
  const token = 'detail-account';
  const user = { birthday: '1990-01-01', developer_access: { active: true } };
  const verify = async (data) => {
    catalogue.sessionUser.write({ token }, { kind: 'ok', user: data, checkedAt: 1 });
    await new Promise((resolve) => env.window.requestAnimationFrame(resolve));
  };
  const explicit = { tags: ['explicit'] };
  const suggestive = { tags: ['suggestive'] };
  env.localStorage.setItem(LS_KEYS.developer, 'true');
  env.localStorage.setItem(LS_KEYS.contentFilter, 'developer');
  assert.equal(canWarmDetail({ tags: ['safe'] }), true);
  assert.equal(canWarmDetail({}), false);
  assert.equal(canWarmDetail(explicit), false);
  env.localStorage.setItem(LS_KEYS.userInfo, JSON.stringify({ token, ...user }));
  assert.equal(canWarmDetail(explicit), false, 'before /me');
  await verify({ ...user, developer_access: { active: false } });
  assert.equal(canWarmDetail(explicit), false);
  await verify({ ...user, developer_access: { active: true, maintenance_expires_at: '2001-01-01T00:00:00Z' } });
  assert.equal(canWarmDetail(explicit), false, 'a grant cached before its expiry cannot still warm media');
  await verify(user);
  assert.equal(canWarmDetail(explicit), true);
  env.localStorage.setItem(LS_KEYS.contentFilter, 'spoilers');
  assert.equal(canWarmDetail(explicit), false);
  assert.equal(canWarmDetail(suggestive), true);
  await verify({ ...user, birthday: '2020-01-01' });
  assert.equal(canWarmDetail(suggestive), false);
  await verify({ ...user, birthday: null });
  assert.equal(canWarmDetail(suggestive), false);
  await verify(user);
  env.localStorage.setItem(LS_KEYS.contentFilter, 'safe');
  assert.equal(canWarmDetail(suggestive), false);
  env.localStorage.setItem(LS_KEYS.contentFilter, 'developer');
  env.localStorage.removeItem(LS_KEYS.userInfo);
  assert.equal(canWarmDetail(explicit), false, 'logout must seal a cached picture');
});

test('the featured seed is anonymous, keyed like the resource, and carries the document’s verdict', async () => {
  clearBlockFiltersMemo();
  const reads = [];
  env.setFetch(async (url, init) => {
    const target = new URL(String(url));
    if (target.pathname === '/api/v1/filters/block-tags') return json(blockFiltersFixture());
    reads.push(target);
    assert.equal(target.searchParams.get('key'), null, 'no user key reaches a shared server read');
    assert.ok(init?.signal, 'bounded by the document’s wait');
    return json({
      image: { id: 9, tags: ['pony', 'guitar'], representations: { large: RAW }, view_url: RAW },
    });
  });
  const plain = await feedServer.readFeatured('safe|-|d|-|');
  assert.equal(plain.key, featuredKey('safe'));
  assert.equal(plain.data.id, 9);
  assert.equal(plain.hidden, false);
  const hiding = await feedServer.readFeatured('safe|-|d|-|guitar');
  assert.equal(hiding.hidden, true, 'the fingerprint’s hidden tags withhold it');
  assert.equal(reads.length, 1, 'one upstream read per content filter, shared');
  const developer = await feedServer.readFeatured('developer|-|d|-|');
  assert.equal(developer.key, featuredKey('developer'));
  assert.equal(reads.at(-1).searchParams.get('filter_id'), '56027', 'developer mode reads through its own filter');
  const unknown = await feedServer.readFeatured('unmirrorable');
  assert.equal(unknown.hidden, true, 'a device whose hidden tags the server cannot see gets no picture from it');
  assert.equal(plain.data.representations.large, RAW, 'the shared memo entry keeps canonical derpicdn URLs');
});

test('the feed seed reads the page in the address, and only a bounded range of them', async () => {
  clearBlockFiltersMemo();
  const pages = [];
  env.setFetch(async (url) => {
    const target = new URL(String(url));
    if (String(url).includes('/api/v1/filters/block-tags')) return json(blockFiltersFixture());
    if (String(url).includes('/api/v1/image-blocklist')) return json(publicBlacklistPage([]));
    pages.push(target.searchParams.get('page'));
    return json({ total: 500, images: [{ id: 1, representations: {}, view_url: '' }] });
  });
  const seed = await feedServer.readHomeFeed('safe|-|d|-|', 'created_at', 3);
  assert.equal(pages.at(-1), '3');
  assert.equal(seed.key.startsWith('created_at:3:'), true);
  assert.equal(
    await feedServer.readHomeFeed('safe|-|d|-|', 'created_at', 21),
    null,
    'past the seeded range the client reads',
  );
  assert.equal(await feedServer.readHomeFeed('safe|-|d|-|', 'created_at', 0), null);
});

// --- lib/mediaSize.ts, lib/mediaSizeStore.ts ------------------------------------------------

test('unified mediaSize selectors pick consistent renditions across gallery, detail, stage, micro and share', () => {
  const reps = {
    thumb_tiny: 'https://derpicdn.net/img/1/thumb_tiny.png',
    thumb_small: 'https://derpicdn.net/img/1/thumb_small.png',
    thumb: 'https://derpicdn.net/img/1/thumb.png',
    small: 'https://derpicdn.net/img/1/small.png',
    medium: 'https://derpicdn.net/img/1/medium.png',
    large: 'https://derpicdn.net/img/1/large.png',
    full: 'https://derpicdn.net/img/1/full.png',
  };
  const pic = {
    id: 1,
    name: 'pic.png',
    format: 'png',
    width: 2400,
    height: 1600,
    size: 4 * 1024 * 1024,
    view_url: reps.full,
    representations: reps,
  };

  assert.equal(mediaSize.parseGalleryImageSize('small'), 'small');
  assert.equal(mediaSize.parseGalleryImageSize('medium'), 'medium');
  assert.equal(mediaSize.parseGalleryImageSize('invalid'), 'medium');
  assert.equal(mediaSize.parseDetailImageSize('medium'), 'medium');
  assert.equal(mediaSize.parseDetailImageSize('large'), 'large');
  assert.equal(mediaSize.parseDetailImageSize('invalid'), 'large');
  assert.equal(mediaSize.parseSlideshowImageSize('medium'), 'medium');
  assert.equal(mediaSize.parseSlideshowImageSize('large'), 'large');
  assert.equal(mediaSize.parseSlideshowImageSize('full'), 'large');
  assert.equal(mediaSize.parseDetailVideoSize('follow'), 'follow');
  assert.equal(mediaSize.parseDetailVideoSize('medium'), 'medium');
  assert.equal(mediaSize.parseDetailVideoSize('large'), 'large');
  assert.equal(mediaSize.parseDetailVideoSize('full'), 'full');
  assert.equal(mediaSize.parseDetailVideoSize('invalid'), 'follow');
  assert.equal(mediaSize.resolveDetailVideoSize('follow', 'medium'), 'medium');
  assert.equal(mediaSize.resolveDetailVideoSize('follow', 'large'), 'large');
  assert.equal(mediaSize.resolveDetailVideoSize('full', 'medium'), 'full');
  assert.equal(mediaSize.resolveDetailVideoSize('full', 'large'), 'full');
  assert.equal(mediaSize.resolveDetailVideoSize('medium', 'large'), 'medium');

  /* Gallery still sources */
  assert.equal(mediaSize.galleryStillSource(pic, 'small'), reps.small);
  assert.equal(mediaSize.galleryStillSource(pic, 'medium'), reps.medium);

  /* Animated gallery cards respect the gallery size cap */
  const gif = { ...pic, format: 'gif', animated: true };
  assert.equal(
    mediaSize.galleryImageSource(gif, { animated: true, targetWidth: 600, size: 'small' }),
    reps.small,
    'small caps animated renditions at small',
  );
  assert.equal(
    mediaSize.galleryImageSource(gif, { animated: true, targetWidth: 900, size: 'medium' }),
    reps.medium,
    'medium caps animated renditions at medium',
  );

  /* Video cards & stage / detail video */
  assert.equal(mediaSize.galleryVideoSource(pic), reps.small);
  assert.equal(mediaSize.stageImageSource(pic), reps.large);
  assert.equal(mediaSize.stageVideoSource(pic), reps.medium);
  assert.equal(mediaSize.microImageSource(pic), reps.thumb);
  assert.equal(mediaSize.shareImageSource(reps), reps.small);
  assert.equal(mediaSize.originalMediaSource(pic), reps.full);
  assert.equal(mediaSize.detailVideoSource(pic, 'medium'), reps.medium);
  assert.equal(mediaSize.detailVideoSource(pic, 'large'), reps.large);
  assert.equal(mediaSize.detailVideoSource(pic, 'full'), reps.full);

  /* Detail image sizes, including oversized protection in default large mode */
  assert.equal(mediaSize.detailImageSource(pic, 'medium'), reps.medium);
  assert.equal(mediaSize.detailImageSource(pic, 'large'), reps.large);

  const huge = { ...pic, size: 20 * 1024 * 1024, width: 9000, height: 6000 };
  assert.equal(mediaSize.detailImageSource(huge, 'large'), reps.medium, 'default large protects against >16MB/>40MP');
  assert.equal(
    mediaSize.slideshowImageSource(huge),
    reps.large,
    'slides use the requested size even for large originals',
  );
  assert.equal(mediaSize.slideshowImageSource(gif, 'medium'), reps.medium);

  /* mediaFacts forwards detailSize and independent detailVideoSize cleanly */
  assert.equal(detail.mediaFacts(pic, { detailSize: 'medium' }).imageSrc, reps.medium);
  assert.equal(detail.mediaFacts(pic, { detailSize: 'large' }).imageSrc, reps.large);
  const webmPic = { ...pic, format: 'webm' };
  assert.equal(detail.mediaFacts(webmPic).videoSrc, reps.large, 'default follow + large plays large video');
  assert.equal(
    detail.mediaFacts(webmPic, { detailSize: 'medium', detailVideoSize: 'follow' }).videoSrc,
    reps.medium,
    'follow tracks detailSize=medium',
  );
  assert.equal(
    detail.mediaFacts(webmPic, { detailSize: 'large', detailVideoSize: 'full' }).videoSrc,
    reps.full,
    'independent video full overrides detailSize=large',
  );
  assert.equal(
    detail.mediaFacts(webmPic, { detailSize: 'large', detailVideoSize: 'medium' }).videoSrc,
    reps.medium,
    'independent video medium overrides detailSize=large',
  );

  /* Shared format, video and animation detection in lib/mediaSize.ts */
  assert.equal(mediaSize.imageFormatOf(pic), 'PNG');
  assert.equal(mediaSize.imageFormatOf(gif), 'GIF');
  assert.equal(mediaSize.imageFormatOf(webmPic), 'WEBM');
  assert.equal(
    mediaSize.imageFormatOf({ representations: { thumb: 'https://derpicdn.net/img/1/thumb.webm' } }),
    'WEBM',
  );
  assert.equal(mediaSize.imageFormatOf(null), 'UNKNOWN');
  assert.equal(mediaSize.isVideoImage(webmPic), true);
  assert.equal(mediaSize.isVideoImage(pic), false);
  assert.equal(mediaSize.isAnimatedImage(gif), true);
  assert.equal(mediaSize.isAnimatedImage({ format: 'apng' }), true);
  assert.equal(mediaSize.isAnimatedImage(webmPic), false);
  assert.equal(mediaSize.isAnimatedImage(pic), false);

  /* Direct standard-slot lookup: no cross-slot fallback; `full` also accepts `view_url`; hidden records return '' */
  const viewOnly = { id: 2, format: 'png', view_url: 'https://derpicdn.net/img/view/2026/1/1/2.png' };
  assert.equal(mediaSize.originalMediaSource(viewOnly), viewOnly.view_url);
  assert.equal(mediaSize.detailVideoSource(viewOnly, 'full'), viewOnly.view_url);
  assert.equal(mediaSize.detailImageSource(viewOnly, 'large'), '');
  assert.equal(mediaSize.galleryStillSource(viewOnly, 'medium'), '');
  assert.equal(mediaSize.galleryVideoSource({ id: 3, format: 'webm', representations: { large: reps.large } }), '');
  assert.equal(mediaSize.microImageSource({ id: 4, format: 'png' }), '');
  assert.equal(mediaSize.shareImageSource({ thumb: reps.thumb }), '');
});

test('mediaSizeStore persists independent device-only media sizes and mirrors cookies for SSR', () => {
  assert.equal(mediaSizeStore.readGalleryImageSize(), 'medium');
  assert.equal(mediaSizeStore.readDetailImageSize(), 'large');
  assert.equal(mediaSizeStore.readDetailVideoSize(), 'follow');

  mediaSizeStore.changeGalleryImageSize('small');
  mediaSizeStore.changeDetailImageSize('medium');
  mediaSizeStore.changeDetailVideoSize('full');
  assert.equal(mediaSizeStore.readSlideshowImageSize(), 'large');
  mediaSizeStore.changeSlideshowImageSize('medium');
  assert.equal(env.localStorage.getItem(LS_KEYS.slideshowImageSize), 'medium');
  assert.equal(env.cookies.get(COOKIE_KEYS.slideshowImageSize), 'medium');
  assert.equal(env.localStorage.getItem(LS_KEYS.galleryImageSize), 'small');
  assert.equal(env.localStorage.getItem(LS_KEYS.detailImageSize), 'medium');
  assert.equal(env.localStorage.getItem(LS_KEYS.detailVideoSize), 'full');
  assert.equal(mediaSizeStore.readGalleryImageSize(), 'small');
  assert.equal(mediaSizeStore.readDetailImageSize(), 'medium');
  assert.equal(mediaSizeStore.readDetailVideoSize(), 'full');
  assert.equal(env.cookies.get(COOKIE_KEYS.galleryImageSize), 'small');
  assert.equal(env.cookies.get(COOKIE_KEYS.detailImageSize), 'medium');
  assert.equal(env.cookies.get(COOKIE_KEYS.detailVideoSize), 'full');

  /* Resetting back to defaults clears storage and expires the SSR mirror cookie */
  mediaSizeStore.changeGalleryImageSize('medium');
  mediaSizeStore.changeDetailImageSize('large');
  mediaSizeStore.changeDetailVideoSize('follow');
  assert.equal(mediaSizeStore.readSlideshowImageSize(), 'medium');
  mediaSizeStore.changeSlideshowImageSize('large');
  assert.equal(env.localStorage.getItem(LS_KEYS.slideshowImageSize), null);
  assert.equal(env.cookies.has(COOKIE_KEYS.slideshowImageSize), false);
  assert.equal(env.localStorage.getItem(LS_KEYS.galleryImageSize), null);
  assert.equal(env.localStorage.getItem(LS_KEYS.detailImageSize), null);
  assert.equal(env.localStorage.getItem(LS_KEYS.detailVideoSize), null);
  assert.equal(mediaSizeStore.readGalleryImageSize(), 'medium');
  assert.equal(mediaSizeStore.readDetailImageSize(), 'large');
  assert.equal(mediaSizeStore.readDetailVideoSize(), 'follow');
  assert.equal(env.cookies.has(COOKIE_KEYS.galleryImageSize), false);
  assert.equal(env.cookies.has(COOKIE_KEYS.detailImageSize), false);
  assert.equal(env.cookies.has(COOKIE_KEYS.detailVideoSize), false);
});

test('mediaSizeStore syncs cross-tab storage events and mirrors SSR cookies without duplicate writes', () => {
  let notifications = 0;
  const unsubscribe = mediaSizeStore.subscribeMediaSize(() => {
    notifications += 1;
  });
  try {
    env.localStorage.setItem(LS_KEYS.galleryImageSize, 'small');
    env.window.dispatchEvent({ type: 'storage', key: LS_KEYS.galleryImageSize });
    assert.equal(notifications, 1);
    assert.equal(env.cookies.get(COOKIE_KEYS.galleryImageSize), 'small', 'storage event mirrors cookie immediately');
    assert.equal(mediaSizeStore.readGalleryImageSize(), 'small');

    env.localStorage.setItem(LS_KEYS.detailImageSize, 'medium');
    env.window.dispatchEvent({ type: 'storage', key: LS_KEYS.detailImageSize });
    assert.equal(notifications, 2);
    assert.equal(env.cookies.get(COOKIE_KEYS.detailImageSize), 'medium');
    assert.equal(mediaSizeStore.readDetailImageSize(), 'medium');

    env.localStorage.setItem(LS_KEYS.detailVideoSize, 'full');
    env.window.dispatchEvent({ type: 'storage', key: LS_KEYS.detailVideoSize });
    assert.equal(notifications, 3);
    assert.equal(env.cookies.get(COOKIE_KEYS.detailVideoSize), 'full');
    assert.equal(mediaSizeStore.readDetailVideoSize(), 'full');

    env.localStorage.setItem(LS_KEYS.slideshowImageSize, 'medium');
    env.window.dispatchEvent({ type: 'storage', key: LS_KEYS.slideshowImageSize });
    assert.equal(notifications, 4);
    assert.equal(env.cookies.get(COOKIE_KEYS.slideshowImageSize), 'medium');
    assert.equal(mediaSizeStore.readSlideshowImageSize(), 'medium');

    env.window.dispatchEvent({ type: 'storage', key: 'unrelated_key' });
    assert.equal(notifications, 4, 'unrelated storage keys do not notify subscribers');

    env.localStorage.clear();
    env.window.dispatchEvent({ type: 'storage', key: null });
    assert.equal(notifications, 5);
    assert.equal(env.cookies.has(COOKIE_KEYS.slideshowImageSize), false, 'clear expires slideshow cookie');
    assert.equal(mediaSizeStore.readSlideshowImageSize(), 'large');
    assert.equal(env.cookies.has(COOKIE_KEYS.galleryImageSize), false, 'clear expires gallery cookie');
    assert.equal(env.cookies.has(COOKIE_KEYS.detailImageSize), false, 'clear expires detail cookie');
    assert.equal(env.cookies.has(COOKIE_KEYS.detailVideoSize), false, 'clear expires detail video cookie');
    assert.equal(mediaSizeStore.readGalleryImageSize(), 'medium');
    assert.equal(mediaSizeStore.readDetailImageSize(), 'large');
    assert.equal(mediaSizeStore.readDetailVideoSize(), 'follow');
  } finally {
    unsubscribe();
  }
});

test('mediaSizeStore falls back cleanly on corrupt localStorage values and expires stale cookies', () => {
  mediaSizeStore.changeGalleryImageSize('small');
  mediaSizeStore.changeDetailImageSize('medium');
  mediaSizeStore.changeDetailVideoSize('medium');
  assert.equal(env.cookies.get(COOKIE_KEYS.galleryImageSize), 'small');
  assert.equal(env.cookies.get(COOKIE_KEYS.detailImageSize), 'medium');
  assert.equal(env.cookies.get(COOKIE_KEYS.detailVideoSize), 'medium');

  env.localStorage.setItem(LS_KEYS.galleryImageSize, 'ultra');
  env.localStorage.setItem(LS_KEYS.detailImageSize, '4k');
  env.localStorage.setItem(LS_KEYS.detailVideoSize, '8k');
  assert.equal(mediaSizeStore.readGalleryImageSize(), 'medium');
  assert.equal(mediaSizeStore.readDetailImageSize(), 'large');
  assert.equal(mediaSizeStore.readDetailVideoSize(), 'follow');
  assert.equal(env.cookies.has(COOKIE_KEYS.galleryImageSize), false);
  assert.equal(env.cookies.has(COOKIE_KEYS.detailImageSize), false);
  assert.equal(env.cookies.has(COOKIE_KEYS.detailVideoSize), false);
});

test('mediaSizeStore keeps in-memory fallback values when localStorage throws', () => {
  const original = globalThis.localStorage;
  const blocked = {
    getItem() {
      throw new Error('SecurityError');
    },
    setItem() {
      throw new Error('SecurityError');
    },
    removeItem() {
      throw new Error('SecurityError');
    },
  };
  try {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: blocked });
    assert.equal(mediaSizeStore.readGalleryImageSize(), 'medium');
    assert.equal(mediaSizeStore.readDetailImageSize(), 'large');
    assert.equal(mediaSizeStore.readDetailVideoSize(), 'follow');

    mediaSizeStore.changeGalleryImageSize('small');
    mediaSizeStore.changeDetailImageSize('medium');
    mediaSizeStore.changeDetailVideoSize('medium');
    assert.equal(mediaSizeStore.readGalleryImageSize(), 'small', 'gallery choice survives disabled storage');
    assert.equal(mediaSizeStore.readDetailImageSize(), 'medium', 'detail choice survives disabled storage');
    assert.equal(mediaSizeStore.readDetailVideoSize(), 'medium', 'detail video choice survives disabled storage');
    assert.equal(env.cookies.get(COOKIE_KEYS.galleryImageSize), 'small');
    assert.equal(env.cookies.get(COOKIE_KEYS.detailImageSize), 'medium');
    assert.equal(env.cookies.get(COOKIE_KEYS.detailVideoSize), 'medium');

    /* QuotaExceededError: getItem still returns null while setItem throws */
    const quotaFull = {
      getItem: () => null,
      setItem() {
        throw new Error('QuotaExceededError');
      },
      removeItem() {},
    };
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: quotaFull });
    mediaSizeStore.changeGalleryImageSize('small');
    mediaSizeStore.changeDetailImageSize('medium');
    mediaSizeStore.changeDetailVideoSize('full');
    mediaSizeStore.changeSlideshowImageSize('medium');
    assert.equal(mediaSizeStore.readSlideshowImageSize(), 'medium', 'slideshow choice survives quota failure');
    assert.equal(mediaSizeStore.readGalleryImageSize(), 'small', 'gallery choice survives quota failure');
    assert.equal(mediaSizeStore.readDetailImageSize(), 'medium', 'detail choice survives quota failure');
    assert.equal(mediaSizeStore.readDetailVideoSize(), 'full', 'detail video choice survives quota failure');

    mediaSizeStore.resetMediaSizeStoreForTests();
    assert.equal(mediaSizeStore.readSlideshowImageSize(), 'large');
    assert.equal(mediaSizeStore.readGalleryImageSize(), 'medium');
    assert.equal(mediaSizeStore.readDetailImageSize(), 'large');
    assert.equal(mediaSizeStore.readDetailVideoSize(), 'follow');
  } finally {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: original });
  }
});

test('FadeInImage keys FadeInImageInner on unoptimized so mode flips reset ladder and cache', () => {
  const cache = new Map();
  const makeHarness = (route = (src) => src) => {
    const harness = createReactHarness();
    const react = {
      ...harness.react,
      createElement: (type, props, ...children) => {
        const { key, ...rest } = props ?? {};
        return harness.jsx(type, children.length > 0 ? { ...rest, children } : rest, key);
      },
      startTransition: (fn) => fn(),
      useEffectEvent: (fn) => fn,
    };
    const { default: FadeInImage } = loadTsModule('components/FadeInImage.tsx', {
      resolveImports: false,
      globals: { window: { clearTimeout, location: { origin: 'https://example.org' } } },
      overrides: {
        react,
        'react/jsx-runtime': harness.jsxRuntime,
        'next/image': { default: 'Image' },
        '@/components/icons/shell': { MdBrokenImage: 'MdBrokenImage' },
        '@/lib/imageLoader': loader,
        '@/lib/mediaSizeContext': { useMediaUrl: () => route },
        '@/lib/loadedImages': {
          forgetLoadedImageSrc() {},
          getLoadedImageSrc: (key) => cache.get(key),
          loadedImageKey: (rawUrl, optimized) => `${optimized ? 'o' : 'd'}:${rawUrl}`,
          rememberLoadedImageSrc() {},
        },
        '@/lib/mediaSize': mediaSize,
        '@/components/LoadingIndicator': { MediaLoadingPlaceholder: 'MediaLoadingPlaceholder' },
        '@/lib/spring': { SPRING_MS: { defaultEffects: 200 } },
        '@/lib/appearance': { MOTION_SPEED_SCALE: { slow: 1.4 } },
        '@/lib/overlay': { useMounted: () => true },
        '@/lib/icons': { ICON: { standard: 24 } },
        '@/lib/utils': { cn: (...parts) => parts.filter(Boolean).join(' ') },
      },
    });
    return { harness, FadeInImage };
  };

  /* Seed an optimized cache entry for RAW (`unoptimized: false`). */
  cache.set(`o:${RAW}`, '/_next/image?url=cached');

  const h1 = makeHarness();
  const optimizedEl = h1.FadeInImage({ src: RAW, alt: 'pony', unoptimized: false });
  const directEl = h1.FadeInImage({ src: RAW, alt: 'pony', unoptimized: true });
  const staticEl = h1.FadeInImage({ src: { src: '/a.png', width: 10, height: 10 }, alt: 'static' });

  assert.equal(optimizedEl.key, `${RAW}:o`);
  assert.equal(directEl.key, `${RAW}:d`);
  assert.equal(staticEl.key, 'static:o');
  const poster = h1.FadeInImage({ src: RAW.replace('medium.png', 'thumb.gif'), alt: '' });
  assert.equal(poster.props.unoptimized, true);

  /* Rendering inner optimized hits the optimized cache; remounting unoptimized drops it and goes direct. */
  const optimizedImg = findElement(
    h1.harness.render(() => optimizedEl.type(optimizedEl.props)),
    (node) => node.type === 'Image',
  );
  assert.equal(optimizedImg.props.src, '/_next/image?url=cached');
  assert.equal(optimizedImg.props.onError, undefined, 'Next would replay a failed SSR request');
  optimizedImg.props.onErrorCapture();
  const fallback = findElement(
    h1.harness.render(() => optimizedEl.type(optimizedEl.props)),
    (node) => node.type === 'Image',
  );
  assert.equal(fallback.props.unoptimized, true, 'a stale cached candidate must not restart the optimizer');
  assert.equal(fallback.props.src, RAW);

  const h2 = makeHarness();
  const directImg = findElement(
    h2.harness.render(() => directEl.type(directEl.props)),
    (node) => node.type === 'Image',
  );
  assert.equal(directImg.props.unoptimized, true);
  assert.equal(directImg.props.src, RAW);

  const origin = RAW.replace('medium.png', 'large.gif');
  const relative = origin.replace('https://derpicdn.net', '/api/media');
  cache.set(`d:${relative}`, 'https://example.org' + relative);
  const h3 = makeHarness(() => relative);
  const el = h3.FadeInImage({ src: origin, alt: '', accelerate: true, unoptimized: true });
  const show = () =>
    findElement(
      h3.harness.render(() => el.type(el.props)),
      (n) => n.type === 'Image',
    );
  show().props.onErrorCapture();
  assert.equal(show().props.src, origin, 'the failed absolute currentSrc already spent the relay attempt');
});
