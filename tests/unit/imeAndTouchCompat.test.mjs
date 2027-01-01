/**
 * Cross-engine compatibility unit tests for Chinese IME Escape/Enter guards,
 * `visualViewport` virtual-keyboard inset handling, Sheet vertical bounce suppression,
 * and Hero pull-to-dismiss `touch-action` fallback (Firefox >= 115 & Safari >= 16.4).
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
import { readRepoFile } from '../helpers/env.mjs';
import { createReactHarness, findElement, loadTsModule, loadWithReactCompiler } from '../helpers/vmLoader.mjs';

requireTypeStripping('imeAndTouchCompat');

const ime = await import('@/lib/ime.ts');
const heroConstants = await import('@/lib/hero/constants.ts');
const { HeroVelocityTracker } = await import('@/lib/hero/velocity.ts');
const heroPull = {
  PULL_REST: { raw: 0, translateY: 0, translateX: 0, progress: 0 },
  createPullSample: (y, x) => ({ raw: Math.max(0, y), translateY: Math.max(0, y), translateX: x, progress: 0 }),
};

function createEventHub() {
  const entries = [];
  return {
    entries,
    addEventListener(type, listener, options) {
      const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
      const passive = typeof options === 'object' && options !== null ? options.passive : undefined;
      entries.push({ type, listener, capture, passive });
    },
    removeEventListener(type, listener, options) {
      const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
      const index = entries.findIndex(
        (entry) => entry.type === type && entry.listener === listener && entry.capture === capture,
      );
      if (index >= 0) entries.splice(index, 1);
    },
    dispatch(type, event) {
      for (const entry of entries.filter((item) => item.type === type)) {
        entry.listener(event);
      }
    },
    count(type) {
      return type ? entries.filter((item) => item.type === type).length : entries.length;
    },
  };
}

function makeEvent(fields = {}) {
  return {
    defaultPrevented: false,
    cancelable: true,
    propagationStopped: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    stopPropagation() {
      this.propagationStopped = true;
    },
    stopImmediatePropagation() {
      this.propagationStopped = true;
    },
    ...fields,
  };
}

/* ----- 1. lib/ime.ts ------------------------------------------------------------------------- */

test('isImeEvent detects standard isComposing, Safari keyCode/which 229, Process key, and React synthetic events', () => {
  assert.equal(ime.IME_PROCESS_KEY_CODE, 229);
  assert.equal(ime.isImeEvent({ key: 'Escape', isComposing: true, keyCode: 27 }), true);
  assert.equal(ime.isImeEvent({ key: 'Escape', isComposing: false, keyCode: 229 }), true);
  assert.equal(ime.isImeEvent({ key: 'Enter', isComposing: false, which: 229 }), true);
  assert.equal(ime.isImeEvent({ key: 'Process', isComposing: false, keyCode: 0 }), true);
  assert.equal(ime.isImeEvent({ key: 'Enter', nativeEvent: { isComposing: true, keyCode: 13 } }), true);
  assert.equal(ime.isImeEvent({ key: 'Enter', nativeEvent: { isComposing: false, keyCode: 229 } }), true);
  assert.equal(ime.isImeEvent({ key: 'Escape', nativeEvent: { isComposing: false, which: 229 } }), true);

  assert.equal(ime.isImeEvent({ key: 'Escape', isComposing: false, keyCode: 27 }), false);
  assert.equal(ime.isImeEvent({ key: 'Enter', isComposing: false, keyCode: 13 }), false);
  assert.equal(ime.isImeEvent({ key: 'Enter', nativeEvent: { isComposing: false, keyCode: 13 } }), false);
});

/* ----- 2. lib/overlay.ts IME Escape / Tab guard ---------------------------------------------- */

test('overlay Escape ignores IME composition and Safari keyCode 229 while closing on plain Escape', async () => {
  const docHub = createEventHub();
  const panel = {
    isConnected: true,
    hasAttribute: () => false,
    closest: () => null,
    getClientRects: () => [{ width: 400, height: 300 }],
    querySelector: () => null,
    focus() {},
  };
  const fakeDocument = {
    ...docHub,
    activeElement: null,
    body: {},
    documentElement: { dataset: {} },
    querySelector: () => null,
  };
  const harness = createReactHarness({
    extraDependencies: {
      '@/lib/appScroller': { getAppScroller: () => null },
      '@/lib/appearance': { MOTION_SPEED_SCALE: { slow: 1.5 } },
      '@/lib/historyLayers': { useHistoryLayer: () => ({ current: null }) },
      '@/lib/focusLanding': { focusLanding: () => false, focusPageLanding() {} },
      '@/lib/hero/runtime': {
        getImageHeroRuntime: () => ({ phase: 'gallery-idle' }),
        subscribeImageHeroRuntime: () => () => {},
      },
      '@/lib/ime': ime,
    },
  });
  const overlay = loadTsModule('lib/overlay.ts', {
    overrides: harness.dependencies,
    globals: {
      document: fakeDocument,
      HTMLElement: class {},
      getComputedStyle: () => ({ visibility: 'visible' }),
      requestAnimationFrame: () => 1,
      cancelAnimationFrame() {},
    },
    jsx: false,
    resolveImports: false,
  });

  let closed = 0;
  const panelRef = { current: panel };
  harness.render(() =>
    overlay.useOverlayLayer(true, panelRef, {
      onClose: () => {
        closed += 1;
      },
    }),
  );
  await harness.effects();

  const composingEsc = makeEvent({ key: 'Escape', isComposing: true, keyCode: 27 });
  docHub.dispatch('keydown', composingEsc);
  assert.equal(closed, 0, 'isComposing Escape must not dismiss an overlay');
  assert.equal(composingEsc.defaultPrevented, false);

  const safariImeEsc = makeEvent({ key: 'Escape', isComposing: false, keyCode: 229 });
  docHub.dispatch('keydown', safariImeEsc);
  assert.equal(closed, 0, 'Safari keyCode 229 Escape must not dismiss an overlay');
  assert.equal(safariImeEsc.defaultPrevented, false);

  const plainEsc = makeEvent({ key: 'Escape', isComposing: false, keyCode: 27 });
  docHub.dispatch('keydown', plainEsc);
  assert.equal(closed, 1, 'non-IME Escape dismisses the topmost overlay');
  assert.equal(plainEsc.defaultPrevented, true);

  harness.dispose();
  assert.equal(docHub.count('keydown'), 0);
});

test('useOverlayLayer defers detail overlay focus entry until Hero settles without polling rAF mid-flight', async () => {
  const docHub = createEventHub();
  const heroState = { phase: 'opening.flight' };
  const heroListeners = new Set();
  const rafs = [];
  let focused = 0;
  let rectReads = 0;
  const panel = {
    isConnected: true,
    hasAttribute: (name) => name === 'data-image-detail-overlay',
    contains: () => false,
    closest: () => null,
    getClientRects: () => {
      rectReads += 1;
      return [{ width: 400, height: 300 }];
    },
    querySelector: () => null,
    focus() {
      focused += 1;
    },
  };
  const fakeDocument = {
    ...docHub,
    activeElement: null,
    body: {},
    documentElement: { dataset: {} },
    querySelector: () => null,
  };
  const harness = createReactHarness({
    extraDependencies: {
      '@/lib/appScroller': { getAppScroller: () => null },
      '@/lib/appearance': { MOTION_SPEED_SCALE: { slow: 1.5 } },
      '@/lib/historyLayers': { useHistoryLayer: () => ({ current: null }) },
      '@/lib/focusLanding': { focusLanding: () => false, focusPageLanding() {} },
      '@/lib/hero/runtime': {
        getImageHeroRuntime: () => heroState,
        subscribeImageHeroRuntime: (fn) => {
          heroListeners.add(fn);
          return () => heroListeners.delete(fn);
        },
      },
      '@/lib/ime': ime,
    },
  });
  const fakeHtmlBase = class {};
  const overlay = loadTsModule('lib/overlay.ts', {
    overrides: harness.dependencies,
    globals: {
      document: fakeDocument,
      HTMLElement: fakeHtmlBase,
      getComputedStyle: () => ({ visibility: 'visible' }),
      requestAnimationFrame: (cb) => {
        rafs.push(cb);
        return rafs.length;
      },
      cancelAnimationFrame() {},
    },
    jsx: false,
    resolveImports: false,
  });

  const panelRef = { current: panel };
  harness.render(() => overlay.useOverlayLayer(true, panelRef, { onClose() {} }));
  await harness.effects();

  // Zero rAF callbacks, zero layout reads, zero focus calls while Hero is opening.
  assert.equal(rafs.length, 0, 'must not poll rAF while Hero opening.flight is active');
  assert.equal(rectReads, 0, 'must not read getClientRects mid-flight');
  assert.equal(focused, 0);
  assert.equal(heroListeners.size, 1);

  // Still paused on opening.handoff.
  heroState.phase = 'opening.handoff';
  for (const fn of [...heroListeners]) fn();
  assert.equal(rafs.length, 0);

  // Settling to detail-idle unsubscribes, releases stale gallery-card focus without layout reads,
  // and schedules one rAF that focuses the panel.
  class FakeHtmlElement extends fakeHtmlBase {
    constructor(inGallery) {
      super();
      this.inGallery = inGallery;
      this.blurs = 0;
    }
    closest(selector) {
      return this.inGallery && selector === '[data-image-hero-gallery-scroll]' ? {} : null;
    }
    blur() {
      this.blurs += 1;
      fakeDocument.activeElement = fakeDocument.body;
    }
  }
  const galleryCard = new FakeHtmlElement(true);
  fakeDocument.activeElement = galleryCard;

  heroState.phase = 'detail-idle';
  for (const fn of [...heroListeners]) fn();
  assert.equal(heroListeners.size, 0, 'unsubscribes once Hero settles');
  assert.equal(galleryCard.blurs, 1, 'releases focus on the covered gallery card immediately on detail-idle');
  assert.equal(fakeDocument.activeElement, fakeDocument.body, 'activeElement leaves covered gallery before enter rAF');
  assert.equal(rectReads, 0, 'releasing covered gallery focus reads zero layout rects');
  assert.equal(focused, 0, 'panel focus still waits for the next animation frame');
  assert.equal(rafs.length, 1, 'schedules single focus rAF on detail-idle');
  rafs.shift()();
  assert.equal(focused, 1, 'focuses panel after Hero settles');
  assert.equal(rafs.length, 0, 'does not reschedule once focused');

  // Non-gallery focus (e.g. app bar chrome) is preserved when a detail overlay mounts settled.
  const chromeButton = new FakeHtmlElement(false);
  fakeDocument.activeElement = chromeButton;
  harness.render(() => overlay.useOverlayLayer(false, panelRef, { onClose() {} }));
  await harness.effects();
  harness.render(() => overlay.useOverlayLayer(true, panelRef, { onClose() {} }));
  await harness.effects();
  assert.equal(chromeButton.blurs, 0, 'must not blur chrome focus outside the covered gallery');

  harness.dispose();
});

test('useDetailStep treats covered gallery focus under a live detail overlay as inViewer and respects isBlocked', () => {
  const source = readRepoFile('lib/hero/useDetailStep.ts');
  assert.match(
    source,
    /Boolean\(root\?\.hasAttribute\('data-image-detail-overlay'\)\)\s*&&\s*!root\?\.hasAttribute\('data-image-hero-leaving'\)\s*&&\s*target instanceof Element\s*&&\s*Boolean\(target\.closest\('\[data-image-hero-gallery-scroll\]'\)\)/,
    'ArrowLeft/ArrowRight must still step if focus briefly remained on the covered gallery card',
  );
  assert.match(
    source,
    /!inViewer \|\|\s*optionsRef\.current\.isBlocked\(\)/,
    'ArrowLeft/ArrowRight must stand down before preventDefault when a higher layer blocks input',
  );
});

/* ----- 3. InlineEditorPanel IME Escape guard (React Compiler output) ------------------------- */

test('InlineEditorPanel ignores IME Escape (isComposing / keyCode 229) and fires onEscape for plain Escape', () => {
  const harness = createReactHarness();
  const { default: InlineEditorPanel } = loadWithReactCompiler(
    'components/InlineEditorPanel.tsx',
    {
      ...harness.dependencies,
      'react/compiler-runtime': { c: (size) => new Array(size) },
      'react-dom': { flushSync: (fn) => fn() },
      '@/lib/appearance': { motionTier: () => 'off', scaledMs: (ms) => ms },
      '@/lib/appScroller': { getAppScroller: () => null },
      '@/lib/ime': ime,
      '@/lib/scrollTo': { scrollAppToElement() {} },
      '@/lib/springTiming': { springTiming: () => ({ duration: 100, easing: 'linear' }) },
      '@/lib/motionTokens': { TRAVEL_PX: { small: 8 } },
      '@/components/admin/tableMotion': {
        dropMove() {},
        drawnOffsetY: () => 0,
        followersOf: () => [],
        markLayoutOwned() {},
        precedersOf: () => [],
        startMove: () => ({ cancel() {} }),
      },
    },
    {
      context: {
        window: { innerHeight: 900 },
        document: { activeElement: null, querySelector: () => null },
        performance: { now: () => 0 },
      },
    },
  );

  let escaped = 0;
  const tree = harness.render(() =>
    InlineEditorPanel({
      id: 'editor-1',
      label: '编辑',
      isClosing: false,
      onExitComplete() {},
      onEscape: () => {
        escaped += 1;
      },
      children: null,
    }),
  );

  const imeComposing = makeEvent({ key: 'Escape', nativeEvent: { isComposing: true, keyCode: 27 } });
  tree.props.onKeyDown(imeComposing);
  assert.equal(escaped, 0);
  assert.equal(imeComposing.defaultPrevented, false);

  const safariIme = makeEvent({ key: 'Escape', keyCode: 229, nativeEvent: { isComposing: false, keyCode: 229 } });
  tree.props.onKeyDown(safariIme);
  assert.equal(escaped, 0);
  assert.equal(safariIme.defaultPrevented, false);

  const plainEscape = makeEvent({ key: 'Escape', keyCode: 27, nativeEvent: { isComposing: false, keyCode: 27 } });
  tree.props.onKeyDown(plainEscape);
  assert.equal(escaped, 1);
  assert.equal(plainEscape.defaultPrevented, true);
});

/* ----- 4. lib/keyboardInset.ts --------------------------------------------------------------- */

test('computeKeyboardInset stays 0 on resizes-content, toolbar deltas, and pinch-zoom, and reports iOS/FF keyboards', () => {
  const { computeKeyboardInset, KEYBOARD_INSET_THRESHOLD_PX } = loadTsModule('lib/keyboardInset.ts', {
    overrides: { react: { useSyncExternalStore: () => 0 } },
    jsx: false,
    resolveImports: false,
  });

  assert.equal(KEYBOARD_INSET_THRESHOLD_PX, 80);
  assert.equal(computeKeyboardInset(null), 0);
  assert.equal(computeKeyboardInset({ innerHeight: 844, visualHeight: 844, offsetTop: 0, scale: 1 }), 0);
  // Chrome Android / FF Android 132+: resizes-content shrinks innerHeight alongside visualViewport.height.
  assert.equal(computeKeyboardInset({ innerHeight: 508, visualHeight: 508, offsetTop: 0, scale: 1 }), 0);
  // Safari address bar / bottom toolbar delta (<= 80 px).
  assert.equal(computeKeyboardInset({ innerHeight: 844, visualHeight: 774, offsetTop: 0, scale: 1 }), 0);
  assert.equal(computeKeyboardInset({ innerHeight: 844, visualHeight: 764, offsetTop: 0, scale: 1 }), 0);
  // Pinch-zoom must never be misread as an on-screen keyboard.
  assert.equal(computeKeyboardInset({ innerHeight: 844, visualHeight: 422, offsetTop: 0, scale: 2 }), 0);
  // Rubber-band overscroll where offsetTop exceeds gap clamps to 0.
  assert.equal(computeKeyboardInset({ innerHeight: 844, visualHeight: 844, offsetTop: 32, scale: 1 }), 0);
  // iOS Safari 16.4+ / FF Android 115–131 virtual keyboard.
  assert.equal(computeKeyboardInset({ innerHeight: 844, visualHeight: 508, offsetTop: 0, scale: 1 }), 336);
  // iOS Safari virtual keyboard with visual viewport scrolled down by offsetTop.
  assert.equal(computeKeyboardInset({ innerHeight: 844, visualHeight: 508, offsetTop: 40, scale: 1 }), 296);
});

test('subscribeKeyboardViewport is refcounted, updates --keyboard-inset only while > 0, and ignores idle resizes', () => {
  const winHub = createEventHub();
  const vvHub = createEventHub();
  const visualViewport = {
    ...vvHub,
    height: 844,
    offsetTop: 0,
    scale: 1,
  };
  const fakeWindow = {
    ...winHub,
    innerHeight: 844,
    visualViewport,
  };
  const props = new Map();
  let rootStyleMutations = 0;
  const fakeDocument = {
    documentElement: {
      style: {
        setProperty(name, value) {
          rootStyleMutations += 1;
          props.set(name, value);
        },
        removeProperty(name) {
          rootStyleMutations += 1;
          props.delete(name);
        },
      },
    },
  };

  const kb = loadTsModule('lib/keyboardInset.ts', {
    overrides: {
      react: {
        useSyncExternalStore(subscribe, getSnapshot) {
          return getSnapshot(subscribe);
        },
      },
    },
    globals: { window: fakeWindow, document: fakeDocument },
    jsx: false,
    resolveImports: false,
  });

  let notifications = 0;
  const unsub1 = kb.subscribeKeyboardViewport(() => {
    notifications += 1;
  });
  const unsub2 = kb.subscribeKeyboardViewport(() => {
    notifications += 1;
  });

  // Attached once for two subscribers, and zero root style mutations while no keyboard is open.
  assert.equal(vvHub.count('resize'), 1);
  assert.equal(vvHub.count('scroll'), 1);
  assert.equal(winHub.count('resize'), 1);
  assert.equal(rootStyleMutations, 0);
  assert.equal(props.has('--keyboard-inset'), false);

  // Desktop / toolbar resize that stays <= 80px triggers zero notifications and zero root style writes.
  visualViewport.height = 790;
  vvHub.dispatch('resize', {});
  assert.equal(notifications, 0);
  assert.equal(rootStyleMutations, 0);

  // Virtual keyboard opens on iOS Safari.
  visualViewport.height = 508;
  visualViewport.offsetTop = 24;
  vvHub.dispatch('resize', {});
  assert.equal(notifications, 2);
  assert.equal(props.get('--keyboard-inset'), '312px');
  assert.deepEqual({ ...kb.readKeyboardViewport() }, { inset: 312, offsetTop: 24, viewportHeight: 508 });

  // First unsubscribe keeps listeners alive for second subscriber.
  unsub1();
  assert.equal(vvHub.count('resize'), 1);
  assert.equal(props.get('--keyboard-inset'), '312px');

  // Last unsubscribe tears down all listeners and clears --keyboard-inset.
  unsub2();
  assert.equal(vvHub.count('resize'), 0);
  assert.equal(vvHub.count('scroll'), 0);
  assert.equal(winHub.count('resize'), 0);
  assert.equal(props.has('--keyboard-inset'), false);
});

/* ----- 5. lib/hero/gestures.ts touch-action & touchmove fallback ----------------------------- */

function gesturesHarness(supportsPanDown) {
  const winHub = createEventHub();
  const targetHub = createEventHub();
  const scrollerHub = createEventHub();
  const frames = [];
  const fakeWindow = {
    ...winHub,
    setTimeout: () => 1,
    clearTimeout() {},
  };
  const fakeDocument = {
    documentElement: { dataset: {} },
    elementsFromPoint: () => [],
  };
  const scroller = {
    ...scrollerHub,
    scrollTop: 0,
    style: { touchAction: '' },
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 390, bottom: 844 }),
    contains: () => false,
  };
  const mod = loadTsModule('lib/hero/gestures.ts', {
    overrides: {
      './constants': heroConstants,
      './velocity': { HeroVelocityTracker },
      './pull': heroPull,
      './scheduler': {
        heroFrameScheduler: {
          request(_owner, job) {
            job.write(job.read());
          },
          cancel() {},
          settled: () => Promise.resolve(),
        },
      },
      './input': { noteHeroInteraction() {} },
    },
    globals: {
      window: fakeWindow,
      document: fakeDocument,
      CSS: supportsPanDown === null ? undefined : { supports: (_p, v) => supportsPanDown && v === 'pan-down' },
      requestAnimationFrame: (fn) => {
        frames.push(fn);
        return frames.length;
      },
      cancelAnimationFrame() {},
    },
    jsx: false,
    resolveImports: false,
  });
  return { mod, winHub, targetHub, scrollerHub, scroller, frames };
}

test('Hero pull gesture uses pan-down on Chromium without adding touchmove listeners', () => {
  const { mod, scroller, scrollerHub } = gesturesHarness(true);
  assert.equal(mod.supportsDirectionalPanDown(), true);
  assert.equal(mod.resolvePullTouchAction(0), mod.HERO_PULL_TOP_TOUCH_ACTION);
  assert.equal(mod.resolvePullTouchAction(10), mod.DETAIL_PULL_TOUCH_ACTION);

  const release = mod.bindHeroDismissGesture({
    target: scroller,
    scroller,
    initialScrollTop: 0,
    canStart: () => true,
    onPull() {},
    onCancel() {},
    onCommit() {},
  });

  assert.equal(scroller.style.touchAction, 'pan-x pan-down pinch-zoom');
  assert.equal(scrollerHub.count('touchmove'), 0, 'Chromium keeps its passive compositor fast path');
  assert.equal(scrollerHub.count('scroll'), 1);

  scroller.scrollTop = 120;
  scrollerHub.dispatch('scroll', {});
  assert.equal(scroller.style.touchAction, 'pan-x pan-y pinch-zoom');

  release();
  assert.equal(scroller.style.touchAction, '');
  assert.equal(scrollerHub.count('scroll'), 0);
});

test('Hero leaves a top-edge press and small downward drift available for native scrolling without pan-down', () => {
  const { mod, scroller, scrollerHub, winHub } = gesturesHarness(false);
  const candidates = [];
  const release = mod.bindHeroDismissGesture({
    target: scroller,
    scroller,
    canStart: () => true,
    onCandidate: (ready) => candidates.push(ready),
    onPull: () => assert.fail('an upward swipe must not move the pull surface'),
    onCancel() {},
    onCommit() {},
  });

  const pointer = { pointerType: 'touch', isPrimary: true, pointerId: 7, clientX: 120, clientY: 200 };
  scrollerHub.dispatch('pointerdown', makeEvent({ ...pointer, timeStamp: 10 }));
  scrollerHub.dispatch('touchstart', { touches: [{ identifier: 1, clientX: 120, clientY: 200 }] });
  assert.deepEqual(candidates, [], 'do not promote a scroll ancestor under a stationary finger');
  for (const [clientY, timeStamp] of [
    [201, 20],
    [205, 25],
    [170, 30],
  ]) {
    const move = makeEvent({ ...pointer, clientY, timeStamp });
    const touch = makeEvent({ touches: [{ identifier: 1, clientX: 120, clientY }] });
    winHub.dispatch('pointermove', move);
    scrollerHub.dispatch('touchmove', touch);
    assert.equal(move.defaultPrevented, false);
    assert.equal(touch.defaultPrevented, false);
  }
  assert.deepEqual(candidates, [], 'no layer changes on native scroll');
  release();
});

test('Hero pull gesture avoids invalid pan-down on Firefox/Safari and suppresses bounce via non-passive touchmove', () => {
  const { mod, scroller, scrollerHub, winHub } = gesturesHarness(false);
  assert.equal(mod.supportsDirectionalPanDown(), false);
  assert.equal(mod.resolvePullTouchAction(0), 'pan-x pan-y pinch-zoom');

  const release = mod.bindHeroDismissGesture({
    target: scroller,
    scroller,
    canStart: () => true,
    onPull() {},
    onCancel() {},
    onCommit() {},
  });

  assert.equal(scroller.style.touchAction, 'pan-x pan-y pinch-zoom');
  assert.equal(scrollerHub.count('scroll'), 0, 'no scroll listener needed when touch-action is constant');
  const touchMoveEntry = scrollerHub.entries.find((e) => e.type === 'touchmove');
  assert.ok(touchMoveEntry, 'non-passive touchmove fallback attached on FF/Safari');
  assert.equal(touchMoveEntry.passive, false);

  // 1. A downward touchmove can reach axis lock before the corresponding pointermove.
  scrollerHub.dispatch('touchstart', { touches: [{ identifier: 1, clientX: 120, clientY: 100 }] });
  scrollerHub.dispatch(
    'pointerdown',
    makeEvent({ pointerType: 'touch', isPrimary: true, pointerId: 1, clientX: 120, clientY: 100, timeStamp: 10 }),
  );
  const down = makeEvent({
    touches: [{ identifier: 1, clientX: 120, clientY: 100 + heroConstants.TOUCH_AXIS_LOCK_PX }],
  });
  scrollerHub.dispatch('touchmove', down);
  assert.equal(down.defaultPrevented, true, 'downward pull prevents Safari bounce at axis lock');

  winHub.dispatch('pointermove', makeEvent({ pointerId: 1, clientX: 120, clientY: 125, timeStamp: 26 }));
  const claimedMove = makeEvent({ touches: [{ identifier: 1, clientX: 120, clientY: 118 }] });
  scrollerHub.dispatch('touchmove', claimedMove);
  assert.equal(claimedMove.defaultPrevented, true, 'claimed drag keeps preventing bounce even while reversing up');

  winHub.dispatch('pointercancel', makeEvent({ pointerId: 1 }));
  scrollerHub.dispatch('touchend', { touches: [] });

  // 2. Upward swipe (scrolling down) at scrollTop === 0 is never prevented.
  scrollerHub.dispatch('touchstart', { touches: [{ identifier: 2, clientX: 120, clientY: 200 }] });
  const upward = makeEvent({ touches: [{ identifier: 2, clientX: 120, clientY: 186 }] });
  scrollerHub.dispatch('touchmove', upward);
  assert.equal(upward.defaultPrevented, false);

  // 3. Horizontal swipe (stepping) at scrollTop === 0 is never prevented.
  scrollerHub.dispatch('touchstart', { touches: [{ identifier: 3, clientX: 120, clientY: 200 }] });
  const horizontal = makeEvent({ touches: [{ identifier: 3, clientX: 145, clientY: 204 }] });
  scrollerHub.dispatch('touchmove', horizontal);
  assert.equal(horizontal.defaultPrevented, false);

  // 4. Multi-touch pinch is never prevented.
  scrollerHub.dispatch('touchstart', { touches: [{ identifier: 4, clientX: 120, clientY: 200 }] });
  const pinch = makeEvent({
    touches: [
      { identifier: 4, clientX: 120, clientY: 220 },
      { identifier: 5, clientX: 200, clientY: 220 },
    ],
  });
  scrollerHub.dispatch('touchmove', pinch);
  assert.equal(pinch.defaultPrevented, false);

  // 5. Downward drag when scrolled away from top (scrollTop > 0.5) is never prevented.
  scroller.scrollTop = 40;
  scrollerHub.dispatch('touchstart', { touches: [{ identifier: 6, clientX: 120, clientY: 200 }] });
  const scrolledDown = makeEvent({ touches: [{ identifier: 6, clientX: 120, clientY: 225 }] });
  scrollerHub.dispatch('touchmove', scrolledDown);
  assert.equal(scrolledDown.defaultPrevented, false);

  release();
  assert.equal(scroller.style.touchAction, '');
  assert.equal(scrollerHub.count('touchstart'), 0);
  assert.equal(scrollerHub.count('touchmove'), 0);
  assert.equal(scrollerHub.count('touchend'), 0);
  assert.equal(scrollerHub.count('touchcancel'), 0);
});

test('applyPullTouchAction and resolvePullTouchAction degrade safely when CSS global is absent (SSR)', () => {
  const { mod, scroller } = gesturesHarness(null);
  assert.equal(mod.supportsDirectionalPanDown(), false);
  assert.equal(mod.resolvePullTouchAction(0), 'pan-x pan-y pinch-zoom');
  assert.equal(mod.applyPullTouchAction(scroller, 0), 'pan-x pan-y pinch-zoom');
  assert.equal(scroller.style.touchAction, 'pan-x pan-y pinch-zoom');
});

/* ----- 6. Sheet vertical bounce guard & keyboard inset --------------------------------------- */

async function sheetFixture(tier = 'off') {
  const panelHub = createEventHub();
  class FakeElement {
    constructor(parent = null, scrollTop = 0, noDrag = false) {
      this.parentElement = parent;
      this.scrollTop = scrollTop;
      this.noDrag = noDrag;
    }
    closest(selector) {
      if (selector !== '[data-no-sheet-drag]') return null;
      if (this.noDrag) return this;
      for (let el = this.parentElement; el; el = el.parentElement) {
        if (el.noDrag) return el;
      }
      return null;
    }
    contains(node) {
      for (let el = node; el; el = el.parentElement) {
        if (el === this) return true;
      }
      return false;
    }
  }

  const panel = Object.assign(new FakeElement(null, 0), {
    ...panelHub,
    offsetHeight: 400,
  });
  const body = Object.assign(new FakeElement(panel), createEventHub());
  const innerScroller = new FakeElement(body, 0);
  const child = new FakeElement(innerScroller, 0);
  const composerDock = new FakeElement(body, 0, true);
  const composerInput = new FakeElement(composerDock, 0);

  const scrim = {};
  const frames = new Set();
  const tweens = new Set();
  const motion = { rendering: true, sets: 0, closes: 0, exits: 0 };
  let observer;
  const harness = createReactHarness({
    extraDependencies: {
      'react-dom': { createPortal: (node) => node, flushSync: (fn) => fn() },
      '@/lib/motion': {
        Observer: {
          create(config) {
            assert.ok(!observer?.isEnabled, 'only one gesture observer at a time');
            observer = {
              ...config,
              isEnabled: true,
              kill() {
                this.isEnabled = false;
              },
            };
            return observer;
          },
        },
        gsap: {
          set(target, values) {
            motion.sets++;
            Object.assign(target, values);
          },
          quickSetter: (target, key) => (value) => {
            target[key] = value;
          },
          to(target, vars) {
            const tween = { target, vars, kill: () => tweens.delete(tween) };
            tweens.add(tween);
            return tween;
          },
        },
        spring: (role, category) => ({ role, category }),
      },
      '@/lib/appearance': { motionTier: () => tier },
      '@/lib/spring': { SPRING_MS: { defaultEffects: 200 } },
      '@/lib/utils': {
        clamp: (val, min, max) => Math.min(max, Math.max(min, val)),
        cn: (...parts) => parts.filter(Boolean).join(' '),
      },
      './ScrollArea': { default: 'ScrollArea' },
      '@/lib/overlay': {
        useExitAnimation: () => motion.rendering,
        useOverlayLayer: () => ({ depth: 0 }),
        useMounted: () => true,
        useScrollLock() {},
        OverlayLayerContext: { Provider: 'OverlayLayerProvider' },
      },
      '@/lib/keyboardInset': {
        useKeyboardViewport: () => ({ inset: 300, offsetTop: 0, viewportHeight: 500 }),
      },
    },
  });

  // This harness normally returns a new callback every render. Both edge callbacks have stable dependencies.
  harness.react.useCallback = (callback) => harness.react.useRef(callback).current;
  const { default: Sheet } = loadTsModule('components/Sheet.tsx', {
    overrides: harness.dependencies,
    globals: {
      Element: FakeElement,
      Node: FakeElement,
      document: { body: {} },
      getComputedStyle: () => ({ transform: 'none' }),
      DOMMatrixReadOnly: class {
        m42 = 0;
      },
      requestAnimationFrame(callback) {
        frames.add(callback);
        return callback;
      },
      cancelAnimationFrame: (callback) => frames.delete(callback),
    },
  });

  const render = async (props) => {
    const tree = harness.render(() =>
      Sheet({
        isOpen: true,
        onClose: () => motion.closes++,
        onExited: () => motion.exits++,
        title: '测试面板',
        children: null,
        ...props,
      }),
    );
    if (tree) {
      findElement(tree, (el) => el.props?.role === 'dialog').props.ref.current = panel;
      findElement(tree, (el) => el.props?.className?.includes('bg-scrim-veil')).props.ref.current = scrim;
      findElement(tree, (el) => el.type === 'ScrollArea').props.viewportRef.current = body;
    }
    await harness.effects();
    return tree;
  };
  const drag = (distance) => {
    observer.onDragStart({ isEnabled: observer.isEnabled, event: { target: child } });
    observer.onDrag({ axis: 'y', startY: 0, y: distance });
  };
  return {
    tree: await render(),
    render,
    dispose: harness.dispose,
    panel,
    scrim,
    child,
    innerScroller,
    composerInput,
    motion,
    frames,
    tweens,
    drag,
    get observer() {
      return observer;
    },
  };
}

test('Sheet suppresses vertical bounce on downward pull at scrollTop <= 0 while preserving upward scroll and inner scrollers', async () => {
  const { tree, panel: panelHub, child, innerScroller, composerInput, observer, dispose } = await sheetFixture();

  // Verify keyboard inset layout on Sheet wrapper + panel maxHeight + compact bottom spacer.
  const overlayWrapper = findElement(tree, (el) => el.type === 'div' && el.props?.style?.paddingBottom === '300px');
  assert.ok(overlayWrapper, 'Sheet wrapper applies keyboardInset paddingBottom');
  const panelEl = findElement(tree, (el) => el.props?.role === 'dialog');
  assert.equal(panelEl.props.style.maxHeight, '484px', 'Sheet panel caps maxHeight to visualViewport height - 16');

  assert.notEqual(observer.target, panelHub, 'GSAP must not cache the portal as a scroll target');
  assert.equal(observer.ignoreCheck({ type: 'touchstart', target: child }), false);
  assert.equal(observer.ignoreCheck({ type: 'pointerdown', target: composerInput }), true);
  assert.equal(observer.ignoreCheck({ type: 'touchstart', target: {} }), true);
  assert.equal(observer.ignoreCheck({ type: 'touchend', target: composerInput }), false);

  const touchMoveEntry = panelHub.entries.find((e) => e.type === 'touchmove');
  assert.ok(touchMoveEntry && touchMoveEntry.passive === false, 'Sheet attaches non-passive touchmove');

  // 1. Downward pull at scrollTop === 0 suppresses vertical bounce.
  panelHub.dispatch('touchstart', { target: child, touches: [{ identifier: 1, clientX: 100, clientY: 200 }] });
  const pullDown = makeEvent({ target: child, touches: [{ identifier: 1, clientX: 100, clientY: 214 }] });
  panelHub.dispatch('touchmove', pullDown);
  assert.equal(pullDown.defaultPrevented, true);

  // 2. Upward swipe inside body at scrollTop === 0 leaves native scrolling unblocked and cancels observer pending.
  observer.onDragStart({ isEnabled: true, event: { target: child } });
  observer.onDrag({ axis: 'y', startY: 200, y: 185 });
  panelHub.dispatch('touchstart', { target: child, touches: [{ identifier: 2, clientX: 100, clientY: 200 }] });
  const scrollUp = makeEvent({ target: child, touches: [{ identifier: 2, clientX: 100, clientY: 185 }] });
  panelHub.dispatch('touchmove', scrollUp);
  assert.equal(scrollUp.defaultPrevented, false);

  // 3. Scrolled nested container (e.g. AssistantPanel message log) blocks sheet drag and bounce prevention.
  innerScroller.scrollTop = 120;
  panelHub.dispatch('touchstart', { target: child, touches: [{ identifier: 3, clientX: 100, clientY: 200 }] });
  const scrolledInner = makeEvent({ target: child, touches: [{ identifier: 3, clientX: 100, clientY: 220 }] });
  panelHub.dispatch('touchmove', scrolledInner);
  assert.equal(scrolledInner.defaultPrevented, false);
  innerScroller.scrollTop = 0;

  // 4. [data-no-sheet-drag] subtree is ignored.
  panelHub.dispatch('touchstart', { target: composerInput, touches: [{ identifier: 4, clientX: 100, clientY: 200 }] });
  const inNoDrag = makeEvent({ target: composerInput, touches: [{ identifier: 4, clientX: 100, clientY: 220 }] });
  panelHub.dispatch('touchmove', inNoDrag);
  assert.equal(inNoDrag.defaultPrevented, false);

  dispose();
  assert.equal(observer.isEnabled, false);
  assert.equal(panelHub.count('touchstart'), 0);
  assert.equal(panelHub.count('touchmove'), 0);
  assert.equal(panelHub.count('touchend'), 0);
  assert.equal(panelHub.count('touchcancel'), 0);
});

test('Sheet tracks without per-frame tweens and restores cancelled, disabled or refused dismissals', async () => {
  const sheet = await sheetFixture();
  const { panel, scrim, drag, motion } = sheet;
  const end = (type) => sheet.observer.onDragEnd({ event: { type }, velocityY: 900 });
  for (const type of ['touchcancel', 'pointercancel']) {
    drag(100);
    const sets = motion.sets;
    sheet.observer.onDrag({ axis: 'y', startY: 0, y: 300 });
    assert.equal(motion.sets, sets);
    assert.deepEqual([panel.yPercent, panel.y, scrim.opacity], [0, 300, 0.25]);
    end(type);
    assert.deepEqual([motion.closes, panel.y, scrim.opacity], [0, 0, 1]);
  }

  drag(240);
  await sheet.render({ closeOnSwipe: false });
  assert.equal(sheet.observer.isEnabled, false);
  assert.equal(panel.count('touchmove'), 0);
  end('touchend');
  assert.deepEqual([motion.closes, panel.y, scrim.opacity], [0, 0, 1]);
  await sheet.render();
  drag(240);
  end('touchend');
  assert.deepEqual([motion.closes, panel.y, scrim.opacity], [1, 0, 1]);
  assert.match(readRepoFile('components/favorites/FolderDialogs.tsx'), /closeOnSwipe={!busy}/);
  sheet.dispose();
});

test('Edge panel motion interrupts pending frames and live tracks without reseeding a reversal', async () => {
  const sheet = await sheetFixture('standard');
  const { frames, tweens, motion, panel, scrim, render, drag } = sheet;
  assert.deepEqual([panel.y, scrim.opacity, frames.size, tweens.size], ['100%', 0, 1, 0]);
  await render({ isOpen: false });
  assert.equal(frames.size, 0);
  assert.deepEqual(
    [...tweens].map(({ vars }) => vars.role),
    ['fastEffects', 'defaultEffects'],
  );
  panel.y = '55%';
  scrim.opacity = 0.45;
  await render();
  assert.deepEqual([panel.y, scrim.opacity, frames.size, tweens.size], ['55%', 0.45, 1, 0]);
  const [start] = frames;
  frames.clear();
  start();
  assert.deepEqual(
    [...tweens].map(({ vars }) => vars.role),
    ['defaultSpatial', 'defaultEffects'],
  );
  assert.ok([...tweens].every(({ vars }) => vars.category === 'overlay'));

  drag(200);
  assert.equal(tweens.size, 0);
  sheet.observer.onDragEnd({ event: { type: 'touchend' }, velocityY: 0 });
  const [dismissal] = tweens;
  assert.ok(dismissal.vars.onComplete);
  await render({ closeOnSwipe: false });
  assert.ok(!tweens.has(dismissal));
  assert.equal([...tweens][0].vars.y, 0, 'becoming busy during release restores the panel');
  assert.equal(motion.closes, 0);
  await render({ isOpen: false });
  motion.rendering = false;
  await render({ isOpen: false });
  assert.deepEqual([frames.size, tweens.size, motion.exits], [0, 0, 1]);
  motion.rendering = true;
  await render();
  assert.equal(panel.y, '100%');
  sheet.dispose();
  assert.equal(frames.size, 0);
});

/* ----- 7. Modal, SidePanel, Conversation, AssistantPanel, Share/Reply contracts -------------- */

test('Modal and SidePanel apply visualViewport keyboard insets cleanly and drop them when inset is 0', () => {
  const renderOverlay = (file, viewport) => {
    const harness = createReactHarness({
      extraDependencies: {
        'react-dom': { createPortal: (node) => node },
        'react-icons/md': { MdClose: 'MdClose' },
        '@/components/icons/shell': { MdClose: 'MdClose' },
        './IconButton': { default: 'IconButton' },
        './ScrollArea': { default: 'ScrollArea' },
        '@/lib/motion': { gsap: { set() {}, to() {}, killTweensOf() {} }, spring: () => ({}), useGSAP() {} },
        '@/lib/appearance': { motionTier: () => 'off' },
        '@/lib/spring': { SPRING_MS: { defaultEffects: 200 } },
        '@/lib/springTiming': { surfaceArrival: () => ({}), surfaceDeparture: () => ({}) },
        '@/lib/motionTokens': { ENTER_SCALE: { surfaceReduced: 0.96 }, TRAVEL_PX: { small: 8 } },
        '@/lib/utils': { cn: (...parts) => parts.filter(Boolean).join(' ') },
        '@/lib/overlay': {
          useExitAnimation: () => true,
          useOverlayLayer: () => ({ depth: 0 }),
          useMounted: () => true,
          useScrollLock() {},
          OverlayLayerContext: { Provider: 'OverlayLayerProvider' },
        },
        '@/lib/keyboardInset': {
          useKeyboardViewport: () => viewport,
        },
      },
    });
    const { default: Component } = loadTsModule(file, {
      overrides: harness.dependencies,
      globals: { document: { body: {} } },
    });
    return harness.render(() => Component({ isOpen: true, onClose() {}, title: '标题', children: null }));
  };

  const modalOpen = renderOverlay('components/Modal.tsx', { inset: 320, offsetTop: 24, viewportHeight: 500 });
  const modalWrapper = findElement(modalOpen, (el) => el.props?.['data-modal-overlay'] === '');
  assert.equal(modalWrapper.props.style.paddingBottom, 'calc(1rem + 320px)');
  assert.equal(modalWrapper.props.style.paddingTop, 'calc(max(1rem, env(safe-area-inset-top)) + 24px)');

  const modalClosedKb = renderOverlay('components/Modal.tsx', { inset: 0, offsetTop: 0, viewportHeight: 0 });
  const modalWrapperIdle = findElement(modalClosedKb, (el) => el.props?.['data-modal-overlay'] === '');
  assert.equal(modalWrapperIdle.props.style, undefined);

  const sideOpen = renderOverlay('components/SidePanel.tsx', { inset: 340, offsetTop: 16, viewportHeight: 620 });
  const sideWrapper = findElement(sideOpen, (el) => el.type === 'div' && el.props?.style?.paddingBottom === '340px');
  assert.ok(sideWrapper);
  assert.equal(sideWrapper.props.style.paddingTop, '16px');
  const sideDialog = findElement(sideOpen, (el) => el.props?.role === 'dialog');
  assert.equal(sideDialog.props.style.height, '100%');

  const sideIdle = renderOverlay('components/SidePanel.tsx', { inset: 0, offsetTop: 0, viewportHeight: 0 });
  const sideDialogIdle = findElement(sideIdle, (el) => el.props?.role === 'dialog');
  assert.equal(sideDialogIdle.props.style, undefined);
});

test('Conversation applies keyboardInset only in mobile screen layout and AssistantPanel avoids double-inset with Sheet', () => {
  const conversationSource = readRepoFile('app/messages/Conversation.tsx');
  assert.match(conversationSource, /useKeyboardInset\(layout === 'screen' && active\)/);
  assert.match(conversationSource, /keyboardInset > 0 \? \{ paddingBottom: `\$\{keyboardInset\}px` \} : undefined/);

  const assistantSource = readRepoFile('components/assistant/AssistantPanel.tsx');
  assert.match(assistantSource, /useKeyboardViewport\(isOpen && !desktop\)/);
  assert.doesNotMatch(
    assistantSource,
    /setProperty\(['"]--picpony-assistant-keyboard['"]/,
    'AssistantPanel must not set --picpony-assistant-keyboard now that Sheet applies keyboardInset',
  );
  assert.match(assistantSource, /if \(isImeEvent\(event\)\)/);

  const shareSource = readRepoFile('components/ShareToContactDialog.tsx');
  assert.match(shareSource, /event\.key === 'Enter' && !isImeEvent\(event\)/);

  const replySource = readRepoFile('components/forum/ReplyComposer.tsx');
  assert.match(
    replySource,
    /event\.key !== 'Enter' \|\| !\(event\.ctrlKey \|\| event\.metaKey\) \|\| isImeEvent\(event\)/,
  );

  const controllerSource = readRepoFile('lib/hero/controller.ts');
  assert.match(controllerSource, /event\.key !== 'Escape' \|\| event\.defaultPrevented \|\| isImeEvent\(event\)/);
});

test('useOverlayLayer defers detail overlay focus restoration past gallery-idle settle, flushes on Tab, and stands down on reopen', async () => {
  class FakeElement {
    constructor(name) {
      this.name = name;
      this.isConnected = true;
      this.focuses = 0;
      this.rectReads = 0;
    }
    hasAttribute(attr) {
      return this.name === 'panel' && attr === 'data-image-detail-overlay';
    }
    contains(node) {
      return node === this;
    }
    closest() {
      return null;
    }
    getClientRects() {
      this.rectReads += 1;
      return [{ width: 120, height: 90 }];
    }
    querySelector() {
      return null;
    }
    focus() {
      this.focuses += 1;
      fakeDocument.activeElement = this;
    }
  }

  const docHub = createEventHub();
  const heroState = { phase: 'detail-idle' };
  const heroListeners = new Set();
  const rafs = [];
  const idles = [];
  const fakeDocument = {
    ...docHub,
    activeElement: null,
    body: new FakeElement('body'),
    documentElement: { dataset: {} },
    querySelector: () => null,
  };
  const harness = createReactHarness({
    extraDependencies: {
      '@/lib/appScroller': { getAppScroller: () => null },
      '@/lib/appearance': { MOTION_SPEED_SCALE: { slow: 1.5 } },
      '@/lib/historyLayers': { useHistoryLayer: () => ({ current: null }) },
      '@/lib/focusLanding': { focusLanding: () => false, focusPageLanding() {} },
      '@/lib/hero/runtime': {
        getImageHeroRuntime: () => heroState,
        subscribeImageHeroRuntime: (fn) => {
          heroListeners.add(fn);
          return () => heroListeners.delete(fn);
        },
      },
      '@/lib/ime': ime,
    },
  });
  const overlay = loadTsModule('lib/overlay.ts', {
    overrides: harness.dependencies,
    globals: {
      document: fakeDocument,
      HTMLElement: FakeElement,
      getComputedStyle: () => ({ visibility: 'visible' }),
      requestAnimationFrame: (cb) => {
        rafs.push(cb);
        return rafs.length;
      },
      cancelAnimationFrame() {},
      requestIdleCallback: (cb) => {
        idles.push(cb);
        return idles.length;
      },
      cancelIdleCallback() {},
    },
    jsx: false,
    resolveImports: false,
  });

  // 1. Normal closing flight -> gallery-idle -> 2 settle frames -> idle slice restores focus with zero layout reads during settle.
  const card = new FakeElement('card');
  const panel = new FakeElement('panel');
  fakeDocument.activeElement = card;
  let returnFocusCalls = 0;
  const panelRef = { current: panel };
  harness.render(() =>
    overlay.useOverlayLayer(true, panelRef, {
      onClose() {},
      returnFocus: () => {
        returnFocusCalls += 1;
        return card;
      },
    }),
  );
  await harness.effects();
  rafs.shift()?.(); // enter focuses panel
  assert.equal(fakeDocument.activeElement, panel);

  // Unmount during closing.flight (before gallery-idle commits).
  heroState.phase = 'closing.flight';
  harness.dispose();
  assert.equal(returnFocusCalls, 0);
  assert.equal(card.rectReads, 0);
  assert.equal(rafs.length, 0, 'waits for gallery-idle before scheduling post-settle frames');

  // gallery-idle lands -> schedules Frame 1, then Frame 2, then idle callback.
  heroState.phase = 'gallery-idle';
  for (const fn of [...heroListeners]) fn();
  assert.equal(rafs.length, 1);
  rafs.shift()(); // Frame 1 after gallery-idle: zero layout reads or focus calls
  assert.equal(returnFocusCalls, 0);
  assert.equal(card.rectReads, 0);
  assert.equal(card.focuses, 0);
  assert.equal(rafs.length, 1);
  rafs.shift()(); // Frame 2 after gallery-idle: queues idle callback, still zero layout reads
  assert.equal(returnFocusCalls, 0);
  assert.equal(card.rectReads, 0);
  assert.equal(idles.length, 1);
  idles.shift()(); // Idle slice after settle restores focus cleanly
  assert.equal(returnFocusCalls, 1);
  assert.equal(card.focuses, 1);
  assert.equal(fakeDocument.activeElement, card);
  assert.equal(docHub.count('keydown'), 0, 'cleans up early-key listener after restore');

  // 2. Pressing Tab right after gallery-idle flushes focus restore synchronously before browser Tab runs.
  const card2 = new FakeElement('card2');
  const panel2 = new FakeElement('panel');
  fakeDocument.activeElement = card2;
  heroState.phase = 'detail-idle';
  harness.render(() => overlay.useOverlayLayer(true, { current: panel2 }, { onClose() {}, returnFocus: () => card2 }));
  await harness.effects();
  rafs.shift()?.();
  heroState.phase = 'gallery-idle';
  harness.dispose();
  assert.equal(card2.focuses, 0);
  docHub.dispatch('keydown', makeEvent({ key: 'Tab' }));
  assert.equal(card2.focuses, 1, 'Tab flushes deferred focus restore immediately');
  assert.equal(docHub.count('keydown'), 0);
  rafs.length = 0;
  idles.length = 0;

  // 3. Reopening a card before post-settle idle runs stands down with zero layout reads or focus theft.
  const card3 = new FakeElement('card3');
  const panel3 = new FakeElement('panel');
  fakeDocument.activeElement = card3;
  heroState.phase = 'detail-idle';
  harness.render(() => overlay.useOverlayLayer(true, { current: panel3 }, { onClose() {}, returnFocus: () => card3 }));
  await harness.effects();
  rafs.shift()?.();
  heroState.phase = 'gallery-idle';
  harness.dispose();
  heroState.phase = 'opening.flight';
  rafs.shift()?.();
  assert.equal(card3.rectReads, 0, 'reopened flight stands down without reading layout');
  assert.equal(card3.focuses, 0);
  assert.equal(docHub.count('keydown'), 0);

  // 4. Flightless reopen (new detail overlay enters layers at detail-idle without a flight) also stands down.
  const card4 = new FakeElement('card4');
  const panel4 = new FakeElement('panel');
  const panel5 = new FakeElement('panel');
  fakeDocument.activeElement = card4;
  heroState.phase = 'detail-idle';
  harness.render(() => overlay.useOverlayLayer(true, { current: panel4 }, { onClose() {}, returnFocus: () => card4 }));
  await harness.effects();
  rafs.shift()?.();
  heroState.phase = 'gallery-idle';
  harness.dispose();
  assert.equal(card4.focuses, 0);

  heroState.phase = 'detail-idle';
  const harness2 = createReactHarness({
    extraDependencies: harness.dependencies,
  });
  harness2.render(() =>
    overlay.useOverlayLayer(true, { current: panel5 }, { containFocus: false, onClose() {}, returnFocus: () => card4 }),
  );
  await harness2.effects();
  fakeDocument.activeElement = fakeDocument.body;
  rafs.shift()?.(); // panel4's deferred f1 stands down because panel5 is already open
  assert.equal(card4.rectReads, 0, 'flightless reopen stands down without reading layout');
  assert.equal(card4.focuses, 0);
  assert.equal(docHub.count('keydown'), 1, 'only the active overlay keydown listener remains');
  harness2.dispose();
});
