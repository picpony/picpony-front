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

const env = installBrowserEnv();

const loader = await import('@/lib/imageLoader.ts');
const mediaSize = await import('@/lib/mediaSize.ts');
const mediaSizeStore = await import('@/lib/mediaSizeStore.ts');
const detailFinalSource = await import('@/lib/detailFinalSource.ts');
const detail = await import('@/lib/detail.ts');
const { describeImage } = await import('@/lib/imageDescription.ts');
const { descriptionTeaser } = await import('@/lib/plainText.ts');
const { isWithheldBy } = await import('@/lib/imageFilters.ts');
const masonry = await import('@/lib/masonry.ts');
const { featuredKey, homeFeedKey } = await import('@/lib/feedKeys.ts');
const gallery = await import('@/lib/api/gallery.ts');
const { ApiError } = await import('@/lib/api/errors.ts');
const { DEFAULT_BLOCK_FILTERS } = await import('@/lib/blockFilters.ts');
const catalogue = await import('@/lib/resources.ts');
const feedServer = await import('@/lib/feed.server.ts');
const { clearBlockFiltersMemo } = await import('@/lib/blockFilters.server.ts');
const { COOKIE_KEYS, IMAGE_WORKER_BASE, IMAGE_CDN_BASE, LS_KEYS } = await import('@/lib/constants.ts');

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

test('the first attempt is the optimizer on the raw URL, line-free, so it cannot mismatch at hydration', () => {
  assert.equal(loader.OPTIMIZER_ACTIVE, true, 'outside development the optimizer is live');
  const first = loader.createInitialAttempt(RAW, { line: 'cdn' });
  assert.deepEqual(
    { url: first.url, optimized: first.optimized, delayMs: first.delayMs, giveUp: first.giveUp },
    { url: RAW, optimized: true, delayMs: 0, giveUp: false },
    'no worker or CDN wrapper reaches the optimizer (R8-026)',
  );
  const direct = loader.createInitialAttempt(RAW, { line: 'cdn', optimize: false });
  assert.equal(direct.optimized, false);
  assert.equal(
    direct.url,
    `${IMAGE_CDN_BASE}${encodeURIComponent(RAW)}`,
    'an unoptimized start takes the server’s line',
  );
});

test('an optimizer failure is not retried on the same URL: it goes browser-direct on the visitor’s line', () => {
  const next = loader.resolveNextAttempt(RAW, loader.createInitialAttempt(RAW), true);
  assert.equal(next.optimized, false);
  assert.equal(next.delayMs, 0, 'a different URL needs no wait');
  assert.ok(next.url.startsWith(IMAGE_WORKER_BASE) && next.url.endsWith('&_thumb=1'), next.url);
});

test('every retry waits: a beat on the worker, an exponential backoff on the direct line, then a give-up', () => {
  let attempt = loader.createInitialAttempt(RAW, { optimize: false, line: 'picpony' });
  attempt = loader.resolveNextAttempt(RAW, attempt);
  assert.equal(attempt.tier, 0);
  assert.ok(attempt.delayMs >= 300 && attempt.delayMs <= 500, `worker retry waits a beat (${attempt.delayMs})`);
  assert.match(attempt.url, /retry=\d+/, 'and busts the cached failure');
  attempt = loader.resolveNextAttempt(RAW, attempt);
  assert.ok(attempt.tier === 1 || attempt.tier === 2, 'then steps down a line');
  if (attempt.tier === 1) {
    attempt = loader.resolveNextAttempt(RAW, attempt);
    attempt = loader.resolveNextAttempt(RAW, attempt);
  }
  assert.equal(attempt.tier, 2);
  const waits = [];
  let guard = 0;
  while (!attempt.giveUp && guard++ < 20) {
    attempt = loader.resolveNextAttempt(RAW, attempt);
    if (!attempt.giveUp) waits.push(attempt.delayMs);
  }
  assert.ok(attempt.giveUp, 'the ladder ends');
  assert.equal(waits.length, 4, 'four direct retries');
  for (let i = 1; i < waits.length; i += 1) {
    assert.ok(waits[i] > waits[i - 1] * 1.1, `the backoff grows (${waits.join(', ')})`);
  }
  assert.ok(waits[0] >= 375 && waits.at(-1) <= 8_000 * 1.25, 'bounded: half a second to eight');
  assert.equal(loader.resolveNextAttempt(RAW, attempt), attempt, 'a given-up attempt stays given up');
});

test('the backoff is jittered and capped', () => {
  for (let n = 1; n <= 12; n += 1) {
    const ms = loader.backoffDelay(n);
    const base = Math.min(8_000, 500 * 2 ** (n - 1));
    assert.ok(ms >= base * 0.75 && ms <= base * 1.25, `${n}: ${ms}`);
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
  assert.equal(loader.pickRendition(reps, 749, 421, 256), reps.thumb, '250px wide is within 10% of 256');
  assert.equal(loader.pickRendition(reps, 749, 421, 256 * 1.5), reps.medium);
  /* Portrait: `small` is a 320×240 box, so a tall picture gets narrower there than in `thumb`. */
  assert.equal(loader.renditionWidth('small', 600, 800), 180);
  assert.equal(loader.renditionWidth('thumb', 600, 800), 188);
  assert.equal(loader.pickRendition(reps, 600, 800, 256), reps.medium);
  assert.equal(loader.pickRendition({ thumb: reps.thumb }, 3000, 2000, 900), reps.thumb, 'the largest there is');
  assert.equal(loader.renditionWidth('medium', 300, 200), 300, 'never upscaled past the original');
});

test('line URLs unwrap to the raw Derpibooru URL', () => {
  const wrapped = `${IMAGE_WORKER_BASE}${encodeURIComponent(RAW)}&_thumb=1`;
  assert.equal(loader.getRawImageUrl(wrapped), RAW);
  assert.equal(loader.getRawImageUrl(`${IMAGE_CDN_BASE}${encodeURIComponent(RAW)}`), RAW);
  assert.equal(loader.getRawImageUrl(`${RAW}?retry=123`), RAW);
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

// --- keys ------------------------------------------------------------------------------------

test('the server’s seeds and the client’s resources build one key', () => {
  assert.equal(
    catalogue.homeFeed.keyOf({ page: 3, sort: 'score', fp: 'safe|-|d|-|' }),
    homeFeedKey(3, 'score', 'safe|-|d|-|'),
  );
  assert.equal(catalogue.featuredImage.keyOf({ contentFilter: 'developer' }), featuredKey(undefined, 'developer'));
  assert.notEqual(
    catalogue.featuredImage.keyOf({ apiKey: 'k', contentFilter: 'safe' }),
    featuredKey(undefined, 'safe'),
    'a keyed read never lands on the anonymous seed',
  );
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
  assert.equal(plain.key, featuredKey(undefined, 'safe'));
  assert.equal(plain.data.id, 9);
  assert.equal(plain.hidden, false);
  const hiding = await feedServer.readFeatured('safe|-|d|-|guitar');
  assert.equal(hiding.hidden, true, 'the fingerprint’s hidden tags withhold it');
  assert.equal(reads.length, 1, 'one upstream read per content filter, shared');
  const developer = await feedServer.readFeatured('developer|-|d|-|');
  assert.equal(developer.key, featuredKey(undefined, 'developer'));
  assert.equal(reads.at(-1).searchParams.get('filter_id'), '56027', 'developer mode reads through its own filter');
  const unknown = await feedServer.readFeatured('unmirrorable');
  assert.equal(unknown.hidden, true, 'a device whose hidden tags the server cannot see gets no picture from it');
  const lined = feedServer.featuredOnImageLine(plain, 'cdn');
  assert.ok(lined.data.representations.large.startsWith(IMAGE_CDN_BASE));
  assert.equal(plain.data.representations.large, RAW, 'the shared memo entry is never rewritten');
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

// --- lib/mediaSize.ts, lib/mediaSizeStore.ts, lib/detailFinalSource.ts -----------------------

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
  assert.equal(mediaSize.parseGalleryImageSize('large'), 'large');
  assert.equal(mediaSize.parseGalleryImageSize('invalid'), 'medium');
  assert.equal(mediaSize.parseDetailImageSize('medium'), 'medium');
  assert.equal(mediaSize.parseDetailImageSize('full'), 'full');
  assert.equal(mediaSize.parseDetailImageSize('invalid'), 'large');

  /* Gallery still & optimizer bypass */
  assert.equal(mediaSize.galleryStillSource(pic, 'small'), reps.small);
  assert.equal(mediaSize.galleryStillSource(pic, 'medium'), reps.medium);
  assert.equal(mediaSize.galleryStillSource(pic, 'large'), reps.large);
  assert.equal(mediaSize.shouldBypassGalleryOptimizer(false, 'small'), false);
  assert.equal(mediaSize.shouldBypassGalleryOptimizer(false, 'medium'), false);
  assert.equal(mediaSize.shouldBypassGalleryOptimizer(false, 'large'), true);
  assert.equal(mediaSize.shouldBypassGalleryOptimizer(true, 'medium'), true);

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
  assert.equal(
    mediaSize.galleryImageSource(gif, { animated: true, targetWidth: 1000, size: 'large' }),
    reps.large,
    'large allows animated renditions up to large',
  );

  /* Video cards & stage / detail video */
  assert.equal(mediaSize.galleryVideoSource(pic, 'small'), reps.small);
  assert.equal(mediaSize.galleryVideoSource(pic, 'medium'), reps.small);
  assert.equal(mediaSize.galleryVideoSource(pic, 'large'), reps.medium);
  assert.equal(mediaSize.stageImageSource(pic), reps.large);
  assert.equal(mediaSize.stageVideoSource(pic), reps.medium);
  assert.equal(mediaSize.microImageSource(pic), reps.thumb);
  assert.equal(mediaSize.shareImageSource(reps), reps.small);
  assert.equal(mediaSize.originalMediaSource(pic), reps.full);

  /* Detail image sizes, including oversized protection in default large mode vs explicit full */
  assert.equal(mediaSize.detailImageSource(pic, 'medium'), reps.medium);
  assert.equal(mediaSize.detailImageSource(pic, 'large'), reps.large);
  assert.equal(mediaSize.detailImageSource(pic, 'full'), reps.full);

  const huge = { ...pic, size: 20 * 1024 * 1024, width: 9000, height: 6000 };
  assert.equal(mediaSize.detailImageSource(huge, 'large'), reps.medium, 'default large protects against >16MB/>40MP');
  assert.equal(
    mediaSize.detailImageSource(huge, 'full'),
    reps.full,
    'explicit full honors original even for huge files',
  );

  /* mediaFacts forwards detailSize cleanly */
  assert.equal(detail.mediaFacts(pic, { detailSize: 'medium' }).imageSrc, reps.medium);
  assert.equal(detail.mediaFacts(pic, { detailSize: 'large' }).imageSrc, reps.large);
  assert.equal(detail.mediaFacts(pic, { detailSize: 'full' }).imageSrc, reps.full);
  assert.equal(detail.mediaFacts({ ...pic, format: 'webm' }, { detailSize: 'full' }).videoSrc, reps.full);

  /* Detail finals always bypass /_next/image (derivatives and full originals alike) */
  assert.equal(detailFinalSource.shouldBypassImageOptimization(reps.large), true);
  assert.equal(detailFinalSource.shouldBypassImageOptimization(reps.full), true);
  assert.equal(detailFinalSource.isDetailFinalOptimized(reps.full), false);

  /* Partial rows lacking higher/lower renditions still resolve through complete fallback chains */
  const onlyLarge = { id: 2, format: 'webm', representations: { large: reps.large } };
  assert.equal(mediaSize.galleryVideoSource(onlyLarge, 'small'), reps.large);
  assert.equal(mediaSize.galleryVideoSource(onlyLarge, 'medium'), reps.large);

  /* Smaller originals lacking medium/large fall back to full rather than low-res small/thumb */
  const smallOriginal = {
    id: 5,
    format: 'png',
    representations: { small: reps.small, thumb: reps.thumb, full: reps.full },
  };
  assert.equal(mediaSize.detailImageSource(smallOriginal, 'large'), reps.full);
  assert.equal(mediaSize.detailImageSource(smallOriginal, 'medium'), reps.full);
  assert.equal(mediaSize.detailVideoSource({ ...smallOriginal, format: 'webm' }, 'large'), reps.full);
  assert.equal(
    mediaSize.detailVideoSource(
      { id: 6, format: 'webm', representations: { thumb: reps.thumb, full: reps.full } },
      'medium',
    ),
    reps.full,
  );

  const onlyThumb = { id: 3, format: 'png', representations: { thumb: reps.thumb } };
  assert.equal(mediaSize.detailImageSource(onlyThumb, 'medium'), reps.thumb);
  assert.equal(mediaSize.detailImageSource(onlyThumb, 'large'), reps.thumb);
  assert.equal(mediaSize.detailImageSource(onlyThumb, 'full'), reps.thumb);
  assert.equal(mediaSize.detailVideoSource({ ...onlyThumb, format: 'webm' }, 'large'), reps.thumb);

  const onlyThumbTinyVideo = { id: 4, format: 'webm', representations: { thumb_tiny: reps.thumb_tiny } };
  assert.equal(mediaSize.detailVideoSource(onlyThumbTinyVideo, 'medium'), reps.thumb_tiny);
  assert.equal(mediaSize.detailVideoSource(onlyThumbTinyVideo, 'large'), reps.thumb_tiny);
  assert.equal(mediaSize.detailVideoSource(onlyThumbTinyVideo, 'full'), reps.thumb_tiny);
});

test('mediaSizeStore persists device-only gallery/detail sizes and mirrors cookies for SSR', () => {
  assert.equal(mediaSizeStore.readGalleryImageSize(), 'medium');
  assert.equal(mediaSizeStore.readDetailImageSize(), 'large');

  mediaSizeStore.changeGalleryImageSize('large');
  mediaSizeStore.changeDetailImageSize('full');
  assert.equal(env.localStorage.getItem(LS_KEYS.galleryImageSize), 'large');
  assert.equal(env.localStorage.getItem(LS_KEYS.detailImageSize), 'full');
  assert.equal(mediaSizeStore.readGalleryImageSize(), 'large');
  assert.equal(mediaSizeStore.readDetailImageSize(), 'full');
  assert.equal(env.cookies.get(COOKIE_KEYS.galleryImageSize), 'large');
  assert.equal(env.cookies.get(COOKIE_KEYS.detailImageSize), 'full');

  /* Resetting back to defaults clears storage and expires the SSR mirror cookie */
  mediaSizeStore.changeGalleryImageSize('medium');
  mediaSizeStore.changeDetailImageSize('large');
  assert.equal(env.localStorage.getItem(LS_KEYS.galleryImageSize), null);
  assert.equal(env.localStorage.getItem(LS_KEYS.detailImageSize), null);
  assert.equal(mediaSizeStore.readGalleryImageSize(), 'medium');
  assert.equal(mediaSizeStore.readDetailImageSize(), 'large');
  assert.equal(env.cookies.has(COOKIE_KEYS.galleryImageSize), false);
  assert.equal(env.cookies.has(COOKIE_KEYS.detailImageSize), false);
});

test('mediaSizeStore syncs cross-tab storage events and mirrors SSR cookies without duplicate writes', () => {
  let notifications = 0;
  const unsubscribe = mediaSizeStore.subscribeMediaSize(() => {
    notifications += 1;
  });
  try {
    env.localStorage.setItem(LS_KEYS.galleryImageSize, 'large');
    env.window.dispatchEvent({ type: 'storage', key: LS_KEYS.galleryImageSize });
    assert.equal(notifications, 1);
    assert.equal(env.cookies.get(COOKIE_KEYS.galleryImageSize), 'large', 'storage event mirrors cookie immediately');
    assert.equal(mediaSizeStore.readGalleryImageSize(), 'large');

    env.localStorage.setItem(LS_KEYS.detailImageSize, 'medium');
    env.window.dispatchEvent({ type: 'storage', key: LS_KEYS.detailImageSize });
    assert.equal(notifications, 2);
    assert.equal(env.cookies.get(COOKIE_KEYS.detailImageSize), 'medium');
    assert.equal(mediaSizeStore.readDetailImageSize(), 'medium');

    env.window.dispatchEvent({ type: 'storage', key: 'unrelated_key' });
    assert.equal(notifications, 2, 'unrelated storage keys do not notify subscribers');

    env.localStorage.clear();
    env.window.dispatchEvent({ type: 'storage', key: null });
    assert.equal(notifications, 3);
    assert.equal(env.cookies.has(COOKIE_KEYS.galleryImageSize), false, 'clear expires gallery cookie');
    assert.equal(env.cookies.has(COOKIE_KEYS.detailImageSize), false, 'clear expires detail cookie');
    assert.equal(mediaSizeStore.readGalleryImageSize(), 'medium');
    assert.equal(mediaSizeStore.readDetailImageSize(), 'large');
  } finally {
    unsubscribe();
  }
});

test('mediaSizeStore falls back cleanly on corrupt localStorage values and expires stale cookies', () => {
  mediaSizeStore.changeGalleryImageSize('large');
  mediaSizeStore.changeDetailImageSize('full');
  assert.equal(env.cookies.get(COOKIE_KEYS.galleryImageSize), 'large');
  assert.equal(env.cookies.get(COOKIE_KEYS.detailImageSize), 'full');

  env.localStorage.setItem(LS_KEYS.galleryImageSize, 'ultra');
  env.localStorage.setItem(LS_KEYS.detailImageSize, '4k');
  assert.equal(mediaSizeStore.readGalleryImageSize(), 'medium');
  assert.equal(mediaSizeStore.readDetailImageSize(), 'large');
  assert.equal(env.cookies.has(COOKIE_KEYS.galleryImageSize), false);
  assert.equal(env.cookies.has(COOKIE_KEYS.detailImageSize), false);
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

    mediaSizeStore.changeGalleryImageSize('large');
    mediaSizeStore.changeDetailImageSize('full');
    assert.equal(mediaSizeStore.readGalleryImageSize(), 'large', 'gallery choice survives disabled storage');
    assert.equal(mediaSizeStore.readDetailImageSize(), 'full', 'detail choice survives disabled storage');
    assert.equal(env.cookies.get(COOKIE_KEYS.galleryImageSize), 'large');
    assert.equal(env.cookies.get(COOKIE_KEYS.detailImageSize), 'full');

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
    assert.equal(mediaSizeStore.readGalleryImageSize(), 'small', 'gallery choice survives quota failure');
    assert.equal(mediaSizeStore.readDetailImageSize(), 'medium', 'detail choice survives quota failure');

    mediaSizeStore.resetMediaSizeStoreForTests();
    assert.equal(mediaSizeStore.readGalleryImageSize(), 'medium');
    assert.equal(mediaSizeStore.readDetailImageSize(), 'large');
  } finally {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: original });
  }
});

test('FadeInImage keys FadeInImageInner on unoptimized and proxyThumb so mode flips reset ladder and cache', () => {
  const cache = new Map();
  const makeHarness = () => {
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
      overrides: {
        react,
        'react/jsx-runtime': harness.jsxRuntime,
        'next/image': { default: 'Image' },
        '@/components/icons/shell': { MdBrokenImage: 'MdBrokenImage' },
        '@/lib/imageLoader': loader,
        '@/lib/loadedImages': {
          forgetLoadedImageSrc() {},
          getLoadedImageSrc: (key) => cache.get(key),
          loadedImageKey: (rawUrl, optimized, opts) =>
            `${optimized ? 'o' : 'd'}:${opts?.proxyThumb ? 't' : 'n'}:${rawUrl}`,
          rememberLoadedImageSrc() {},
        },
        '@/lib/mediaSize': mediaSize,
        '@/components/LoadingIndicator': { MediaLoadingPlaceholder: 'MediaLoadingPlaceholder' },
        '@/lib/spring': { SPRING_MS: { defaultEffects: 200 } },
        '@/lib/appearance': { MOTION_SPEED_SCALE: { slow: 1.4 } },
        '@/components/ImageLineProvider': { useSsrImageLine: () => 'picpony' },
        '@/lib/overlay': { useMounted: () => true },
        '@/lib/route': { isImageForced: () => false, resolveImageLine: () => 'picpony' },
        '@/lib/icons': { ICON: { standard: 24 } },
        '@/lib/utils': { cn: (...parts) => parts.filter(Boolean).join(' ') },
      },
    });
    return { harness, FadeInImage };
  };

  /* Seed an optimized cache entry for RAW under medium mode (`unoptimized: false, proxyThumb: true`). */
  cache.set(`o:t:${RAW}`, '/_next/image?url=cached');

  const h1 = makeHarness();
  const mediumEl = h1.FadeInImage({ src: RAW, alt: 'pony', unoptimized: false, proxyThumb: true });
  const largeEl = h1.FadeInImage({ src: RAW, alt: 'pony', unoptimized: true, proxyThumb: false });
  const animMediumEl = h1.FadeInImage({ src: RAW, alt: 'pony', unoptimized: true, proxyThumb: true });
  const staticEl = h1.FadeInImage({ src: { src: '/a.png', width: 10, height: 10 }, alt: 'static' });

  assert.equal(mediumEl.key, `${RAW}:o:t`);
  assert.equal(largeEl.key, `${RAW}:d:n`);
  assert.equal(animMediumEl.key, `${RAW}:d:t`);
  assert.equal(staticEl.key, 'static:o:n');

  /* Rendering inner under medium hits the optimized cache; remounting under large drops it and omits `_thumb=1`. */
  const mediumImg = findElement(
    h1.harness.render(() => mediumEl.type(mediumEl.props)),
    (node) => node.type === 'Image',
  );
  assert.equal(mediumImg.props.src, '/_next/image?url=cached');

  const h2 = makeHarness();
  const largeImg = findElement(
    h2.harness.render(() => largeEl.type(largeEl.props)),
    (node) => node.type === 'Image',
  );
  assert.equal(largeImg.props.unoptimized, true);
  assert.equal(largeImg.props.src, `${IMAGE_WORKER_BASE}${encodeURIComponent(RAW)}`);

  /* Animated medium vs large on the same src toggles `_thumb=1`. */
  const h3 = makeHarness();
  const animMediumImg = findElement(
    h3.harness.render(() => animMediumEl.type(animMediumEl.props)),
    (node) => node.type === 'Image',
  );
  assert.equal(animMediumImg.props.unoptimized, true);
  assert.equal(animMediumImg.props.src, `${IMAGE_WORKER_BASE}${encodeURIComponent(RAW)}&_thumb=1`);
});
