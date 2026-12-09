/** Deterministic regressions for C1 idle close plan, C2 concurrent ensureBackground restore, and C3 close F1 trims. */
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { test } from 'node:test';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
import { loadTsModule } from '../helpers/vmLoader.mjs';

requireTypeStripping('heroClosePlan');

const constants = await import('@/lib/hero/constants.ts');
const flightMod = await import('@/lib/hero/flight.ts');
const geometry = await import('@/lib/hero/geometry.ts');
const progress = await import('@/lib/hero/progress.ts');
const spring = await import('@/lib/hero/spring.ts');
const utils = await import('@/lib/utils.ts');
const sampling = await import('@/lib/sampledAnimation.ts');
const containerTracks = loadTsModule('lib/hero/containerTracks.ts', {
  overrides: {
    './constants': constants,
    './geometry': geometry,
    './progress': progress,
    './spring': spring,
  },
  jsx: false,
  resolveImports: false,
});
const { LS_KEYS } = await import('@/lib/constants.ts');

const load = (file, overrides = {}, globals = {}) =>
  loadTsModule(file, { overrides, globals, jsx: false, resolveImports: false });

function createElement(initial = {}) {
  const attrs = new Map();
  const target = new EventTarget();
  const classes = new Set(initial.classes ?? []);
  const listenersRemove = target.removeEventListener.bind(target);
  return Object.assign(target, {
    isConnected: true,
    dataset: { ...(initial.dataset ?? {}) },
    style: { ...(initial.style ?? {}) },
    parentElement: initial.parentElement ?? null,
    scrollLeft: initial.scrollLeft ?? 0,
    scrollTop: initial.scrollTop ?? 0,
    clientLeft: 0,
    clientTop: 0,
    clientWidth: initial.clientWidth ?? 390,
    clientHeight: initial.clientHeight ?? 844,
    scrollWidth: initial.scrollWidth ?? 390,
    scrollHeight: initial.scrollHeight ?? 2400,
    classList: { contains: (name) => classes.has(name) },
    matches: (selector) => Boolean(initial.matches?.(selector)),
    closest: (selector) => initial.closest?.(selector) ?? null,
    contains: (node) => node === target || Boolean(initial.contains?.(node)),
    querySelector: (selector) => initial.querySelector?.(selector) ?? null,
    querySelectorAll: (selector) => initial.querySelectorAll?.(selector) ?? [],
    getBoundingClientRect: initial.getBoundingClientRect ?? (() => ({ left: 0, top: 0, width: 390, height: 844 })),
    getClientRects: initial.getClientRects ?? (() => [{ left: 0, top: 0, width: 100, height: 100 }]),
    setAttribute(name, value) {
      attrs.set(name, String(value));
    },
    getAttribute(name) {
      return attrs.has(name) ? attrs.get(name) : null;
    },
    hasAttribute(name) {
      return attrs.has(name);
    },
    removeAttribute(name) {
      attrs.delete(name);
    },
    toggleAttribute(name, force) {
      if (force) attrs.set(name, '');
      else attrs.delete(name);
    },
    animate() {
      throw new Error('animate() must not be called while warming an idle close plan');
    },
    removeEventListener(type, listener, options) {
      listenersRemove(type, listener, typeof options === 'boolean' ? { capture: options } : options);
    },
  });
}

function createFakeClock() {
  let nextFrame = 1;
  let nextIdle = 1;
  let nextTimer = 1;
  const frames = new Map();
  const idles = new Map();
  const timers = new Map();
  return {
    requestAnimationFrame(cb) {
      const id = nextFrame++;
      frames.set(id, cb);
      return id;
    },
    cancelAnimationFrame(id) {
      frames.delete(id);
    },
    requestIdleCallback(cb) {
      const id = nextIdle++;
      idles.set(id, cb);
      return id;
    },
    cancelIdleCallback(id) {
      idles.delete(id);
    },
    setTimeout(cb) {
      const id = nextTimer++;
      timers.set(id, cb);
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    flushFrame() {
      const pending = [...frames.values()];
      frames.clear();
      pending.forEach((cb) => cb(16));
    },
    flushIdle() {
      const pending = [...idles.values()];
      idles.clear();
      pending.forEach((cb) => cb({ didTimeout: false, timeRemaining: () => 50 }));
    },
    warmToIdle() {
      for (let i = 0; i < 4; i += 1) this.flushFrame();
      this.flushIdle();
    },
  };
}

function createClosePlanHarness(options = {}) {
  const clock = createFakeClock();
  const visualViewport = new EventTarget();
  const root = createElement();
  const windowObj = Object.assign(new EventTarget(), {
    location: new URL('https://fixture.test/pic/42'),
    visualViewport,
    requestIdleCallback: clock.requestIdleCallback,
    cancelIdleCallback: clock.cancelIdleCallback,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    history: { back() {} },
    removeEventListener(type, listener, opts) {
      EventTarget.prototype.removeEventListener.call(
        this,
        type,
        listener,
        typeof opts === 'boolean' ? { capture: opts } : opts,
      );
    },
  });

  const appendedNodes = [];
  const anchor = createElement({
    appendChild(node) {
      appendedNodes.push(node);
    },
  });
  anchor.appendChild = (node) => {
    appendedNodes.push(node);
    return node;
  };
  const slotPage = createElement({ classes: ['os-slot-page'] });
  const appMain = createElement({
    parentElement: slotPage,
    matches: (sel) => sel === constants.HERO_BACKGROUND_SELECTOR,
    querySelector: (sel) => (sel === constants.HERO_GALLERY_ANCHOR_SELECTOR ? anchor : null),
  });
  const bgVisual = createElement({
    parentElement: appMain,
    style: { transform: '', transformOrigin: 'center 422px', willChange: 'transform' },
  });

  const counts = {
    findThumbnail: 0,
    getPlane: 0,
    untransform: 0,
    targetRect: 0,
    overlayRect: 0,
    cornerRadius: 0,
    opacities: 0,
    getVisualMedia: 0,
    createFlight: 0,
    motionCalls: [],
  };

  class FakeImage {
    isConnected = true;
    complete = true;
    naturalWidth = 1000;
    naturalHeight = 800;
    currentSrc = 'https://cdn.test/42-final.jpg';
    dataset = { imageDetailLayer: 'final' };
  }
  const finalImg = new FakeImage();
  const liveAsset = { source: finalImg.currentSrc, width: 1000, height: 800, pixels: 800_000, alive: () => true };

  const thumbnail = createElement({
    dataset: { imageHeroRole: 'thumbnail', imageHeroId: '42', imageHeroSourceKey: 'card-42' },
    getBoundingClientRect: () => ({ left: 16, top: 120, width: 170, height: 220 }),
  });
  const content = createElement();
  const overlayScroller = createElement();
  const unclip = createElement({
    contains: (node) => node === overlayScroller,
    querySelector: (sel) => (sel === '.image-detail-overlay-scroll' ? overlayScroller : null),
  });
  const clip = createElement({ contains: () => false });
  const target = createElement({
    contains: (node) => node === finalImg,
    getBoundingClientRect: () => {
      counts.targetRect += 1;
      return { left: 24, top: 88, width: 342, height: 274 };
    },
  });
  const overlay = createElement({
    querySelector: (sel) => {
      if (sel === constants.HERO_CONTENT_SELECTOR) return content;
      if (sel === constants.HERO_CLIP_SELECTOR) return clip;
      if (sel === constants.HERO_UNCLIP_SELECTOR) return unclip;
      return null;
    },
    getBoundingClientRect: () => {
      counts.overlayRect += 1;
      return { left: 0, top: 0, width: 390, height: 844 };
    },
  });
  const floatingBack = createElement();
  const zoomBtn = createElement({ style: { opacity: '1', transition: 'opacity 150ms' } });
  const stepArrow = createElement({ style: { opacity: '', transition: '' } });
  const detailScrollbar = createElement({ style: { opacity: '', visibility: '', pointerEvents: '', transition: '' } });
  overlay.querySelectorAll = (sel) => {
    if (sel.includes('data-image-detail-zoom')) return [zoomBtn, stepArrow];
    if (sel.includes('.os-scrollbar')) return [detailScrollbar];
    return [];
  };

  let motionTierValue = 'standard';
  let motionScaleValue = 1;
  const documentObj = {
    documentElement: root,
    querySelector(sel) {
      if (sel === constants.HERO_BACKGROUND_SELECTOR) return appMain;
      if (sel === constants.HERO_BACKGROUND_VISUAL_SELECTOR) return bgVisual;
      if (sel === constants.HERO_GALLERY_ANCHOR_SELECTOR) return anchor;
      return null;
    },
    querySelectorAll() {
      return [];
    },
    createElement: () => createElement(),
  };
  const globals = {
    window: windowObj,
    document: documentObj,
    HTMLImageElement: FakeImage,
    HTMLVideoElement: class FakeVideo {},
    HTMLElement: Object,
    requestAnimationFrame: clock.requestAnimationFrame,
    cancelAnimationFrame: clock.cancelAnimationFrame,
    performance: { now: () => 1000 },
    getComputedStyle: () => ({ opacity: '1', borderRadius: '16px', transform: 'none' }),
  };

  const domReal = load('lib/hero/dom.ts', { './constants': constants }, globals);
  const planeReal = load('lib/hero/plane.ts', { './constants': constants, '@/lib/utils': utils }, globals);
  const bgTrackReal = load(
    'lib/hero/backgroundTrack.ts',
    {
      './constants': constants,
      './containerTracks': containerTracks,
      './dom': domReal,
      './geometry': geometry,
      './progress': progress,
      '@/lib/sampledAnimation': sampling,
      '@/lib/utils': utils,
    },
    globals,
  );
  const appearanceDep = {
    motionTier: () => motionTierValue,
    motionScale: () => motionScaleValue,
    scaledMs: (ms) => ms * motionScaleValue,
  };
  const motionReal = load(
    'lib/hero/motion.ts',
    {
      './constants': constants,
      './geometry': geometry,
      './flight': flightMod,
      './plane': planeReal,
      './progress': progress,
      './probe': { heroProbeMark() {} },
      './follow': { followHeroWindowScroll: () => ({ offset: () => 0, release() {} }) },
      './containerTracks': containerTracks,
      './overlayTracks': {
        buildOverlayAnimations: () => [],
        readHeroOverlayOpacities: () => {
          counts.opacities += 1;
          return new Map([[floatingBack, 1]]);
        },
        readOverlayPoses: () => new Map(),
      },
      './backgroundTrack': bgTrackReal,
      '@/lib/appearance': appearanceDep,
      '@/lib/utils': utils,
    },
    globals,
  );

  const domDep = {
    ...domReal,
    findImageHeroThumbnail: () => {
      counts.findThumbnail += 1;
      return thumbnail;
    },
    getHeroBackgroundVisual: () => bgVisual,
    getHeroRectWithoutAncestorTransform: (el, ancestor) => {
      counts.untransform += 1;
      return domReal.getHeroRectWithoutAncestorTransform(el, ancestor);
    },
    getHeroCornerRadius: () => {
      counts.cornerRadius += 1;
      return 16;
    },
    getVisualMedia: () => {
      counts.getVisualMedia += 1;
      return finalImg;
    },
  };
  const planeDep = {
    ...planeReal,
    getGalleryScrollPlane: (hint) => {
      counts.getPlane += 1;
      return planeReal.getGalleryScrollPlane(hint);
    },
  };

  class FakeMotion {
    landed = new Promise(() => {});
    constructor(opts) {
      counts.motionCalls.push(opts);
    }
    getPrimaryAnimation() {
      return null;
    }
    getLegDuration() {
      return 308;
    }
    dispose() {}
  }

  let activeRecord = {
    token: 'tok-42',
    sessionId: 1,
    imageId: 42,
    detailHref: '/pic/42',
    background: { pathname: '/', search: '' },
    snapshot: { image: { id: 42 }, sourceKey: 'card-42', previewFrame: null, createdAt: 0 },
    backgroundDepth: 2,
  };
  let historyListener = null;
  const historyDep = {
    currentHeroHref: () => `${windowObj.location.pathname}${windowObj.location.search}`,
    normalizeHeroHref: (href) => href,
    imageHeroHistory: {
      initialize(fn) {
        historyListener = fn;
        return () => {
          historyListener = null;
        };
      },
      noteObservedLocation() {},
      currentMarker: () => ({
        token: activeRecord.token,
        role: 'guard',
        sessionId: 1,
        imageId: activeRecord.imageId,
        detailHref: activeRecord.detailHref,
        background: activeRecord.background,
        backgroundDepth: 2,
      }),
      currentRole: () => 'guard',
      recordForToken: (token) => (token === activeRecord.token ? activeRecord : null),
      isGuard: () => true,
      ensureBackground: async () => true,
      waitForStable: async () => true,
      restoreGuard: async () => true,
    },
  };
  const sessionHelpers = load(
    'lib/hero/session.ts',
    { './scheduler': { heroFrameScheduler: { cancel() {}, dispose() {} } } },
    globals,
  );
  const runtimeDep = { ...load('lib/hero/runtime.ts', {}, globals), bindImageHeroEngine() {} };
  const route = {
    surfaceId: 's-42',
    imageId: 42,
    href: '/pic/42',
    overlay,
    scroller: overlayScroller,
    content,
    floatingBack,
    target,
    epoch: 1,
    previewPaintable: true,
    resolvedWithoutMedia: false,
    seal: null,
    sealOwner: null,
    interaction: null,
    interactionOwner: null,
    targetSeal: null,
    pull: {
      isActive: Boolean(options.pullActive),
      pullTarget: overlayScroller,
      cancelSettle() {},
      getPose: () => ({ x: 0, distance: 40 }),
      prime() {},
      reset() {},
      dispose() {},
    },
  };
  const routesList = [route];
  const routesDep = {
    HeroRouteRegistry: class {
      idleOwner = Symbol('idle');
      values = () => routesList.values();
      bumpEpoch() {}
      register = () => route;
      unregister() {}
      get = () => route;
      setTarget(r, nextTarget) {
        r.target = nextTarget;
      }
      findByImage = (id) => (id === route.imageId && route.overlay.isConnected ? route : null);
      reveal = () => true;
      seal() {}
      sealAllExcept() {}
      freeze = () => ({ release() {}, applyInert() {} });
      sealTarget = () => ({ release() {} });
    },
  };
  const motionDep = {
    ...motionReal,
    HeroMotion: FakeMotion,
  };
  const dependencies = {
    './constants': constants,
    './dom': domDep,
    './plane': planeDep,
    './flight': {
      createHeroFlight: (opts) => {
        counts.createFlight += 1;
        return {
          layer: createElement(),
          flyer: createElement(),
          clip: createElement(),
          image: createElement(),
          plane: opts.plane,
          release() {},
        };
      },
    },
    './frameCache': {
      captureHeroFrame: () => liveAsset,
      isHeroFrameAlive: (asset) => Boolean(asset?.alive?.()),
      warmHeroDetailFinalFrame: () => () => {},
    },
    './geometry': geometry,
    './gestures': { bindHeroDismissGesture: () => () => {} },
    './history': historyDep,
    './input': {
      hasActiveHeroInput: () => false,
      initializeHeroInput() {},
      isHeroInteractionQuiet: () => true,
      isHeroInteractionQuietFor: () => true,
      subscribeHeroInteraction: () => () => {},
      subscribeHeroViewportInvalidation: () => () => {},
      waitForHeroInteractionQuiet: async () => 'quiet',
    },
    './motion': motionDep,
    './probe': { heroProbeMark() {}, heroProbeDisabled: () => false },
    './pull': { HeroPullSurface: class {} },
    './routes': routesDep,
    './runtime': runtimeDep,
    './scheduler': { heroFrameScheduler: { cancel() {}, dispose() {} } },
    './scroll': {
      HeroScrollContinuity: class {
        addDeltaSource() {}
        takeOverReturnInput() {}
        release() {}
      },
    },
    './scrollBridge': { createOpeningScrollBridge() {}, getOpeningPlane() {}, readOpeningScroll() {} },
    './session': sessionHelpers,
    './backgroundScroll': load(
      'lib/hero/backgroundScroll.ts',
      { './constants': constants, './history': historyDep },
      globals,
    ),
    './stepSync': load(
      'lib/hero/stepSync.ts',
      { './history': historyDep, './runtime': runtimeDep, './session': sessionHelpers },
      globals,
    ),
    './armedOpen': { armOpen() {}, disarmOpen() {}, prepareArmedFlight() {} },
    './openingAdoption': { guardRouteClicks: () => () => {}, releaseAdoption() {} },
    './openingFlow': {
      bindOpeningPullRecognizer() {},
      completeOpeningHandoff: () => false,
      resumeOpening: () => false,
      retargetReversing: () => false,
      reverseOpening: async () => {},
      startOpening() {},
    },
    './viewportReaim': { handleViewportInvalidation() {}, measureViewportDestination: () => null },
    '@/lib/afterFirstFrame': { afterFirstFrame: () => () => {} },
    '@/lib/appearance': appearanceDep,
    '@/lib/constants': { LS_KEYS },
    '@/lib/ime': { isImeEvent: () => false },
    '@/lib/imageSequence': { revealInImageSequence: async () => false },
  };
  dependencies['./sessionTypes'] = load('lib/hero/sessionTypes.ts', dependencies, globals);
  dependencies['./closingFlow'] = load('lib/hero/closingFlow.ts', dependencies, globals);
  dependencies['./historyReconcile'] = load('lib/hero/historyReconcile.ts', dependencies, globals);
  const { HeroController } = load('lib/hero/controller.ts', dependencies, globals);
  const controller = new HeroController();
  controller.initialize();
  controller.detailRecord = activeRecord;
  controller.setPhase('detail-idle', null, activeRecord.background, 42);
  const resetCounts = () => {
    for (const key of Object.keys(counts)) {
      if (Array.isArray(counts[key])) counts[key].length = 0;
      else counts[key] = 0;
    }
  };
  return {
    controller,
    clock,
    windowObj,
    visualViewport,
    root,
    appMain,
    slotPage,
    bgVisual,
    anchor,
    appendedNodes,
    route,
    thumbnail,
    target,
    overlay,
    overlayScroller,
    zoomBtn,
    stepArrow,
    detailScrollbar,
    counts,
    resetCounts,
    getRecord: () => activeRecord,
    setRecord: (next) => {
      activeRecord = next;
      controller.detailRecord = next;
    },
    setMotion: (tier, scale) => {
      motionTierValue = tier;
      motionScaleValue = scale;
    },
    emitHistory: (nav) => historyListener?.(nav),
    nav: { push() {}, replace() {} },
  };
}

function createNextHistoryHarness({ useMessageChannel = true, patchedReplaceState = true, initialNA = true } = {}) {
  const baseTree = { tree: ['__PAGE__'], renderedSearch: '' };
  const detailTree = { tree: ['pic', '7'], renderedSearch: '' };
  const initialState = initialNA
    ? { __NA: true, _N: false, __PRIVATE_NEXTJS_INTERNALS_TREE: baseTree, custom: 'keep-me' }
    : { custom: 'plain' };
  const entries = [{ href: 'https://fixture.test/user/1', state: initialState }];
  let index = 0;
  const order = [];
  const replaceCalls = [];
  const nextRestores = [];
  const nextPopEvents = [];
  const pendingChannels = [];
  const pendingTimeouts = [];

  class FakeMessageChannel {
    constructor() {
      this.port1 = { onmessage: null };
      this.port2 = {
        postMessage: () => {
          pendingChannels.push(() => this.port1.onmessage?.({ type: 'message' }));
        },
      };
    }
  }

  const windowObj = Object.assign(new EventTarget(), {
    location: new URL(entries[0].href),
    event: undefined,
    setTimeout(cb) {
      const entry = { cb, cancelled: false };
      pendingTimeouts.push(entry);
      return pendingTimeouts.length;
    },
    clearTimeout(id) {
      const entry = pendingTimeouts[id - 1];
      if (entry) entry.cancelled = true;
    },
  });
  const select = () => {
    windowObj.location = new URL(entries[index].href);
  };
  windowObj.history = {
    get state() {
      return entries[index].state;
    },
    pushState(state, _title, href) {
      entries.splice(index + 1);
      entries.push({ state, href: new URL(href, windowObj.location.href).href });
      index += 1;
      select();
    },
    replaceState(data, _title, href) {
      replaceCalls.push({ data: data ? { ...data } : data, href, windowEventType: windowObj.event?.type });
      let nextData = data;
      if (patchedReplaceState && !(data?.__NA || data?._N)) {
        order.push('replaceState-restore');
        const current = entries[index].state;
        nextData = { ...(data ?? {}) };
        if (current?.__NA) nextData.__NA = current.__NA;
        if (current?.__PRIVATE_NEXTJS_INTERNALS_TREE) {
          nextData.__PRIVATE_NEXTJS_INTERNALS_TREE = current.__PRIVATE_NEXTJS_INTERNALS_TREE;
        }
        nextRestores.push({ href, tree: current?.__PRIVATE_NEXTJS_INTERNALS_TREE });
      }
      entries[index] = { state: nextData, href: new URL(href, windowObj.location.href).href };
      select();
    },
    go(delta) {
      queueMicrotask(() => dispatchPop(index + delta));
    },
  };

  const dispatchPop = (targetIndex) => {
    index = targetIndex;
    select();
    const event = new Event('popstate');
    Object.defineProperty(event, 'state', { value: entries[index].state });
    windowObj.event = event;
    try {
      windowObj.dispatchEvent(event);
    } finally {
      windowObj.event = undefined;
    }
  };

  const { imageHeroHistory: history } = load(
    'lib/hero/history.ts',
    {
      '@/lib/historyLayers': {
        consumeHistoryLayerPop: () => false,
        historyLayerBeneath: () => null,
        registerPriorityPopState: (listener) => {
          windowObj.addEventListener('popstate', listener, { capture: true });
          return () => windowObj.removeEventListener('popstate', listener, { capture: true });
        },
        setHistoryLayerGate() {},
        settleHistoryLayers: async () => {},
      },
      '@/lib/utils': { randomId: () => 'c2-test' },
    },
    { window: windowObj, MessageChannel: useMessageChannel ? FakeMessageChannel : undefined },
  );
  history.initialize(() => {});
  // Emulate Next.js App Router's bubble-phase popstate listener registered after priority capture.
  windowObj.addEventListener('popstate', (event) => {
    nextPopEvents.push(event.state);
  });

  const record = history.createRecord({ image: { id: 7 } }, { pathname: '/user/1', search: '' }, '/pic/7', 1);
  assert.equal(history.claim(record), true);
  windowObj.history.pushState(
    initialNA ? { __NA: true, __PRIVATE_NEXTJS_INTERNALS_TREE: detailTree } : {},
    '',
    '/pic/7',
  );
  assert.equal(history.install(record), true);
  replaceCalls.length = 0;

  const flushMicrotasks = async () => {
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
  };
  const flushAfterDispatch = async () => {
    while (pendingChannels.length > 0) pendingChannels.shift()();
    while (pendingTimeouts.length > 0) {
      const next = pendingTimeouts.shift();
      if (!next.cancelled) next.cb();
    }
    await flushMicrotasks();
  };

  return {
    history,
    record,
    windowObj,
    entries,
    baseTree,
    order,
    replaceCalls,
    nextRestores,
    nextPopEvents,
    pendingChannels,
    getIndex: () => index,
    dispatchPop,
    flushMicrotasks,
    flushAfterDispatch,
  };
}

test('C1 caches idle return close plan after 4 rAFs + idle with zero live DOM/animate writes and skips geometry reads on hit', async () => {
  const h = createClosePlanHarness();
  h.resetCounts();

  // First 3 frames must not build the plan yet.
  for (let i = 0; i < 3; i += 1) h.clock.flushFrame();
  assert.equal(h.counts.findThumbnail, 0);
  h.clock.flushFrame();
  assert.equal(h.counts.findThumbnail, 0, 'waits for requestIdleCallback after the 4th rAF');
  h.clock.flushIdle();

  assert.equal(h.appendedNodes.length, 0, 'must not attach flight layer or close shield during detail-idle');
  assert.equal(h.route.overlay.getAttribute('data-image-hero-close-ready'), '');
  assert.equal(getEventListeners(h.overlayScroller, 'scroll').length, 1);
  assert.equal(getEventListeners(h.appMain, 'scroll').length, 1);
  assert.equal(getEventListeners(h.windowObj, 'resize').length, 1);
  assert.equal(getEventListeners(h.visualViewport, 'resize').length, 1);

  h.resetCounts();
  void h.controller.requestClose({ imageId: 42, navigation: h.nav, cause: 'escape' });

  assert.equal(h.counts.findThumbnail, 0, 'warm hit skips findThumbnail');
  assert.equal(h.counts.getPlane, 0, 'warm hit skips getGalleryScrollPlane');
  assert.equal(h.counts.untransform, 0, 'warm hit skips getHeroRectWithoutAncestorTransform');
  assert.equal(h.counts.targetRect, 0, 'warm hit skips target rect read');
  assert.equal(h.counts.overlayRect, 0, 'warm hit skips overlay rect read');
  assert.equal(h.counts.cornerRadius, 0, 'warm hit skips corner-radius read');
  assert.equal(h.counts.opacities, 0, 'warm hit skips overlay opacity reads');
  assert.equal(h.counts.getVisualMedia, 0, 'warm hit skips getVisualMedia computed-style read for static final img');
  assert.equal(h.counts.motionCalls.length, 1);
  const precomputed = h.counts.motionCalls[0].precomputed;
  assert.ok(precomputed, 'passes precomputed return tracks to HeroMotion');
  assert.equal(precomputed.containerKeyframes.clip.length, constants.HERO_PROGRESS_SAMPLES);
  assert.equal(precomputed.containerKeyframes.counter.length, constants.HERO_PROGRESS_SAMPLES);
  assert.equal(precomputed.flightKeyframes.flyer.length, constants.HERO_PROGRESS_SAMPLES);
  assert.equal(precomputed.flightKeyframes.image.length, constants.HERO_PROGRESS_SAMPLES);

  // Passive listeners detach as soon as the plan is consumed.
  assert.equal(getEventListeners(h.overlayScroller, 'scroll').length, 0);
  assert.equal(getEventListeners(h.appMain, 'scroll').length, 0);
  assert.equal(getEventListeners(h.windowObj, 'resize').length, 0);
  assert.equal(getEventListeners(h.visualViewport, 'resize').length, 0);

  // C3(c): concrete zoom, step-arrow and scrollbar elements receive inline hide leases during close.
  assert.equal(h.zoomBtn.style.opacity, '0');
  assert.equal(h.zoomBtn.style.transition, 'none');
  assert.equal(h.stepArrow.style.opacity, '0');
  assert.equal(h.stepArrow.style.transition, 'none');
  assert.equal(h.detailScrollbar.style.opacity, '0');
  assert.equal(h.detailScrollbar.style.transition, 'none');
  assert.equal(h.detailScrollbar.style.visibility, 'hidden');
  assert.equal(h.detailScrollbar.style.pointerEvents, 'none');

  h.controller.destroy();
  assert.equal(h.zoomBtn.style.opacity, '1');
  assert.equal(h.zoomBtn.style.transition, 'opacity 150ms');
  assert.equal(h.detailScrollbar.style.opacity, '');
  assert.equal(h.detailScrollbar.style.transition, '');
});

test('C1 invalidates the cached close plan across scroll, resize, motion change, route/record change, disconnect, pullActive, and destroy', () => {
  const cases = [
    ['route scroller scroll', (h) => h.overlayScroller.dispatchEvent(new Event('scroll'))],
    ['gallery scroller scroll', (h) => h.appMain.dispatchEvent(new Event('scroll'))],
    ['window resize', (h) => h.windowObj.dispatchEvent(new Event('resize'))],
    ['visualViewport resize', (h) => h.visualViewport.dispatchEvent(new Event('resize'))],
    ['motion tier change', (h) => h.setMotion('reduced', 1)],
    ['motion speed change', (h) => h.setMotion('standard', 0.5)],
    ['data-perf-no-corner toggle', (h) => h.root.setAttribute('data-perf-no-corner', '')],
    ['clearDetailFinalWarm (step swap)', (h) => h.controller.clearDetailFinalWarm()],
    ['observeRoute change', (h) => h.controller.observeRoute('/pic/99')],
    ['record token change', (h) => h.setRecord({ ...h.getRecord(), token: 'tok-other' })],
    ['target replaced', (h) => h.controller.updateRouteTarget('s-42', createElement())],
    ['thumbnail disconnected', (h) => (h.thumbnail.isConnected = false)],
    ['overlay disconnected', (h) => (h.route.overlay.isConnected = false)],
    ['pull active', (h) => (h.route.pull.isActive = true)],
  ];

  for (const [label, invalidate] of cases) {
    const h = createClosePlanHarness();
    h.clock.warmToIdle();
    h.resetCounts();
    invalidate(h);
    const taken = h.controller.takePreparedClosePlan(42, h.route, h.getRecord());
    assert.equal(taken, null, `expected invalidation on ${label}`);
    assert.equal(getEventListeners(h.overlayScroller, 'scroll').length, 0, `${label} leaked route scroll listener`);
    assert.equal(getEventListeners(h.appMain, 'scroll').length, 0, `${label} leaked gallery scroll listener`);
    assert.equal(getEventListeners(h.windowObj, 'resize').length, 0, `${label} leaked resize listener`);
    assert.equal(getEventListeners(h.visualViewport, 'resize').length, 0, `${label} leaked visualViewport listener`);
    h.controller.destroy();
  }

  // destroy() clears active listeners even without consuming the plan.
  const d = createClosePlanHarness();
  d.clock.warmToIdle();
  d.controller.destroy();
  assert.equal(getEventListeners(d.overlayScroller, 'scroll').length, 0);
  assert.equal(getEventListeners(d.appMain, 'scroll').length, 0);
  assert.equal(getEventListeners(d.windowObj, 'resize').length, 0);
  assert.equal(getEventListeners(d.visualViewport, 'resize').length, 0);

  // User guard -> base Back pop preserves the cached plan for the immediate startClosing call.
  const back = createClosePlanHarness();
  back.clock.warmToIdle();
  back.resetCounts();
  back.emitHistory({
    previous: 'guard',
    position: 'base',
    marker: { token: 'tok-42', role: 'base' },
    record: back.getRecord(),
    programmatic: false,
    programmaticToken: null,
    late: false,
    href: '/pic/42',
  });
  assert.equal(back.counts.targetRect, 0, 'guard -> base Back close consumes the warm plan with zero target rect read');
  assert.ok(back.counts.motionCalls[0]?.precomputed, 'guard -> base Back close reuses precomputed return tracks');
  back.controller.destroy();
});

test('C1 cold path deduplicates gallery scroll plane and ancestor-untransformed landing rect reads', () => {
  const h = createClosePlanHarness();
  h.resetCounts();
  void h.controller.requestClose({ imageId: 42, navigation: h.nav, cause: 'escape' });

  assert.equal(h.counts.motionCalls.length, 1);
  assert.equal(h.counts.motionCalls[0].precomputed, null);
  assert.equal(h.counts.getPlane, 1, 'cold path queries gallery scroll plane once');
  assert.equal(h.counts.untransform, 1, 'cold path un-transforms gallery thumbnail once');
  h.controller.destroy();
});

test('C1 dismiss cause bypasses the warm container close plan and falls back to live calculation', () => {
  const h = createClosePlanHarness({ pullActive: false });
  h.clock.warmToIdle();
  h.resetCounts();
  void h.controller.requestClose({
    imageId: 42,
    navigation: h.nav,
    cause: 'dismiss',
    backgroundMode: 'continue',
    releaseVelocity: { x: 0, y: 0.8 },
  });
  assert.equal(h.counts.motionCalls.length, 1);
  assert.equal(h.counts.motionCalls[0].precomputed, null);
  assert.equal(h.counts.motionCalls[0].choreography, 'dismiss');
  assert.ok(h.counts.targetRect >= 1, 'dismiss re-reads target geometry live');
  h.controller.destroy();
});

test('C1 HeroMotion reuses precomputed flight and container keyframes once without rebuilding them', () => {
  let flightKeyframesBuilt = 0;
  let containerKeyframesBuilt = 0;
  let legsBuilt = 0;
  const animatedKeyframes = [];
  const makeAnimNode = () => {
    const node = createElement();
    node.animate = (kf) => {
      animatedKeyframes.push(kf);
      return {
        finished: new Promise(() => {}),
        ready: new Promise(() => {}),
        currentTime: 0,
        startTime: 1,
        cancel() {},
      };
    };
    return node;
  };
  const clip = makeAnimNode();
  const unclip = makeAnimNode();
  const content = makeAnimNode();
  const overlay = createElement({
    querySelector: (sel) => {
      if (sel === constants.HERO_CLIP_SELECTOR) return clip;
      if (sel === constants.HERO_UNCLIP_SELECTOR) return unclip;
      if (sel === constants.HERO_CONTENT_SELECTOR) return content;
      return null;
    },
  });
  const anchor = createElement();
  const scroller = createElement();
  const plane = {
    anchor,
    scroller,
    host: { element: scroller, top: 0, left: 0, width: 390, height: 844 },
    originLeft: 0,
    originTop: 0,
    scrollLeft: 0,
    scrollTop: 0,
    viewportWidth: 390,
    viewportHeight: 844,
    maxScrollLeft: 0,
    maxScrollTop: 1200,
  };
  const from = { left: 24, top: 88, width: 342, height: 274 };
  const to = { left: 16, top: 120, width: 170, height: 220 };
  const host = { left: 0, top: 0, width: 390, height: 844 };

  const globals = {
    document: { documentElement: createElement() },
    performance: { now: () => 500 },
    setTimeout,
    clearTimeout,
  };
  const motionMod = load(
    'lib/hero/motion.ts',
    {
      './constants': constants,
      './geometry': geometry,
      './flight': {
        ...flightMod,
        createHeroLeg: (args) => {
          legsBuilt += 1;
          return flightMod.createHeroLeg(args);
        },
        buildFlightKeyframes: (flight, leg) => {
          flightKeyframesBuilt += 1;
          return flightMod.buildFlightKeyframes(flight, leg);
        },
      },
      './plane': load('lib/hero/plane.ts', { './constants': constants, '@/lib/utils': utils }, globals),
      './progress': progress,
      './probe': { heroProbeMark() {} },
      './follow': { followHeroWindowScroll: () => ({ offset: () => 0, release() {} }) },
      './containerTracks': {
        ...containerTracks,
        buildContainerKeyframeSet: (cLeg, leg) => {
          containerKeyframesBuilt += 1;
          return containerTracks.buildContainerKeyframeSet(cLeg, leg);
        },
      },
      './overlayTracks': {
        buildOverlayAnimations: () => [],
        readHeroOverlayOpacities: () => new Map(),
        readOverlayPoses: () => new Map(),
      },
      './backgroundTrack': {
        buildBackgroundAnimation: () => ({
          animation: { finished: new Promise(() => {}), cancel() {} },
          element: createElement(),
        }),
        cancelDeferredHeroBackgroundRelease() {},
        claimHeroBackgroundOwner() {},
        clearInactiveHeroBackground() {},
        disownHeroBackground() {},
        ownsHeroBackground: () => false,
        readBackgroundPivot: () => 422,
        readHeroBackgroundAmount: () => 0,
        scheduleDeferredHeroBackgroundRelease() {},
        syncIdleHeroBackgroundOrigin() {},
      },
      '@/lib/appearance': { motionTier: () => 'standard', motionScale: () => 1, scaledMs: (ms) => ms },
      '@/lib/utils': utils,
    },
    globals,
  );

  const precomputed = motionMod.precomputeReturnMotionTracks({ overlay, plane, from, to, cardRadius: 16, host });
  assert.equal(legsBuilt, 1);
  assert.equal(flightKeyframesBuilt, 1);
  assert.equal(containerKeyframesBuilt, 1);
  assert.equal(animatedKeyframes.length, 0);

  const motion = new motionMod.HeroMotion({
    flight: {
      layer: makeAnimNode(),
      compensator: makeAnimNode(),
      flyer: makeAnimNode(),
      clip: makeAnimNode(),
      image: makeAnimNode(),
      plane,
      base: from,
      sourceRadius: 16,
      targetRadius: constants.HERO_TARGET_RADIUS_PX,
      release() {},
    },
    from,
    to,
    direction: 'back',
    background: null,
    overlay,
    floatingBack: null,
    preread: { planeScroll: { top: 0, left: 0 }, opacities: new Map() },
    container: { card: to, cardRadius: 16, host },
    precomputed,
  });
  assert.equal(legsBuilt, 1, 'reused precomputed HeroLeg');
  assert.equal(flightKeyframesBuilt, 1, 'reused precomputed FlightKeyframes');
  assert.equal(containerKeyframesBuilt, 1, 'reused precomputed ContainerKeyframeSet');
  assert.equal(animatedKeyframes[0], precomputed.flightKeyframes.flyer);
  assert.equal(animatedKeyframes[1], precomputed.flightKeyframes.image);
  assert.equal(animatedKeyframes[2], precomputed.containerKeyframes.clip);
  assert.equal(animatedKeyframes[3], precomputed.containerKeyframes.counter);
  motion.dispose();
});

test('C2 suppresses eager Next onPopState on programmatic ensureBackground and replays via replaceState outside popstate', async () => {
  for (const useMessageChannel of [true, false]) {
    const h = createNextHistoryHarness({ useMessageChannel });
    const ensurePromise = h.history.ensureBackground(h.record).then((ok) => {
      h.order.push(`resolved:${ok}`);
      return ok;
    });
    await h.flushMicrotasks();

    assert.equal(h.getIndex(), 0);
    assert.equal(h.nextPopEvents.length, 0, 'suppressed synchronous bubble popstate listener');
    assert.equal(h.replaceCalls.length, 0, 'waits until afterDispatch before calling replaceState');

    await h.flushAfterDispatch();
    assert.equal(await ensurePromise, true);
    assert.equal(h.replaceCalls.length, 1);
    assert.equal(h.replaceCalls[0].windowEventType, undefined);
    assert.equal('__NA' in h.replaceCalls[0].data, false, 'strips __NA so patched replaceState calls restore()');
    assert.equal('_N' in h.replaceCalls[0].data, false, 'strips _N so patched replaceState calls restore()');
    assert.equal(h.replaceCalls[0].data.custom, 'keep-me');
    assert.equal(h.nextRestores.length, 1);
    assert.deepEqual(h.nextRestores[0], { href: 'https://fixture.test/user/1', tree: h.baseTree });
    assert.equal(h.entries[0].state.__NA, true, 'restores __NA via Next patch');
    assert.equal(h.entries[0].state.__PRIVATE_NEXTJS_INTERNALS_TREE, h.baseTree);
    assert.equal(h.entries.length, 4, 'preserves forward stack for forward-replay');
    assert.deepEqual(h.order, ['replaceState-restore', 'resolved:true'], 'queues restore ahead of waiter resolution');
  }
});

test('C2 re-attaches Next internal history keys when replaceState is unpatched', async () => {
  const h = createNextHistoryHarness({ patchedReplaceState: false });
  const promise = h.history.ensureBackground(h.record);
  await h.flushMicrotasks();
  await h.flushAfterDispatch();
  assert.equal(await promise, true);
  assert.equal(h.replaceCalls.length, 2, 'safeguard issues a second replaceState restoring stripped internals');
  assert.equal(h.entries[0].state.__NA, true);
  assert.equal(h.entries[0].state.__PRIVATE_NEXTJS_INTERNALS_TREE, h.baseTree);
  assert.equal(h.entries[0].state.custom, 'keep-me');
});

test('C2 skips deferred replaceState on popSerial race and leaves user/non-Hero pops eager', async () => {
  // 1. A rapid pop arriving before afterDispatch increments popSerial and cancels the stale replaceState.
  const race = createNextHistoryHarness();
  const promise = race.history.ensureBackground(race.record);
  await race.flushMicrotasks();
  assert.equal(race.nextPopEvents.length, 0);
  // Forward-replay hits provisional entry before MessageChannel drains.
  race.dispatchPop(1);
  await race.flushAfterDispatch();
  assert.equal(await promise, false);
  assert.equal(race.replaceCalls.length, 0, 'stale ensureBackground pop must not clobber newer entry');
  assert.equal(race.nextPopEvents.length, 1, 'non-ensureBackground forward pop reaches Next onPopState untouched');

  // 2. Direct user browser Back straight to gallery (__NA: true, no ensureBackground waiter) remains eager.
  const userPop = createNextHistoryHarness();
  userPop.dispatchPop(0);
  await userPop.flushAfterDispatch();
  assert.equal(userPop.nextPopEvents.length, 1, 'user pop to gallery must propagate eagerly');
  assert.equal(userPop.replaceCalls.length, 0);

  // 3. Entries without __NA: true propagate natively instead of calling replaceState.
  const plain = createNextHistoryHarness({ initialNA: false });
  const plainDone = plain.history.ensureBackground(plain.record);
  await plain.flushMicrotasks();
  await plain.flushAfterDispatch();
  assert.equal(await plainDone, true);
  assert.equal(plain.nextPopEvents.length, 1);
  assert.equal(plain.replaceCalls.length, 0);
});

test('C3 omits dead data-image-hero-closing on #app-main, retains background transformOrigin when keepWillChange is set, and canonicalizes leased transition cleanup', () => {
  // (a) closing.flight writes data-image-hero-closing strictly on .os-slot-page.
  const h = createClosePlanHarness();
  const closingSession = { id: 9, kind: 'closing', snapshot: h.getRecord().snapshot };
  h.controller.foreground = closingSession;
  h.controller.setPhase('closing.flight', closingSession, { pathname: '/', search: '' }, 42);
  assert.equal(h.appMain.hasAttribute('data-image-hero-closing'), false, '#app-main must not carry dead closing attr');
  assert.equal(h.slotPage.getAttribute('data-image-hero-closing'), 'true', '.os-slot-page keeps closing attr');
  h.controller.foreground = null;
  h.controller.setPhase('gallery-idle', null, null, null);
  assert.equal(h.slotPage.hasAttribute('data-image-hero-closing'), false);
  h.controller.destroy();

  // (b) backgroundTrack retains transformOrigin across detail-idle (keepWillChange: true) and skips redundant writes.
  let originWrites = 0;
  let rawOrigin = 'center 400px';
  const bg = {
    isConnected: true,
    style: {
      transform: 'scale(0.97)',
      willChange: 'transform',
      get transformOrigin() {
        return rawOrigin;
      },
      set transformOrigin(value) {
        originWrites += 1;
        rawOrigin = value;
      },
    },
  };
  const bgTrack = load(
    'lib/hero/backgroundTrack.ts',
    {
      './constants': constants,
      './containerTracks': containerTracks,
      './dom': { parseMatrix2D: () => null },
      './geometry': geometry,
      './progress': progress,
      '@/lib/sampledAnimation': sampling,
      '@/lib/utils': utils,
    },
    { window: { setTimeout, clearTimeout }, requestAnimationFrame: () => 1, cancelAnimationFrame() {} },
  );
  const owner = Symbol('open');
  bgTrack.claimHeroBackgroundOwner(bg, owner);
  bgTrack.disownHeroBackground(bg, owner, true, true);
  bgTrack.clearInactiveHeroBackground(bg, { keepWillChange: true });
  assert.equal(bg.style.transform, '');
  assert.equal(bg.style.transformOrigin, 'center 400px');
  assert.equal(bg.style.willChange, 'transform');
  assert.equal(originWrites, 0, 'retaining transformOrigin performs zero writes');

  bgTrack.syncIdleHeroBackgroundOrigin(bg, 400);
  assert.equal(originWrites, 0, 'unchanged idle pivot skips transformOrigin write');
  bgTrack.syncIdleHeroBackgroundOrigin(bg, 680);
  assert.equal(bg.style.transformOrigin, 'center 680px');
  assert.equal(originWrites, 1, 'scrolled idle pivot updates transformOrigin once');
  bg.style.transform = 'scale(0.99)';
  bgTrack.syncIdleHeroBackgroundOrigin(bg, 900);
  assert.equal(bg.style.transformOrigin, 'center 680px', 'non-empty transform skips idle origin rewrite');

  bg.style.transform = '';
  bgTrack.clearInactiveHeroBackground(bg, { deferWillChangeRelease: true });
  assert.equal(bg.style.transformOrigin, '', 'leaving to gallery-idle clears transformOrigin');

  // (c) leaseHeroClosingFlightChrome restores transition even if CSSOM canonicalizes 'none'.
  const dom = load('lib/hero/dom.ts', { './constants': constants }, {});
  let storedTransition = 'opacity 200ms ease';
  const zoom = {
    style: {
      opacity: '',
      get transition() {
        return storedTransition;
      },
      set transition(value) {
        storedTransition = value === 'none' ? 'none 0s ease 0s' : value;
      },
    },
  };
  const overlay = {
    querySelectorAll: (sel) => (sel.includes('data-image-detail-zoom') ? [zoom] : []),
  };
  const lease = dom.leaseHeroClosingFlightChrome(overlay);
  assert.equal(zoom.style.opacity, '0');
  assert.equal(storedTransition, 'none 0s ease 0s');
  lease.release();
  assert.equal(zoom.style.opacity, '');
  assert.equal(storedTransition, 'opacity 200ms ease');
});
