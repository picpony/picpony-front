/**
 * Video & media compatibility contracts (P0-4, P0-5, P2-2, ReportsTab WebM poster, PicDetail IME Escape):
 * - WebM codec probing (`supportsWebmVideo`), SSR safety, and caching
 * - Exact Derpicdn `.mp4` twin and `.gif` poster derivation
 * - Skipping `wsrv.nl` (tier 1) for `.webm`/`.mp4` video URLs in `lib/imageLoader.ts`
 * - `mediaFacts` MP4/poster resolution and `DetailVideo` runtime codec-error fallback
 * - Component contracts across `ImageCard`, `ImageCardVideo`, `FeaturedBanner`, `PicDetail`,
 *   `FolderSlideshow`, `app/upload/page.tsx`, and `ReportsTab`
 */
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
import { installBrowserEnv, readRepoFile } from '../helpers/env.mjs';
import { createReactHarness, createTsLoader, loadTsModule } from '../helpers/vmLoader.mjs';

requireTypeStripping('videoCompat.test');

const env = installBrowserEnv();

const loader = await import('@/lib/imageLoader.ts');
const mediaSize = await import('@/lib/mediaSize.ts');
const videoFormat = await import('@/lib/videoFormat.ts');
const detail = await import('@/lib/detail.ts');
const { IMAGE_CDN_BASE, IMAGE_WORKER_BASE, LS_KEYS } = await import('@/lib/constants.ts');

const RAW_WEBM = 'https://derpicdn.net/img/2026/1/1/3940885/medium.webm';
const RAW_MP4 = 'https://derpicdn.net/img/2026/1/1/3940885/medium.mp4';
const RAW_THUMB_WEBM = 'https://derpicdn.net/img/2026/1/1/3940885/thumb.webm';
const RAW_THUMB_GIF = 'https://derpicdn.net/img/2026/1/1/3940885/thumb.gif';
const RAW_PNG = 'https://derpicdn.net/img/2026/1/1/3940885/medium.png';

beforeEach(() => {
  env.reset();
});

after(() => {
  env.restore();
});

function loadVideoFormatWithCanPlay(canPlayType) {
  let createCalls = 0;
  const load = createTsLoader({
    jsx: false,
    globals: canPlayType
      ? {
          document: {
            createElement(tag) {
              createCalls += 1;
              assert.equal(tag, 'video');
              return { canPlayType };
            },
          },
        }
      : {},
  });
  return { mod: load('lib/videoFormat.ts'), getCreateCalls: () => createCalls };
}

test('supportsWebmVideo returns true during SSR and caches browser codec probes', () => {
  /* SSR: no document global -> defaults to true so server markup matches hydration. */
  const ssr = loadVideoFormatWithCanPlay(null);
  assert.equal(ssr.mod.supportsWebmVideo(), true);

  /* iOS/iPadOS Safari 16.4–17.3: no WebM support at all. */
  const ios16 = loadVideoFormatWithCanPlay(() => '');
  assert.equal(ios16.mod.supportsWebmVideo(), false);
  assert.equal(ios16.mod.supportsWebmVideo(), false);
  assert.equal(ios16.getCreateCalls(), 1, 'probe result must be cached');

  /* macOS Safari 16.4–17.3: VP9+Opus supported, VP8+Vorbis missing -> routes to MP4. */
  const macos16 = loadVideoFormatWithCanPlay((mime) => (mime.includes('opus') ? 'probably' : ''));
  assert.equal(macos16.mod.supportsWebmVideo(), false);
  assert.equal(macos16.getCreateCalls(), 1);

  /* Chrome, Firefox >= 115, Safari >= 17.4: both codecs supported -> keeps WebM. */
  const modern = loadVideoFormatWithCanPlay((mime) =>
    mime.includes('vp9, opus') || mime.includes('vp8, vorbis') ? 'probably' : '',
  );
  assert.equal(modern.mod.supportsWebmVideo(), true);
  assert.equal(modern.getCreateCalls(), 1);
});

test('derpiMp4Url rewrites only Derpicdn .webm URLs and skips wsrv.nl', () => {
  assert.equal(videoFormat.derpiMp4Url(RAW_WEBM, { raw: true }), RAW_MP4);
  assert.equal(
    videoFormat.derpiMp4Url(`${IMAGE_WORKER_BASE}${encodeURIComponent(RAW_WEBM)}#t=0.1`, { raw: true }),
    RAW_MP4,
  );
  assert.equal(
    videoFormat.derpiMp4Url(`${IMAGE_CDN_BASE}${encodeURIComponent(RAW_WEBM)}&retry=42`, { raw: true }),
    RAW_MP4,
  );
  assert.equal(
    videoFormat.derpiMp4Url('https://derpicdn.net/img/view/2026/1/1/3940885__safe_pony.webm', { raw: true }),
    'https://derpicdn.net/img/view/2026/1/1/3940885__safe_pony.mp4',
  );

  /* Image line re-application: picpony wraps, cdn skips wsrv.nl to direct, direct stays raw. */
  assert.equal(
    videoFormat.derpiMp4Url(RAW_WEBM, { line: 'picpony' }),
    `${IMAGE_WORKER_BASE}${encodeURIComponent(RAW_MP4)}`,
  );
  assert.equal(videoFormat.derpiMp4Url(RAW_WEBM, { line: 'cdn' }), RAW_MP4);
  assert.equal(videoFormat.derpiMp4Url(RAW_WEBM, { line: 'direct' }), RAW_MP4);

  /* Non-Derpicdn, blob:, non-webm, and spoofing URLs are never rewritten. */
  for (const invalid of [
    '',
    null,
    undefined,
    RAW_MP4,
    RAW_PNG,
    'blob:https://picpony.top/1234-5678',
    'https://example.com/img/video.webm',
    'https://derpicdn.net.evil.com/img/2026/1/1/1/full.webm',
    'http://derpicdn.net/img/2026/1/1/1/full.webm',
  ]) {
    assert.equal(videoFormat.derpiMp4Url(invalid), null, String(invalid));
  }
});

test('derpiVideoPosterUrl picks the first thumb*.webm derivative and never swaps full.webm', () => {
  /* Normal video: thumb.webm -> thumb.gif. */
  assert.equal(
    videoFormat.derpiVideoPosterUrl(
      {
        representations: {
          thumb: `${IMAGE_WORKER_BASE}${encodeURIComponent(RAW_THUMB_WEBM)}`,
          thumb_small: 'https://derpicdn.net/img/2026/1/1/3940885/thumb_small.webm',
          thumb_tiny: 'https://derpicdn.net/img/2026/1/1/3940885/thumb_tiny.webm',
        },
      },
      { raw: true },
    ),
    RAW_THUMB_GIF,
  );

  /* Tiny video (like Derpibooru #3853083): thumb is full.webm -> skips to thumb_small.gif. */
  assert.equal(
    videoFormat.derpiVideoPosterUrl(
      {
        representations: {
          thumb: 'https://derpicdn.net/img/2026/1/1/3853083/full.webm',
          thumb_small: 'https://derpicdn.net/img/2026/1/1/3853083/thumb_small.webm',
          thumb_tiny: 'https://derpicdn.net/img/2026/1/1/3853083/thumb_tiny.webm',
        },
      },
      { raw: true },
    ),
    'https://derpicdn.net/img/2026/1/1/3853083/thumb_small.gif',
  );

  /* Only thumb_tiny is a generated derivative -> thumb_tiny.gif. */
  assert.equal(
    videoFormat.derpiVideoPosterUrl(
      {
        representations: {
          thumb: 'https://derpicdn.net/img/2026/1/1/1/full.webm',
          thumb_small: 'https://derpicdn.net/img/2026/1/1/1/full.webm',
          thumb_tiny: 'https://derpicdn.net/img/2026/1/1/1/thumb_tiny.webm',
        },
      },
      { raw: true },
    ),
    'https://derpicdn.net/img/2026/1/1/1/thumb_tiny.gif',
  );

  /* All full.webm -> null (full.gif is 404 on Derpicdn). */
  assert.equal(
    videoFormat.derpiVideoPosterUrl({
      representations: {
        thumb: 'https://derpicdn.net/img/2026/1/1/1/full.webm',
        thumb_small: 'https://derpicdn.net/img/2026/1/1/1/full.webm',
        thumb_tiny: 'https://derpicdn.net/img/2026/1/1/1/full.webm',
      },
    }),
    null,
  );

  /* Still images and non-Derpicdn URLs return null. */
  assert.equal(
    videoFormat.derpiVideoPosterUrl({ representations: { thumb: 'https://derpicdn.net/img/1/thumb.png' } }),
    null,
  );
  assert.equal(
    videoFormat.derpiVideoPosterUrl({ representations: { thumb: 'https://example.com/img/1/thumb.webm' } }),
    null,
  );

  /* GIF posters CAN travel through wsrv.nl (tier 1). */
  assert.equal(
    videoFormat.derpiVideoPosterUrl({ representations: { thumb: RAW_THUMB_WEBM } }, { line: 'cdn' }),
    `${IMAGE_CDN_BASE}${encodeURIComponent(RAW_THUMB_GIF)}`,
  );
});

test('buildVideoSources orders webm/mp4 by codec support and strips wsrv.nl', () => {
  const webmFirst = videoFormat.buildVideoSources(RAW_WEBM, 'webm', { preferWebm: true, line: 'cdn' });
  assert.deepEqual(webmFirst, [
    { src: RAW_WEBM, type: 'video/webm' },
    { src: RAW_MP4, type: 'video/mp4' },
  ]);

  const mp4First = videoFormat.buildVideoSources(RAW_WEBM, 'webm', { preferWebm: false, line: 'picpony' });
  assert.deepEqual(mp4First, [
    { src: `${IMAGE_WORKER_BASE}${encodeURIComponent(RAW_MP4)}`, type: 'video/mp4' },
    { src: `${IMAGE_WORKER_BASE}${encodeURIComponent(RAW_WEBM)}`, type: 'video/webm' },
  ]);

  /* Non-Derpicdn or already-MP4 URLs emit a single source without fabricating .mp4. */
  assert.deepEqual(videoFormat.buildVideoSources('https://cdn.example/clip.webm', 'webm', { preferWebm: false }), [
    { src: 'https://cdn.example/clip.webm', type: 'video/webm' },
  ]);
  assert.deepEqual(videoFormat.buildVideoSources(RAW_MP4, 'mp4', { line: 'cdn' }), [
    { src: RAW_MP4, type: 'video/mp4' },
  ]);
});

test('lib/imageLoader skips wsrv.nl (tier 1) for .webm/.mp4 videos while keeping it for images/GIFs', () => {
  assert.equal(loader.isVideoMediaUrl(RAW_WEBM), true);
  assert.equal(loader.isVideoMediaUrl(`${RAW_MP4}#t=0.1`), true);
  assert.equal(loader.isVideoMediaUrl(`${IMAGE_CDN_BASE}${encodeURIComponent(RAW_WEBM)}`), true);
  assert.equal(loader.isVideoMediaUrl(RAW_THUMB_GIF), false);
  assert.equal(loader.isVideoMediaUrl(RAW_PNG), false);

  /* buildImageUrl tier 1 steps straight to direct for videos, preserves wsrv.nl for images/GIFs. */
  assert.equal(loader.buildImageUrl(RAW_WEBM, 1), RAW_WEBM);
  assert.equal(loader.buildImageUrl(RAW_MP4, 1), RAW_MP4);
  assert.equal(loader.buildImageUrl(RAW_THUMB_GIF, 1), `${IMAGE_CDN_BASE}${encodeURIComponent(RAW_THUMB_GIF)}`);
  assert.equal(loader.buildImageUrl(RAW_PNG, 1), `${IMAGE_CDN_BASE}${encodeURIComponent(RAW_PNG)}`);

  /* Initial attempt on cdn line starts at tier 2 (direct) for video. */
  const videoInit = loader.createInitialAttempt(RAW_WEBM, { line: 'cdn', optimize: false });
  assert.equal(videoInit.tier, 2);
  assert.equal(videoInit.url, RAW_WEBM);

  /* Worker failover skips tier 1 (wsrv.nl) even when useCdn is enabled. */
  localStorage.setItem(LS_KEYS.useCdn, 'true');
  localStorage.setItem(LS_KEYS.usePicponyProxy, 'true');
  let attempt = loader.createInitialAttempt(RAW_WEBM, { line: 'picpony', optimize: false });
  assert.equal(attempt.tier, 0);
  attempt = loader.resolveNextAttempt(RAW_WEBM, attempt);
  assert.equal(attempt.tier, 0, 'first retry stays in place on worker');
  attempt = loader.resolveNextAttempt(RAW_WEBM, attempt);
  assert.equal(attempt.tier, 2, 'video steps straight from worker to direct, skipping wsrv.nl');
  assert.ok(attempt.url.startsWith(RAW_WEBM));
  assert.equal(attempt.url.includes('wsrv.nl'), false);

  /* A legacy tier 1 attempt for a video immediately steps to tier 2 without retrying wsrv.nl. */
  const fromLegacyCdn = loader.resolveNextAttempt(RAW_WEBM, {
    url: `${IMAGE_CDN_BASE}${encodeURIComponent(RAW_WEBM)}`,
    optimized: false,
    tier: 1,
    retries: 0,
    giveUp: false,
    delayMs: 0,
  });
  assert.equal(fromLegacyCdn.tier, 2);
  assert.ok(fromLegacyCdn.url.startsWith(RAW_WEBM));

  /* Forced `cdn` policy: videos step to direct while images remain forced on wsrv.nl. */
  const forcedLoad = createTsLoader({
    jsx: false,
    globals: {
      window: {
        __picponyRoutePolicy: { api: 'auto', image: 'cdn' },
        setTimeout,
        clearTimeout,
      },
      localStorage: { getItem: () => null },
    },
  });
  const forcedRoute = forcedLoad('lib/route.ts');
  forcedRoute.ensureRoutePolicy();
  const forcedLoader = forcedLoad('lib/imageLoader.ts');
  assert.equal(forcedLoader.toCurrentImageLine(RAW_WEBM), RAW_WEBM);
  assert.equal(forcedLoader.toCurrentImageLine(RAW_MP4), RAW_MP4);
  assert.equal(forcedLoader.toCurrentImageLine(RAW_THUMB_GIF), `${IMAGE_CDN_BASE}${encodeURIComponent(RAW_THUMB_GIF)}`);
  const forcedStart = forcedLoader.createInitialAttempt(RAW_WEBM, { line: 'picpony', optimize: false });
  const forcedSnapped = forcedLoader.resolveNextAttempt(RAW_WEBM, forcedStart);
  assert.equal(forcedSnapped.tier, 2);
  assert.ok(forcedSnapped.url.startsWith(RAW_WEBM));
});

test('mediaFacts exposes poster and MP4 resolution without SSR hydration drift', () => {
  const sample = {
    id: 3940885,
    name: 'clip.webm',
    format: 'webm',
    width: 1280,
    height: 720,
    view_url: 'https://derpicdn.net/img/view/2026/1/1/3940885.webm',
    representations: {
      full: 'https://derpicdn.net/img/2026/1/1/3940885/full.webm',
      large: 'https://derpicdn.net/img/2026/1/1/3940885/large.webm',
      medium: RAW_WEBM,
      small: 'https://derpicdn.net/img/2026/1/1/3940885/small.webm',
      tall: 'https://derpicdn.net/img/2026/1/1/3940885/tall.webm',
      thumb: RAW_THUMB_WEBM,
      thumb_small: 'https://derpicdn.net/img/2026/1/1/3940885/thumb_small.webm',
      thumb_tiny: 'https://derpicdn.net/img/2026/1/1/3940885/thumb_tiny.webm',
    },
  };

  /* SSR default (`preferWebm` omitted -> true) keeps canonical .webm and exposes poster + .mp4 fallback. */
  const ssrFacts = detail.mediaFacts(sample, { line: 'direct' });
  assert.equal(ssrFacts.isVideo, true);
  assert.equal(ssrFacts.videoSrc, RAW_WEBM);
  assert.equal(ssrFacts.videoFallbackSrc, RAW_MP4);
  assert.equal(ssrFacts.videoPosterSrc, RAW_THUMB_GIF);

  /* Client non-WebM (`preferWebm: false`) resolves videoSrc directly to .mp4. */
  const safari16Facts = detail.mediaFacts(sample, { preferWebm: false, line: 'direct' });
  assert.equal(safari16Facts.videoSrc, RAW_MP4);
  assert.equal(safari16Facts.videoPosterSrc, RAW_THUMB_GIF);
});

test('DetailVideo retries fallbackSrc once on codec error (code 3/4) and attaches posterSrc', () => {
  const harness = createReactHarness();
  const { default: DetailVideo } = loadTsModule('components/DetailVideo.tsx', {
    resolveImports: false,
    overrides: {
      react: { ...harness.react, startTransition: (cb) => cb() },
      'react/jsx-runtime': harness.jsxRuntime,
      'next/image': { default: 'Image' },
      './LoadingIndicator': { MediaLoadingPlaceholder: 'MediaLoadingPlaceholder' },
      './ErrorRetry': { default: 'ErrorRetry' },
      '@/lib/hero/geometry': { getHeroMediaPreviewSizes: () => '' },
      '@/lib/hero/constants': { HERO_PREVIEW_FALLBACK_MS: 1000 },
      '@/lib/spring': { SPRING_MS: { defaultEffects: 200 } },
      '@/lib/appearance': { MOTION_SPEED_SCALE: { slow: 1.4 } },
      '@/lib/utils': { cn: (...values) => values.filter(Boolean).join(' ') },
    },
    globals: {
      window: { setTimeout: () => 1, clearTimeout() {} },
      HTMLMediaElement: { HAVE_CURRENT_DATA: 2 },
    },
  });

  const props = {
    imageId: 3940885,
    finalSrc: RAW_WEBM,
    fallbackSrc: RAW_MP4,
    posterSrc: RAW_THUMB_GIF,
    alt: 'video',
    style: {},
    heroActive: false,
  };

  let tree = harness.render(() => DetailVideo(props));
  let video = tree.props.children.filter(Boolean).find((node) => node.type === 'video');
  assert.equal(video.props.src, RAW_WEBM);
  assert.equal(video.props.poster, RAW_THUMB_GIF);

  /* MEDIA_ERR_SRC_NOT_SUPPORTED (4) switches once to the MP4 fallback without showing failure. */
  video.props.onError({ currentTarget: { error: { code: 4 } } });
  tree = harness.render(() => DetailVideo(props));
  video = tree.props.children.filter(Boolean).find((node) => node.type === 'video');
  assert.equal(video.props.src, RAW_MP4);
  assert.equal(
    tree.props.children
      .filter(Boolean)
      .some((node) => node.type === 'div' && node.props?.children?.type === 'ErrorRetry'),
    false,
  );

  /* A second codec error after falling back to MP4 gives up and shows ErrorRetry. */
  video.props.onError({ currentTarget: { error: { code: 4 } } });
  tree = harness.render(() => DetailVideo(props));
  const retryBox = tree.props.children
    .filter(Boolean)
    .find((node) => node.type === 'div' && node.props?.children?.type === 'ErrorRetry');
  assert.ok(retryBox, 'second error after MP4 fallback renders ErrorRetry');
  assert.match(
    retryBox.props.className,
    /\bbg-surface-container-low\b/,
    'failure overlay paints opaque surface over direct-load poster preview',
  );
});

test('prepareImageHeroStep uses GIF poster (never .webm) for offscreen video steps', () => {
  const heroMedia = loadTsModule('lib/hero/media.ts', {
    jsx: false,
    resolveImports: false,
    overrides: {
      '@/lib/detail': {
        cancelOtherBackgroundImageDetailPrefetch() {},
        prefetchImageDetail() {},
      },
      './constants': { HERO_GALLERY_ANCHOR_SELECTOR: 'a' },
      '@/lib/appearance': { motionTier: () => 'standard' },
      '@/lib/imageLoader': {
        isVideoMediaUrl: loader.isVideoMediaUrl,
        toCurrentImageLine: (u) => u,
      },
      '@/lib/mediaSize': mediaSize,
      '@/lib/videoFormat': {
        derpiVideoPosterUrl: (img) => videoFormat.derpiVideoPosterUrl(img, { raw: true }),
      },
      './dom': {
        findImageHeroThumbnail: () => null,
        getHeroRect: () => null,
        getVisualMedia: () => null,
        isAnimatedVisualSource: () => false,
        isVolatileVisualMedia: () => false,
        normalizeHeroSrc: (src) => src || '',
      },
      './frameCache': {
        captureHeroFrame: () => null,
        isHeroFrameAlive: () => false,
      },
    },
    globals: {
      HTMLVideoElement: class {},
    },
  });

  const normalStep = heroMedia.prepareImageHeroStep({
    id: 3940885,
    format: 'webm',
    width: 1280,
    height: 720,
    representations: {
      full: 'https://derpicdn.net/img/2026/1/1/3940885/full.webm',
      medium: RAW_WEBM,
      thumb: RAW_THUMB_WEBM,
    },
  });
  assert.equal(normalStep.mediaType, 'image');
  assert.equal(normalStep.previewSrc, RAW_THUMB_GIF);

  const fullOnlyStep = heroMedia.prepareImageHeroStep({
    id: 1,
    format: 'webm',
    width: 320,
    height: 240,
    representations: {
      full: 'https://derpicdn.net/img/2026/1/1/1/full.webm',
      thumb: 'https://derpicdn.net/img/2026/1/1/1/full.webm',
      thumb_small: 'https://derpicdn.net/img/2026/1/1/1/full.webm',
      thumb_tiny: 'https://derpicdn.net/img/2026/1/1/1/full.webm',
    },
  });
  assert.equal(fullOnlyStep.mediaType, 'image');
  assert.equal(fullOnlyStep.previewSrc, '', 'never hands full.webm or full.gif to offscreen image preview');
});

test('component video & IME compatibility contracts are wired at all target call sites', () => {
  const picDetail = readRepoFile('components/PicDetail.tsx');
  assert.match(picDetail, /!isImeEvent\(event\)/, 'P0-3 IME Escape guard');
  assert.match(
    picDetail,
    /heroSeed\.mediaType === 'image' && isVideoMediaUrl\(heroSeed\.previewSrc\)/,
    'PicDetail ignores video URLs when heroSeed.mediaType is image so facts.videoPosterSrc is not shadowed',
  );
  assert.match(picDetail, /buildVideoSources\(/, 'PicDetail lightbox emits mp4+webm sources');
  assert.match(picDetail, /muted:\s*true/, 'P2-2 lightbox video autoplay is muted');

  const slideshow = readRepoFile('components/assistant/FolderSlideshow.tsx');
  assert.match(slideshow, /buildVideoSources\(/, 'FolderSlideshow emits mp4+webm sources');

  const uploadPage = readRepoFile('app/upload/page.tsx');
  assert.match(uploadPage, /playsInline/, 'P2-2 upload preview video has playsInline');
  assert.match(uploadPage, /当前浏览器不支持预览 WebM 视频/, 'friendly Chinese notice for iOS 16.4–17.3 WebM preview');
  assert.match(uploadPage, /仍可正常上传并发布/, 'clarifies upload still works when preview fails');

  const reportsTab = readRepoFile('components/admin/ReportsTab.tsx');
  assert.match(reportsTab, /derpiVideoPosterUrl\(/, 'ReportsTab uses GIF poster for WebM thumbnails');

  const imageCard = readRepoFile('components/ImageCard.tsx');
  assert.match(imageCard, /MEDIA\.pointerCoarse/, 'ImageCard branches on MEDIA.pointerCoarse for poster mode');
  assert.match(imageCard, /derpiVideoPosterUrl\(/, 'ImageCard derives GIF poster URL');

  const banner = readRepoFile('components/FeaturedBanner.tsx');
  assert.match(banner, /derpiVideoPosterUrl\(/, 'FeaturedBanner derives GIF poster URL');
  assert.match(banner, /derpiMp4Url\(/, 'FeaturedBanner derives MP4 twin');
});
