/**
 * Video & media compatibility contracts (P0-4, P0-5, P2-2, ReportsTab WebM poster, PicDetail IME Escape):
 * - WebM codec probing (`supportsWebmVideo`), SSR safety, and caching
 * - Exact Derpicdn `.mp4` twin and `.gif` poster derivation
 * - Direct `derpicdn.net` loading and retry cache-buster stripping in `lib/imageLoader.ts`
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
const mediaRoute = await import('@/lib/mediaRoute.ts');
const mediaSize = await import('@/lib/mediaSize.ts');
const videoFormat = await import('@/lib/videoFormat.ts');
const detail = await import('@/lib/detail.ts');
const { lightboxSlide } = await import('@/components/lightboxSlide.ts');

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

test('derpiMp4Url rewrites only canonical Derpicdn .webm URLs (stripping #t= and ?retry=)', () => {
  assert.equal(videoFormat.derpiMp4Url(RAW_WEBM), RAW_MP4);
  assert.equal(videoFormat.derpiMp4Url(`${RAW_WEBM}#t=0.1`), RAW_MP4);
  assert.equal(videoFormat.derpiMp4Url(`${RAW_WEBM}?retry=42`), RAW_MP4);
  assert.equal(
    videoFormat.derpiMp4Url('https://derpicdn.net/img/view/2026/1/1/3940885__safe_pony.webm'),
    'https://derpicdn.net/img/view/2026/1/1/3940885__safe_pony.mp4',
  );

  /* Non-Derpicdn, retired proxy hosts, blob:, non-webm, and spoofing URLs are never rewritten. */
  for (const invalid of [
    '',
    null,
    undefined,
    RAW_MP4,
    RAW_PNG,
    `https://147052.xyz/?url=${encodeURIComponent(RAW_WEBM)}`,
    `https://wsrv.nl/?url=${encodeURIComponent(RAW_WEBM)}`,
    'blob:https://picpony.top/1234-5678',
    'https://example.com/img/video.webm',
    'https://derpicdn.net.evil.com/img/2026/1/1/1/full.webm',
    'http://derpicdn.net/img/2026/1/1/1/full.webm',
  ]) {
    assert.equal(videoFormat.derpiMp4Url(invalid), null, String(invalid));
  }
});

test('derpiVideoPosterUrl picks the first thumb*.webm derivative and never swaps full.webm', () => {
  /* Normal video: canonical thumb.webm -> direct thumb.gif. */
  assert.equal(
    videoFormat.derpiVideoPosterUrl({
      representations: {
        thumb: RAW_THUMB_WEBM,
        thumb_small: 'https://derpicdn.net/img/2026/1/1/3940885/thumb_small.webm',
        thumb_tiny: 'https://derpicdn.net/img/2026/1/1/3940885/thumb_tiny.webm',
      },
    }),
    RAW_THUMB_GIF,
  );

  /* Tiny video (like Derpibooru #3853083): thumb is full.webm -> skips to thumb_small.gif. */
  assert.equal(
    videoFormat.derpiVideoPosterUrl({
      representations: {
        thumb: 'https://derpicdn.net/img/2026/1/1/3853083/full.webm',
        thumb_small: 'https://derpicdn.net/img/2026/1/1/3853083/thumb_small.webm',
        thumb_tiny: 'https://derpicdn.net/img/2026/1/1/3853083/thumb_tiny.webm',
      },
    }),
    'https://derpicdn.net/img/2026/1/1/3853083/thumb_small.gif',
  );

  /* Only thumb_tiny is a generated derivative -> thumb_tiny.gif. */
  assert.equal(
    videoFormat.derpiVideoPosterUrl({
      representations: {
        thumb: 'https://derpicdn.net/img/2026/1/1/1/full.webm',
        thumb_small: 'https://derpicdn.net/img/2026/1/1/1/full.webm',
        thumb_tiny: 'https://derpicdn.net/img/2026/1/1/1/thumb_tiny.webm',
      },
    }),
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
});

test('buildVideoSources orders webm/mp4 by codec support and strips retry parameters', () => {
  const webmFirst = videoFormat.buildVideoSources(`${RAW_WEBM}?retry=1`, 'webm', {
    preferWebm: true,
  });
  assert.deepEqual(webmFirst, [
    { src: RAW_WEBM, type: 'video/webm' },
    { src: RAW_MP4, type: 'video/mp4' },
  ]);

  const mp4First = videoFormat.buildVideoSources(`${RAW_WEBM}#t=0.1`, 'webm', {
    preferWebm: false,
  });
  assert.deepEqual(mp4First, [
    { src: RAW_MP4, type: 'video/mp4' },
    { src: RAW_WEBM, type: 'video/webm' },
  ]);

  /* Non-Derpicdn or already-MP4 URLs emit a single source without fabricating .mp4. */
  assert.deepEqual(videoFormat.buildVideoSources('https://cdn.example/clip.webm', 'webm', { preferWebm: false }), [
    { src: 'https://cdn.example/clip.webm', type: 'video/webm' },
  ]);
  assert.deepEqual(videoFormat.buildVideoSources(RAW_MP4, 'mp4'), [{ src: RAW_MP4, type: 'video/mp4' }]);
});

test('lib/imageLoader delivers media directly from derpicdn.net with one retry', () => {
  assert.equal(mediaSize.isVideoImage({ format: 'webm' }), true);
  assert.equal(mediaSize.isVideoImage({ representations: { thumb: RAW_THUMB_WEBM } }), true);
  assert.equal(mediaSize.isVideoImage({ format: 'gif', representations: { thumb: RAW_THUMB_GIF } }), false);
  assert.equal(mediaSize.isVideoImage({ format: 'png', representations: { medium: RAW_PNG } }), false);

  const videoInit = loader.createInitialAttempt(`${RAW_WEBM}?retry=7`, { optimize: false });
  assert.equal(videoInit.optimized, false);
  assert.equal(videoInit.url, RAW_WEBM);

  const retried = loader.resolveNextAttempt(RAW_WEBM, videoInit);
  assert.equal(retried.directAttempts, 2);
  assert.ok(retried.url.startsWith(`${RAW_WEBM}?retry=`));
  assert.equal(loader.resolveNextAttempt(RAW_WEBM, retried).giveUp, true);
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

  const RAW_LARGE_WEBM = 'https://derpicdn.net/img/2026/1/1/3940885/large.webm';
  const RAW_LARGE_MP4 = 'https://derpicdn.net/img/2026/1/1/3940885/large.mp4';
  const RAW_FULL_WEBM = 'https://derpicdn.net/img/2026/1/1/3940885/full.webm';
  const RAW_FULL_MP4 = 'https://derpicdn.net/img/2026/1/1/3940885/full.mp4';

  /* SSR default (`preferWebm` omitted -> true, `detailVideoSize`='follow' -> `detailSize`='large')
     keeps canonical .webm and exposes poster + .mp4 fallback. */
  const ssrFacts = detail.mediaFacts(sample);
  assert.equal(ssrFacts.isVideo, true);
  assert.equal(ssrFacts.videoSrc, RAW_LARGE_WEBM);
  assert.equal(ssrFacts.videoFallbackSrc, RAW_LARGE_MP4);
  assert.equal(ssrFacts.videoPosterSrc, RAW_THUMB_GIF);

  /* Client non-WebM (`preferWebm: false`) resolves videoSrc directly to .mp4. */
  const safari16Facts = detail.mediaFacts(sample, { preferWebm: false });
  assert.equal(safari16Facts.videoSrc, RAW_LARGE_MP4);
  assert.equal(safari16Facts.videoPosterSrc, RAW_THUMB_GIF);

  /* Explicit detailVideoSize overrides detailSize independently; follow tracks detailSize. */
  const mediumVideoFacts = detail.mediaFacts(sample, { detailSize: 'large', detailVideoSize: 'medium' });
  assert.equal(mediumVideoFacts.videoSrc, RAW_WEBM);
  assert.equal(mediumVideoFacts.videoFallbackSrc, RAW_MP4);

  const fullVideoFacts = detail.mediaFacts(sample, {
    preferWebm: false,
    detailSize: 'medium',
    detailVideoSize: 'full',
  });
  assert.equal(fullVideoFacts.videoSrc, RAW_FULL_MP4);
  assert.equal(fullVideoFacts.fullSrc, RAW_FULL_WEBM);

  const followMediumFacts = detail.mediaFacts(sample, {
    detailSize: 'medium',
    detailVideoSize: 'follow',
  });
  assert.equal(followMediumFacts.videoSrc, RAW_WEBM);
});

function renderDetailVideo(props) {
  const harness = createReactHarness();
  const globals = {
    window: { setTimeout: () => 1, clearTimeout() {} },
    HTMLMediaElement: { HAVE_CURRENT_DATA: 2 },
    HTMLVideoElement: class {},
    HTMLImageElement: class {},
  };
  const bridge = loadTsModule('components/detail/useDetailMediaHeroBridge.ts', {
    jsx: false,
    resolveImports: false,
    overrides: {
      react: harness.react,
      '@/lib/hero/constants': { HERO_PREVIEW_FALLBACK_MS: 1000 },
    },
    globals,
  });
  const { default: DetailVideo } = loadTsModule('components/DetailVideo.tsx', {
    resolveImports: false,
    overrides: {
      react: { ...harness.react, startTransition: (cb) => cb() },
      'react/jsx-runtime': harness.jsxRuntime,
      'next/image': { default: 'Image' },
      './LoadingIndicator': { MediaLoadingPlaceholder: 'MediaLoadingPlaceholder' },
      './ErrorRetry': { default: 'ErrorRetry' },
      './detail/useDetailMediaHeroBridge': bridge,
      '@/lib/spring': { SPRING_MS: { defaultEffects: 200 } },
      '@/lib/appearance': { MOTION_SPEED_SCALE: { slow: 1.4 } },
      '@/lib/mediaRoute': mediaRoute,
      '@/lib/videoFormat': videoFormat,
      '@/lib/utils': { cn: (...values) => values.filter(Boolean).join(' ') },
    },
    globals,
  });

  const render = () =>
    harness.render(() =>
      DetailVideo({
        imageId: 3940885,
        alt: 'video',
        style: {},
        heroActive: false,
        ...props,
      }),
    );
  let tree = render();
  return {
    get tree() {
      return tree;
    },
    get video() {
      return tree.props.children.find((node) => node?.props?.['data-image-detail-layer'] === 'final');
    },
    get preview() {
      return tree.props.children.find((node) => node?.props?.['data-image-detail-layer'] === 'preview');
    },
    fail(code) {
      const { ref, onError } = this.video.props;
      const currentTarget = { error: { code }, pause() {} };
      ref(currentTarget);
      const fire = () => onError({ currentTarget });
      fire();
      ref(null);
      tree = render();
      return fire;
    },
  };
}

test('DetailVideo reuses the poster instead of reloading the hover video; posterless previews start at zero', () => {
  const props = { finalSrc: RAW_WEBM, previewSrc: `${RAW_THUMB_WEBM}#t=0.1`, previewKind: 'video' };
  const poster = renderDetailVideo({ ...props, posterSrc: RAW_THUMB_GIF });
  assert.equal(poster.preview.type, 'Image');
  assert.equal(poster.preview.props.src, RAW_THUMB_GIF);
  assert.equal(poster.video.props.poster, undefined, 'the native player must not animate the GIF');
  const { preview } = renderDetailVideo(props);
  assert.equal(preview.type, 'video');
  assert.equal(preview.props.src, RAW_THUMB_WEBM);
  assert.ok(!preview.props.autoPlay && !preview.props.loop);
});

test('a discarded preview frame releases the handoff without failing the video', () => {
  const failures = [];
  const player = renderDetailVideo({
    finalSrc: RAW_WEBM,
    posterSrc: RAW_THUMB_GIF,
    surfaceId: 'opening',
    onPreviewFailed: (id) => failures.push(id),
  });
  const canvas = player.tree.props.children.find((node) => node?.type === 'canvas');
  canvas.props.ref.current = {
    getContext: () => ({
      drawImage() {
        throw new Error('frame discarded');
      },
    }),
  };
  player.preview.props.onLoad({ currentTarget: { isConnected: true, width: 64, height: 32 } });
  assert.deepEqual(failures, ['opening']);
  assert.equal(player.video.props.src, RAW_WEBM);
});

test('DetailVideo retries fallbackSrc once on codec error (code 3/4) and keeps the poster preview', () => {
  const player = renderDetailVideo({ finalSrc: RAW_WEBM, fallbackSrc: RAW_MP4, posterSrc: RAW_THUMB_GIF });
  assert.equal(player.video.props.src, RAW_WEBM);
  assert.equal(player.preview.props.src, RAW_THUMB_GIF);
  player.fail(4);
  assert.equal(player.video.props.src, RAW_MP4);
  assert.equal(player.preview.props.src, RAW_THUMB_GIF);
  player.fail(4);
  const retryBox = player.tree.props.children
    .filter(Boolean)
    .find((node) => node.type === 'div' && node.props?.children?.type === 'ErrorRetry');
  assert.ok(retryBox, 'second error after MP4 fallback renders ErrorRetry');
  assert.match(
    retryBox.props.className,
    /\bbg-surface-container-low\b/,
    'failure overlay paints opaque surface over direct-load poster preview',
  );
});

test('Worker video errors retry the same file directly before a direct-only codec fallback', () => {
  const large = RAW_WEBM.replace('medium', 'large');
  const mp4 = RAW_MP4.replace('medium', 'large');
  const finalSrc = mediaRoute.acceleratedMediaUrl(large);
  assert.notEqual(finalSrc, large);
  for (const code of [2, 3, 4]) {
    const player = renderDetailVideo({ finalSrc, fallbackSrc: mediaRoute.acceleratedMediaUrl(mp4) });
    assert.equal(player.video.props.src, finalSrc);
    const stale = player.fail(code);
    assert.equal(player.video.props.src, large);
    stale();
    player.fail(3);
    assert.equal(player.video.props.src, mp4);
    player.fail(4);
    assert.equal(player.video, undefined);
  }
  const network = renderDetailVideo({ finalSrc, fallbackSrc: mediaRoute.acceleratedMediaUrl(mp4) });
  network.fail(2);
  network.fail(2);
  assert.equal(network.video, undefined, 'direct connection failures do not change codec');
  const local = renderDetailVideo({ finalSrc: 'blob:video' });
  local.fail(2);
  assert.equal(local.video, undefined, 'an unrelated host does not get an identical retry');
});

function stepMedia(findImageHeroThumbnail = () => null) {
  return loadTsModule('lib/hero/media.ts', {
    jsx: false,
    resolveImports: false,
    overrides: {
      '@/lib/detail': {
        cancelOtherBackgroundImageDetailPrefetch() {},
        prefetchImageDetail() {},
      },
      '@/lib/mediaSizeStore': { currentMediaUrl: (src) => src },
      './constants': { HERO_GALLERY_ANCHOR_SELECTOR: 'a' },
      '@/lib/appearance': { motionTier: () => 'standard' },
      '@/lib/mediaSize': mediaSize,
      '@/lib/videoFormat': {
        derpiVideoPosterUrl: (img) => videoFormat.derpiVideoPosterUrl(img),
      },
      './dom': {
        findImageHeroThumbnail,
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
}

test('a gallery step never inherits the banner layout when the same picture is featured', () => {
  const image = { id: 42, format: 'png', representations: { medium: 'https://example.test/42.png' } };
  const banner = { dataset: { imageHeroSourceKey: 'featured:42' } };
  const card = { dataset: { imageHeroSourceKey: 'card:42' } };
  const both = stepMedia((id, key) => (key === `card:${id}` ? card : banner));
  assert.equal(both.prepareImageHeroStep(image).sourceKey, 'card:42');
  assert.equal(stepMedia(() => banner).prepareImageHeroStep(image).sourceKey, null);
});

test('prepareImageHeroStep uses GIF poster (never .webm) for offscreen video steps', () => {
  const heroMedia = stepMedia();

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

test('detail and slideshow videos share originals and codec fallbacks, but only single videos loop', () => {
  const image = {
    id: 42,
    width: 320,
    height: 240,
    representations: { full: RAW_WEBM, large: RAW_WEBM.replace('medium', 'large'), thumb: RAW_THUMB_WEBM },
  };
  const single = lightboxSlide(image, false);
  const slide = lightboxSlide(image, 'large');
  assert.equal(slide.type, 'video');
  assert.deepEqual(slide.sources, single.sources);
  assert.deepEqual(new Set(slide.sources.map(({ src }) => src)), new Set([RAW_WEBM, RAW_MP4]));
  assert.equal(slide.poster, RAW_THUMB_GIF);
  assert.equal(slide.controls, true);
  assert.equal(single.muted, true);
  assert.equal(single.autoPlay, true);
  assert.equal(single.loop, true);
  assert.equal(slide.autoPlay, false);
  assert.equal(slide.loop, false);
  assert.notEqual(slide.muted, true, 'manually started videos retain their audio');
});

test('slides select the requested image size without changing single pictures or replacing translations', () => {
  const full = RAW_PNG.replace('medium', 'full');
  const large = RAW_PNG.replace('medium', 'large');
  const still = { id: 43, representations: { full, large, medium: RAW_PNG } };
  assert.equal(lightboxSlide(still, false).src, full);
  assert.equal(lightboxSlide(still, 'medium').src, RAW_PNG);
  assert.equal(lightboxSlide(still, 'large').src, large);
  const translated = lightboxSlide(still, 'medium', 'blob:translation');
  assert.equal(translated.src, 'blob:translation');
  assert.match(translated.alt, /译图/);
  assert.equal(lightboxSlide({ id: 43, view_url: full }, 'medium').src, full);
  assert.equal(lightboxSlide({ id: 44 }, 'large'), null);
  assert.equal(lightboxSlide({ id: 45, representations: { full, medium: 'file:///missing.png' } }, 'medium'), null);
});

test('component video & IME compatibility contracts are wired at all target call sites', () => {
  const picDetail = readRepoFile('components/PicDetail.tsx');
  assert.match(picDetail, /!isImeEvent\(event\)/, 'P0-3 IME Escape guard');
  assert.match(
    picDetail,
    /posterSrc=\{facts\.videoPosterSrc \?\? undefined\}/,
    'PicDetail supplies the poster even when the Hero snapshot is a video',
  );
  for (const path of ['components/detail/DetailLightbox.tsx', 'components/assistant/FolderSlideshow.tsx']) {
    assert.match(readRepoFile(path), /lightboxSlide[(]/, `${path} uses the shared media builder`);
  }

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
