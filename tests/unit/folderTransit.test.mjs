/**
 * The route container transforms' life across a route change (`lib/routeContainerPlay.ts`) and the
 * folder transit's bookkeeping (`lib/folderTransit.ts`). The leg itself is a browser's to play —
 * `F7/FX/folders` holds its per-frame probes — so a run here is a stand-in that records what it was
 * asked to do; what is under test is who keeps it, who may take it over and when it is let go.
 */
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
import { installBrowserEnv } from '../helpers/env.mjs';

requireTypeStripping('folderTransit');

/* A frame clock the tests turn by hand; a frame's callbacks schedule into the next one. */
let frames = new Map();
let nextFrame = 1;
const requestAnimationFrame = (callback) => {
  const id = nextFrame;
  nextFrame += 1;
  frames.set(id, callback);
  return id;
};
const cancelAnimationFrame = (id) => {
  frames.delete(id);
};
function frame() {
  const due = [...frames.values()];
  frames = new Map();
  for (const callback of due) callback(performance.now());
}
const microtask = () => new Promise((resolve) => queueMicrotask(resolve));

const env = installBrowserEnv({
  installFetch: false,
  window: { innerHeight: 900, requestAnimationFrame, cancelAnimationFrame },
});
env.defineGlobal('requestAnimationFrame', requestAnimationFrame);
env.defineGlobal('cancelAnimationFrame', cancelAnimationFrame);
env.root.dataset.motion = 'standard';

const route = await import('@/lib/routeContainerPlay.ts');
const transit = await import('@/lib/folderTransit.ts');
const loadedImages = await import('@/lib/loadedImages.ts');
const imageLoader = await import('@/lib/imageLoader.ts');
const { MASONRY_CARD_SIZES } = await import('@/lib/masonry.ts');
const { setHeroBusyCheck } = await import('@/lib/appScroller.ts');
const pageTransit = await import('@/lib/pageTransit.ts');

function standIn({ turns = true } = {}) {
  const calls = [];
  const handle = {
    done: false,
    finish() {
      calls.push('finish');
      handle.done = true;
    },
    suspend: () => calls.push('suspend'),
    resume: () => calls.push('resume'),
    fadeOut() {
      calls.push('fadeOut');
    },
    turn(target) {
      calls.push(['turn', target]);
      return turns;
    },
  };
  return { handle, calls };
}

const element = (connected = true) => ({ isConnected: connected });

beforeEach(() => {
  frames = new Map();
  env.reset();
  env.root.dataset.motion = 'standard';
  env.window.location = {
    origin: 'https://app.invalid',
    pathname: '/',
    search: '',
    hash: '',
    href: 'https://app.invalid/',
  };
  setHeroBusyCheck(null);
  transit.clearFolderReturn();
  loadedImages.clearLoadedImages();
});

after(() => {
  env.restore();
});

test('a flight let go of while its element stays carries on: React’s development double invoke', async () => {
  const { handle, calls } = standIn();
  const target = element();
  const flight = route.trackFlight(handle, { key: 'folder:/a', leg: 'open', target });
  route.release(flight);
  assert.deepEqual(calls, ['suspend'], 'stops landing on a scroll at once, before a route change restores one');
  assert.equal(route.flightOn(target), flight, 'a second attach adopts it rather than starting another');
  await microtask();
  assert.deepEqual(calls, ['suspend', 'resume']);
  frame();
  frame();
  frame();
  assert.ok(!calls.includes('fadeOut'), 'it is not dismissed');
  assert.equal(route.claimable('folder:/a', 'back'), null, 'and nothing may take it over');
  route.untrackFlight(flight);
});

test('a flight whose page has gone waits two frames for the page coming in, then fades where it is', async () => {
  const { handle, calls } = standIn();
  const target = element();
  const flight = route.trackFlight(handle, { key: 'folder:/a', leg: 'open', target });
  target.isConnected = false;
  route.release(flight);
  await microtask();
  assert.ok(flight.orphaned);
  assert.equal(route.claimable('folder:/a', 'back'), flight, 'the list coming back may turn it');
  assert.equal(route.claimable('folder:/a', 'open'), null, 'nothing going the same way may');
  assert.equal(route.claimable('folder:/b', 'back'), null, 'nor another folder’s card');
  frame();
  assert.ok(!calls.includes('fadeOut'), 'still waiting after one frame');
  frame();
  assert.ok(calls.includes('fadeOut'), 'faded after two');
  assert.equal(route.claimable('folder:/a', 'back'), null, 'and forgotten');
});

test('the page coming in claims it, turns it onto its own element, and it stops waiting', async () => {
  const { handle, calls } = standIn();
  const page = element();
  const flight = route.trackFlight(handle, { key: 'folder:/a', leg: 'open', target: page });
  page.isConnected = false;
  route.release(flight);
  await microtask();
  frame();
  const card = element();
  const turn = {
    to: { box: { left: 0, top: 0, width: 10, height: 10 }, radii: [12, 12, 12, 12], colour: 'red' },
    hidden: [],
  };
  assert.equal(route.turnFlight(flight, 'back', card, turn), true);
  assert.deepEqual(calls.at(-1), ['turn', turn]);
  assert.equal(flight.leg, 'back');
  assert.equal(route.flightOn(card), flight, 'it now lands on the card, and the card’s own attach adopts it');
  frame();
  frame();
  frame();
  assert.ok(!calls.includes('fadeOut'), 'claimed: no longer dismissed');
  route.untrackFlight(flight);
});

test('a claim in the same commit, before the release’s microtask, holds', async () => {
  const { handle, calls } = standIn();
  const page = element();
  const flight = route.trackFlight(handle, { key: 'forum:7', leg: 'open', target: page });
  page.isConnected = false;
  route.release(flight);
  const row = element();
  assert.equal(route.claimable('forum:7', 'back'), flight, 'an element removed in this commit is gone already');
  route.turnFlight(flight, 'back', row, {
    to: { box: { left: 0, top: 0, width: 1, height: 1 }, radii: [0, 0, 0, 0], colour: '' },
    hidden: [],
  });
  await microtask();
  assert.ok(!flight.orphaned, 'its new element is there, so it is not an orphan');
  assert.equal(calls.at(-1), 'resume');
  frame();
  frame();
  assert.ok(!calls.includes('fadeOut'));
  route.untrackFlight(flight);
});

test('a flight that cannot be turned fades where it is', async () => {
  const { handle, calls } = standIn({ turns: false });
  const page = element();
  const flight = route.trackFlight(handle, { key: 'folder:/a', leg: 'open', target: page });
  page.isConnected = false;
  route.release(flight);
  await microtask();
  const card = element();
  assert.equal(
    route.turnFlight(flight, 'back', card, {
      to: { box: { left: 0, top: 0, width: 1, height: 1 }, radii: [0, 0, 0, 0], colour: '' },
      hidden: [],
    }),
    false,
  );
  assert.ok(calls.includes('fadeOut'));
  assert.equal(route.claimable('folder:/a', 'back'), null);
  assert.equal(route.flightOn(card), null);
});

test('letting go twice orphans once, and a finished flight is let go of quietly', async () => {
  const { handle, calls } = standIn();
  const page = element();
  const flight = route.trackFlight(handle, { key: 'folder:/a', leg: 'open', target: page });
  page.isConnected = false;
  route.release(flight);
  route.release(flight);
  await microtask();
  frame();
  frame();
  assert.equal(calls.filter((call) => call === 'fadeOut').length, 1);

  const second = standIn();
  const other = route.trackFlight(second.handle, {
    key: 'folder:/b',
    leg: 'back',
    target: element(),
  });
  second.handle.finish();
  route.untrackFlight(other);
  route.release(other);
  await microtask();
  assert.deepEqual(second.calls, ['finish'], 'nothing is asked of a run that is over');
});

test('a folder page left on screen is remembered for its card, under the standard tier only', () => {
  const page = { getBoundingClientRect: () => ({ top: 100, bottom: 900 }) };
  transit.rememberFolderReturn('/favorites/folder/3', page);
  assert.equal(transit.readFolderReturn()?.key, '/favorites/folder/3');
  transit.clearFolderReturn();
  assert.equal(transit.readFolderReturn(), null);

  for (const tier of ['reduced', 'off']) {
    env.root.dataset.motion = tier;
    transit.rememberFolderReturn('/favorites/folder/3', page);
    assert.equal(transit.readFolderReturn(), null, `${tier}: the route's own fade is the whole transition`);
  }
  env.root.dataset.motion = 'standard';

  transit.rememberFolderReturn('/favorites/folder/3', {
    getBoundingClientRect: () => ({ top: -900, bottom: 0 }),
  });
  assert.equal(transit.readFolderReturn(), null, 'a page scrolled off screen has nothing to carry back');
});

test('a remembered page goes stale with its navigation, and stands down while a flight owns the screen', () => {
  const page = { getBoundingClientRect: () => ({ top: 100, bottom: 900 }) };
  const realNow = performance.now.bind(performance);
  let now = realNow();
  performance.now = () => now;
  try {
    transit.rememberFolderReturn('/favorites/shared/a/2', page);
    now += 2900;
    assert.equal(transit.readFolderReturn()?.key, '/favorites/shared/a/2');
    setHeroBusyCheck(() => true);
    assert.equal(transit.readFolderReturn(), null, 'a picture flying owns those pixels');
    setHeroBusyCheck(null);
    now += 200;
    assert.equal(transit.readFolderReturn(), null, 'three seconds: a Back much later replays nothing');
  } finally {
    performance.now = realNow;
  }
});

test('a press on a card, and the page left for its list, tell that one route change to ride on the container’s clock', () => {
  const { takeRouteContainerExpectation } = pageTransit;
  env.window.location = { origin: 'https://app.invalid', pathname: '/favorites' };
  const card = { getBoundingClientRect: () => ({ width: 240, height: 220 }) };
  transit.rememberFolderOrigin('/favorites/folder/3', card);
  assert.equal(takeRouteContainerExpectation('/favorites/folder/3'), true, 'the change to the page it opens');
  assert.equal(takeRouteContainerExpectation('/favorites/folder/3'), false, 'read once, by that change');

  transit.rememberFolderOrigin('/favorites/folder/3', card);
  assert.equal(takeRouteContainerExpectation('/search'), false, 'a change elsewhere rides nothing');
  assert.equal(takeRouteContainerExpectation('/favorites/folder/3'), false, 'and spends it');

  /* Leaving the page expects the list it was opened from. */
  env.window.location.pathname = '/favorites/folder/3';
  transit.rememberFolderReturn('/favorites/folder/3', {
    getBoundingClientRect: () => ({ top: 100, bottom: 900 }),
  });
  assert.equal(takeRouteContainerExpectation('/favorites'), true);

  for (const tier of ['reduced', 'off']) {
    env.root.dataset.motion = tier;
    transit.rememberFolderOrigin('/favorites/folder/3', card);
    assert.equal(takeRouteContainerExpectation('/favorites/folder/3'), false, `${tier}: the route's own fade`);
  }
  env.root.dataset.motion = 'standard';

  const realNow = performance.now.bind(performance);
  let now = realNow();
  performance.now = () => now;
  try {
    transit.rememberFolderOrigin('/favorites/folder/3', card);
    now += 3100;
    assert.equal(takeRouteContainerExpectation('/favorites/folder/3'), false, 'a navigation much later rides nothing');
  } finally {
    performance.now = realNow;
  }

  const cover = {
    id: 3002,
    src: 'https://derpicdn.net/3002/medium.png',
    width: 1600,
    height: 900,
    animated: false,
  };
  transit.rememberFolderOrigin('/favorites/folder/2', card, cover);
  assert.deepEqual(transit.readFolderSeedCover('/favorites/folder/2', 3002), cover, 'seed cover matches latestImageId');
  assert.equal(
    transit.readFolderSeedCover('/favorites/folder/2', 9999),
    undefined,
    'stale latestImageId does not match',
  );
  transit.rememberFolderOrigin('/favorites/folder/2', card);
  assert.equal(
    transit.readFolderSeedCover('/favorites/folder/2', 3002),
    undefined,
    'a coverless press clears any old seed',
  );
});

test('loadedImages maps canonical requests to the winning currentSrc, scopes forced lines and evicts on error', () => {
  loadedImages.clearLoadedImages();
  const raw = 'https://derpicdn.net/img/2026/1/1/4001/medium.png';
  const prodKey = loadedImages.loadedImageKey(raw, true, { quality: 82, sizes: MASONRY_CARD_SIZES });
  const sameProdKey = loadedImages.loadedImageKey(raw, true, { quality: 82, sizes: MASONRY_CARD_SIZES });
  const diffQualityKey = loadedImages.loadedImageKey(raw, true, { quality: 88, sizes: MASONRY_CARD_SIZES });
  const forcedKey = loadedImages.loadedImageKey(raw, true, {
    quality: 82,
    sizes: MASONRY_CARD_SIZES,
    forcedLine: 'cdn',
  });
  const directKey = loadedImages.loadedImageKey(raw, false, { quality: 82, sizes: MASONRY_CARD_SIZES });
  const directNoSizesKey = loadedImages.loadedImageKey(raw, false);
  const directThumbKey = loadedImages.loadedImageKey(raw, false, { proxyThumb: true });

  assert.equal(prodKey, sameProdKey, 'identical optimized params share one cache key');
  assert.notEqual(prodKey, diffQualityKey, 'different optimizer quality gets its own key');
  assert.notEqual(prodKey, forcedKey, 'forced image line gets its own scoped key');
  assert.equal(directKey, directNoSizesKey, 'direct/unoptimized keys depend on the raw URL alone');
  assert.notEqual(directKey, directThumbKey, 'proxyThumb gets its own key');
  assert.equal(loadedImages.loadedImageKey('data:image/png;base64,AAA', false), '');
  assert.equal(loadedImages.loadedImageKey('blob:https://example.test/1', false), '');
  assert.equal(loadedImages.getLoadedImageSrc(prodKey), undefined);

  // Whether the optimizer or a fallback rung won, the canonical key records that exact currentSrc.
  loadedImages.rememberLoadedImageSrc(prodKey, '/_next/image?url=x&w=640&q=82', 640, 480);
  assert.equal(loadedImages.getLoadedImageSrc(prodKey), '/_next/image?url=x&w=640&q=82');

  const fallbackUrl = `https://wsrv.nl/?url=${encodeURIComponent(raw)}`;
  loadedImages.rememberLoadedImageSrc(prodKey, fallbackUrl, 800, 600);
  assert.equal(loadedImages.getLoadedImageSrc(prodKey), fallbackUrl);

  // Zero-dimension or empty records are ignored.
  const emptyKey = loadedImages.loadedImageKey('https://derpicdn.net/empty.png', false);
  loadedImages.rememberLoadedImageSrc(emptyKey, 'https://derpicdn.net/empty.png', 0, 100);
  assert.equal(loadedImages.getLoadedImageSrc(emptyKey), undefined);

  // An error evicts the entry immediately so the normal retry ladder takes over.
  loadedImages.forgetLoadedImageSrc(prodKey);
  assert.equal(loadedImages.getLoadedImageSrc(prodKey), undefined);
  loadedImages.clearLoadedImages();
});

test('cardImageSource selects identical still and animated renditions for FolderCard and ImageCard', () => {
  const gif = {
    format: 'gif',
    animated: true,
    width: 800,
    height: 600,
    representations: {
      thumb_small: 'https://derpicdn.net/gif/thumb_small.gif',
      thumb: 'https://derpicdn.net/gif/thumb.gif',
      small: 'https://derpicdn.net/gif/small.gif',
      medium: 'https://derpicdn.net/gif/medium.gif',
    },
  };
  assert.equal(imageLoader.isAnimatedImage(gif), true);
  assert.equal(
    imageLoader.cardImageSource(gif, { animated: true, targetWidth: 300 }),
    gif.representations.small,
    'animated GIF picks the same card-sized rendition on both FolderCard and ImageCard',
  );
  assert.equal(
    imageLoader.cardImageSource(gif, { animated: true, targetWidth: 500 }),
    gif.representations.medium,
    'high-density animated GIF upgrades to medium consistently',
  );

  const animatedWebp = {
    format: 'webp',
    animated: true,
    width: 800,
    height: 600,
    representations: {
      thumb: 'https://derpicdn.net/anim/thumb.webp',
      small: 'https://derpicdn.net/anim/small.webp',
      medium: 'https://derpicdn.net/anim/medium.webp',
    },
  };
  assert.equal(imageLoader.isAnimatedImage(animatedWebp), true);
  assert.equal(
    imageLoader.cardImageSource(animatedWebp, { animated: true, targetWidth: 300 }),
    animatedWebp.representations.small,
  );

  const stillPng = {
    format: 'png',
    width: 1200,
    height: 900,
    representations: {
      small: 'https://derpicdn.net/still/small.png',
      medium: 'https://derpicdn.net/still/medium.png',
    },
  };
  assert.equal(imageLoader.isAnimatedImage(stillPng), false);
  assert.equal(
    imageLoader.cardImageSource(stillPng, { animated: false, targetWidth: 300 }),
    stillPng.representations.medium,
  );

  const video = { format: 'webm', animated: true, representations: { medium: 'https://derpicdn.net/v.webm' } };
  assert.equal(imageLoader.isAnimatedImage(video), false);
});

test('rememberFolderOrigin and rememberFolderReturn capture live decoded cover metadata before unmount', () => {
  env.window.location = { origin: 'https://app.invalid', pathname: '/favorites' };
  const realGetComputedStyle = globalThis.getComputedStyle;
  globalThis.getComputedStyle = (el) =>
    el._style ?? { visibility: 'visible', opacity: '1', backgroundColor: 'rgb(246, 229, 221)' };
  try {
    const liveImg = {
      complete: true,
      naturalWidth: 640,
      naturalHeight: 480,
      currentSrc: '/_next/image?url=cover-77&w=640&q=82',
      src: '/_next/image?url=cover-77&w=3840&q=82',
      classList: { contains: () => false },
    };
    const coverEl = {
      dataset: { folderCover: '77' },
      querySelector: (selector) => (selector === 'img' ? liveImg : null),
    };
    const card = {
      getBoundingClientRect: () => ({ width: 240, height: 220 }),
      querySelector: (selector) => (selector === '[data-folder-cover]' ? coverEl : null),
    };
    transit.rememberFolderOrigin('/favorites/folder/77', card, {
      id: 77,
      src: 'https://derpicdn.net/77/medium.png',
      width: 640,
      height: 480,
    });
    assert.deepEqual(transit.readLiveFolderCover('/favorites/folder/77', '77'), {
      id: '77',
      src: '/_next/image?url=cover-77&w=640&q=82',
      ratio: 640 / 480,
      anchorY: 0.5,
      background: 'rgb(246, 229, 221)',
    });
    assert.equal(transit.readLiveFolderCover('/favorites/folder/77', '999'), null, 'mismatched coverId returns null');

    // Return capture picks up top-aligned tall card metadata from the live folder page before detach.
    const tallImg = {
      complete: true,
      naturalWidth: 400,
      naturalHeight: 1200,
      currentSrc: '/_next/image?url=cover-77&w=640&q=82',
      src: '/_next/image?url=cover-77&w=3840&q=82',
      classList: { contains: (name) => name === 'object-top' },
    };
    const linkEl = {
      querySelector: (selector) => (selector === 'img' ? tallImg : null),
      firstElementChild: null,
    };
    const slotEl = {
      dataset: { masonryId: '77' },
      querySelector: (selector) => {
        if (selector === '.card-spoiler:not([inert])') return null;
        if (selector === '.image-hero-card-link') return linkEl;
        return null;
      },
    };
    const page = {
      getBoundingClientRect: () => ({ top: 100, bottom: 900 }),
      querySelector: (selector) => (selector === '[data-masonry-id="77"]' ? slotEl : null),
    };
    transit.rememberFolderReturn('/favorites/folder/77', page);
    assert.deepEqual(transit.readLiveFolderCover('/favorites/folder/77', '77'), {
      id: '77',
      src: '/_next/image?url=cover-77&w=640&q=82',
      ratio: 400 / 1200,
      anchorY: 0,
      background: 'rgb(246, 229, 221)',
    });

    // Pressing a coverless card clears any previous live cover entry.
    const emptyCard = {
      getBoundingClientRect: () => ({ width: 240, height: 220 }),
      querySelector: () => null,
    };
    transit.rememberFolderOrigin('/favorites/folder/77', emptyCard);
    assert.equal(transit.readLiveFolderCover('/favorites/folder/77', '77'), null);
  } finally {
    if (realGetComputedStyle === undefined) delete globalThis.getComputedStyle;
    else globalThis.getComputedStyle = realGetComputedStyle;
  }
});
