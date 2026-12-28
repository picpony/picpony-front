import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deferred, flush } from '../helpers/env.mjs';
import { createReactHarness, loadTsModule } from '../helpers/vmLoader.mjs';

const routes = loadTsModule('lib/mediaRoute.ts');
const cdn = 'https://derpicdn.net/img/2025/1/1/123/';
const edge = 'https://derpicdn.muyni.dpdns.org/img/2025/1/1/123/';
const slides = [
  { src: cdn + 'medium.png' },
  { src: edge + 'large.png' },
  { src: edge + 'full.png' },
  { type: 'video' },
];
class ImageNode {
  src = edge + 'large.png';
  srcset = '';
  isConnected = true;
  setAttribute(name, value) {
    this[name] = value;
  }
  removeAttribute(name) {
    this[name] = '';
  }
}
class VideoNode {
  src = '';
  currentSrc = edge + 'full.webm';
  paused = true;
}
const { SlideFrame, testComponent: decoded } = loadTsModule('components/LightboxSlideshow.tsx', {
  fallbackProxy: true,
  expose: 'decoded',
  globals: { HTMLImageElement: ImageNode, HTMLVideoElement: VideoNode },
  overrides: {
    ...createReactHarness().dependencies,
    '@/lib/mediaRoute': routes,
    'yet-another-react-lightbox': { createIcon: () => null, useLightboxState: () => ({ currentIndex: 1, slides }) },
  },
});

const frame = (slide, slideshow = true) => SlideFrame({ slide, slideshow, children: 'slide' });
function fail(target) {
  let stopped = false;
  frame(slides[2]).props.onErrorCapture({ target, stopPropagation: () => (stopped = true) });
  return stopped;
}

test('a failed srcSet candidate retries its own rendition, leaving the current slide and prefetch window alone', () => {
  const image = new ImageNode();
  image.src = cdn + 'medium.png';
  image.currentSrc = edge + 'full.png';
  image.srcset = `${image.src} 800w, ${image.currentSrc} 1600w`;
  assert.equal(fail(image), true);
  assert.equal(image.src, cdn + 'full.png');
  assert.equal(image.srcset, '');
  assert.equal(fail(image), false, 'a stale currentSrc must not start another retry');
  image.currentSrc = image.src;
  assert.equal(fail(image), false, 'final failure reaches the built-in error state');
  assert.equal(image['data-load-failed'], '');
  assert.equal(slides[1].src, edge + 'large.png');
  assert.equal(frame(slides[3]), null, 'no video two slides ahead');
  assert.equal(frame(slides[3], false).props.children, 'slide');
});

test('the next frame waits for direct decode regardless of error event ordering', async () => {
  for (const eventFirst of [false, true]) {
    const image = new ImageNode();
    const worker = deferred();
    const direct = deferred();
    const attempts = [];
    image.decode = () => {
      attempts.push(image.src);
      return attempts.length === 1 ? worker.promise : direct.promise;
    };
    let advanced = false;
    const ready = decoded(image).then(() => (advanced = true));
    if (eventFirst) assert.equal(fail(image), true);
    worker.reject(new Error());
    await flush();
    assert.equal(advanced, false);
    assert.deepEqual(attempts, [edge + 'large.png', cdn + 'large.png']);
    if (eventFirst) direct.resolve();
    else direct.reject(new Error('both hosts failed'));
    await ready;
    assert.equal(advanced, true);
  }
});

test('direct, private and external images fail once; a successful preload makes no extra read', async () => {
  for (const src of [cdn + 'medium.png', edge + 'full.png?key=private', 'https://example.org/file.png']) {
    const image = Object.assign(new ImageNode(), { src });
    assert.equal(fail(image), false);
    assert.equal(image.src, src);
  }
  const image = new ImageNode();
  let reads = 0;
  image.decode = async () => reads++;
  await decoded(image);
  assert.equal(reads, 1);
  assert.equal(image.src, edge + 'large.png');
});

test('the image tier cuts discrete lightbox motion without cutting the viewer fade or finger gesture', () => {
  const springs = loadTsModule('lib/spring.ts');
  for (const tier of ['standard', 'reduced', 'off']) {
    const hooks = createReactHarness();
    const scale = tier === 'off' ? 0 : 1.4;
    const { default: PicLightbox } = loadTsModule('components/PicLightbox.tsx', {
      fallbackProxy: true,
      overrides: {
        ...hooks.dependencies,
        '@/lib/spring': springs,
        '@/lib/appearance': {
          useMotionTier: (category) => (category === 'image' ? tier : 'standard'),
          useMotionScale: (category) => (category === 'image' ? scale : 1),
        },
        '@/lib/historyLayers': { useHistoryLayer() {} },
        '@/lib/mediaSizeContext': { useMediaUrl: () => (src) => src },
      },
    });
    const { animation } = hooks.render(() => PicLightbox({ open: true, slides: slides.slice(0, 3) })).props;
    assert.equal(animation.fade, springs.SPRING_MS.defaultEffects * scale);
    assert.equal(animation.swipe, springs.COMPONENT_SPRING_MS.pager * scale);
    assert.equal(animation.navigation, tier === 'standard' ? animation.swipe : 0);
    assert.equal(animation.zoom, tier === 'standard' ? springs.SPRING_MS.layout * scale : 0);
    hooks.dispose();
  }
});

test('only the first supported format attempts the Worker; direct and codec fallbacks share the CDN', () => {
  const { testComponent: videoSources } = loadTsModule('components/PicLightbox.tsx', {
    fallbackProxy: true,
    expose: 'videoSources',
    overrides: { '@/lib/mediaRoute': routes },
  });
  const sources = ['webm', 'mp4'].map((ext) => ({ src: `${cdn}full.${ext}`, type: `video/${ext}` }));
  const urls = (route) => Array.from(videoSources({ sources }, route), (s) => s.src);
  assert.deepEqual(urls(routes.acceleratedMediaUrl), [edge + 'full.webm', cdn + 'full.webm', cdn + 'full.mp4']);
  assert.deepEqual(urls(routes.directMediaUrl), [cdn + 'full.webm', cdn + 'full.mp4']);
  const video = new VideoNode();
  fail(video);
  assert.equal(video.src, cdn + 'full.webm');
  video.currentSrc = video.src;
  fail(video);
  assert.equal(video.src, cdn + 'full.webm');
});
