/** Deterministic Hero input handoff and interruption regressions; no browser or server. */
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { test } from 'node:test';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
import { loadTsModule } from '../helpers/vmLoader.mjs';

requireTypeStripping('heroContinuity');

const { buildFlightKeyframes, createHeroLeg, evaluateLeg } = await import('@/lib/hero/flight.ts');
const { heroRectCenterDistance, releaseSpeedAlong } = await import('@/lib/hero/geometry.ts');
const { getHeroRestingDetailRect } = await import('@/lib/hero/dom.ts');
const { velocityAt } = await import('@/lib/hero/progress.ts');
const { HERO_DURATIONS, HERO_INPUT_TRANSFER_MAX_MS, HERO_ROUTE_TIMEOUT_MS } = await import('@/lib/hero/constants.ts');
const { LS_KEYS } = await import('@/lib/constants.ts');
const ime = await import('@/lib/ime.ts');
const { clamp, clamp01 } = await import('@/lib/utils.ts');
const utils = { clamp, clamp01 };
const sampling = await import('@/lib/sampledAnimation.ts');
const { HeroVelocityTracker } = await import('@/lib/hero/velocity.ts');

const load = (file, overrides = {}, globals = {}) =>
  loadTsModule(file, { overrides, globals, jsx: false, resolveImports: false });

class TestWheelEvent extends Event {
  static DOM_DELTA_LINE = 1;
  static DOM_DELTA_PAGE = 2;

  constructor({ deltaX = 0, deltaY = 80, deltaMode = 0, ctrlKey = false } = {}) {
    super('wheel', { cancelable: true });
    Object.assign(this, { deltaX, deltaY, deltaMode, ctrlKey });
  }
}

class Scroller extends EventTarget {
  scrollLeft = 0;
  scrollTop = 0;
  clientWidth = 600;
  clientHeight = 800;
  scrollWidth = 2400;
  scrollHeight = 6000;
  isConnected = true;

  constructor(top = 0) {
    super();
    this.scrollTop = top;
  }

  removeEventListener(type, listener, options) {
    // Node 24 does not normalize the boolean capture shorthand like browser EventTarget.
    super.removeEventListener(type, listener, typeof options === 'boolean' ? { capture: options } : options);
  }

  scrollTo(top) {
    this.scrollTop = top;
    this.dispatchEvent(new Event('scroll'));
  }
}

function scrollHarness(t, top = 200) {
  let now = 1000;
  let nextFrame = 1;
  const frames = new Map();
  const scheduler = load(
    'lib/hero/scheduler.ts',
    {},
    {
      requestAnimationFrame(callback) {
        const id = nextFrame++;
        frames.set(id, callback);
        return id;
      },
      cancelAnimationFrame(id) {
        frames.delete(id);
      },
    },
  ).heroFrameScheduler;
  const { HeroScrollContinuity } = load(
    'lib/hero/scroll.ts',
    {
      './input': { noteHeroInteraction() {} },
      './scheduler': { heroFrameScheduler: scheduler },
      './returnInput': { takeOverHeroReturnInput: () => null },
      '@/lib/utils': utils,
    },
    {
      WheelEvent: TestWheelEvent,
      performance: { now: () => now },
      getComputedStyle: () => ({ lineHeight: '24px' }),
    },
  );
  const destination = new Scroller(top);
  const continuity = new HeroScrollContinuity(destination);
  t.after(() => {
    continuity.release();
    scheduler.dispose();
  });

  const frame = () => {
    now += 16;
    const pending = [...frames.values()];
    frames.clear();
    pending.forEach((callback) => callback(now));
  };
  const drain = () => {
    for (let count = 0; frames.size && count < 120; count += 1) frame();
    assert.equal(frames.size, 0, 'the residual must stop scheduling frames');
  };
  return { continuity, destination, scheduler, frames, frame, drain };
}

function assertNoScrollerListeners(element) {
  for (const type of ['scroll', 'wheel', 'pointerdown', 'touchstart']) {
    assert.equal(getEventListeners(element, type).length, 0, `${type} listener leaked`);
  }
}

test('detail landing measurements remove interpolated window drift without losing resize or scroll', () => {
  for (const host of [
    { left: 312, top: 64, width: 1128, height: 836 },
    { left: 0, top: 64, width: 390, height: 780 },
  ]) {
    for (const scroll of [0, 128.5]) {
      const expected = {
        left: host.left + 24.25,
        top: host.top + 78 - scroll,
        width: host.width - 48.5,
        height: 285.75,
      };
      for (const [sx, sy, dx, dy] of [
        [1.0015, 1.003, 0.17, -0.048],
        [1.02, 1.04, -3.5, 2.5],
        [1, 1, 0, 0],
      ]) {
        const projected = {
          left: host.left + dx,
          top: host.top + dy,
          width: host.width * sx,
          height: host.height * sy,
        };
        const measured = {
          left: projected.left + (expected.left - host.left) * sx,
          top: projected.top + (expected.top - host.top) * sy,
          width: expected.width * sx,
          height: expected.height * sy,
        };
        const target = { getBoundingClientRect: () => measured };
        const unclip = {
          contains: (node) => node === target,
          getBoundingClientRect: () => projected,
        };
        const overlay = { getBoundingClientRect: () => host, querySelector: () => unclip };
        const actual = getHeroRestingDetailRect(target, overlay);
        for (const key of ['left', 'top', 'width', 'height']) {
          assert.ok(Math.abs(actual[key] - expected[key]) < 1e-7, `${key} retained window drift`);
        }
      }
    }
  }
});

test('adopting a measured scroller does not flush layout again to establish its baseline', (t) => {
  const { continuity } = scrollHarness(t);
  const next = new Scroller(120);
  let reads = 0;
  Object.defineProperties(next, {
    scrollLeft: {
      configurable: true,
      get() {
        reads += 1;
        return 0;
      },
    },
    scrollTop: {
      configurable: true,
      get() {
        reads += 1;
        return 120;
      },
    },
  });
  continuity.replacePeers(next, { left: 0, top: 120 });
  assert.equal(reads, 0);
  next.dispatchEvent(new Event('pointerdown'));
  assert.equal(continuity.hasNativeInput, true);
  continuity.release();
  assertNoScrollerListeners(next);
});

test('a measured scroll follower starts without reads and preserves a clamped target', () => {
  let reads = 0;
  let writes = 0;
  let top = 0;
  let keys;
  let cancelled = false;
  const source = {
    get scrollTop() {
      reads += 1;
      return 80;
    },
    get scrollHeight() {
      reads += 1;
      return 600;
    },
    get clientHeight() {
      reads += 1;
      return 400;
    },
  };
  const target = {
    get scrollTop() {
      reads += 1;
      return top;
    },
    set scrollTop(value) {
      writes += 1;
      top = Math.min(40, value);
    },
  };
  const node = {
    animate(value) {
      keys = value;
      return {
        cancel() {
          cancelled = true;
        },
      };
    },
  };
  const { followHeroScroll } = load('lib/hero/follow.ts', {}, { window: { ScrollTimeline: class {} } });
  const still = followHeroScroll(source, target, node, { source: 0, target: 0, range: 200 });
  assert.equal(reads, 0);
  assert.equal(writes, 0);
  still.commit({ source: 0, target: 0 });
  assert.equal(reads, 0);
  assert.equal(writes, 0);
  assert.equal(cancelled, true);

  const scrolled = followHeroScroll(source, target, node, { source: 80, target: 0, range: 200 });
  assert.equal(top, 40);
  assert.equal(reads, 1, 'only the browser-clamped target is read back after a real scroll write');
  assert.equal(keys[0].transform, 'translate3d(0, 40.000px, 0)');
  assert.equal(keys[1].transform, 'translate3d(0, -160.000px, 0)');
  scrolled.release();
});

test('scroll-driven follow animates multiple scrolling blocks on one timeline', () => {
  const source = { scrollTop: 0, scrollHeight: 800, clientHeight: 400 };
  const target = { scrollTop: 0 };
  const records = [];
  const makeNode = () => ({
    animate(frames, timing) {
      const entry = { frames, timing, cancelled: false };
      records.push(entry);
      return {
        effect: {
          setKeyframes(next) {
            entry.frames = next;
          },
        },
        cancel() {
          entry.cancelled = true;
        },
      };
    },
  });
  const header = makeNode();
  const body = makeNode();
  const { followHeroScroll } = load(
    'lib/hero/follow.ts',
    {},
    {
      window: {
        ScrollTimeline: class {
          constructor(options) {
            Object.assign(this, options);
          }
        },
      },
    },
  );
  const follow = followHeroScroll(source, target, [header, body], {
    source: 0,
    target: 0,
    range: 400,
  });
  assert.equal(records.length, 2);
  assert.equal(records[0].timing.timeline, records[1].timing.timeline, 'header and body share one ScrollTimeline');
  assert.equal(records[0].frames[1].transform, 'translate3d(0, -400.000px, 0)');
  assert.equal(records[1].frames[1].transform, 'translate3d(0, -400.000px, 0)');

  source.scrollHeight = 1000;
  follow.refresh();
  assert.equal(records[0].frames[1].transform, 'translate3d(0, -600.000px, 0)');
  assert.equal(records[1].frames[1].transform, 'translate3d(0, -600.000px, 0)');

  source.scrollTop = 180;
  follow.commit();
  assert.equal(target.scrollTop, 180);
  assert.equal(
    records.every((entry) => entry.cancelled),
    true,
  );
});

test('a returning window follows gallery scroll without moving its content, and releases the fallback', () => {
  const source = new Scroller(340);
  const clip = { style: { translate: '' } };
  const content = { style: { translate: '' } };
  const { followHeroWindowScroll } = load('lib/hero/follow.ts', {}, { window: {} });
  const follow = followHeroWindowScroll(source, clip, content, { top: 200, range: 5200 });
  assert.equal(clip.style.translate, '0 -140px', 'a remounted window adopts scroll that already happened');
  assert.equal(content.style.translate, '0 140px');
  assert.equal(follow.offset(), -140, 'a reversal must capture the scrolled position');
  source.scrollTo(400);
  assert.equal(clip.style.translate, '0 -200px');
  assert.equal(content.style.translate, '0 200px');
  follow.release();
  assert.equal(clip.style.translate, '');
  assert.equal(content.style.translate, '');
  assert.equal(getEventListeners(source, 'scroll').length, 0);
  source.scrollTo(480);
  assert.equal(clip.style.translate, '', 'the finished return must not move a reused surface');
});

test('a returning window uses one native scroll timeline and leaves no scroll animation behind', () => {
  const source = new Scroller(200);
  const calls = [];
  let cancelled = 0;
  const node = () => ({
    style: { translate: '' },
    animate(keys, timing) {
      calls.push({ keys, timing });
      return {
        cancel() {
          cancelled += 1;
        },
      };
    },
  });
  const { followHeroWindowScroll } = load(
    'lib/hero/follow.ts',
    {},
    {
      window: {
        ScrollTimeline: class {
          constructor(options) {
            Object.assign(this, options);
          }
        },
      },
    },
  );
  const follow = followHeroWindowScroll(source, node(), node(), { top: 200, range: 5200 });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].timing.timeline, calls[1].timing.timeline);
  assert.equal(calls[0].timing.timeline.source, source);
  assert.equal(getEventListeners(source, 'scroll').length, 0, 'native scroll must stay on the compositor');
  follow.release();
  follow.release();
  assert.equal(cancelled, 2, 'each track is released exactly once');
});

for (const input of ['wheel', 'pointerdown', 'touchstart']) {
  test(`fresh ${input} stops the outgoing wheel residual before the destination scrolls`, async (t) => {
    const { continuity, destination, frames, frame, drain } = scrollHarness(t);
    const outgoing = new Scroller(900);
    continuity.addDeltaSource(outgoing);
    outgoing.dispatchEvent(new TestWheelEvent());
    frame();
    assert.ok(destination.scrollTop > 200 && destination.scrollTop < 280);
    assert.ok(frames.size > 0, 'the test must interrupt a live residual');

    const abort = new AbortController();
    const transferred = continuity.waitForNativeInput(abort.signal);
    const beforeInput = destination.scrollTop;
    destination.dispatchEvent(input === 'wheel' ? new TestWheelEvent() : new Event(input));
    assert.equal(continuity.hasNativeInput, true, 'input ownership changes synchronously');
    assert.equal(await transferred, true);
    assert.equal(getEventListeners(abort.signal, 'abort').length, 0);
    drain();
    assert.equal(destination.scrollTop, beforeInput, 'no queued write may precede native scrolling');

    destination.scrollTo(beforeInput + 60);
    const staleWheel = new TestWheelEvent();
    outgoing.dispatchEvent(staleWheel);
    outgoing.scrollTo(1100);
    drain();
    assert.equal(destination.scrollTop, beforeInput + 60, 'old momentum cannot overwrite new input');
    assert.equal(staleWheel.defaultPrevented, false, 'the old receiver no longer captures wheel input');
    assertNoScrollerListeners(outgoing);
  });
}

test('ctrl-wheel zoom does not claim native scrolling or cancel a live handoff', (t) => {
  const { continuity, destination, frame, drain } = scrollHarness(t);
  const outgoing = new Scroller();
  continuity.addDeltaSource(outgoing);
  outgoing.dispatchEvent(new TestWheelEvent());
  frame();
  const zoom = new TestWheelEvent({ ctrlKey: true });
  destination.dispatchEvent(zoom);
  assert.equal(continuity.hasNativeInput, false);
  assert.equal(zoom.defaultPrevented, false);
  drain();
  assert.equal(destination.scrollTop, 280, 'the existing wheel stream still reaches its destination');
});

test('route can claim input after Stage scrolls between addPeer and setInputTarget', async (t) => {
  const { continuity, destination: stage, drain } = scrollHarness(t);
  const route = new Scroller();
  continuity.addPeer(route);
  assert.equal(route.scrollTop, stage.scrollTop);

  // A final native Stage scroll can remove the pending route peer before reveal commits.
  stage.scrollTo(420);
  continuity.setInputTarget(route);
  assert.equal(route.scrollTop, 420, 'reattached route receives the last Stage position');
  assert.equal(continuity.hasNativeInput, false, 'the new receiver awaits its own input');
  const abort = new AbortController();
  const transferred = continuity.waitForNativeInput(abort.signal);
  route.dispatchEvent(new TestWheelEvent());
  assert.equal(continuity.hasNativeInput, true, 'the route input listener was reattached');
  assert.equal(await transferred, true);
  route.scrollTo(480);
  stage.scrollTo(900);
  drain();
  assert.equal(route.scrollTop, 480, 'Stage can no longer write into the active route');
  assertNoScrollerListeners(stage);
});

test('aborting one native-input waiter removes its listener without stranding the next', async (t) => {
  const { continuity, destination } = scrollHarness(t);
  const first = new AbortController();
  const canceled = continuity.waitForNativeInput(first.signal);
  assert.equal(getEventListeners(first.signal, 'abort').length, 1);
  first.abort();
  assert.equal(await canceled, false);
  assert.equal(getEventListeners(first.signal, 'abort').length, 0);
  assert.equal(await continuity.waitForNativeInput(first.signal), false);

  const second = new AbortController();
  const transferred = continuity.waitForNativeInput(second.signal);
  destination.dispatchEvent(new Event('pointerdown'));
  assert.equal(await transferred, true);
  assert.equal(getEventListeners(second.signal, 'abort').length, 0);
});

test('release resolves all waiters and leaves no residual work or input listeners', async (t) => {
  const { continuity, destination, scheduler, frame, drain } = scrollHarness(t);
  const outgoing = new Scroller();
  continuity.addDeltaSource(outgoing);
  outgoing.dispatchEvent(new TestWheelEvent());
  frame();
  const controllers = [new AbortController(), new AbortController()];
  const pending = controllers.map(({ signal }) => continuity.waitForNativeInput(signal));
  const settled = scheduler.settled();
  const finalTop = destination.scrollTop;
  continuity.release();
  continuity.release();
  assert.deepEqual(await Promise.all(pending), [false, false]);
  for (const { signal } of controllers) assert.equal(getEventListeners(signal, 'abort').length, 0);
  assertNoScrollerListeners(outgoing);
  assertNoScrollerListeners(destination);
  drain();
  await settled;
  assert.equal(destination.scrollTop, finalTop);
  assert.equal(await continuity.waitForNativeInput(new AbortController().signal), false);
});

/** HTML timers truncate fractional delays; rAF has a separate queue that a hidden tab can suspend. */
function transferClock() {
  let now = 1000.25;
  let sequence = 0;
  const timers = new Map();
  const frames = new Map();
  const reads = [];
  const flush = async () => {
    // Promise.race, adoption of the fallback quiet promise, and the controller continuation.
    for (let count = 0; count < 12; count += 1) await Promise.resolve();
  };
  const performance = {
    now() {
      const value = now;
      reads.push(value);
      now += 0.125; // Synchronous work between deadline creation and timer registration.
      return value;
    },
  };
  const setTimeout = (callback, delay = 0) => {
    const id = ++sequence;
    timers.set(id, { id, callback, delay, at: now + Math.max(0, Math.trunc(delay)) });
    return id;
  };
  const clearTimeout = (id) => timers.delete(id);
  const advanceTo = async (target, afterTimer) => {
    for (let count = 0; count < 1000; count += 1) {
      const next = [...timers.values()]
        .filter((timer) => timer.at <= target)
        .sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (!next) {
        now = Math.max(now, target);
        await flush();
        return;
      }
      now = Math.max(now, next.at);
      timers.delete(next.id);
      next.callback();
      afterTimer?.(next);
      await flush();
    }
    assert.fail('timer work failed to settle');
  };
  return {
    timers,
    frames,
    reads,
    performance,
    flush,
    setTimeout,
    clearTimeout,
    advanceTo,
    get now() {
      return now;
    },
    requestAnimationFrame(callback) {
      const id = ++sequence;
      frames.set(id, callback);
      return id;
    },
    cancelAnimationFrame(id) {
      frames.delete(id);
    },
    async frame(afterFrame) {
      now += 16;
      const pending = [...frames.values()];
      frames.clear();
      pending.forEach((callback) => callback(now));
      afterFrame?.();
      await flush();
    },
  };
}

/** Load the real controller method, input waiters, scroll bridge and scheduler; no browser/server. */
function returnInputHarness(t) {
  const clock = transferClock();
  const window = Object.assign(new Scroller(), {
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    innerWidth: 1440,
    innerHeight: 900,
  });
  const document = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  const globals = {
    window,
    document,
    performance: clock.performance,
    Node: Scroller,
    WheelEvent: TestWheelEvent,
    getComputedStyle: () => ({ lineHeight: '24px' }),
    requestAnimationFrame: clock.requestAnimationFrame,
    cancelAnimationFrame: clock.cancelAnimationFrame,
  };
  const input = load('lib/hero/input.ts', {}, globals);
  input.initializeHeroInput();
  const relay = load('lib/hero/returnInput.ts', { './input': input }, globals);
  const scheduler = load('lib/hero/scheduler.ts', {}, globals).heroFrameScheduler;
  const { HeroScrollContinuity } = load(
    'lib/hero/scroll.ts',
    {
      './input': input,
      './returnInput': relay,
      './scheduler': { heroFrameScheduler: scheduler },
      '@/lib/utils': utils,
    },
    globals,
  );
  const destination = new Scroller(200);
  const source = new Scroller(100);
  const leaf = new Scroller();
  source.contains = (node) => node === source || node === leaf;
  const dispatch = (target, event) => {
    Object.defineProperties(event, { target: { value: target }, timeStamp: { value: clock.now } });
    if (target.isConnected) window.dispatchEvent(event);
    target.dispatchEvent(event);
    return event;
  };
  const wheel = (target, options) => dispatch(target, new TestWheelEvent(options));
  const touch = (type, y, ended = false) => {
    const contact = { identifier: 5, clientX: 10, clientY: y, target: leaf };
    return dispatch(
      leaf,
      Object.assign(new Event(type), {
        touches: ended ? [] : [contact],
        changedTouches: [contact],
      }),
    );
  };
  const continuity = new HeroScrollContinuity(destination);
  const begin = () => {
    continuity.addDeltaSource(source);
    continuity.takeOverReturnInput(source);
  };
  const frame = async () => {
    await clock.advanceTo(clock.now + 16);
    await clock.frame();
  };
  const drain = async () => {
    for (let i = 0; clock.frames.size && i < 100; i++) await frame();
  };
  t.after(() => {
    continuity.release();
    window.dispatchEvent(new Event('blur'));
  });
  return {
    clock,
    window,
    input,
    source,
    leaf,
    destination,
    continuity,
    dispatch,
    wheel,
    touch,
    begin,
    frame,
    drain,
  };
}

test('one wheel flow survives route removal and 200ms gaps without mistaking its own scroll writes for native input', async (t) => {
  const h = returnInputHarness(t);
  h.wheel(h.leaf, { deltaY: 10 });
  h.begin();
  assert.equal(h.continuity.canCompleteReturn, true);
  let released = 0;
  h.continuity.retire(() => released++);
  h.source.isConnected = h.leaf.isConnected = false;
  for (let i = 0; i < 30; i++) {
    await h.clock.advanceTo(h.clock.now + 200);
    h.wheel(h.destination, { deltaY: 20 });
    await h.frame();
    h.destination.dispatchEvent(new Event('scroll'));
    assert.equal(
      h.continuity.hasNativeInput,
      false,
      'retargeted DOM events and own writes are not compositor takeover',
    );
    assert.equal(released, 0, 'the active flow must not expire with the old visual session');
  }
  assert.ok(h.destination.scrollTop > 700, h.destination.scrollTop);
  await h.drain();
  await h.clock.advanceTo(h.clock.now + 400);
  assert.equal(released, 1);
  assert.equal(h.clock.frames.size, 0);
  assert.equal(getEventListeners(h.window, 'wheel').length, 1, 'only the shared input monitor remains');
  assert.equal(getEventListeners(h.leaf, 'wheel').length, 0);
  assertNoScrollerListeners(h.destination);
});

test('an opening handoff can acquire a wheel stream after its active flag clears', async (t) => {
  const h = returnInputHarness(t);
  h.wheel(h.leaf, { deltaY: 10 });
  await h.clock.advanceTo(h.clock.now + 200);
  assert.equal(h.input.isHeroInteractionQuiet(), true);
  h.begin();
  assert.equal(h.continuity.canCompleteReturn, true, 'quiet input can still belong to the outgoing scroller');
  h.source.isConnected = h.leaf.isConnected = false;
  h.continuity.retire(() => {});
  h.wheel(h.destination, { deltaY: 80 });
  await h.drain();
  assert.equal(h.destination.scrollTop, 280);
});

test('a close inherits an opening wheel stream after its Stage has unmounted', async (t) => {
  const h = returnInputHarness(t);
  h.wheel(h.leaf, { deltaY: 10 });
  h.begin();
  let openingReleased = false;
  h.continuity.retire(() => {
    openingReleased = true;
  });
  h.source.isConnected = h.leaf.isConnected = false;
  h.source.clientHeight = 0;
  const gallery = new Scroller(500);
  const closing = new h.continuity.constructor(gallery);
  t.after(() => closing.release());
  h.continuity.transferInputTo(closing);
  assert.equal(openingReleased, true);
  assert.equal(closing.canCompleteReturn, true);
  const before = h.destination.scrollTop;
  h.wheel(gallery, { deltaY: 1, deltaMode: TestWheelEvent.DOM_DELTA_PAGE });
  await h.drain();
  assert.equal(gallery.scrollTop, 1300, 'the detached source keeps its original page unit');
  assert.equal(h.destination.scrollTop, before, 'the old route no longer receives residual writes');
  assertNoScrollerListeners(h.destination);
});

for (const takeover of ['pointer', 'ctrl-wheel', 'native-scroll', 'native-before-event']) {
  test(`a ${takeover} takeover cancels pending old-flow writes`, async (t) => {
    const h = returnInputHarness(t);
    h.wheel(h.leaf, { deltaY: 10 });
    h.begin();
    let released = false;
    h.continuity.retire(() => {
      released = true;
    });
    h.wheel(h.destination, { deltaY: 100 });
    if (takeover === 'pointer') {
      h.dispatch(h.destination, Object.assign(new Event('pointerdown'), { pointerType: 'mouse' }));
    } else if (takeover === 'ctrl-wheel') {
      assert.equal(h.wheel(h.destination, { ctrlKey: true }).defaultPrevented, false);
    } else {
      h.destination.scrollTop += 30;
      if (takeover === 'native-scroll') h.destination.dispatchEvent(new Event('scroll'));
    }
    const top = h.destination.scrollTop;
    await h.drain();
    assert.equal(released, true);
    assert.equal(h.destination.scrollTop, top);
    assert.equal(h.clock.frames.size, 0);
  });
}

test('a detached touch target keeps direct drag input alive beyond the safety window and clears all input on end', async (t) => {
  const h = returnInputHarness(t);
  h.dispatch(h.leaf, Object.assign(new Event('pointerdown'), { pointerType: 'touch', pointerId: 9 }));
  h.touch('touchstart', 600);
  h.begin();
  let released = false;
  h.continuity.retire(() => {
    released = true;
  });
  h.source.isConnected = h.leaf.isConnected = false;
  for (let i = 1; i <= 60; i++) {
    await h.clock.advanceTo(h.clock.now + 100);
    h.touch('touchmove', 600 - i * 3);
    await h.frame();
    h.destination.dispatchEvent(new Event('scroll'));
    assert.equal(h.destination.scrollTop, 200 + i * 3);
    assert.equal(h.input.hasActiveHeroInput(), true);
    assert.equal(released, false);
  }
  h.touch('touchend', 420, true);
  assert.equal(h.input.hasActiveHeroInput(), false);
  assert.equal(h.input.readHeroScrollInput().touches.length, 0);
  assert.equal(released, true);
  assert.equal(h.clock.frames.size, 0);
  assert.equal(getEventListeners(h.leaf, 'touchmove').length, 0);
  h.touch('touchmove', 300);
  await h.drain();
  assert.equal(h.destination.scrollTop, 380);
});

test('fractional touch movement survives native scroll offset rounding', async (t) => {
  const h = returnInputHarness(t);
  let top = 200;
  Object.defineProperty(h.destination, 'scrollTop', {
    get: () => top,
    set: (value) => {
      top = Math.round(value);
    },
  });
  h.touch('touchstart', 600);
  h.begin();
  h.source.isConnected = h.leaf.isConnected = false;
  for (let i = 1; i <= 20; i++) {
    h.touch('touchmove', 600 - i * 0.1);
    await h.frame();
    h.destination.dispatchEvent(new Event('scroll'));
    assert.equal(h.continuity.hasNativeInput, false);
  }
  assert.equal(top, 202);
  h.touch('touchend', 598, true);
});

test('fractional wheel packets accumulate across native scroll offset rounding in both directions', async (t) => {
  const h = returnInputHarness(t);
  let top = 200;
  Object.defineProperty(h.destination, 'scrollTop', {
    get: () => top,
    set: (value) => {
      top = Math.round(value);
    },
  });
  h.wheel(h.leaf, { deltaY: 10 });
  h.begin();
  for (const direction of [1, -1]) {
    for (let i = 0; i < 20; i++) {
      h.wheel(h.destination, { deltaY: direction * 0.1 });
      await h.frame();
      h.destination.dispatchEvent(new Event('scroll'));
      assert.equal(h.continuity.hasNativeInput, false);
    }
    assert.equal(top, direction === 1 ? 202 : 200);
  }
});

test('blurring the departing detail control does not cancel its ongoing wheel flow', async (t) => {
  const h = returnInputHarness(t);
  const before = getEventListeners(h.window, 'blur');
  h.wheel(h.leaf, { deltaY: 10 });
  h.begin();
  let released = false;
  h.continuity.retire(() => {
    released = true;
  });
  const controlBlur = new Event('blur');
  Object.defineProperty(controlBlur, 'target', { value: h.leaf });
  // Element blur only reaches a window capture listener; the shared window-blur monitor
  // must not receive this simulated capture dispatch.
  for (const listener of getEventListeners(h.window, 'blur').filter((fn) => !before.includes(fn))) {
    listener(controlBlur);
  }
  assert.equal(released, false);
  h.wheel(h.destination, { deltaY: 40 });
  await h.drain();
  assert.ok(h.destination.scrollTop > 220);
  h.window.dispatchEvent(new Event('blur'));
  assert.equal(released, true);
});

function beginDetachedTouch(h) {
  h.dispatch(h.leaf, Object.assign(new Event('pointerdown'), { pointerType: 'touch', pointerId: 9 }));
  h.touch('touchstart', 600);
  h.dispatch(h.leaf, Object.assign(new Event('pointercancel'), { pointerType: 'touch', pointerId: 9 }));
  h.begin();
  h.continuity.retire(() => {});
  h.source.isConnected = h.leaf.isConnected = false;
}

function assertNoTouchTargetListeners(h) {
  for (const type of ['touchmove', 'touchend', 'touchcancel']) {
    assert.equal(getEventListeners(h.leaf, type).length, 0, `${type} observer leaked`);
  }
}

for (const detached of [false, true]) {
  for (const end of ['touchend', 'touchcancel']) {
    test(`a ${detached ? 'detached' : 'connected'} ${end} before the next frame ${end === 'touchend' ? 'drains' : 'cancels'} its pending movement`, async (t) => {
      const h = returnInputHarness(t);
      h.touch('touchstart', 600);
      h.begin();
      let released = false;
      h.continuity.retire(() => {
        released = true;
      });
      if (detached) h.source.isConnected = h.leaf.isConnected = false;
      h.touch('touchmove', 580);
      h.touch(end, 576, true);
      assert.equal(h.input.hasActiveHeroInput(), false);
      assertNoTouchTargetListeners(h);
      await h.frame();
      assert.equal(h.destination.scrollTop, end === 'touchend' ? 224 : 200);
      assert.equal(released, true);
      assertNoScrollerListeners(h.destination);
      assert.equal(h.clock.frames.size, 0);
    });
  }
}

for (const end of ['touchend', 'touchcancel']) {
  test(`a navigation or new Hero can release movement before the detached ${end} without losing input state`, async (t) => {
    const h = returnInputHarness(t);
    beginDetachedTouch(h);
    h.touch('touchmove', 580);
    await h.frame();
    h.continuity.release();
    const top = h.destination.scrollTop;
    h.touch('touchmove', 570);
    await h.frame();
    assert.equal(h.destination.scrollTop, top, 'the cancelled relay must not keep moving the gallery');
    assert.equal(h.input.hasActiveHeroInput(), true, 'the original finger is still held');
    assert.equal(h.input.readHeroScrollInput().touches[0].clientY, 570);
    h.touch(end, 570, true);
    assert.equal(h.input.hasActiveHeroInput(), false, 'the real ending must not wait for the safety timer');
    assert.equal(h.input.readHeroScrollInput().touches.length, 0);
    assertNoTouchTargetListeners(h);
    assert.equal(h.clock.frames.size, 0);
  });
}

test('an ended detached touch does not clear the new touch that superseded its relay', async (t) => {
  const h = returnInputHarness(t);
  beginDetachedTouch(h);
  const oldTouch = { identifier: 5, clientX: 10, clientY: 600, target: h.leaf };
  const newTouch = { identifier: 6, clientX: 30, clientY: 40, target: h.destination };
  h.dispatch(h.destination, Object.assign(new Event('pointerdown'), { pointerType: 'touch', pointerId: 10 }));
  h.dispatch(
    h.destination,
    Object.assign(new Event('touchstart'), {
      touches: [oldTouch, newTouch],
      changedTouches: [newTouch],
    }),
  );
  h.dispatch(h.leaf, Object.assign(new Event('touchend'), { touches: [newTouch], changedTouches: [oldTouch] }));
  assert.equal(h.input.hasActiveHeroInput(), true);
  assert.deepEqual(
    Array.from(h.input.readHeroScrollInput().touches, (touch) => touch.identifier),
    [6],
  );
  assertNoTouchTargetListeners(h);
  h.dispatch(h.destination, Object.assign(new Event('touchend'), { touches: [], changedTouches: [newTouch] }));
  assert.equal(h.input.hasActiveHeroInput(), false);
  assert.equal(h.clock.frames.size, 0);
});

for (const releaseFirst of [false, true]) {
  for (const stop of ['blur', 'timeout']) {
    test(`${stop} clears detached touch observers and cancels pending movement ${releaseFirst ? 'after release' : 'during relay'}`, async (t) => {
      const h = returnInputHarness(t);
      beginDetachedTouch(h);
      h.touch('touchmove', 580);
      const top = h.destination.scrollTop;
      if (releaseFirst) h.continuity.release();
      if (stop === 'blur') h.window.dispatchEvent(new Event('blur'));
      else await h.clock.advanceTo(h.clock.now + 4100);
      assert.equal(h.input.hasActiveHeroInput(), false);
      assert.equal(h.input.readHeroScrollInput().touches.length, 0);
      assertNoTouchTargetListeners(h);
      assertNoScrollerListeners(h.destination);
      // Cancelling one owner leaves the shared scheduler's already-requested empty flush.
      await h.frame();
      assert.equal(h.destination.scrollTop, top, 'cancelled movement must not run in the pending frame');
      assert.equal(h.clock.frames.size, 0);
    });
  }
}

/** Load the real controller method, input waiters, scroll bridge and scheduler; no browser/server. */
function inputTransferHarness(t, history = {}) {
  const clock = transferClock();
  const window = Object.assign(new EventTarget(), {
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    innerWidth: 1440,
    innerHeight: 900,
  });
  const document = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  const globals = {
    window,
    document,
    performance: clock.performance,
    requestAnimationFrame: clock.requestAnimationFrame,
    cancelAnimationFrame: clock.cancelAnimationFrame,
    WheelEvent: TestWheelEvent,
    getComputedStyle: () => ({ lineHeight: '24px' }),
  };
  const scheduler = load('lib/hero/scheduler.ts', {}, globals).heroFrameScheduler;
  const input = load('lib/hero/input.ts', {}, globals);
  input.initializeHeroInput();
  const sessionHelpers = load('lib/hero/session.ts', { './scheduler': { heroFrameScheduler: scheduler } }, globals);
  const { HeroScrollContinuity } = load(
    'lib/hero/scroll.ts',
    {
      './input': input,
      './scheduler': { heroFrameScheduler: scheduler },
      '@/lib/utils': utils,
      './returnInput': { takeOverHeroReturnInput: () => null },
    },
    globals,
  );
  const quietWaits = [];
  const dependencies = Object.fromEntries(
    [
      './dom',
      './frameCache',
      './geometry',
      './gestures',
      './history',
      './motion',
      './plane',
      './flight',
      './pull',
      './upgrade',
    ].map((name) => [name, {}]),
  );
  dependencies['./probe'] = { heroProbeMark() {}, heroProbeDisabled: () => false };
  const historyDep = {
    imageHeroHistory: history,
    currentHeroHref: () => '/',
    normalizeHeroHref: (href) => href,
  };
  const constantsDep = {
    HERO_INPUT_TRANSFER_MAX_MS,
    HERO_ROUTE_TIMEOUT_MS,
    HERO_INPUT_TRANSFER_QUIET_MS: 320,
    HERO_HANDOFF_SCROLL_QUIET_MS: 120,
    HERO_HANDOFF_SCROLL_DEFER_MAX_MS: 600,
    HERO_HANDOFF_FOLLOW_MAX_MS: 1500,
    HERO_LANDED_ROUTE_DEFER_MAX_MS: 400,
    HERO_BACKGROUND_SELECTOR: '[data-image-detail-background]',
  };
  const runtimeDep = { ...load('lib/hero/runtime.ts', {}, globals), bindImageHeroEngine() {} };
  const afterFirstFrameDep = load('lib/afterFirstFrame.ts', {}, globals);
  Object.assign(dependencies, {
    './history': historyDep,
    './constants': constantsDep,
    './backgroundScroll': load(
      'lib/hero/backgroundScroll.ts',
      { './constants': constantsDep, './history': historyDep },
      globals,
    ),
    './stepSync': load(
      'lib/hero/stepSync.ts',
      { './history': historyDep, './runtime': runtimeDep, './session': sessionHelpers },
      globals,
    ),
    './scrollBridge': { createOpeningScrollBridge() {}, getOpeningPlane() {}, readOpeningScroll() {} },
    './input': {
      ...input,
      waitForHeroInteractionQuiet(signal, quietFor, budget) {
        const before = new Set(clock.timers.keys());
        const promise = input.waitForHeroInteractionQuiet(signal, quietFor, budget);
        quietWaits.push({
          signal,
          budget,
          timerIds: [...clock.timers.keys()].filter((id) => !before.has(id)),
        });
        return promise;
      },
    },
    './routes': { HeroRouteRegistry: class {} },
    // The real store; binding would initialise a second controller against this stub window.
    './runtime': runtimeDep,
    './scheduler': { heroFrameScheduler: scheduler },
    './scroll': { HeroScrollContinuity },
    './follow': { canFollowHeroScroll: () => false, followHeroScroll: () => null },
    '@/lib/afterFirstFrame': afterFirstFrameDep,
    '@/lib/appearance': { motionTier: () => 'standard' },
    '@/lib/constants': { LS_KEYS },
    '@/lib/ime': ime,
    './session': sessionHelpers,
    '@/lib/imageSequence': { revealInImageSequence: async () => false },
  });
  dependencies['./sessionTypes'] = load('lib/hero/sessionTypes.ts', dependencies, globals);
  dependencies['./armedOpen'] = load('lib/hero/armedOpen.ts', dependencies, globals);
  dependencies['./viewportReaim'] = load('lib/hero/viewportReaim.ts', dependencies, globals);
  dependencies['./openingAdoption'] = load('lib/hero/openingAdoption.ts', dependencies, globals);
  dependencies['./openingFlow'] = load('lib/hero/openingFlow.ts', dependencies, globals);
  dependencies['./closingFlow'] = load('lib/hero/closingFlow.ts', dependencies, globals);
  dependencies['./historyReconcile'] = load('lib/hero/historyReconcile.ts', dependencies, globals);
  const { HeroController } = load('lib/hero/controller.ts', dependencies, globals);
  const controller = new HeroController();
  const destination = new Scroller();
  const continuity = new HeroScrollContinuity(destination);
  const session = {
    abort: new AbortController(),
    retired: false,
    reversing: false,
    scrollContinuity: continuity,
  };
  controller.foreground = session;
  const beginInput = () => {
    const event = Object.assign(new Event('pointerdown'), { pointerType: 'touch', pointerId: 1 });
    window.dispatchEvent(event); // A held touch keeps the quiet wait pending beyond its budget.
  };
  const assertClean = () => {
    assert.equal(getEventListeners(session.abort.signal, 'abort').length, 0, 'session abort listener leaked');
    assert.equal(
      getEventListeners(controller.lifecycleAbort.signal, 'abort').length,
      0,
      'lifecycle abort listener leaked',
    );
    for (const wait of quietWaits) {
      assert.equal(getEventListeners(wait.signal, 'abort').length, 0, 'losing race waiter leaked');
      for (const id of wait.timerIds) assert.equal(clock.timers.has(id), false, 'quiet timer leaked');
    }
  };
  t.after(() => {
    session.abort.abort();
    controller.lifecycleAbort.abort();
    continuity.release();
    window.dispatchEvent(new Event('blur'));
    scheduler.dispose();
  });
  return {
    clock,
    controller,
    session,
    continuity,
    destination,
    input,
    window,
    quietWaits,
    beginInput,
    assertClean,
    wait: () => controller.waitForInputTransfer(session),
  };
}

function closingFallbackHarness(t, collapse) {
  const calls = [];
  const h = inputTransferHarness(t, { ensureBackground: collapse });
  Object.assign(h.session, {
    kind: 'closing',
    record: {},
    owner: Symbol('closing'),
    route: {
      pull: {
        reset() {
          calls.push('pull');
        },
      },
    },
    motion: {
      dispose() {
        calls.push('motion');
      },
    },
    scrollContinuity: {
      release() {
        calls.push('scroll');
      },
    },
    shared: {
      dispose() {
        calls.push('shared');
      },
    },
    visual: {
      dispose() {
        calls.push('visual');
      },
    },
    resolveClose: (outcome) => calls.push(outcome),
  });
  Object.assign(h.controller, {
    routes: {
      seal() {
        calls.push('seal');
      },
    },
    exposeGallery() {},
    clearBackgroundVisual() {
      calls.push('background');
    },
    isRecordBackground: () => true,
    setPhase: (phase) => calls.push(phase),
    reconcileIdleLocation() {
      calls.push('reconcile');
    },
  });
  return { ...h, calls };
}

test('a failed reopening disposes its flight and scroll owner before collapsing history', async (t) => {
  const h = closingFallbackHarness(t, async () => {
    assert.equal(h.session.motion, null);
    assert.equal(h.session.scrollContinuity, null);
    assert.deepEqual(
      [...h.calls].sort(),
      ['seal', 'pull', 'motion', 'scroll', 'shared', 'visual', 'background'].sort(),
    );
    assert.ok(h.calls.indexOf('seal') < h.calls.indexOf('motion'), 'seal the route before cancelling its window');
    return true;
  });
  await h.controller.abandonToCollapse(h.session);
  assert.equal(h.controller.foreground, null);
  assert.equal(h.session.abort.signal.aborted, true);
  assert.deepEqual(h.calls.slice(-2), ['gallery-idle', 'closed']);
});

test('an old fallback cannot reset a newer flight when its history traversal completes late', async (t) => {
  let finish;
  let current;
  const h = closingFallbackHarness(t, (_record, owns) => {
    current = owns;
    return new Promise((resolve) => {
      finish = resolve;
    });
  });
  const pending = h.controller.abandonToCollapse(h.session);
  assert.equal(h.controller.foreground, null);
  assert.equal(current(), true);
  const next = { id: 2 };
  h.controller.foreground = next;
  assert.equal(current(), false);
  finish(true);
  await pending;
  assert.equal(h.controller.foreground, next);
  assert.equal(h.calls.filter((call) => call === 'background').length, 1);
  assert.equal(h.calls.includes('gallery-idle'), false);
  assert.equal(h.calls.includes('reconcile'), false);
  assert.equal(h.calls.at(-1), 'handled');
});

test('a newer flight finishing does not give an old fallback ownership again', async (t) => {
  let finish;
  let current;
  const h = closingFallbackHarness(t, (_record, owns) => {
    current = owns;
    return new Promise((resolve) => {
      finish = resolve;
    });
  });
  const pending = h.controller.abandonToCollapse(h.session);
  h.controller.sessionSequence += 1;
  h.controller.foreground = null;
  assert.equal(current(), false);
  finish(true);
  await pending;
  assert.equal(h.calls.includes('gallery-idle'), false);
  assert.equal(h.calls.includes('reconcile'), false);
  assert.equal(h.calls.at(-1), 'handled');
});

test('quiet wait reports quiet, expired and aborted separately and cleans up each waiter', async (t) => {
  const h = inputTransferHarness(t);
  assert.equal(await h.input.waitForHeroInteractionQuiet(), 'quiet');
  const alreadyAborted = new AbortController();
  alreadyAborted.abort();
  assert.equal(await h.input.waitForHeroInteractionQuiet(alreadyAborted.signal), 'aborted');
  h.beginInput();
  assert.equal(await h.input.waitForHeroInteractionQuiet(undefined, 320, 0), 'expired');

  const aborted = new AbortController();
  const canceled = h.input.waitForHeroInteractionQuiet(aborted.signal, 320, 500.9);
  aborted.abort();
  assert.equal(await canceled, 'aborted');
  assert.equal(getEventListeners(aborted.signal, 'abort').length, 0);

  const quiet = new AbortController();
  const pending = h.input.waitForHeroInteractionQuiet(quiet.signal, 100, 500.9);
  h.window.dispatchEvent(Object.assign(new Event('pointerup'), { pointerType: 'touch', pointerId: 1 }));
  await h.clock.advanceTo(h.clock.now + 110);
  assert.equal(await pending, 'quiet');
  assert.equal(getEventListeners(quiet.signal, 'abort').length, 0);
  assert.equal(h.clock.timers.size, 0, 'quiet/abort must cancel their budget and polling timers');
});

test('controller completes a fractional budget even when its timer fires before the deadline', async (t) => {
  const h = inputTransferHarness(t);
  h.beginInput();
  h.clock.reads.length = 0;
  const pending = h.wait();
  const deadline = h.clock.reads[0] + HERO_INPUT_TRANSFER_MAX_MS;
  const wait = h.quietWaits[0];
  const expiry = wait.timerIds.map((id) => h.clock.timers.get(id)).find((timer) => timer.delay === wait.budget);
  assert.notEqual(wait.budget, Math.trunc(wait.budget), 'the regression needs a fractional budget');
  assert.ok(expiry.at < deadline, 'the browser timer truncates the delay before this deadline');
  await h.clock.advanceTo(expiry.at);
  assert.equal(await pending, true, 'expiry must not abandon an owned session');
  assert.ok(h.clock.now < deadline, 'the old second clock comparison would reject this handoff');
  assert.equal(h.controller.foreground, h.session);
  h.assertClean();
});

test('a released native receiver waits on the existing quiet budget without retrying or failing early', async (t) => {
  const h = inputTransferHarness(t);
  h.beginInput();
  let nativeWaits = 0;
  let result;
  h.session.scrollContinuity = {
    hasNativeInput: false,
    waitForNativeInput: () => {
      nativeWaits += 1;
      return Promise.resolve(false);
    },
  };
  const pending = h.wait().then((value) => {
    result = value;
    return value;
  });
  await h.clock.flush();
  assert.equal(result, undefined, 'receiver release is neither expiry nor successful transfer');
  assert.equal(nativeWaits, 1);
  assert.equal(h.quietWaits.length, 1, 'keep the original budget rather than creating a busy loop');
  const wait = h.quietWaits[0];
  const expiry = wait.timerIds.map((id) => h.clock.timers.get(id)).find((timer) => timer.delay === wait.budget);
  await h.clock.advanceTo(expiry.at);
  assert.equal(await pending, true);
  assert.equal(nativeWaits, 1);
  h.assertClean();
});

test('native input wins the race and removes the quiet budget after a confirmation frame', async (t) => {
  const h = inputTransferHarness(t);
  h.beginInput();
  const pending = h.wait();
  h.destination.dispatchEvent(new TestWheelEvent());
  await h.clock.flush();
  assert.equal(h.clock.frames.size, 1);
  assert.equal(
    h.quietWaits[0].timerIds.some((id) => h.clock.timers.has(id)),
    false,
  );
  await h.clock.frame();
  assert.equal(await pending, true);
  h.assertClean();
});

for (const owner of ['session', 'lifecycle']) {
  for (const winner of ['expired', 'native']) {
    test(`${owner} abort takes precedence over a same-task ${winner} result`, async (t) => {
      const h = inputTransferHarness(t);
      h.beginInput();
      const abort = owner === 'session' ? h.session.abort : h.controller.lifecycleAbort;
      const pending = h.wait();
      if (winner === 'native') {
        h.destination.dispatchEvent(new TestWheelEvent());
        abort.abort();
      } else {
        const wait = h.quietWaits[0];
        const expiry = wait.timerIds.map((id) => h.clock.timers.get(id)).find((timer) => timer.delay === wait.budget);
        await h.clock.advanceTo(expiry.at, (timer) => {
          if (timer.id === expiry.id) abort.abort();
        });
      }
      assert.equal(await pending, false, 'an abort remains authoritative while owns() is still true');
      assert.equal(h.controller.foreground, h.session);
      h.assertClean();
    });
  }
}

test('abort releases a quiet fallback after the native receiver has already been released', async (t) => {
  const h = inputTransferHarness(t);
  h.beginInput();
  h.continuity.release();
  const pending = h.wait();
  await h.clock.flush();
  h.session.abort.abort();
  assert.equal(await pending, false);
  h.assertClean();
});

test('a suspended confirmation frame expires without abandoning a live handoff', async (t) => {
  const h = inputTransferHarness(t);
  const pending = h.wait();
  await h.clock.flush();
  assert.equal(h.clock.frames.size, 1);
  const expiry = [...h.clock.timers.values()].find((timer) => timer.delay === HERO_ROUTE_TIMEOUT_MS);
  assert.ok(expiry, 'the frame confirmation is bounded independently of rAF');
  await h.clock.advanceTo(expiry.at); // Simulate a hidden tab: timers advance, rAF does not.
  assert.equal(await pending, true);
  assert.equal(h.controller.foreground, h.session);
  h.assertClean();
  assert.equal(h.clock.timers.size, 0);
  await h.clock.frame(); // The canceled scheduler owner must not finish a second time on resume.
});

test('abort after a confirmation frame finishes still cancels the handoff', async (t) => {
  const h = inputTransferHarness(t);
  const pending = h.wait();
  await h.clock.flush();
  await h.clock.frame(() => h.controller.lifecycleAbort.abort());
  assert.equal(await pending, false);
  h.assertClean();
});

function close(actual, expected, message) {
  assert.ok(Math.abs(actual - expected) < 1e-9, `${message}: ${actual} vs ${expected}`);
}

test('concentric zoom retains nonzero speed and carries it into an interrupted leg', () => {
  const from = { left: 200, top: 200, width: 200, height: 200 };
  const to = { left: 0, top: 0, width: 600, height: 600 };
  const options = {
    from,
    to,
    fromRadius: 20,
    toRadius: 16,
    direction: 'forward',
    duration: HERO_DURATIONS.forward,
    startedAt: 1000,
    baseAspect: 1,
  };
  const leg = createHeroLeg(options);
  /** A fifth of the way in, wherever the leg's own length puts that. */
  const caughtAt = 1000 + HERO_DURATIONS.forward * 0.2;
  const caught = evaluateLeg(leg, caughtAt);
  const distance = Math.hypot(200, 200);
  close(heroRectCenterDistance(from, to), distance, 'half-size change contributes to travel');
  assert.ok(caught.speed > 0, 'a centered resize is still visibly moving');
  close(
    caught.speed,
    (distance * velocityAt(leg.progress, 0.2)) / HERO_DURATIONS.forward,
    'pose uses leg distance units',
  );
  /* A fresh flight is moving in the frame after the press — not `fastOutSlowIn`'s hang-back — and
     builds to one crest early in the leg, not at the press, then only slows, landing at rest. */
  const launch = evaluateLeg(leg, 1000).speed;
  close(launch, (distance * velocityAt(leg.progress, 0)) / HERO_DURATIONS.forward, 'pose speed at the press');
  const speeds = [];
  for (let step = 0; step <= 100; step += 1) {
    speeds.push(evaluateLeg(leg, 1000 + (HERO_DURATIONS.forward * step) / 100).speed);
  }
  const crest = Math.max(...speeds);
  const crestAt = speeds.indexOf(crest);
  /* A spring from rest: no speed at the instant of release but its greatest acceleration, so it is
     visibly on its way in the first frame (Compose's shared-element spring). */
  const firstFrame = heroRectCenterDistance(from, evaluateLeg(leg, 1000 + 1000 / 60).rect) / distance;
  assert.ok(
    launch >= 0 && firstFrame > 0.02,
    `a fresh flight leaves at once (${(firstFrame * 100).toFixed(1)}% in the first frame, crest ${crest.toFixed(2)})`,
  );
  assert.ok(crestAt > 0 && crestAt <= 25, `and crests in the air, early (${crestAt}% in)`);
  for (let step = 1; step <= 100; step += 1) {
    const rising = step <= crestAt;
    assert.ok(
      rising ? speeds[step] >= speeds[step - 1] - 1e-9 : speeds[step] <= speeds[step - 1] + 1e-9,
      `one crest: ${rising ? 'speeds up to it' : 'only slows after it'} (${step}%)`,
    );
  }
  close(evaluateLeg(leg, 1000 + HERO_DURATIONS.forward).speed, 0, 'a fresh flight arrives at rest');

  const continued = createHeroLeg({
    ...options,
    from: caught.rect,
    fromRadius: caught.radius,
    duration: 150,
    startedAt: caughtAt,
    speed: caught.speed,
  });
  close(evaluateLeg(continued, caughtAt).speed, caught.speed, 'rebuilding retains launch speed');
  assertRectClose(evaluateLeg(continued, caughtAt).rect, caught.rect, 'continued start');
  assertRectClose(evaluateLeg(continued, caughtAt + 150).rect, to, 'continued landing');

  /* A rebuild over the rest of the leg — what a viewport change mid-flight does — keeps the
     flyer's speed through the first half too: around the crest it needs a launch of up to 3.7
     in these units, where the old ceiling of 2.5 braked it by up to a third. */
  for (const share of [0.05, 0.1, 0.15, 0.2, 0.25, 0.35, 0.5]) {
    const at = 1000 + HERO_DURATIONS.forward * share;
    const pose = evaluateLeg(leg, at);
    const rebuilt = createHeroLeg({
      ...options,
      from: pose.rect,
      fromRadius: pose.radius,
      duration: HERO_DURATIONS.forward * (1 - share),
      startedAt: at,
      speed: pose.speed,
    });
    const kept = evaluateLeg(rebuilt, at).speed / pose.speed;
    assert.ok(Math.abs(kept - 1) < 0.01, `a rebuild ${share * 100}% in keeps its speed (${(kept * 100).toFixed(1)}%)`);
    assertRectClose(evaluateLeg(rebuilt, 1000 + HERO_DURATIONS.forward).rect, to, `and lands (${share * 100}%)`);
  }
});

test('launch speed uses the same units for translation, resizing, and combined travel', () => {
  const from = { left: 200, top: 200, width: 200, height: 200 };
  for (const to of [
    { left: 600, top: 450, width: 200, height: 200 },
    { left: 0, top: 0, width: 600, height: 600 },
    { left: 300, top: 100, width: 600, height: 400 },
  ]) {
    const leg = createHeroLeg({
      from,
      to,
      fromRadius: 20,
      toRadius: 16,
      direction: 'forward',
      duration: 160,
      startedAt: 1000,
      baseAspect: to.width / to.height,
      speed: 0.5,
    });
    close(evaluateLeg(leg, 1000).speed, 0.5, `launch speed for ${JSON.stringify(to)}`);
  }
});

test('a reversal leaves at the speed it was caught at, and carries on before it turns', () => {
  /* R10-007: the inherited speed saturated at −0.5 and the arc clamped negative progress to the
     start, so a caught flyer stood still for a frame or two and restarted from rest. */
  const from = { left: 1620, top: 650, width: 256, height: 197 };
  const to = { left: 632, top: 221, width: 944, height: 531 };
  const options = {
    from,
    to,
    fromRadius: 16,
    toRadius: 16,
    direction: 'forward',
    duration: HERO_DURATIONS.forward,
    startedAt: 1000,
    baseAspect: to.width / to.height,
  };
  const outbound = createHeroLeg(options);
  for (const at of [1040, 1070, 1100]) {
    const caught = evaluateLeg(outbound, at);
    assert.ok(caught.speed > 0.5, `the outbound leg is moving fast at ${at}ms (${caught.speed})`);
    const back = createHeroLeg({
      ...options,
      from: caught.rect,
      to: from,
      fromRadius: caught.radius,
      direction: 'back',
      duration: 200,
      startedAt: at,
      speed: -caught.speed,
    });
    /* Velocity continuity: the new leg leaves at the caught speed, sign included — up to the
       spring's floor of −3 in normalised units (a dip of ≈10% of the way home), which only a
       catch in the first few frames of a leg reaches. */
    const home = heroRectCenterDistance(caught.rect, from);
    const floor = Math.min(caught.speed, (3 * home) / 200);
    const launch = evaluateLeg(back, at).speed;
    assert.ok(
      launch < 0 && -launch >= 0.98 * floor && -launch <= 1.05 * caught.speed,
      `launch ${launch} continues the caught ${-caught.speed} (floor ${-floor}) at ${at}ms`,
    );
    assertRectClose(evaluateLeg(back, at).rect, caught.rect, `the reversal starts where it was caught (${at}ms)`);
    /* The dip: for a few ms the flyer is still travelling the way it was heading (toward `to`),
       and it turns within a frame — measured, because its depth goes as the caught speed and a
       faster flight now leaves less of it. */
    const towardTo = Math.sign(to.left - from.left);
    let carried = 0;
    for (let dt = 1; dt <= 40; dt += 1) {
      const early = evaluateLeg(back, at + dt).rect;
      if (Math.sign(early.left - caught.rect.left) === towardTo) carried = dt;
    }
    assert.ok(carried > 0, `the caught flyer carries on before turning (${caught.rect.left})`);
    /* How long it carries on for goes as the momentum it was caught with, against a launch
       velocity the spring floors at −3; the last two catches turn inside a frame, and the first
       — 16% into a leg that leaves at its top speed, with the longest way home — takes a fifth of
       the return leg. Bounded rather than pinned, because the floor is what sets the deep end. */
    assert.ok(carried < 0.25 * 200, `and turns well inside the return leg (${carried}ms)`);
    assertRectClose(evaluateLeg(back, at + 200).rect, from, `the reversal lands home (${at}ms)`);
  }
});

/** Read the emitted CSS, independently of the numeric geometry used to produce it. */
function waapiFlyerRect(flight, keyframes, offset) {
  const transform = (value) => {
    const match = /^translate3d\(([^,]+)px, ([^,]+)px, 0\) scale\(([^,]+), ([^)]+)\)$/.exec(value);
    assert.ok(match, `Unexpected flyer transform: ${value}`);
    return match.slice(1).map(Number);
  };
  const end = keyframes.findIndex((frame) => frame.offset >= offset);
  const right = end < 0 ? keyframes.length - 1 : end;
  const left = Math.max(0, right - 1);
  const a = keyframes[left];
  const b = keyframes[right];
  const fraction = left === right ? 0 : Math.max(0, Math.min(1, (offset - a.offset) / (b.offset - a.offset)));
  const start = transform(a.transform);
  const finish = transform(b.transform);
  const [x, y, scaleX, scaleY] = start.map((value, index) => value + (finish[index] - value) * fraction);
  return {
    left: x,
    top: y,
    width: flight.base.width * scaleX,
    height: flight.base.height * scaleY,
  };
}

function assertRectClose(actual, expected, label) {
  for (const axis of ['left', 'top', 'width', 'height']) {
    assert.ok(Math.abs(actual[axis] - expected[axis]) < 1e-7, `${label} ${axis}: ${actual[axis]} vs ${expected[axis]}`);
  }
}

const interruptionFrom = { left: 1620, top: 650, width: 256, height: 197 };
const interruptionTo = { left: 632, top: 221, width: 944, height: 531 };
function interruptionFixture(duration, speed, direction = 'forward') {
  const from = direction === 'forward' ? interruptionFrom : interruptionTo;
  const to = direction === 'forward' ? interruptionTo : interruptionFrom;
  const leg = createHeroLeg({
    from,
    to,
    fromRadius: 16,
    toRadius: 16,
    direction,
    duration,
    startedAt: 1000,
    baseAspect: interruptionTo.width / interruptionTo.height,
    speed,
  });
  const flight = {
    base: interruptionTo,
    layer: {},
    plane: { host: { width: 1920, height: 1080 } },
  };
  return { leg, flight, keyframes: buildFlightKeyframes(flight, leg).flyer };
}

test('settled spring legs stay at rest and do not lend residual velocity to a reverse', () => {
  for (const duration of [175, 250, 350]) {
    for (const speed of [0.734, -2]) {
      const { leg, flight } = interruptionFixture(duration, speed);
      assert.equal(leg.progress.kind, 'spring');
      const landedAt = leg.startedAt + duration;
      assert.ok(evaluateLeg(leg, landedAt - 0.01).speed > 0, 'the spring is moving just before landing');
      for (const at of [landedAt, landedAt + 0.001, landedAt + 1000]) {
        const pose = evaluateLeg(leg, at);
        assertRectClose(pose.rect, leg.to, `spring endpoint ${duration}ms/${speed} at ${at}`);
        assert.equal(pose.speed, 0, 'a filled endpoint is stationary even when the normalized spring has a tail');
        const reversed = createHeroLeg({
          from: pose.rect,
          to: leg.from,
          fromRadius: pose.radius,
          toRadius: leg.fromRadius,
          direction: 'back',
          duration,
          startedAt: at,
          baseAspect: flight.base.width / flight.base.height,
          speed: -pose.speed,
        });
        assert.equal(evaluateLeg(reversed, at).speed, 0, 'a late reverse must not manufacture a catch/overshoot');
      }
    }
  }
});

test('negative launch is caught at the presented box before analytic progress becomes positive', () => {
  const { leg, flight, keyframes } = interruptionFixture(250, -2);
  // This point used to differ by 2.66px: the first moving WAAPI segment has started while
  // the continuous negative spring progress still clamps the analytic corner arc to p=0.
  const elapsed = 8.975;
  const expected = waapiFlyerRect(flight, keyframes, elapsed / leg.duration);
  assert.ok(Math.abs(expected.left - interruptionFrom.left) > 1, 'the regression point is already moving');
  assertRectClose(evaluateLeg(leg, leg.startedAt + elapsed).rect, expected, 'negative launch');
  assert.ok(evaluateLeg(leg, leg.startedAt).speed < 0, 'the signed interruption model is preserved');
});

test('interruption boxes match emitted WAAPI tracks at 120Hz and 144Hz across speed tiers', () => {
  for (const direction of ['forward', 'back']) {
    for (const duration of [175, 250, 350]) {
      for (const speed of [undefined, -2, 0.734]) {
        const { leg, flight, keyframes } = interruptionFixture(duration, speed, direction);
        for (const hz of [120, 144]) {
          // Two frame phases include arbitrary between-keyframe timestamps, not just t=0.
          for (const phase of [0, 3.27]) {
            for (let elapsed = phase; elapsed < duration; elapsed += 1000 / hz) {
              const expected = waapiFlyerRect(flight, keyframes, elapsed / duration);
              assertRectClose(
                evaluateLeg(leg, leg.startedAt + elapsed).rect,
                expected,
                `${direction} ${hz}Hz ${duration}ms speed=${speed} t=${elapsed}`,
              );
            }
          }
        }
        assertRectClose(evaluateLeg(leg, leg.startedAt - 30).rect, leg.from, 'before launch');
        assertRectClose(evaluateLeg(leg, leg.startedAt + duration + 30).rect, leg.to, 'after landing');
      }
    }
  }
  const { leg } = interruptionFixture(0, undefined);
  assertRectClose(evaluateLeg(leg, leg.startedAt).rect, interruptionTo, 'zero-duration landing');
  assert.equal(evaluateLeg(leg, leg.startedAt).speed, 0);
});

// --- Release velocity (HeroVelocityTracker) -------------------------------------------------

test('a constant flick lifted at its last position keeps its speed', () => {
  const tracker = new HeroVelocityTracker();
  for (let t = 0; t <= 112; t += 14) tracker.add(t, -t * 1.5, 0);
  const { x } = tracker.velocity({ time: 126, x: -112 * 1.5, y: 0 });
  assert.ok(x < -1, `release ${x} must stay a leftward flick`);
});

test('release velocity follows the recent motion', () => {
  const tracker = new HeroVelocityTracker();
  // Accelerating flick: 0.5 px/ms rising to 2 px/ms over 90ms.
  let y = 0;
  for (let t = 0; t <= 90; t += 10) {
    tracker.add(t, 0, y);
    y += (0.5 + (1.5 * t) / 90) * 10;
  }
  const { y: vy } = tracker.velocity();
  assert.ok(vy > 1.6 && vy < 2.4, `velocity at release ${vy}`);
});

test('a finger that rested before lifting releases with no speed', () => {
  const tracker = new HeroVelocityTracker();
  for (let t = 0; t <= 60; t += 10) tracker.add(t, 0, t * 2);
  // Held still for 80ms, then lifted where it rested.
  assert.deepEqual(tracker.velocity({ time: 140, x: 0, y: 120 }), { x: 0, y: 0 });
});

test('a finger moving back up reports a negative release speed', () => {
  const tracker = new HeroVelocityTracker();
  const path = [0, 20, 40, 60, 70, 72, 66, 52, 36];
  path.forEach((y, index) => tracker.add(index * 12, index * 3, y));
  const { x, y } = tracker.velocity();
  assert.ok(y < -1, `retreat ${y}`);
  assert.ok(x > 0.15 && x < 0.35, `sideways ${x}`);
});

// --- Display clock ---------------------------------------------------------------------------

test('a pending first frame cannot spend the flight while the main thread is busy', () => {
  const dependencies = Object.fromEntries(
    [
      './constants',
      './geometry',
      './plane',
      './progress',
      './probe',
      './follow',
      './containerTracks',
      './overlayTracks',
      './backgroundTrack',
      '@/lib/appearance',
    ].map((name) => [name, {}]),
  );
  dependencies['./flight'] = { evaluateLeg };
  dependencies['@/lib/utils'] = utils;
  const { HeroMotion } = load('lib/hero/motion.ts', dependencies, {
    performance: { now: () => 5000 },
  });
  const leg = createHeroLeg({
    from: { left: 30, top: 200, width: 180, height: 140 },
    to: { left: 300, top: 80, width: 720, height: 540 },
    fromRadius: 16,
    toRadius: 16,
    direction: 'forward',
    duration: HERO_DURATIONS.forward,
    startedAt: 1000,
    baseAspect: 4 / 3,
  });
  const motion = Object.create(HeroMotion.prototype);
  Object.assign(motion, {
    leg,
    visual: [{ animation: { currentTime: null } }],
    landedCompletion: { settled: false },
    pullOffset: 0,
    pullOffsetX: 0,
  });
  assert.equal(motion.measurePose().elapsed, 0);
  assert.deepEqual(motion.measurePose().rect, leg.from);
  motion.visual[0].animation.currentTime = 42;
  assert.equal(motion.measurePose().elapsed, 42);
  assert.deepEqual(motion.measurePose().rect, evaluateLeg(leg, leg.startedAt + 42).rect);
  motion.visual = [];
  motion.landedCompletion.settled = true;
  assert.deepEqual(motion.measurePose().rect, leg.to);
});

test('a dismiss released towards the card leaves at the finger speed; away from it, from rest', () => {
  const from = { left: 0, top: 100, width: 300, height: 300 };
  const below = { left: 100, top: 700, width: 100, height: 100 };
  const above = { left: 100, top: -400, width: 100, height: 100 };
  const toward = releaseSpeedAlong({ x: 0, y: 1.8 }, from, below);
  assert.ok(toward > 1.7 && toward <= 1.8, `towards ${toward}`);
  assert.equal(releaseSpeedAlong({ x: 0, y: 1.8 }, from, above), undefined);
  assert.equal(releaseSpeedAlong({ x: 0, y: 0.05 }, from, below), undefined);
  assert.equal(releaseSpeedAlong({ x: 0, y: 40 }, from, below), 4);
  const leg = createHeroLeg({
    from,
    to: below,
    fromRadius: 0,
    toRadius: 16,
    direction: 'back',
    duration: 300,
    startedAt: 0,
    baseAspect: 1,
    speed: toward,
  });
  const rest = createHeroLeg({
    from,
    to: below,
    fromRadius: 0,
    toRadius: 16,
    direction: 'back',
    duration: 300,
    startedAt: 0,
    baseAspect: 1,
  });
  assert.ok(velocityAt(leg.progress, 0) > velocityAt(rest.progress, 0), 'a throw leaves faster than a let-go');
});

function historyHarness() {
  const entries = [{ href: 'https://fixture.test/user/1', state: {} }];
  let index = 0;
  const traversals = [];
  const window = Object.assign(new EventTarget(), {
    location: new URL(entries[0].href),
    setTimeout,
    clearTimeout,
  });
  const harness = { afterGo: null };
  const select = () => {
    window.location = new URL(entries[index].href);
  };
  window.history = {
    get state() {
      return entries[index].state;
    },
    pushState(state, _title, href) {
      entries.splice(index + 1);
      entries.push({ state, href: new URL(href, window.location.href).href });
      index += 1;
      select();
    },
    replaceState(state, _title, href) {
      entries[index] = { state, href: new URL(href, window.location.href).href };
      select();
    },
    go(delta) {
      traversals.push(delta);
      queueMicrotask(() => {
        index += delta;
        assert.ok(index >= 0 && index < entries.length, 'a traversal escaped its history ladder');
        select();
        const event = new Event('popstate');
        Object.defineProperty(event, 'state', { value: entries[index].state });
        window.dispatchEvent(event);
        harness.afterGo?.();
      });
    },
  };
  const { imageHeroHistory: history } = load(
    'lib/hero/history.ts',
    {
      '@/lib/historyLayers': {
        consumeHistoryLayerPop: () => false,
        historyLayerBeneath: () => null,
        registerPriorityPopState: (listener) => {
          window.addEventListener('popstate', listener, { capture: true });
          return () => window.removeEventListener('popstate', listener, { capture: true });
        },
        setHistoryLayerGate() {},
        settleHistoryLayers: async () => {},
      },
      '@/lib/utils': { randomId: () => 'history-test' },
    },
    { window, MessageChannel: undefined },
  );
  history.initialize(() => {});
  const record = history.createRecord({ image: { id: 7 } }, { pathname: '/user/1', search: '' }, '/pic/7', 1);
  assert.equal(history.claim(record), true);
  window.history.pushState(window.history.state, '', '/pic/7');
  assert.equal(history.install(record), true);
  return Object.assign(harness, {
    history,
    record,
    window,
    entries,
    traversals,
    getIndex: () => index,
  });
}

test('re-entering the same detail guard does not add another history rung', () => {
  const h = historyHarness();
  for (let turn = 0; turn < 8; turn += 1) assert.equal(h.history.install(h.record), true);
  assert.equal(h.entries.length, 4);
  assert.equal(h.getIndex(), 3);
});

test('a superseded queued close cannot perform a second Back', async () => {
  const h = historyHarness();
  let turn = 1;
  const previous = h.history.ensureBackground(h.record, () => turn === 1);
  turn = 2;
  const current = h.history.ensureBackground(h.record, () => turn === 2);
  assert.equal(await previous, false);
  assert.equal(await current, true);
  assert.deepEqual(h.traversals, [-3]);
  assert.equal(h.getIndex(), 0);
});

test('Back cancels a queued guard restore before it can reopen the detail', async () => {
  const h = historyHarness();
  h.window.history.go(-1);
  await new Promise((resolve) => setTimeout(resolve, 0));
  const previous = h.history.restoreGuard(h.record, () => false);
  const closing = h.history.ensureBackground(h.record);
  assert.equal(await previous, false);
  assert.equal(await closing, true);
  assert.deepEqual(h.traversals, [-1, -2]);
  assert.equal(h.getIndex(), 0);
});

test('a guard restore superseded after reaching the base does not traverse again', async () => {
  const h = historyHarness();
  await h.history.ensureBackground(h.record);
  let current = true;
  h.afterGo = () => {
    current = false;
  };
  assert.equal(await h.history.restoreGuard(h.record, () => current), false);
  assert.deepEqual(h.traversals, [-3, 2]);
  assert.equal(h.getIndex(), 2);
  await h.history.ensureBackground(h.record);
  assert.equal(h.getIndex(), 0);
});

test('reopening from the provisional rung restores the original guard without adding entries', async () => {
  const h = historyHarness();
  h.window.history.go(-2);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(await h.history.restoreGuard(h.record), true);
  assert.deepEqual(h.traversals, [-2, 1, 1]);
  assert.equal(h.entries.length, 4);
  assert.equal(h.getIndex(), 3);
});

test('an unfinished opening cannot restore a guard that has not been installed', async () => {
  const h = historyHarness();
  await h.history.ensureBackground(h.record);
  const pending = h.history.createRecord({ image: { id: 8 } }, { pathname: '/user/1', search: '' }, '/pic/8', 2);
  assert.equal(h.history.claim(pending), true);
  assert.equal(await h.history.restoreGuard(pending), false);
  assert.deepEqual(h.traversals, [-3]);
  assert.equal(h.getIndex(), 1);
  await h.history.ensureBackground(pending);
});

test('a guard confirmation cannot complete an already superseded turn', async () => {
  const h = historyHarness();
  h.window.history.go(-1);
  await new Promise((resolve) => setTimeout(resolve, 0));
  let current = true;
  h.afterGo = () => {
    current = false;
  };
  assert.equal(await h.history.restoreGuard(h.record, () => current), false);
  assert.equal(await h.history.ensureBackground(h.record), true);
  assert.equal(h.getIndex(), 0);
});

test('hero history rejects silently dropped pushState writes instead of recording phantom rungs', async () => {
  const h = historyHarness();
  await h.history.ensureBackground(h.record);
  const realPush = h.window.history.pushState;
  h.window.history.pushState = () => {};

  const blocked = h.history.createRecord({ image: { id: 9 } }, { pathname: '/user/1', search: '' }, '/pic/9', 3);
  assert.equal(h.history.claim(blocked), false);
  assert.equal(blocked.backgroundDepth, 1);
  assert.equal(h.history.currentMarker(), null);

  // Move onto `/pic/9` via a real push, then drop the guard push in `install`.
  realPush.call(h.window.history, { __NA: true }, '', '/pic/9');
  assert.equal(h.history.install(blocked), false);
  assert.equal(h.history.isGuard(blocked), false);
});

test('quantized 1x-DPR scrollTop converges on fractional 0.7px wheel deltas without spinning rAF', async (t) => {
  const h = returnInputHarness(t);
  let top = 200;
  Object.defineProperty(h.destination, 'scrollTop', {
    get: () => top,
    set: (value) => {
      top = Math.round(value);
    },
  });
  h.wheel(h.leaf, { deltaY: 10 });
  h.begin();
  let retiredReleased = false;
  h.continuity.retire(() => {
    retiredReleased = true;
  });
  // 0.7px at 60Hz (and 0.5px at 120Hz) used to round back to 200 every frame and spin forever.
  for (let packet = 0; packet < 10; packet += 1) {
    h.wheel(h.destination, { deltaY: 0.7 });
    let frames = 0;
    while (h.clock.frames.size > 0 && frames < 20) {
      await h.frame();
      frames += 1;
    }
    assert.ok(frames < 20, `residual wheel loop failed to terminate on packet ${packet}`);
    assert.equal(h.clock.frames.size, 0);
  }
  assert.equal(top, 207);
  await h.clock.advanceTo(h.clock.now + 400);
  assert.equal(retiredReleased, true);
});

test('runtime store isolates stage-only updates from runtime listeners and publishes atomically', () => {
  const rt = load('lib/hero/runtime.ts', {}, {});
  let runtimeCalls = 0;
  let stageCalls = 0;
  const stopRuntime = rt.subscribeImageHeroRuntime(() => {
    runtimeCalls += 1;
  });
  const stopStage = rt.subscribeImageHeroStage(() => {
    stageCalls += 1;
  });

  // Arming only touches `stage`: runtime subscribers must stay quiet.
  const armedStage = { phase: 'armed', snapshot: { image: { id: 1 } }, sessionId: 1 };
  rt.publishImageHeroRuntime({ ...rt.INITIAL_HERO_RUNTIME, stage: armedStage });
  assert.equal(stageCalls, 1);
  assert.equal(runtimeCalls, 0);

  // Phase/exposure transitions without a stage change must not wake HeroStage.
  rt.publishImageHeroRuntime({
    ...rt.getImageHeroRuntime(),
    phase: 'opening.flight',
    direction: 'forward',
    sessionId: 1,
    imageId: 1,
  });
  assert.equal(stageCalls, 1);
  assert.equal(runtimeCalls, 1);

  // Atomic handoff clearing both stage and phase notifies each listener set once with consistent state.
  let seenPhaseInStageListener = '';
  const stopVerify = rt.subscribeImageHeroStage(() => {
    seenPhaseInStageListener = rt.getImageHeroRuntime().phase;
  });
  rt.publishImageHeroRuntime({
    ...rt.getImageHeroRuntime(),
    phase: 'detail-idle',
    direction: null,
    sessionId: null,
    stage: rt.INITIAL_HERO_RUNTIME.stage,
  });
  assert.equal(seenPhaseInStageListener, 'detail-idle');
  assert.equal(stageCalls, 2);
  assert.equal(runtimeCalls, 2);
  stopVerify();
  stopRuntime();
  stopStage();
});

test('runScheduledFrame resolves on its own flush even when another scheduler owner reschedules', async () => {
  const clock = transferClock();
  const scheduler = load(
    'lib/hero/scheduler.ts',
    {},
    {
      requestAnimationFrame: clock.requestAnimationFrame,
      cancelAnimationFrame: clock.cancelAnimationFrame,
    },
  ).heroFrameScheduler;
  const session = load(
    'lib/hero/session.ts',
    { './scheduler': { heroFrameScheduler: scheduler } },
    { window: { setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout } },
  );
  const noisyOwner = {};
  let noisyTicks = 0;
  const scheduleNoisy = () => {
    scheduler.request(noisyOwner, {
      read: () => null,
      write: () => {
        noisyTicks += 1;
        if (noisyTicks < 5) scheduleNoisy();
      },
    });
  };
  scheduleNoisy();

  let wrote = false;
  let resolved;
  const abort = new AbortController();
  const done = session
    .runScheduledFrame(abort.signal, {
      read: () => 42,
      write: (value) => {
        wrote = value === 42;
      },
    })
    .then((value) => {
      resolved = value;
      return value;
    });

  await clock.frame();
  assert.equal(wrote, true);
  assert.equal(resolved, true, 'must resolve on frame 1 without waiting for noisyOwner to stop');
  assert.equal(await done, true);
  scheduler.dispose();
});

test('publishWhenHeroSettled does not restart its countdown on unrelated runtime notifications while unblocked', async () => {
  const clock = transferClock();
  const listeners = new Set();
  const document = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  const { publishWhenHeroSettled } = load(
    'lib/hero/publish.ts',
    {
      './controller': { imageHeroController: { isPublicationQuiet: () => true } },
      './runtime': {
        subscribeImageHeroRuntime(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
    },
    {
      window: {
        cancelIdleCallback() {},
      },
      document,
      requestAnimationFrame: clock.requestAnimationFrame,
      cancelAnimationFrame: clock.cancelAnimationFrame,
    },
  );
  let fired = 0;
  let allowed = true;
  const stop = publishWhenHeroSettled(
    () => {
      fired += 1;
    },
    { idle: false, canPublish: () => allowed },
  );
  assert.equal(clock.frames.size, 1);
  // Frame 1 advances to frame 2.
  await clock.frame();
  assert.equal(clock.frames.size, 1);
  // An unrelated runtime publish while still unblocked must NOT reset back to frame 1.
  for (const listener of listeners) listener();
  await clock.frame();
  assert.equal(fired, 1);
  assert.equal(listeners.size, 0);
  stop();

  // Blocking mid-countdown still cancels publication until unblocked again.
  let blockedFired = 0;
  allowed = true;
  const stop2 = publishWhenHeroSettled(
    () => {
      blockedFired += 1;
    },
    { idle: false, canPublish: () => allowed },
  );
  await clock.frame();
  allowed = false;
  for (const listener of listeners) listener();
  assert.equal(clock.frames.size, 0, 'becoming blocked must cancel the pending frame');
  await clock.frame();
  assert.equal(blockedFired, 0);
  stop2();
});

test('input monitor coalesces timers across scroll/wheel/touch bursts and invalidates viewport on orientationchange', async () => {
  const clock = transferClock();
  let setCount = 0;
  let clearCount = 0;
  const window = Object.assign(new EventTarget(), {
    innerWidth: 390,
    innerHeight: 844,
    setTimeout(cb, delay) {
      setCount += 1;
      return clock.setTimeout(cb, delay);
    },
    clearTimeout(id) {
      clearCount += 1;
      return clock.clearTimeout(id);
    },
  });
  const document = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  const input = load('lib/hero/input.ts', {}, { window, document, performance: clock.performance });
  input.initializeHeroInput();

  // 30 scroll events in a burst should arm only 1 quiet timer (0 clearTimeout churn).
  for (let i = 0; i < 30; i += 1) {
    window.dispatchEvent(new Event('scroll'));
    await clock.advanceTo(clock.now + 8);
  }
  assert.ok(setCount <= 4, `expected coalesced scroll timers, saw ${setCount} setTimeouts / ${clearCount} clears`);

  // Viewport identity stays stable until resize/orientationchange.
  const v1 = input.getTrackedViewportSize();
  assert.equal(input.getTrackedViewportSize(), v1);
  window.dispatchEvent(new Event('orientationchange'));
  const v2 = input.getTrackedViewportSize();
  assert.notEqual(v2, v1, 'orientationchange must replace tracked viewport reference');

  window.dispatchEvent(new Event('blur'));
  assert.equal(clock.timers.size, 0);
});

test('close shield removes window capture listeners immediately when no tap landed on it and replays active taps', () => {
  const clock = transferClock();
  const window = Object.assign(new Scroller(), {
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
  });
  const createEl = () => {
    const el = Object.assign(new Scroller(), {
      isConnected: true,
      style: { cssText: '', pointerEvents: '', visibility: '' },
      dataset: {},
      children: [],
      attributes: new Map(),
      setAttribute(name, value) {
        this.attributes.set(name, value);
      },
      getAttribute(name) {
        return this.attributes.get(name) ?? null;
      },
      hasAttribute(name) {
        return this.attributes.has(name);
      },
      removeAttribute(name) {
        this.attributes.delete(name);
      },
      appendChild(child) {
        this.children.push(child);
        return child;
      },
      remove() {},
      contains: () => false,
    });
    return el;
  };
  const document = { createElement: () => createEl(), activeElement: null };
  const domMock = {
    combineHeroLeases: (...leases) => ({
      release: () => leases.forEach((lease) => lease?.release?.()),
    }),
    leaseAttribute: () => ({ release() {} }),
    leaseHeroRouteSealed: () => ({ release() {} }),
    leaseHeroVisibility: () => ({ release() {} }),
    leaseInlineStyles: () => ({ release() {} }),
  };
  const { HeroRouteRegistry } = load(
    'lib/hero/routes.ts',
    {
      './constants': { HERO_GALLERY_ANCHOR_SELECTOR: '[data-image-hero-gallery-anchor]' },
      './dom': domMock,
    },
    { window, document, HTMLElement: Object },
  );
  const registry = new HeroRouteRegistry(() => {});
  const overlay = createEl();
  const scroller = createEl();
  const route = registry.register(
    {
      surfaceId: 's1',
      imageId: 1,
      overlay,
      scroller,
      content: createEl(),
      surface: createEl(),
      floatingBack: null,
      target: null,
      previewPaintable: true,
      resolvedWithoutMedia: false,
    },
    '/pic/1',
  );
  // Idle shield: no press landed -> zero window capture listeners or timers before or after release.
  const freeze = registry.freeze(route, Symbol('close'), {
    deferInert: true,
    scrollPlane: { scroller, viewportWidth: 390, viewportHeight: 844, maxScrollTop: 1000 },
    onShieldTap: () => {},
    shieldFallbackMs: 360,
  });
  assert.equal(getEventListeners(window, 'pointerup').length, 0);
  assert.equal(clock.timers.size, 0);
  freeze.applyInert();
  assert.equal(getEventListeners(window, 'pointerup').length, 0, 'idle shield keeps zero window pointerup listeners');
  assert.equal(getEventListeners(window, 'pointercancel').length, 0, 'idle shield keeps zero window pointercancel');
  assert.equal(clock.timers.size, 1, 'schedules bounded fallback timer while shield covers leaving route');
  freeze.release();
  assert.equal(clock.timers.size, 0, 'releasing close freeze clears fallback timer cleanly');

  // Active tap: press began on the shield before fallback removes it -> release still replays once and cleans up.
  const taps = [];
  const freeze2 = registry.freeze(route, Symbol('close-2'), {
    deferInert: true,
    scrollPlane: { scroller, viewportWidth: 390, viewportHeight: 844, maxScrollTop: 1000 },
    onShieldTap: (x, y) => taps.push([x, y]),
    shieldFallbackMs: 360,
  });
  const shield = scroller.children.at(-1);
  // First tap while shield stays mounted replays cleanly and detaches window listeners afterward.
  shield.dispatchEvent(
    Object.assign(new Event('pointerdown'), {
      button: 0,
      isPrimary: true,
      pointerId: 6,
      clientX: 20,
      clientY: 30,
    }),
  );
  assert.equal(getEventListeners(window, 'pointerup').length, 1);
  window.dispatchEvent(Object.assign(new Event('pointerup'), { pointerId: 6, clientX: 21, clientY: 31 }));
  assert.deepEqual(taps, [[21, 31]]);
  assert.equal(getEventListeners(window, 'pointerup').length, 0, 'idle window listener detaches after release');

  // Second press begins on shield, then shield is removed by fallback timer -> release still replays once.
  freeze2.applyInert();
  shield.dispatchEvent(
    Object.assign(new Event('pointerdown'), {
      button: 0,
      isPrimary: true,
      pointerId: 7,
      clientX: 40,
      clientY: 80,
    }),
  );
  clock.advanceTo(clock.now + 400);
  assert.equal(getEventListeners(window, 'pointerup').length, 1, 'active press must survive shield removal');
  window.dispatchEvent(Object.assign(new Event('pointerup'), { pointerId: 7, clientX: 42, clientY: 81 }));
  assert.deepEqual(taps, [
    [21, 31],
    [42, 81],
  ]);
  assert.equal(getEventListeners(window, 'pointerup').length, 0);
  assert.equal(clock.timers.size, 0);
  freeze2.release();
});

test('scrollBridge syncHeight passes pre-read knownRange to following.refresh without post-write layout reads', async () => {
  const clock = transferClock();
  const scheduler = load(
    'lib/hero/scheduler.ts',
    {},
    {
      requestAnimationFrame: clock.requestAnimationFrame,
      cancelAnimationFrame: clock.cancelAnimationFrame,
    },
  ).heroFrameScheduler;

  const refreshArgs = [];
  let minHeightWriteCount = 0;
  let scrollHeightReadsAfterWrite = 0;
  let wroteInFrame = false;
  let stageScrollHeightValue = 1200;
  let targetScrollHeightValue = 1100;
  let observerCallback = null;

  class FakeResizeObserver {
    constructor(cb) {
      observerCallback = cb;
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  }

  const stageScroller = {
    clientHeight: 800,
    get scrollHeight() {
      if (wroteInFrame) scrollHeightReadsAfterWrite += 1;
      return stageScrollHeightValue;
    },
  };
  const stageContent = { style: { minHeight: '' } };
  const targetContent = {
    get scrollHeight() {
      return targetScrollHeightValue;
    },
  };

  const { createOpeningScrollBridge } = load(
    'lib/hero/scrollBridge.ts',
    {
      './dom': {
        isHeroTargetSticky: () => false,
        leaseInlineStyles: (el, styles) => {
          wroteInFrame = true;
          minHeightWriteCount += 1;
          el.style.minHeight = styles.minHeight;
          const next = Number.parseFloat(styles.minHeight);
          if (next > stageScrollHeightValue) stageScrollHeightValue = next;
          return { release() {} };
        },
      },
      './follow': {
        followHeroScroll: () => ({
          refresh: (knownRange) => {
            refreshArgs.push(knownRange);
          },
          commit() {},
          release() {},
        }),
      },
      './plane': { getElementScrollPlane: () => null },
      './scheduler': { heroFrameScheduler: scheduler },
    },
    { ResizeObserver: FakeResizeObserver },
  );

  const bridge = createOpeningScrollBridge({
    stage: { overlay: {}, scroller: stageScroller, content: stageContent, anchor: {}, fixedAnchor: null },
    continuity: {
      sync() {},
      removePeer() {},
      addPeer() {},
      replacePeers() {},
      addDeltaSource() {},
      takeOverReturnInput() {},
      release() {},
    },
    isOwned: () => true,
    hasAdoption: () => false,
    measureDestination: () => null,
    onTargetResize: () => {},
    onRelease: () => {},
  });

  // 1. Initial sync where unleased Stage (1200) is taller than target (1100): knownRange uses 1200 - 800 = 400.
  bridge.follow({}, targetContent, {}, { source: 0, target: 0, range: 400 });
  wroteInFrame = false;
  await clock.frame();
  assert.equal(minHeightWriteCount, 1);
  assert.equal(scrollHeightReadsAfterWrite, 0, 'must not read stage.scroller.scrollHeight after writing minHeight');
  assert.deepEqual(refreshArgs, [400]);

  // 2. Content grows past Stage height (1500.2 -> ceil 1501): knownRange = 1501 - 800 = 701 without post-write read.
  targetScrollHeightValue = 1500.2;
  wroteInFrame = false;
  observerCallback();
  await clock.frame();
  assert.equal(minHeightWriteCount, 2);
  assert.equal(scrollHeightReadsAfterWrite, 0, 'growing content passes precomputed knownRange');
  assert.deepEqual(refreshArgs, [400, 701]);

  // 3. Content shrinks after a lease was already applied (1300 < 1501): passes undefined so follow measures exact range.
  targetScrollHeightValue = 1300;
  wroteInFrame = false;
  observerCallback();
  await clock.frame();
  assert.deepEqual(refreshArgs, [400, 701, undefined]);

  bridge.release();
  scheduler.dispose();
});

test('HeroMotion setStageTracksPaused pauses hidden Stage container tracks while keeping content fade, mirror completion, and rebuild intact', async () => {
  const createdAnimations = [];
  const makeAnim = (element, keyframes, options) => {
    let resolveFinished;
    let rejectFinished;
    const finished = new Promise((resolve, reject) => {
      resolveFinished = resolve;
      rejectFinished = reject;
    });
    finished.catch(() => {});
    const anim = {
      element,
      keyframes,
      options,
      playState: 'running',
      startTime: 100,
      currentTime: 50,
      ready: Promise.resolve(),
      finished,
      cancelled: false,
      play() {
        this.playState = 'running';
      },
      pause() {
        this.playState = 'paused';
      },
      cancel() {
        if (this.cancelled) return;
        this.cancelled = true;
        this.playState = 'idle';
        rejectFinished(new Error('cancelled'));
      },
      finish() {
        this.playState = 'finished';
        resolveFinished();
      },
    };
    createdAnimations.push(anim);
    return anim;
  };

  const makeEl = (id, opacity = '1', children = {}) => {
    const el = {
      id,
      isConnected: true,
      style: { transform: '', transformOrigin: '', willChange: '', borderRadius: '' },
      opacity,
      getBoundingClientRect: () => ({ top: 0, left: 0, width: 400, height: 800 }),
      animate(keyframes, options) {
        return makeAnim(el, keyframes, options);
      },
      querySelector(sel) {
        return children[sel] ?? null;
      },
      querySelectorAll(sel) {
        return sel.includes('[data-image-detail-crossfade]') && children['[data-image-detail-crossfade]']
          ? [children['[data-image-detail-crossfade]']]
          : [];
      },
      contains: () => false,
      remove() {},
      appendChild() {},
    };
    return el;
  };

  const stageContent = makeEl('stage-content', '0.42');
  const stageClip = makeEl('stage-clip', '1');
  const stageUnclip = makeEl('stage-unclip', '1');
  const stageOverlay = makeEl('stage-overlay', '1', {
    '[data-image-detail-crossfade]': stageContent,
    '[data-image-detail-clip]': stageClip,
    '[data-image-detail-unclip]': stageUnclip,
  });

  const mirrorContent = makeEl('mirror-content', '0.42');
  const mirrorClip = makeEl('mirror-clip', '1');
  const mirrorUnclip = makeEl('mirror-unclip', '1');
  const mirrorOverlay = makeEl('mirror-overlay', '1', {
    '[data-image-detail-crossfade]': mirrorContent,
    '[data-image-detail-clip]': mirrorClip,
    '[data-image-detail-unclip]': mirrorUnclip,
  });

  const flyer = makeEl('flyer');
  const flyerClip = makeEl('flyer-clip');
  const flyerImage = makeEl('flyer-image');
  const layer = makeEl('layer');
  const plane = {
    anchor: makeEl('anchor'),
    scroller: { scrollTop: 0, scrollLeft: 0, clientHeight: 800 },
    host: { element: {}, left: 0, top: 0, width: 400, height: 800 },
    originLeft: 0,
    originTop: 0,
    viewportWidth: 400,
    viewportHeight: 800,
    scrollLeft: 0,
    scrollTop: 0,
    maxScrollTop: 0,
  };
  const flight = {
    layer,
    compensator: makeEl('compensator'),
    flyer,
    clip: flyerClip,
    image: flyerImage,
    plane,
    base: { width: 400, height: 300 },
    sourceRadius: 12,
    targetRadius: 0,
    release() {},
  };

  const constants = await import('@/lib/hero/constants.ts');
  const progress = await import('@/lib/hero/progress.ts');
  const spring = await import('@/lib/hero/spring.ts');
  const geometry = await import('@/lib/hero/geometry.ts');
  const domMod = await import('@/lib/hero/dom.ts');
  const planeMod = await import('@/lib/hero/plane.ts');
  const flightMod = await import('@/lib/hero/flight.ts');
  const motionGlobals = {
    performance: { now: () => 1000 },
    document: { documentElement: { hasAttribute: () => false } },
    getComputedStyle: (el) => ({ opacity: el.opacity ?? '1', transform: 'none' }),
  };
  const appearanceStub = { motionScale: () => 1, motionTier: () => 'standard', scaledMs: (ms) => ms };
  const containerTracks = load(
    'lib/hero/containerTracks.ts',
    { './constants': constants, './geometry': geometry, './progress': progress, './spring': spring },
    motionGlobals,
  );
  const overlayTracks = load(
    'lib/hero/overlayTracks.ts',
    {
      './constants': constants,
      './containerTracks': containerTracks,
      './progress': progress,
      '@/lib/appearance': appearanceStub,
      '@/lib/sampledAnimation': sampling,
    },
    motionGlobals,
  );
  const backgroundTrack = load(
    'lib/hero/backgroundTrack.ts',
    {
      './constants': constants,
      './containerTracks': containerTracks,
      './dom': domMod,
      './geometry': geometry,
      './progress': progress,
      '@/lib/sampledAnimation': sampling,
      '@/lib/utils': utils,
    },
    motionGlobals,
  );
  const { HeroMotion } = load(
    'lib/hero/motion.ts',
    {
      './constants': constants,
      './geometry': geometry,
      './flight': flightMod,
      './plane': planeMod,
      './progress': progress,
      './probe': { heroProbeMark() {} },
      './follow': { followHeroWindowScroll: () => ({ offset: () => 0, release() {} }) },
      './containerTracks': containerTracks,
      './overlayTracks': overlayTracks,
      './backgroundTrack': backgroundTrack,
      '@/lib/appearance': appearanceStub,
      '@/lib/utils': utils,
    },
    motionGlobals,
  );

  // Construct motion WITHOUT background or floatingBack so only Stage + mirror tracks exist.
  const motion = new HeroMotion({
    flight,
    from: { left: 20, top: 200, width: 160, height: 120 },
    to: { left: 0, top: 60, width: 400, height: 300 },
    direction: 'forward',
    background: null,
    overlay: stageOverlay,
    floatingBack: null,
    container: {
      card: { left: 20, top: 200, width: 160, height: 120 },
      cardRadius: 12,
      host: { left: 0, top: 0, width: 400, height: 800 },
    },
  });

  const detachMirror = motion.attachMirror(mirrorOverlay);
  assert.ok(detachMirror, 'mirror attaches cleanly mid-flight');

  let sharedSettled = false;
  void motion.finished.then(() => {
    sharedSettled = true;
  });

  // Pause hidden Stage container tracks: clip/unclip cancel, Stage content fade & mirror tracks stay live.
  motion.setStageTracksPaused(true);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(
    createdAnimations.filter((a) => a.element === stageClip || a.element === stageUnclip).every((a) => a.cancelled),
    true,
    'hidden Stage container (clip/corner/unclip) tracks are cancelled',
  );
  assert.equal(
    createdAnimations.some((a) => a.element === stageContent && !a.cancelled),
    true,
    'Stage crossfade content opacity track stays synchronized',
  );
  const mirrorLive = createdAnimations.filter(
    (a) => (a.element === mirrorClip || a.element === mirrorUnclip || a.element === mirrorContent) && !a.cancelled,
  );
  assert.ok(mirrorLive.length >= 3, 'mirror tracks stay live');
  // Finish flyer so `finished` only waits on `sharedCompletion`.
  createdAnimations
    .filter((a) => a.element === flyer || a.element === flyerClip || a.element === flyerImage)
    .forEach((a) => a.finish());
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(
    sharedSettled,
    false,
    'pausing Stage container tracks must not settle sharedCompletion while mirror runs',
  );

  // readReverseInputs reads synchronized Stage content opacity directly from its live track.
  const revInputs = motion.readReverseInputs();
  assert.equal(revInputs.shared.get(stageContent)?.opacity, 0.42);

  // Finish first motion and test mid-flight rebuild + resume on a fresh motion.
  motion.dispose();

  const motion2 = new HeroMotion({
    flight,
    from: { left: 20, top: 200, width: 160, height: 120 },
    to: { left: 0, top: 60, width: 400, height: 300 },
    direction: 'forward',
    background: null,
    overlay: stageOverlay,
    floatingBack: null,
    container: {
      card: { left: 20, top: 200, width: 160, height: 120 },
      cardRadius: 12,
      host: { left: 0, top: 0, width: 400, height: 800 },
    },
  });
  motion2.attachMirror(mirrorOverlay);
  motion2.setStageTracksPaused(true);
  const beforeRebuild = createdAnimations.length;
  motion2.rebuild({ left: 0, top: 80, width: 400, height: 300 }, plane);
  const afterRebuild = createdAnimations.slice(beforeRebuild);
  assert.equal(
    afterRebuild.some((a) => a.element === stageClip || a.element === stageUnclip),
    false,
    'rebuild while paused must not recreate hidden Stage container tracks',
  );
  assert.equal(
    afterRebuild.some((a) => a.element === stageContent),
    true,
    'rebuild while paused keeps Stage crossfade content opacity track synchronized',
  );
  assert.equal(
    afterRebuild.some((a) => a.element === mirrorClip),
    true,
    'rebuild while paused still rebuilds mirror tracks',
  );

  // Resuming Stage container tracks (e.g. route unmounted mid-flight) recreates Stage clip/unclip tracks.
  const beforeResume = createdAnimations.length;
  motion2.setStageTracksPaused(false);
  const afterResume = createdAnimations.slice(beforeResume);
  assert.equal(
    afterResume.some((a) => a.element === stageClip),
    true,
    'resume recreates Stage clip track',
  );
  assert.equal(
    afterResume.some((a) => a.element === stageUnclip),
    true,
    'resume recreates Stage unclip track',
  );
  motion2.dispose();
});

test('registerPriorityPopState runs lazy Hero popstate ahead of Next.js App Router while still respecting consumed layers', () => {
  const listeners = [];
  const entries = [{ href: 'https://picpony.test/', state: { __NA: true } }];
  const window = {
    location: new URL(entries[0].href),
    setTimeout,
    clearTimeout,
    requestAnimationFrame: (cb) => setTimeout(cb, 0),
    addEventListener(type, listener) {
      if (type === 'popstate') listeners.push(listener);
    },
    removeEventListener(type, listener) {
      const idx = listeners.indexOf(listener);
      if (idx >= 0) listeners.splice(idx, 1);
    },
    history: {
      get state() {
        return entries[0].state;
      },
      pushState() {},
      replaceState() {},
      go() {},
    },
  };
  const document = { documentElement: { dataset: {} } };
  const reactStub = { useRef: (v) => ({ current: v }), useLayoutEffect: () => {}, useEffect: () => {} };
  const historyLayers = load(
    'lib/historyLayers.ts',
    { react: reactStub, '@/lib/utils': { randomId: () => 'prio', runWhenIdle: () => () => {} } },
    { window, document },
  );

  // Next.js App Router registers its popstate listener during hydration (after historyLayers loaded).
  const order = [];
  window.addEventListener('popstate', () => order.push('nextjs'));

  // Hero loads lazily after hydration and hooks into registerPriorityPopState.
  const stop = historyLayers.registerPriorityPopState(() => order.push('hero'));

  const dispatchPop = (state) => {
    let stopped = false;
    const event = {
      type: 'popstate',
      state,
      stopImmediatePropagation() {
        stopped = true;
      },
    };
    for (const listener of [...listeners]) {
      listener(event);
      if (stopped) break;
    }
  };

  dispatchPop({ __NA: true });
  assert.deepEqual(order, ['hero', 'nextjs'], 'Hero priority popstate must fire before Next.js AT_TARGET listener');

  // When a history layer consumes the pop, neither Hero nor Next.js runs.
  order.length = 0;
  dispatchPop({
    __NA: true,
    __picponyLayer: { v: 1, session: 'other-session', id: 'l1', depth: 1 },
  });
  assert.deepEqual(order, [], 'consumed history layer pop must not wake priority or router listeners');
  stop();
});

test('routes.seal({ deferInert: true }) blurs and hides synchronously and defers inert past frame 1 without leaking', async () => {
  const clock = transferClock();
  const window = { setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout };
  let blurred = false;
  const activeChild = {
    blur() {
      blurred = true;
    },
  };
  const makeEl = () => {
    const attrs = new Map();
    return {
      isConnected: true,
      style: { visibility: '', pointerEvents: '' },
      dataset: {},
      attributes: attrs,
      setAttribute(k, v) {
        attrs.set(k, v);
      },
      getAttribute(k) {
        return attrs.get(k) ?? null;
      },
      hasAttribute(k) {
        return attrs.has(k);
      },
      removeAttribute(k) {
        attrs.delete(k);
      },
      contains: (node) => node === activeChild,
    };
  };
  const domMock = {
    combineHeroLeases: (...leases) => ({
      release: () =>
        leases
          .slice()
          .reverse()
          .forEach((l) => l?.release?.()),
    }),
    leaseAttribute: (el, name, value) => {
      const had = el.hasAttribute(name);
      const prev = el.getAttribute(name);
      el.setAttribute(name, value);
      return {
        release() {
          if (had && prev !== null) el.setAttribute(name, prev);
          else el.removeAttribute(name);
        },
      };
    },
    leaseHeroRouteSealed: () => ({ release() {} }),
    leaseHeroVisibility: () => ({ release() {} }),
    leaseInlineStyles: (el, styles) => {
      const prev = Object.fromEntries(Object.keys(styles).map((k) => [k, el.style[k]]));
      Object.assign(el.style, styles);
      return {
        release() {
          Object.assign(el.style, prev);
        },
      };
    },
  };
  const { HeroRouteRegistry } = load(
    'lib/hero/routes.ts',
    {
      './constants': { HERO_GALLERY_ANCHOR_SELECTOR: '[data-image-hero-gallery-anchor]' },
      './dom': domMock,
    },
    {
      window,
      document: { activeElement: activeChild },
      HTMLElement: Object,
      requestAnimationFrame: clock.requestAnimationFrame,
      cancelAnimationFrame: clock.cancelAnimationFrame,
    },
  );
  const registry = new HeroRouteRegistry(() => {});
  const overlay = makeEl();
  const route = registry.register(
    {
      surfaceId: 's-defer',
      imageId: 9,
      overlay,
      scroller: makeEl(),
      content: makeEl(),
      surface: makeEl(),
      floatingBack: null,
      target: null,
      previewPaintable: true,
      resolvedWithoutMedia: false,
    },
    '/pic/9',
  );
  const owner = Symbol('reverse');
  registry.seal(route, owner, { deferInert: true });
  assert.equal(blurred, true, 'active focus inside sealed route is blurred synchronously');
  assert.equal(overlay.getAttribute('aria-hidden'), 'true');
  assert.equal(overlay.style.visibility, 'hidden');
  assert.equal(overlay.style.pointerEvents, 'none');
  assert.equal(overlay.hasAttribute('inert'), false, 'inert must stay deferred off frame 1');

  // Releasing before frame 1 cancels the pending inert write cleanly.
  registry.reveal(route, owner);
  await clock.frame();
  await clock.advanceTo(clock.now + 50);
  assert.equal(overlay.hasAttribute('inert'), false);
  assert.equal(overlay.hasAttribute('aria-hidden'), false);
  assert.equal(clock.timers.size, 0);

  // Sealing and letting frame 1 + setTimeout run applies inert afterwards.
  registry.seal(route, owner, { deferInert: true });
  await clock.frame();
  await clock.advanceTo(clock.now + 10);
  assert.equal(overlay.hasAttribute('inert'), true, 'inert applies once frame 1 has presented');
  registry.unregister(route);
  assert.equal(overlay.hasAttribute('inert'), false);
});

test('scrollBridge.returnToGallery reuses preread priorScroll and stageScroll without DOM scroll reads', () => {
  let stageReads = 0;
  let routeReads = 0;
  const stageScroller = {
    get scrollLeft() {
      stageReads += 1;
      return 0;
    },
    get scrollTop() {
      stageReads += 1;
      return 0;
    },
  };
  const routeScroller = {
    get scrollLeft() {
      routeReads += 1;
      return 0;
    },
    get scrollTop() {
      routeReads += 1;
      return 0;
    },
  };
  const galleryScroller = {};
  const deltaCalls = [];
  const { createOpeningScrollBridge } = load(
    'lib/hero/scrollBridge.ts',
    {
      './dom': { isHeroTargetSticky: () => false, leaseInlineStyles: () => ({ release() {} }) },
      './follow': { followHeroScroll: () => null },
      './plane': { getElementScrollPlane: () => null },
      './scheduler': { heroFrameScheduler: { request() {}, cancel() {} } },
    },
    {},
  );
  const bridge = createOpeningScrollBridge({
    stage: { overlay: {}, scroller: stageScroller, content: {}, anchor: {}, fixedAnchor: null },
    continuity: {
      sync() {},
      removePeer() {},
      addPeer() {},
      replacePeers() {},
      addDeltaSource(el, hint) {
        deltaCalls.push([el, hint]);
      },
      takeOverReturnInput() {},
      release() {},
    },
    isOwned: () => true,
    hasAdoption: () => false,
    measureDestination: () => null,
    onTargetResize: () => {},
    onRelease: () => {},
  });

  bridge.returnToGallery(
    galleryScroller,
    { left: 0, top: 120 },
    routeScroller,
    { left: 0, top: 48 },
    { left: 0, top: 48 },
  );
  assert.equal(stageReads, 0, 'stage.scroller must not be read when stageScroll is preread');
  assert.equal(routeReads, 0, 'priorSource must not be read when priorScroll is preread');
  assert.deepEqual(deltaCalls, [
    [stageScroller, { left: 0, top: 48 }],
    [routeScroller, { left: 0, top: 48 }],
  ]);
  bridge.release();
});

test('DetailStepSync holds history retarget while isImageHeroStepAnimating is true and opens immediately on openGate', async () => {
  const clock = transferClock();
  const idleCallbacks = [];
  const window = {
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    requestIdleCallback(cb) {
      idleCallbacks.push(cb);
      return idleCallbacks.length;
    },
    cancelIdleCallback(id) {
      idleCallbacks[id - 1] = null;
    },
  };
  const globals = {
    window,
    requestAnimationFrame: clock.requestAnimationFrame,
    cancelAnimationFrame: clock.cancelAnimationFrame,
  };
  const rt = load('lib/hero/runtime.ts', {}, globals);
  const sessionHelpers = load(
    'lib/hero/session.ts',
    { './scheduler': { heroFrameScheduler: { request() {}, cancel() {} } } },
    globals,
  );
  const retargets = [];
  let record = { token: 't1', imageId: 1, detailHref: '/pic/1', snapshot: { image: { id: 1 } } };
  let href = '/pic/1';
  const historyDep = {
    currentHeroHref: () => href,
    normalizeHeroHref: (value) => value,
    imageHeroHistory: {
      isGuard: (r) => r === record,
      currentMarker: () => ({ token: record.token }),
      retarget: async (r, target) => {
        retargets.push(target.imageId);
        href = target.detailHref;
        return { ...r, imageId: target.imageId, detailHref: target.detailHref, snapshot: target.snapshot };
      },
    },
  };
  const { DetailStepSync } = load(
    'lib/hero/stepSync.ts',
    { './history': historyDep, './runtime': rt, './session': sessionHelpers },
    globals,
  );
  const sync = new DetailStepSync({
    canStart: () => true,
    getDetailRecord: () => record,
    setDetailRecord: (next) => {
      record = next;
    },
    onStepRequested() {},
    onHistorySynced() {},
    onSettled() {},
    onFailed() {},
    onStateChange() {},
    restoreGuardStrict: async () => true,
  });

  // 1. Hold retarget while step slide animation is active, then release when it ends.
  rt.setImageHeroStepAnimating(true);
  const first = sync.request({ fromId: 1, toId: 2, snapshot: { image: { id: 2 } }, flush() {} });
  sync.settleSwap(2);
  await clock.frame();
  await clock.frame();
  assert.deepEqual(retargets, [], 'retarget must wait while step animation is running');
  assert.equal(idleCallbacks.length, 0);

  rt.setImageHeroStepAnimating(false);
  assert.equal(idleCallbacks.length, 1, 'clearing stepAnimating schedules the idle sync slice');
  idleCallbacks.shift()?.();
  assert.equal(await first, true);
  assert.deepEqual(retargets, [2]);

  // 2. Calling openGate() (close/Escape/Back) bypasses stepAnimating immediately.
  rt.setImageHeroStepAnimating(true);
  const second = sync.request({ fromId: 2, toId: 3, snapshot: { image: { id: 3 } }, flush() {} });
  sync.settleSwap(3);
  sync.openGate();
  assert.equal(await second, true);
  assert.deepEqual(retargets, [2, 3]);
  rt.setImageHeroStepAnimating(false);
  sync.dispose();
});

test('coverGallery defers data-gallery-covered past detail-idle settle tail, cancels on reversal, and defers uncoverGallery chunks', async () => {
  const clock = transferClock();
  const rt = load('lib/hero/runtime.ts', {}, {});
  const cover = load(
    'lib/galleryCover.ts',
    { './hero/runtime': rt },
    {
      window: { setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout },
      requestAnimationFrame: clock.requestAnimationFrame,
      cancelAnimationFrame: clock.cancelAnimationFrame,
    },
  );
  const makeSlot = () => {
    const attrs = new Map();
    return {
      hasAttribute: (k) => attrs.has(k),
      setAttribute: (k, v) => attrs.set(k, v),
      removeAttribute: (k) => attrs.delete(k),
    };
  };
  const makeMain = (slots = []) => {
    const attrs = new Map();
    return {
      isConnected: true,
      hasAttribute: (k) => attrs.has(k),
      setAttribute: (k, v) => attrs.set(k, v),
      removeAttribute: (k) => attrs.delete(k),
      querySelectorAll: (sel) =>
        sel.includes('.masonry-item') ? slots : slots.filter((s) => s.hasAttribute('data-gallery-live')),
    };
  };

  // Opening flight: deferred past detail-idle + 4 settle frames (off /perf's settle tail).
  const slots1 = [makeSlot(), makeSlot()];
  const main1 = makeMain(slots1);
  rt.publishImageHeroRuntime({ ...rt.INITIAL_HERO_RUNTIME, phase: 'opening.flight', direction: 'forward' });
  cover.coverGallery(main1);
  assert.equal(main1.hasAttribute('data-gallery-covered'), false, 'must not set data-gallery-covered mid-flight');
  rt.publishImageHeroRuntime({ ...rt.INITIAL_HERO_RUNTIME, phase: 'detail-idle', direction: null, imageId: 7 });
  // AppLayout re-invoking coverGallery on detail-idle must neither apply synchronously nor reset the countdown.
  cover.coverGallery(main1);
  assert.equal(main1.hasAttribute('data-gallery-covered'), false, 'must stay clear on detail-idle commit');
  await clock.frame();
  await clock.frame();
  await clock.frame();
  assert.equal(main1.hasAttribute('data-gallery-covered'), false, 'stays clear through 3 settle tail frames');
  await clock.frame();
  assert.equal(main1.hasAttribute('data-gallery-covered'), true, 'applies after 4 post-detail-idle frames');

  // uncoverGallery also waits 4 frames off the gallery-idle settle tail before releasing chunks.
  rt.publishImageHeroRuntime({ ...rt.INITIAL_HERO_RUNTIME, phase: 'gallery-idle', direction: null });
  const stopUncover = cover.uncoverGallery(main1);
  await clock.frame();
  await clock.frame();
  await clock.frame();
  assert.equal(main1.hasAttribute('data-gallery-covered'), true, 'uncover stays off gallery-idle settle tail');
  await clock.frame();
  await clock.advanceTo(clock.now + 60);
  assert.equal(main1.hasAttribute('data-gallery-covered'), false, 'uncover completes after settle tail');
  stopUncover();

  // Reversed opening or rapid close before 4 frames: never sets data-gallery-covered.
  const main2 = makeMain();
  rt.publishImageHeroRuntime({ ...rt.INITIAL_HERO_RUNTIME, phase: 'opening.flight', direction: 'forward' });
  cover.coverGallery(main2);
  rt.publishImageHeroRuntime({ ...rt.INITIAL_HERO_RUNTIME, phase: 'reversing', direction: 'back' });
  rt.publishImageHeroRuntime({ ...rt.INITIAL_HERO_RUNTIME, phase: 'gallery-idle', direction: null });
  await clock.advanceTo(clock.now + 150);
  assert.equal(main2.hasAttribute('data-gallery-covered'), false, 'reversed open must cancel deferred cover');

  const main3 = makeMain();
  rt.publishImageHeroRuntime({ ...rt.INITIAL_HERO_RUNTIME, phase: 'detail-idle', direction: null, imageId: 8 });
  cover.coverGallery(main3);
  await clock.frame();
  rt.publishImageHeroRuntime({ ...rt.INITIAL_HERO_RUNTIME, phase: 'closing.flight', direction: 'back', imageId: 8 });
  await clock.advanceTo(clock.now + 150);
  assert.equal(main3.hasAttribute('data-gallery-covered'), false, 'rapid close cancels pending cover');
});

test('touch armOpen triggers prepareArmedFlight deterministically on late registerStage, reuses sourceRect, and manages scoped overlay attributes', async (t) => {
  const clock = transferClock();
  const window = Object.assign(new Scroller(), {
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    location: { pathname: '/', search: '', href: 'http://localhost/' },
    innerWidth: 390,
    innerHeight: 844,
  });
  const makeEl = () => {
    const attrs = new Map();
    return {
      isConnected: true,
      style: { visibility: '', pointerEvents: '' },
      dataset: {},
      setAttribute(k, v) {
        attrs.set(k, v);
      },
      getAttribute(k) {
        return attrs.get(k) ?? null;
      },
      hasAttribute(k) {
        return attrs.has(k);
      },
      removeAttribute(k) {
        attrs.delete(k);
      },
      toggleAttribute(k, force) {
        if (force) attrs.set(k, '');
        else attrs.delete(k);
      },
      contains: () => false,
    };
  };
  const document = Object.assign(new EventTarget(), {
    visibilityState: 'visible',
    documentElement: makeEl(),
  });
  const globals = {
    window,
    document,
    performance: clock.performance,
    requestAnimationFrame: clock.requestAnimationFrame,
    cancelAnimationFrame: clock.cancelAnimationFrame,
  };
  let rectReadsOnSource = 0;
  let prepareBuilt = 0;
  const source = makeEl();
  const prereadRect = { left: 12, top: 40, width: 160, height: 120 };
  const domMock = {
    combineHeroLeases: (...leases) => ({ release: () => leases.forEach((l) => l?.release?.()) }),
    findImageHeroThumbnail: () => null,
    getHeroBackgroundVisual: () => null,
    getHeroCornerRadius: () => 12,
    getHeroRect: (el) => {
      if (el === source) rectReadsOnSource += 1;
      return { left: 0, top: 0, width: 390, height: 600 };
    },
    getHeroRectWithoutAncestorTransform: () => ({ left: 0, top: 0, width: 160, height: 120 }),
    getHeroRestingDetailRect: () => ({ left: 0, top: 0, width: 390, height: 600 }),
    getVisualMedia: () => null,
    isHeroThumbnailInView: () => true,
    leaseAttribute: (el, name, value) => {
      el.setAttribute(name, value);
      return { release: () => el.removeAttribute(name) };
    },
    leaseHeroCardChrome: () => ({ release() {} }),
    leaseHeroVisibility: () => ({ release() {} }),
    leaseInlineStyles: () => ({ release() {} }),
  };
  const rt = { ...load('lib/hero/runtime.ts', {}, globals), bindImageHeroEngine() {} };
  const scheduler = load('lib/hero/scheduler.ts', {}, globals).heroFrameScheduler;
  const input = load('lib/hero/input.ts', {}, globals);
  const sessionHelpers = load('lib/hero/session.ts', { './scheduler': { heroFrameScheduler: scheduler } }, globals);
  const historyDep = {
    imageHeroHistory: {
      initialize: () => () => {},
      currentMarker: () => null,
      currentRole: () => null,
      recordForToken: () => null,
      isGuard: () => false,
      runAfterPopDispatch: (fn) => fn(),
    },
    currentHeroHref: () => '/',
    normalizeHeroHref: (href) => href,
  };
  const constantsDep = {
    HERO_ARM_TTL_MS: 2000,
    HERO_INPUT_TRANSFER_MAX_MS,
    HERO_ROUTE_TIMEOUT_MS,
    HERO_INPUT_TRANSFER_QUIET_MS: 320,
    HERO_HANDOFF_SCROLL_QUIET_MS: 120,
    HERO_HANDOFF_SCROLL_DEFER_MAX_MS: 600,
    HERO_HANDOFF_FOLLOW_MAX_MS: 1500,
    HERO_LANDED_ROUTE_DEFER_MAX_MS: 400,
    HERO_BACKGROUND_SELECTOR: '[data-image-detail-background]',
    SNAPSHOT_TTL: 10000,
  };
  const dependencies = {
    './constants': constantsDep,
    './dom': domMock,
    './flight': {
      createHeroFlight: () => ({
        layer: makeEl(),
        flyer: makeEl(),
        image: makeEl(),
        plane: { viewportWidth: 390, viewportHeight: 844, scrollTop: 0, scrollLeft: 0 },
        release() {},
      }),
    },
    './follow': { canFollowHeroScroll: () => false, followHeroScroll: () => null },
    './frameCache': { captureHeroFrame: () => null, isHeroFrameAlive: () => true },
    './geometry': { heroRectsEqual: () => true, releaseSpeedAlong: () => 0 },
    './gestures': { bindHeroDismissGesture: () => () => {} },
    './history': historyDep,
    './input': input,
    './motion': {
      clearInactiveHeroBackground() {},
      HeroMotion: class {
        constructor() {
          prepareBuilt += 1;
        }
        dispose() {}
      },
      holdHeroMotion: (build) => build(),
      readHeroBackgroundAmount: () => 0,
      readHeroOverlayOpacities: () => null,
    },
    './plane': { getGalleryScrollPlane: () => null },
    './probe': { heroProbeMark() {}, heroProbeDisabled: () => false },
    './pull': { HeroPullSurface: class {} },
    './routes': {
      HeroRouteRegistry: class {
        constructor() {
          this.list = [];
        }
        values() {
          return this.list;
        }
        sealAllExcept() {}
        bumpEpoch() {}
      },
    },
    './runtime': rt,
    './scheduler': { heroFrameScheduler: scheduler },
    './scroll': { HeroScrollContinuity: class {} },
    './scrollBridge': {
      createOpeningScrollBridge() {},
      getOpeningPlane: () => ({ viewportWidth: 390, viewportHeight: 844, scrollTop: 0, scrollLeft: 0 }),
      readOpeningScroll: () => null,
    },
    './session': sessionHelpers,
    './stepSync': load(
      'lib/hero/stepSync.ts',
      { './history': historyDep, './runtime': rt, './session': sessionHelpers },
      globals,
    ),
    './backgroundScroll': load(
      'lib/hero/backgroundScroll.ts',
      { './constants': constantsDep, './history': historyDep },
      globals,
    ),
    './upgrade': { watchImageHeroFlightUpgrade: () => () => {} },
    '@/lib/afterFirstFrame': load('lib/afterFirstFrame.ts', {}, globals),
    '@/lib/appearance': { motionTier: () => 'standard' },
    '@/lib/constants': { LS_KEYS },
    '@/lib/ime': ime,
    '@/lib/imageSequence': { revealInImageSequence: async () => false },
  };
  dependencies['./sessionTypes'] = load('lib/hero/sessionTypes.ts', dependencies, globals);
  dependencies['./armedOpen'] = load('lib/hero/armedOpen.ts', dependencies, globals);
  dependencies['./viewportReaim'] = load('lib/hero/viewportReaim.ts', dependencies, globals);
  dependencies['./openingAdoption'] = load('lib/hero/openingAdoption.ts', dependencies, globals);
  dependencies['./openingFlow'] = load('lib/hero/openingFlow.ts', dependencies, globals);
  dependencies['./closingFlow'] = load('lib/hero/closingFlow.ts', dependencies, globals);
  dependencies['./historyReconcile'] = load('lib/hero/historyReconcile.ts', dependencies, globals);
  const { HeroController } = load('lib/hero/controller.ts', dependencies, globals);
  const controller = new HeroController();
  t.after(() => controller.destroy());

  const snapshot = {
    image: { id: 42 },
    previewSrc: '/p.jpg',
    previewFrame: { pixels: 100 },
    sourceKey: 'card:42',
    sourceRect: prereadRect,
    mediaType: 'image',
    canAnimate: true,
    createdAt: Date.now(),
  };

  assert.equal(controller.armOpen(snapshot, source, 'touch'), true);
  // Microtask runs BEFORE HeroStageActive mounts & registers `stage`: must leave prepareFrame === -1.
  await Promise.resolve();
  assert.equal(prepareBuilt, 0);
  assert.equal(controller.armed.prepareFrame, -1);

  const stageOverlay = makeEl();
  const stageNodes = {
    overlay: stageOverlay,
    scroller: makeEl(),
    content: makeEl(),
    surface: makeEl(),
    floatingBack: null,
    target: makeEl(),
    anchor: makeEl(),
  };
  const unregisterStage = controller.registerStage(controller.armed.id, stageNodes);
  assert.equal(prepareBuilt, 1, 'registerStage must deterministically run touch prepareArmedFlight');
  assert.equal(rectReadsOnSource, 0, 'prepareArmedFlight must reuse snapshot.sourceRect without re-reading source');
  assert.equal(
    stageOverlay.getAttribute('data-image-hero-flight'),
    'true',
    'armed stage carries data-image-hero-flight',
  );
  assert.equal(stageOverlay.hasAttribute('data-image-hero-opening'), false);

  // Scoped opening & flight attributes track phase transitions on both stage & route overlays and clear at idle.
  const routeOverlay = makeEl();
  controller.routes.list.push({ overlay: routeOverlay });
  const openingSession = { id: 1, kind: 'opening', snapshot };
  controller.foreground = openingSession;
  controller.setPhase('opening.flight', openingSession, { pathname: '/', search: '' });
  assert.equal(stageOverlay.getAttribute('data-image-hero-opening'), 'true');
  assert.equal(stageOverlay.getAttribute('data-image-hero-flight'), 'true');
  assert.equal(routeOverlay.getAttribute('data-image-hero-opening'), 'true');
  assert.equal(routeOverlay.getAttribute('data-image-hero-flight'), 'true');
  assert.equal(controller.isDetailDataPublishable(42, false), true, 'initial uncached record publishes mid-flight');
  assert.equal(controller.isDetailDataPublishable(42, true), false, 'provisional refresh defers out of opening flight');

  // Mid-flight reversal (opening -> reversing) clears opening freeze while preserving data-image-hero-flight.
  controller.setPhase('reversing', openingSession, { pathname: '/', search: '' });
  assert.equal(stageOverlay.hasAttribute('data-image-hero-opening'), false, 'reversing clears opening attr on stage');
  assert.equal(routeOverlay.hasAttribute('data-image-hero-opening'), false, 'reversing clears opening attr on route');
  assert.equal(
    stageOverlay.getAttribute('data-image-hero-flight'),
    'true',
    'reversing preserves data-image-hero-flight on stage',
  );
  assert.equal(
    routeOverlay.getAttribute('data-image-hero-flight'),
    'true',
    'reversing preserves data-image-hero-flight on route',
  );

  controller.foreground = null;
  controller.setPhase('detail-idle', null, { pathname: '/', search: '' }, 42, rt.INITIAL_HERO_RUNTIME.stage);
  assert.equal(
    stageOverlay.hasAttribute('data-image-hero-opening'),
    false,
    'detail-idle clears data-image-hero-opening',
  );
  assert.equal(stageOverlay.hasAttribute('data-image-hero-flight'), false, 'detail-idle clears data-image-hero-flight');
  assert.equal(routeOverlay.hasAttribute('data-image-hero-opening'), false, 'detail-idle clears route opening attr');
  assert.equal(routeOverlay.hasAttribute('data-image-hero-flight'), false, 'detail-idle clears route flight attr');
  assert.equal(controller.isDetailDataPublishable(42, true), true, 'provisional refresh publishes once settled');

  const closingSession = { id: 2, kind: 'closing', snapshot };
  controller.foreground = closingSession;
  controller.setPhase('closing.flight', closingSession, { pathname: '/', search: '' }, 42);
  assert.equal(routeOverlay.hasAttribute('data-image-hero-opening'), false);
  assert.equal(routeOverlay.getAttribute('data-image-hero-flight'), 'true', 'closing.flight marks route overlay');
  controller.setPhase('reversing', closingSession, { pathname: '/', search: '' }, 42);
  assert.equal(routeOverlay.hasAttribute('data-image-hero-opening'), false);
  assert.equal(
    routeOverlay.getAttribute('data-image-hero-flight'),
    'true',
    'reversing from closing preserves data-image-hero-flight on route',
  );
  controller.foreground = null;
  controller.setPhase('gallery-idle', null, null, null);
  assert.equal(routeOverlay.hasAttribute('data-image-hero-flight'), false, 'gallery-idle clears route flight attr');

  unregisterStage();
});

test('HeroPullSurface cancelSettle(true) freezes analytical pose, untracks background, and suppresses post-cancel reset', async () => {
  const constants = await import('@/lib/hero/constants.ts');
  const geometry = await import('@/lib/hero/geometry.ts');
  const progress = await import('@/lib/hero/progress.ts');
  const trackedBg = new Set();
  let now = 1000;
  const animations = [];

  const makeAnimatable = (extra = {}) => {
    const style = { transform: '', transformOrigin: '', willChange: '', opacity: '' };
    return {
      isConnected: true,
      dataset: {},
      style,
      contains: () => false,
      closest: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      animate(keyframes, timing) {
        let resolveFinished;
        const finished = new Promise((resolve) => {
          resolveFinished = resolve;
        });
        const anim = {
          element: this,
          keyframes,
          timing,
          currentTime: 0,
          cancelled: false,
          finished,
          cancel() {
            this.cancelled = true;
            resolveFinished();
          },
        };
        animations.push(anim);
        return anim;
      },
      ...extra,
    };
  };

  const background = makeAnimatable({ parentElement: { scrollTop: 0, clientHeight: 800 } });
  const slot = makeAnimatable();
  const scroller = makeAnimatable({ closest: (sel) => (sel === '.os-detail-slot' ? slot : null) });
  const detailSurface = makeAnimatable();
  const reveal = makeAnimatable();
  const compensator = makeAnimatable();
  const overlay = makeAnimatable({
    querySelector: (sel) => {
      if (sel === '.image-detail-overlay-scroll') return scroller;
      if (sel === constants.HERO_SURFACE_SELECTOR) return detailSurface;
      if (sel === '.image-hero-flight-compensator') return compensator;
      return null;
    },
    querySelectorAll: () => [reveal],
  });

  const offsets = [];
  class FakeMutationObserver {
    observe() {}
    disconnect() {}
  }

  const { HeroPullSurface, createPullSample } = load(
    'lib/hero/pull.ts',
    {
      './constants': constants,
      './backgroundTrack': {
        trackHeroBackgroundAnimation: (_el, anim) => trackedBg.add(anim),
        untrackHeroBackgroundAnimation: (_el, anim) => trackedBg.delete(anim),
      },
      './dom': { getHeroBackgroundVisual: () => background },
      './geometry': geometry,
      './progress': progress,
      '@/lib/appearance': { motionScale: () => 1, motionTier: () => 'standard' },
      '@/lib/sampledAnimation': sampling,
      '@/lib/utils': utils,
      './probe': { heroProbeMark() {} },
    },
    {
      performance: { now: () => now },
      MutationObserver: FakeMutationObserver,
    },
  );

  const pull = new HeroPullSurface({ overlay, floatingBack: null }, { onOffset: (y, x) => offsets.push({ x, y }) });
  assert.equal(pull.pullTarget, slot);
  const startSample = createPullSample(120, 40);
  assert.equal(startSample.surfaceOpacity, startSample.backgroundAmount, 'surfaceOpacity tracks backgroundAmount 1:1');
  assert.ok(
    Math.abs(startSample.surfaceOpacity - (1 - 120 / constants.BACKGROUND_REVEAL_DISTANCE_PX)) < 1e-9,
    'surfaceOpacity fades across BACKGROUND_REVEAL_DISTANCE_PX',
  );
  pull.applyImmediate(startSample);
  assert.equal(pull.isActive, true);
  assert.equal(
    detailSurface.style.opacity,
    String(startSample.surfaceOpacity),
    'drag writes surfaceOpacity to surface',
  );
  assert.deepEqual(offsets.at(-1), { x: startSample.x, y: startSample.distance });

  let settleResolved = false;
  const settlePromise = pull.settle(startSample, 0).then(() => {
    settleResolved = true;
  });
  assert.equal(animations.length, 5, 'animates pullTarget, surface, reveal, fixed compensator, and background');
  const surfaceSettleAnim = animations.find((a) => a.element === detailSurface);
  assert.ok(surfaceSettleAnim, 'settle creates WAAPI opacity track for detailSurface');
  assert.ok(
    Math.abs(surfaceSettleAnim.keyframes[0].opacity - startSample.surfaceOpacity) < 1e-6,
    'surface settle starts from dragged surfaceOpacity',
  );
  assert.equal(surfaceSettleAnim.keyframes.at(-1).opacity, 1, 'surface settle finishes at full opacity');
  assert.equal(trackedBg.size, 1, 'tracks background WAAPI animation during settle');

  // Interrupt mid-settle (e.g. Escape/Back calling cancelSettle(true) before pose measurement).
  const midpoint = animations[0].timing.duration * 0.4;
  animations[0].currentTime = midpoint;
  now += midpoint;
  const frozen = pull.cancelSettle(true);
  assert.ok(frozen, 'returns frozen analytical mid-settle sample');
  assert.ok(frozen.distance > 0 && frozen.distance < startSample.distance, 'distance interpolated strictly mid-spring');
  assert.ok(frozen.x > 0 && frozen.x < startSample.x, 'horizontal follow interpolated strictly mid-spring');
  assert.ok(frozen.opacity > startSample.opacity && frozen.opacity < 1, 'opacity interpolated strictly mid-spring');
  assert.ok(
    frozen.surfaceOpacity > startSample.surfaceOpacity && frozen.surfaceOpacity < 1,
    'surfaceOpacity interpolated strictly mid-spring',
  );
  assert.equal(
    animations.every((a) => a.cancelled),
    true,
    'cancels every fill:both settle WAAPI animation',
  );
  assert.equal(trackedBg.size, 0, 'untracks background WAAPI animation on cancelSettle');
  assert.equal(slot.style.transform, `translate3d(${frozen.x}px, ${frozen.distance}px, 0px)`);
  assert.equal(detailSurface.style.opacity, String(frozen.surfaceOpacity));
  assert.equal(reveal.style.opacity, String(frozen.opacity));
  assert.deepEqual(offsets.at(-1), { x: frozen.x, y: frozen.distance });

  await settlePromise;
  assert.equal(settleResolved, true, 'settle() promise resolves immediately on cancelSettle');
  // Flush microtasks for Promise.allSettled(animations.finished): must NOT call reset() mid-reversal/close.
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(pull.isActive, true, 'cancelled settle never runs reset() behind an interrupting flight');
  assert.equal(slot.style.transform, `translate3d(${frozen.x}px, ${frozen.distance}px, 0px)`);
  assert.equal(detailSurface.style.opacity, String(frozen.surfaceOpacity));
  assert.notEqual(background.style.transform, '', 'background scale stays frozen for interrupting close/reversal');
  assert.equal(pull.cancelSettle(true), null, 'second cancelSettle is a cheap no-op');

  pull.reset();
  assert.equal(pull.isActive, false);
  assert.equal(slot.style.transform, '');
  assert.equal(detailSurface.style.opacity, '');
  assert.equal(reveal.style.opacity, '');
  assert.equal(background.style.transform, '');
});

test('handleHistoryNavigation defers revealInList past popstate dispatch without losing runtime.imageId', () => {
  const deferred = [];
  const revealed = [];
  const { handleHistoryNavigation } = load(
    'lib/hero/historyReconcile.ts',
    {
      './backgroundScroll': { DETAIL_PATHNAME: /^\/pic\/[^/]+$/ },
      './dom': { getVisualMedia: () => null },
      './frameCache': { captureHeroFrame: () => null, isHeroFrameAlive: () => false },
      './history': {
        currentHeroHref: () => '/search?q=pony',
        normalizeHeroHref: (href) => href,
        imageHeroHistory: {
          runAfterPopDispatch: (fn) => deferred.push(fn),
          ensureBackground: async () => true,
          collapseOrphanMarker: async () => {},
        },
      },
      './sessionTypes': {
        backgroundHref: (bg) => `${bg.pathname}${bg.search}`,
        defaultNavigation: () => ({ push() {}, replace() {} }),
        findThumbnail: () => null,
      },
    },
    {
      window: { location: { pathname: '/search', search: '?q=pony' } },
    },
  );

  const ctx = {
    disarmOpen() {},
    foreground: null,
    closePreparation: null,
    stepSync: { targetImageId: null, promise: null, abort() {} },
    runtime: { phase: 'detail-idle', imageId: 5050 },
    backgroundScroll: { scheduleRestore() {} },
    revealInList(id) {
      revealed.push(id);
      return Promise.resolve(true);
    },
    reconcileIdleLocation() {
      this.runtime = { phase: 'gallery-idle', imageId: null };
    },
  };

  handleHistoryNavigation(ctx, {
    href: '/search?q=pony',
    record: null,
    marker: null,
    previous: 'unknown',
    position: 'background',
    programmatic: false,
    programmaticToken: null,
    late: false,
  });

  assert.deepEqual(revealed, [], 'revealInList does not run synchronously ahead of Next.js onPopState');
  assert.equal(ctx.runtime.imageId, null, 'reconcileIdleLocation already updated runtime to gallery-idle');
  assert.equal(deferred.length, 1);
  deferred.shift()();
  assert.deepEqual(revealed, [5050], 'deferred revealInList preserves the detail imageId captured before reconcile');
});

test('reverseOpening and beginClosing cancel active WAAPI pull settle before measuring pose', async () => {
  const { readFileSync } = await import('node:fs');
  const openingSrc = readFileSync('lib/hero/openingFlow.ts', 'utf8');
  const reverseIdx = openingSrc.indexOf('export async function reverseOpening(');
  const reverseSlice = openingSrc.slice(reverseIdx, reverseIdx + 2500);
  const cancelOpenIdx = reverseSlice.indexOf('session.pull?.cancelSettle(true)');
  const measureOpenIdx = reverseSlice.indexOf('session.motion.measurePose()');
  assert.ok(
    cancelOpenIdx > 0 && cancelOpenIdx < measureOpenIdx,
    'reverseOpening cancels pull settle before measurePose',
  );

  const closingSrc = readFileSync('lib/hero/closingFlow.ts', 'utf8');
  const beginIdx = closingSrc.indexOf('async function beginClosing(');
  const beginSlice = closingSrc.slice(beginIdx, beginIdx + 2800);
  const cancelCloseIdx = beginSlice.indexOf('route.pull?.cancelSettle(true)');
  const fromCloseIdx = beginSlice.indexOf('const from = getHeroRect(route.target)');
  assert.ok(
    cancelCloseIdx > 0 && cancelCloseIdx < fromCloseIdx,
    'beginClosing cancels pull settle before reading from',
  );
  assert.match(
    beginSlice,
    /intent\.cause === 'dismiss' \|\| pullActive/,
    'detailRect strips transform when pull is active',
  );
});

test('confirmed flights share a bounded reusable detail image, never a relay or original alias', async () => {
  const createdImages = [];
  class FakeImage {
    decoding = '';
    fetchPriority = '';
    complete = false;
    naturalWidth = 0;
    naturalHeight = 0;
    isConnected = false;
    onload = null;
    onerror = null;
    _src = '';
    decoded = false;
    constructor() {
      createdImages.push(this);
    }
    get src() {
      return this._src;
    }
    set src(value) {
      this._src = value;
    }
    get currentSrc() {
      return this._src;
    }
    getAttribute(name) {
      return name === 'src' ? this._src : null;
    }
    removeAttribute(name) {
      if (name === 'src') this._src = '';
    }
    decode() {
      this.decoded = true;
      return Promise.resolve();
    }
  }

  const globals = {
    window: {},
    Image: FakeImage,
    HTMLImageElement: FakeImage,
  };
  const finalWarm = load(
    'lib/hero/finalWarm.ts',
    {
      '@/lib/detail': {
        mediaFacts: (image) => ({
          isVideo: Boolean(image.isVideo),
          imageSrc: image.finalUrl ?? `https://cdn.test/${image.id}/large.png`,
          fullSrc: image.fullUrl,
        }),
      },
      '@/lib/mediaRoute': { isRelayMediaUrl: (src) => src.startsWith('/api/media/img/') },
      '@/lib/mediaSize': { isAnimatedImage: (image) => image.animated },
      '@/lib/resource': { speculationAllowed: () => true },
      '@/lib/mediaSizeStore': { currentMediaUrl: (src) => src, readDetailImageSize: () => 'large' },
    },
    globals,
  );

  const relayed = { id: 100, finalUrl: '/api/media/img/2024/1/1/100/large.png' };
  finalWarm.watchDetailFinalProbe(relayed, () => assert.fail())();
  const full = 'https://cdn.test/100/full.png';
  finalWarm.watchDetailFinalProbe({ ...relayed, finalUrl: full, fullUrl: full }, () => assert.fail())();
  finalWarm.watchDetailFinalProbe({ id: 101, animated: true }, () => assert.fail())();
  assert.equal(createdImages.length, 0, 'non-reusable sources belong to the mounted detail only');

  const img1 = { id: 101 };
  const detach = finalWarm.watchDetailFinalProbe(img1, () => assert.fail('detached watcher'));
  assert.equal(createdImages.length, 1);
  const readyProbes = [];
  const stop1 = finalWarm.watchDetailFinalProbe(img1, (probe) => readyProbes.push(probe));
  assert.equal(createdImages.length, 1, 'watchDetailFinalProbe must reuse active warming probe');
  detach();

  const firstProbe = createdImages[0];
  firstProbe.complete = true;
  firstProbe.naturalWidth = 1280;
  firstProbe.naturalHeight = 720;
  firstProbe.onload();
  assert.deepEqual(readyProbes, [firstProbe]);
  assert.equal(firstProbe.onload, null, 'settled probe clears handlers so GC can reclaim it');
  stop1();

  // A later flight does not rely on a stale URL-only 'already loaded' marker.
  const warmedReady = [];
  const stopWarmed = finalWarm.watchDetailFinalProbe(img1, (probe) => warmedReady.push(probe));
  assert.equal(createdImages.length, 2);
  const transient = createdImages[1];
  transient.complete = true;
  transient.naturalWidth = 1280;
  transient.naturalHeight = 720;
  transient.onload();
  assert.deepEqual(warmedReady, [transient]);
  assert.equal(transient.onload, null);
  stopWarmed();

  // Concurrent openings stay bounded.
  const progReady = [];
  const stop2 = finalWarm.watchDetailFinalProbe({ id: 102 }, (probe) => progReady.push(probe));
  const stop3 = finalWarm.watchDetailFinalProbe({ id: 103 }, () => {});
  const stop4 = finalWarm.watchDetailFinalProbe({ id: 104 }, () => {});
  const stop5 = finalWarm.watchDetailFinalProbe({ id: 105 }, () => {});
  assert.equal(createdImages.length, 6);
  assert.equal(createdImages[2].src, '', '4th concurrent warming probe evicts oldest probe');
  stop2();
  stop3();
  stop4();
  stop5();

  // Only a decoded still can repaint the flyer.
  const repainted = [];
  const docListeners = new Set();
  const document = {
    addEventListener(type, fn) {
      if (type === 'load') docListeners.add(fn);
    },
    removeEventListener(type, fn) {
      if (type === 'load') docListeners.delete(fn);
    },
    querySelectorAll: () => [],
  };
  const { watchImageHeroFlightUpgrade } = load(
    'lib/hero/upgrade.ts',
    {
      './dom': { isVolatileVisualMedia: (m) => m.currentSrc.endsWith('.gif') },
      './finalWarm': finalWarm,
      './frameCache': {
        repaintHeroFrame: (canvas, media) => {
          repainted.push({ canvas, media });
          return true;
        },
      },
    },
    { ...globals, document },
  );

  const canvas = { isConnected: true };
  const stopUpgrade = watchImageHeroFlightUpgrade(canvas, { id: 201, finalUrl: 'https://cdn.test/201/large.png' });
  const probe201 = createdImages.at(-1);
  assert.equal(probe201.isConnected, false, 'probe is off-DOM while <PicDetail> is deferred');
  probe201.complete = true;
  probe201.naturalWidth = 1280;
  probe201.naturalHeight = 720;
  probe201.onload();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(repainted.length, 1, 'off-DOM decoded probe repaints flyer canvas');
  assert.equal(repainted[0].media, probe201);
  assert.equal(probe201.decoded, true, 'decode() runs before repaintHeroFrame');
  assert.equal(docListeners.size, 0, 'successful probe upgrade cleans up document load capture listener');
  stopUpgrade();

  // Animated GIF probe must be ignored without repainting.
  const stopGif = watchImageHeroFlightUpgrade(canvas, { id: 202, finalUrl: 'https://cdn.test/202/anim.gif' });
  const probe202 = createdImages.at(-1);
  probe202.complete = true;
  probe202.naturalWidth = 640;
  probe202.naturalHeight = 480;
  probe202.onload();
  await Promise.resolve();
  assert.equal(repainted.length, 1, 'volatile GIF probe must not repaint flyer');
  stopGif();
  assert.equal(docListeners.size, 0);
});

test('close shield mounts inside gallery anchor, avoids route.overlay pointer-events restyle on Frame 2, and falls back if paused', () => {
  const clock = transferClock();
  const window = Object.assign(new Scroller(), {
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
  });
  const makeNode = (name) => {
    const attrs = new Map();
    const el = Object.assign(new Scroller(), {
      name,
      isConnected: true,
      style: { cssText: '', pointerEvents: '', visibility: '' },
      dataset: {},
      children: [],
      attributes: attrs,
      setAttribute(k, v) {
        attrs.set(k, v);
      },
      getAttribute(k) {
        return attrs.get(k) ?? null;
      },
      hasAttribute(k) {
        return attrs.has(k);
      },
      removeAttribute(k) {
        attrs.delete(k);
      },
      appendChild(child) {
        this.children.push(child);
        return child;
      },
      remove() {
        this.removed = true;
      },
      contains(target) {
        return this.children.includes(target);
      },
      querySelectorAll: () => [],
    });
    return el;
  };
  const domReal = load(
    'lib/hero/dom.ts',
    {
      './constants': {
        HERO_BACKGROUND_SELECTOR: '[data-image-detail-background]',
        HERO_BACKGROUND_VISUAL_SELECTOR: '[data-image-detail-background-visual]',
        HERO_UNCLIP_SELECTOR: '[data-image-detail-unclip]',
      },
    },
    { window },
  );
  const { HeroRouteRegistry } = load(
    'lib/hero/routes.ts',
    {
      './constants': { HERO_GALLERY_ANCHOR_SELECTOR: '[data-image-hero-gallery-anchor]' },
      './dom': domReal,
    },
    {
      window,
      document: { createElement: () => makeNode('shield'), activeElement: null },
      HTMLElement: Object,
    },
  );

  const galleryScroller = makeNode('app-main');
  const galleryAnchor = makeNode('gallery-anchor');
  galleryScroller.appendChild(galleryAnchor);

  const overlay = makeNode('overlay');
  const floatingBack = makeNode('floating-back');
  const finalImg = makeNode('final-img');
  const zoomBtn = makeNode('zoom-btn');
  const nestedBack = makeNode('nested-back');
  let queryCount = 0;
  overlay.querySelectorAll = (selector) => {
    queryCount += 1;
    assert.ok(selector.includes('.pointer-events-auto'));
    assert.ok(selector.includes('.image-detail-back'));
    assert.ok(selector.includes('.image-detail-final'));
    return [floatingBack, finalImg, zoomBtn, nestedBack];
  };

  const registry = new HeroRouteRegistry(() => {});
  const route = registry.register(
    {
      surfaceId: 's-close',
      imageId: 5,
      overlay,
      scroller: makeNode('route-scroller'),
      content: makeNode('content'),
      surface: makeNode('surface'),
      floatingBack,
      target: null,
      previewPaintable: true,
      resolvedWithoutMedia: false,
    },
    '/pic/5',
  );

  // 1. Normal close: applyInert on Frame 2 keeps shield mounted and skips route.overlay pointer-events mutation.
  const freeze = registry.freeze(route, Symbol('close'), {
    deferInert: true,
    scrollPlane: {
      anchor: galleryAnchor,
      scroller: galleryScroller,
      viewportWidth: 411,
      viewportHeight: 763,
      maxScrollTop: 2000,
    },
    onShieldTap: () => {},
    shieldFallbackMs: 360,
  });

  assert.equal(galleryAnchor.children.length, 1, 'close-shield mounts inside .image-hero-gallery-anchor');
  assert.equal(galleryScroller.children.length, 1, '#app-main child list stays untouched');
  assert.equal(galleryAnchor.children[0].hasAttribute('data-image-hero-close-shield'), true);
  assert.match(galleryAnchor.children[0].style.cssText, /position:absolute/);
  assert.match(galleryAnchor.children[0].style.cssText, /height:2763px/);

  freeze.applyInert();
  assert.equal(galleryAnchor.children[0].removed, undefined, 'close-shield stays mounted through normal flight');
  assert.equal(overlay.getAttribute('aria-hidden'), 'true');
  assert.equal(overlay.style.pointerEvents, '', 'Frame 2 must NOT mutate inherited pointerEvents on route.overlay');
  assert.equal(floatingBack.style.pointerEvents, 'none');
  assert.equal(queryCount, 0, 'Frame 2 must not scan route.overlay descendants');

  freeze.release();
  assert.equal(galleryAnchor.children[0].removed, true, 'normal teardown removes close-shield');
  assert.equal(overlay.style.pointerEvents, '');
  assert.equal(floatingBack.style.pointerEvents, '');
  assert.equal(clock.timers.size, 0);

  // 2. Paused/long close exceeding shieldFallbackMs: drops shield and leases pointer-events directly.
  const freeze2 = registry.freeze(route, Symbol('close-fallback'), {
    deferInert: true,
    scrollPlane: {
      anchor: galleryAnchor,
      scroller: galleryScroller,
      viewportWidth: 411,
      viewportHeight: 763,
      maxScrollTop: 2000,
    },
    onShieldTap: () => {},
    shieldFallbackMs: 360,
  });
  freeze2.applyInert();
  clock.advanceTo(clock.now + 360);
  assert.equal(galleryAnchor.children[1].removed, true, 'fallback removes close-shield after flight duration');
  assert.equal(overlay.style.pointerEvents, 'none');
  assert.equal(floatingBack.style.pointerEvents, 'none');
  assert.equal(finalImg.style.pointerEvents, 'none');
  assert.equal(zoomBtn.style.pointerEvents, 'none');
  assert.equal(nestedBack.style.pointerEvents, 'none');

  freeze2.release();
  assert.equal(overlay.style.pointerEvents, '');
  assert.equal(floatingBack.style.pointerEvents, '');
  assert.equal(finalImg.style.pointerEvents, '');
  assert.equal(zoomBtn.style.pointerEvents, '');
  assert.equal(nestedBack.style.pointerEvents, '');
});

test('flight-first runOpening defers router.push until motion.landed + quiet scroll, budgets follow, and skips push on reversal', async (t) => {
  const clock = transferClock();
  const window = Object.assign(new Scroller(), {
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    requestAnimationFrame: clock.requestAnimationFrame,
    cancelAnimationFrame: clock.cancelAnimationFrame,
    location: { pathname: '/', search: '', href: 'http://localhost/' },
    innerWidth: 411,
    innerHeight: 763,
  });
  const makeEl = (extra = {}) => {
    const attrs = new Map();
    return Object.assign(
      new EventTarget(),
      {
        isConnected: true,
        style: { visibility: '', pointerEvents: '', willChange: '' },
        dataset: {},
        classList: { contains: () => false },
        setAttribute(k, v) {
          attrs.set(k, v);
        },
        getAttribute(k) {
          return attrs.get(k) ?? null;
        },
        hasAttribute(k) {
          return attrs.has(k);
        },
        removeAttribute(k) {
          attrs.delete(k);
        },
        toggleAttribute(k, force) {
          if (force) attrs.set(k, '');
          else attrs.delete(k);
        },
        contains: () => false,
        querySelector: () => null,
        querySelectorAll: () => [],
      },
      extra,
    );
  };

  const slotPage = makeEl({ classList: { contains: (c) => c === 'os-slot-page' } });
  const appMain = makeEl({
    parentElement: slotPage,
    matches: (sel) => sel === '[data-image-detail-background]',
  });
  const bgVisual = makeEl({ parentElement: appMain });
  const document = Object.assign(new EventTarget(), {
    visibilityState: 'visible',
    documentElement: makeEl(),
    querySelector: (sel) => (sel === '[data-image-detail-background]' ? appMain : null),
  });
  const globals = {
    window,
    document,
    performance: clock.performance,
    requestAnimationFrame: clock.requestAnimationFrame,
    cancelAnimationFrame: clock.cancelAnimationFrame,
    HTMLElement: Object,
  };

  const domReal = load(
    'lib/hero/dom.ts',
    {
      './constants': {
        HERO_BACKGROUND_SELECTOR: '[data-image-detail-background]',
        HERO_BACKGROUND_VISUAL_SELECTOR: '[data-image-detail-background-visual]',
        HERO_UNCLIP_SELECTOR: '[data-image-detail-unclip]',
      },
    },
    globals,
  );
  const domMock = {
    ...domReal,
    findImageHeroThumbnail: () => null,
    getHeroBackgroundVisual: () => bgVisual,
    getHeroCornerRadius: () => 12,
    getHeroRect: () => ({ left: 10, top: 20, width: 160, height: 120 }),
    getHeroRectWithoutAncestorTransform: () => ({ left: 10, top: 20, width: 160, height: 120 }),
    getHeroRestingDetailRect: () => ({ left: 0, top: 60, width: 411, height: 300 }),
    getVisualMedia: () => null,
    isHeroThumbnailInView: () => true,
    leaseHeroCardChrome: () => ({ release() {} }),
    leaseHeroVisibility: () => ({ release() {} }),
  };

  const rt = { ...load('lib/hero/runtime.ts', {}, globals), bindImageHeroEngine() {} };
  const scheduler = load('lib/hero/scheduler.ts', {}, globals).heroFrameScheduler;
  const input = load('lib/hero/input.ts', {}, globals);
  input.initializeHeroInput();
  const sessionHelpers = load('lib/hero/session.ts', { './scheduler': { heroFrameScheduler: scheduler } }, globals);
  const sealCalls = [];
  const routesDep = {
    HeroRouteRegistry: class {
      currentEpoch = 1;
      list = [];
      values() {
        return this.list;
      }
      register(reg, href) {
        const r = { ...reg, epoch: ++this.currentEpoch, href };
        this.list.push(r);
        return r;
      }
      unregister(r) {
        this.list = this.list.filter((item) => item !== r);
      }
      seal(route, owner, options) {
        sealCalls.push({ route, owner, options });
      }
      sealAllExcept() {}
      bumpEpoch() {
        this.currentEpoch += 1;
      }
      findForSession() {
        return null;
      }
      findByImage() {
        return null;
      }
    },
  };

  let resolveLanded;
  let motionReleased = 0;
  let motionDisposed = 0;
  class FakeMotion {
    landed = new Promise((resolve) => {
      resolveLanded = resolve;
    });
    flight = { layer: makeEl(), image: makeEl(), plane: { viewportWidth: 411, viewportHeight: 763 } };
    release() {
      motionReleased += 1;
      bgVisual.style.willChange = 'transform';
    }
    dispose() {
      motionDisposed += 1;
      bgVisual.style.willChange = '';
    }
    measurePose() {
      return { rect: { left: 0, top: 0, width: 160, height: 120 }, radius: 12, elapsed: 0, speed: 0 };
    }
    readReverseInputs() {
      return {};
    }
    reverse() {
      return Promise.resolve();
    }
  }

  const historyDep = {
    imageHeroHistory: {
      initialize: () => () => {},
      createRecord: (snapshot, background, detailHref, id) => ({
        token: `tok-${id}`,
        imageId: snapshot.image.id,
        snapshot,
        background,
        detailHref,
      }),
      remember() {},
      claim: () => true,
      currentMarker: () => null,
      currentRole: () => null,
      recordForToken: () => null,
      isGuard: () => false,
      ensureBackground: async () => true,
      runAfterPopDispatch: (fn) => fn(),
    },
    currentHeroHref: () => '/',
    normalizeHeroHref: (href) => href,
  };
  const constantsDep = {
    HERO_ARM_TTL_MS: 1200,
    HERO_DETAIL_ROUTE_TIMEOUT_MS: 30000,
    HERO_HANDOFF_FOLLOW_MAX_MS: 1500,
    HERO_HANDOFF_SCROLL_DEFER_MAX_MS: 600,
    HERO_HANDOFF_SCROLL_QUIET_MS: 120,
    HERO_LANDED_ROUTE_DEFER_MAX_MS: 400,
    HERO_INPUT_TRANSFER_MAX_MS,
    HERO_INPUT_TRANSFER_QUIET_MS: 320,
    HERO_ROUTE_TIMEOUT_MS,
    HERO_BACKGROUND_SELECTOR: '[data-image-detail-background]',
    SNAPSHOT_TTL: 10000,
  };
  const dependencies = {
    './constants': constantsDep,
    './dom': domMock,
    './flight': {
      createHeroFlight: () => ({
        layer: makeEl(),
        flyer: makeEl(),
        image: makeEl(),
        plane: { viewportWidth: 411, viewportHeight: 763, scrollTop: 0, scrollLeft: 0 },
        release() {},
      }),
    },
    './follow': { canFollowHeroScroll: () => false, followHeroScroll: () => null },
    './frameCache': { captureHeroFrame: () => null, isHeroFrameAlive: () => true },
    './geometry': { heroRectsEqual: () => true, releaseSpeedAlong: () => 0 },
    './gestures': { bindHeroDismissGesture: () => () => {} },
    './history': historyDep,
    './input': input,
    './motion': {
      clearInactiveHeroBackground: (el) => {
        if (el) el.style.willChange = '';
      },
      HeroMotion: FakeMotion,
      holdHeroMotion: (build) => build(),
      readHeroBackgroundAmount: () => 0,
      readHeroOverlayOpacities: () => null,
    },
    './plane': { getGalleryScrollPlane: () => null },
    './probe': { heroProbeMark() {}, heroProbeDisabled: () => false },
    './pull': {
      HeroPullSurface: class {
        dispose() {}
        cancelSettle() {}
        releaseOffset() {}
        reset() {}
        prime() {}
      },
    },
    './routes': routesDep,
    './runtime': rt,
    './scheduler': { heroFrameScheduler: scheduler },
    './scroll': {
      HeroScrollContinuity: class {
        replacePeers() {}
        stopReturnInput() {}
        setInputTarget() {}
        release() {}
      },
    },
    './scrollBridge': {
      createOpeningScrollBridge: () => ({ release() {}, returnToGallery() {} }),
      getOpeningPlane: () => ({ viewportWidth: 411, viewportHeight: 763, scrollTop: 0, scrollLeft: 0 }),
      readOpeningScroll: () => null,
    },
    './session': sessionHelpers,
    './stepSync': load(
      'lib/hero/stepSync.ts',
      { './history': historyDep, './runtime': rt, './session': sessionHelpers },
      globals,
    ),
    './backgroundScroll': load(
      'lib/hero/backgroundScroll.ts',
      { './constants': constantsDep, './history': historyDep },
      globals,
    ),
    './upgrade': { watchImageHeroFlightUpgrade: () => () => {} },
    '@/lib/afterFirstFrame': load('lib/afterFirstFrame.ts', {}, globals),
    '@/lib/appearance': { motionTier: () => 'standard' },
    '@/lib/constants': { LS_KEYS },
    '@/lib/ime': ime,
    '@/lib/imageSequence': { revealInImageSequence: async () => false },
  };
  dependencies['./sessionTypes'] = load('lib/hero/sessionTypes.ts', dependencies, globals);
  dependencies['./armedOpen'] = load('lib/hero/armedOpen.ts', dependencies, globals);
  dependencies['./viewportReaim'] = load('lib/hero/viewportReaim.ts', dependencies, globals);
  dependencies['./openingAdoption'] = load('lib/hero/openingAdoption.ts', dependencies, globals);
  dependencies['./openingFlow'] = load('lib/hero/openingFlow.ts', dependencies, globals);
  dependencies['./closingFlow'] = load('lib/hero/closingFlow.ts', dependencies, globals);
  dependencies['./historyReconcile'] = load('lib/hero/historyReconcile.ts', dependencies, globals);
  const { HeroController } = load('lib/hero/controller.ts', dependencies, globals);
  const controller = new HeroController();
  t.after(() => {
    controller.destroy();
    window.dispatchEvent(new Event('blur'));
  });

  const source = makeEl();
  const snapshot = {
    image: { id: 77 },
    previewSrc: '/p.jpg',
    previewFrame: { pixels: 100 },
    sourceKey: 'card:77',
    sourceRect: { left: 10, top: 20, width: 160, height: 120 },
    mediaType: 'image',
    canAnimate: true,
    createdAt: Date.now(),
  };

  // 1. Arming pre-promotes background visual; disarm / TTL releases it cleanly (0 leak in gallery-idle).
  assert.equal(controller.armOpen(snapshot, source, 'touch'), true);
  assert.equal(bgVisual.style.willChange, 'transform', 'armOpen pre-promotes background visual');
  controller.disarmOpen();
  assert.equal(bgVisual.style.willChange, '', 'disarmOpen releases background willChange');

  assert.equal(controller.armOpen(snapshot, source, 'touch'), true);
  assert.equal(bgVisual.style.willChange, 'transform');
  await clock.advanceTo(clock.now + 1300);
  assert.equal(bgVisual.style.willChange, '', 'TTL expiry releases background willChange');

  // 2. Armed open hands willChange cleanly to HeroMotion, and defers router.push until motion.landed + quiet/400ms.
  assert.equal(controller.armOpen(snapshot, source, 'touch'), true);
  const stageOverlay = makeEl();
  const stageScroller = makeEl();
  const unregisterStage = controller.registerStage(controller.armed.id, {
    overlay: stageOverlay,
    scroller: stageScroller,
    content: makeEl(),
    surface: makeEl(),
    floatingBack: null,
    target: makeEl(),
    anchor: makeEl(),
  });
  const pushed = [];
  controller.requestOpen({
    snapshot,
    source,
    detailHref: '/pic/77',
    background: { pathname: '/', search: '' },
    navigation: {
      push: (href) => pushed.push(href),
      replace() {},
    },
  });
  assert.equal(motionReleased, 1, 'prepared armed flight releases synchronously');
  assert.equal(bgVisual.style.willChange, 'transform', 'background remains promoted after launch handoff');
  await clock.frame();
  await clock.advanceTo(clock.now + 100);
  assert.deepEqual(pushed, [], 'router.push must NOT run during opening.flight');

  // Registering a route while opening foreground is active seals with { omitInert: true }.
  const routeEl = makeEl();
  const unregisterRoute = controller.registerRoute({
    surfaceId: 's-open-77',
    imageId: 77,
    overlay: routeEl,
    scroller: makeEl(),
    content: makeEl(),
    surface: makeEl(),
    floatingBack: null,
    target: makeEl(),
    previewPaintable: false,
    resolvedWithoutMedia: false,
  });
  assert.equal(sealCalls.at(-1)?.options?.omitInert, true, 'opening route seal omits inert completely');
  unregisterRoute();

  // Simulate active wheel/touch when flight lands: router.push waits up to HERO_LANDED_ROUTE_DEFER_MAX_MS (400ms).
  window.dispatchEvent(Object.assign(new Event('pointerdown'), { pointerType: 'touch', pointerId: 3 }));
  resolveLanded();
  await clock.flush();
  assert.equal(controller.runtime.phase, 'opening.landed');
  assert.deepEqual(pushed, [], 'active scroll defers router.push past opening.landed');
  await clock.advanceTo(clock.now + 350);
  assert.deepEqual(pushed, [], 'still deferred before 400ms ceiling');
  await clock.advanceTo(clock.now + 60);
  assert.deepEqual(pushed, ['/pic/77'], 'router.push fires once 400ms defer ceiling expires');

  // Reversing opening marks stage.scroller pointerEvents=none directly via syncLeaving.
  const reversingPromise = controller.reverseOpening(controller.foreground, false);
  assert.equal(stageScroller.style.pointerEvents, 'none', 'reversing stage scroller gets direct pointerEvents lease');
  window.dispatchEvent(Object.assign(new Event('pointerup'), { pointerType: 'touch', pointerId: 3 }));
  await clock.flush();
  await reversingPromise;
  // Unmounting the Stage on `EMPTY_STAGE` releases `retainedStageVisuals` and restores inline styles.
  unregisterStage();
  assert.equal(stageScroller.style.pointerEvents, '', 'stage scroller pointerEvents restores once Stage unmounts');
  assert.equal(bgVisual.style.willChange, '', 'gallery-idle leaves zero will-change on background');
  assert.ok(motionDisposed >= 1);

  // 3. Mid-flight reversal before motion.landed never calls router.push and clears armed background willChange.
  const midFlightPushed = [];
  assert.equal(controller.armOpen(snapshot, source, 'touch'), true);
  assert.equal(bgVisual.style.willChange, 'transform');
  const unregisterStage2 = controller.registerStage(controller.armed.id, {
    overlay: stageOverlay,
    scroller: stageScroller,
    content: makeEl(),
    surface: makeEl(),
    floatingBack: null,
    target: makeEl(),
    anchor: makeEl(),
  });
  controller.requestOpen({
    snapshot,
    source,
    detailHref: '/pic/77',
    background: { pathname: '/', search: '' },
    navigation: {
      push: (href) => midFlightPushed.push(href),
      replace() {},
    },
  });
  await controller.reverseOpening(controller.foreground, false);
  unregisterStage2();
  assert.deepEqual(midFlightPushed, [], 'mid-flight reversal never calls router.push');
  assert.equal(bgVisual.style.willChange, '', 'mid-flight reversal clears background willChange');
  assert.equal(stageScroller.style.pointerEvents, '', 'second stage scroller restores cleanly');

  // 4. closing.flight marks .os-slot-page (not #app-main) with data-image-hero-closing="true" and clears immediately.
  const closingSession = { id: 99, kind: 'closing', snapshot };
  controller.foreground = closingSession;
  controller.setPhase('closing.flight', closingSession, { pathname: '/', search: '' }, 77);
  assert.equal(appMain.hasAttribute('data-image-hero-closing'), false);
  assert.equal(slotPage.getAttribute('data-image-hero-closing'), 'true');
  controller.foreground = null;
  controller.setPhase('gallery-idle', null, null, null);
  assert.equal(appMain.hasAttribute('data-image-hero-closing'), false);
  assert.equal(slotPage.hasAttribute('data-image-hero-closing'), false);
});

test('gallery intents warm only shared code until a picture is chosen', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync('lib/useHero.ts', 'utf8');
  assert.doesNotMatch(src, /onPointerEnter:|onFocus:|scheduleIntent|prefetch[?][.]/);
  assert.doesNotMatch(src.slice(0, src.indexOf('export function useHeroLink')), /prefetchRoutePayload[(]/);
  assert.match(src, /prefetchRoutePayload[(]href[)];/);
  assert.doesNotMatch(src, /warmDetailFinal|watchDetailFinalProbe|new Image[(]/);
  assert.match(src, /event[.]pointerType === 'mouse' && !isScrollMoving[(][)]/);
  assert.match(src, /const activateOnRelease = .*\{\s*warmSelection[(][)];/);
});

test('HeroPullSurface.prime background will-change lease hands off cleanly and does not clobber active flights', async () => {
  const constants = await import('@/lib/hero/constants.ts');
  const geometry = await import('@/lib/hero/geometry.ts');
  const progress = await import('@/lib/hero/progress.ts');
  const dom = load('lib/hero/dom.ts', { './constants': constants }, {});

  const makeNode = (extra = {}) => ({
    isConnected: true,
    dataset: {},
    style: { transform: '', transformOrigin: '', willChange: '', opacity: '' },
    contains: () => false,
    closest: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    ...extra,
  });

  const background = makeNode({ parentElement: { scrollTop: 0, clientHeight: 800 } });
  const slot = makeNode();
  const scroller = makeNode({ closest: (sel) => (sel === '.os-detail-slot' ? slot : null) });
  const overlay = makeNode({
    querySelector: (sel) => (sel === '.image-detail-overlay-scroll' ? scroller : null),
  });

  class FakeMutationObserver {
    observe() {}
    disconnect() {}
  }

  const { HeroPullSurface, createPullSample } = load(
    'lib/hero/pull.ts',
    {
      './constants': constants,
      './backgroundTrack': {
        trackHeroBackgroundAnimation() {},
        untrackHeroBackgroundAnimation() {},
      },
      './dom': {
        getHeroBackgroundVisual: () => background,
        leaseInlineStyles: dom.leaseInlineStyles,
      },
      './geometry': geometry,
      './progress': progress,
      '@/lib/appearance': { motionScale: () => 1, motionTier: () => 'standard' },
      '@/lib/sampledAnimation': sampling,
      '@/lib/utils': utils,
      './probe': { heroProbeMark() {} },
    },
    {
      performance: { now: () => 1000 },
      MutationObserver: FakeMutationObserver,
    },
  );

  const pull = new HeroPullSurface({ overlay, floatingBack: null });

  // 1. Idle detail prime promotes background and releases cleanly on prime(false).
  pull.prime(true);
  assert.equal(background.style.willChange, 'transform');
  assert.equal(overlay.dataset.imageHeroPullReady, '');
  pull.prime(false);
  assert.equal(background.style.willChange, '');
  assert.equal(overlay.dataset.imageHeroPullReady, undefined);

  // 2. Idle detail prime -> begin() -> reset(true) hands off cleanly without stranding will-change.
  pull.prime(true);
  assert.equal(background.style.willChange, 'transform');
  pull.applyImmediate(createPullSample(40, 0));
  assert.equal(background.style.willChange, 'transform');
  pull.reset(true);
  assert.equal(background.style.willChange, '');

  // 3. When an active flight already holds will-change: transform, prime(true)+prime(false)
  // does not stack a stale baseline or demote the active flight on cancel.
  background.style.willChange = 'transform';
  pull.prime(true);
  assert.equal(background.style.willChange, 'transform');
  pull.prime(false);
  assert.equal(background.style.willChange, 'transform', 'cancel must not strip an active flight promotion');
  background.style.willChange = '';
  pull.dispose();
  assert.equal(background.style.willChange, '');
});

test('return corner 1-step peak-velocity switch lands exact on card and cancels cleanly across reverse, rebuild, finish, and dispose', async () => {
  const clock = transferClock();
  const constants = await import('@/lib/hero/constants.ts');
  const progress = await import('@/lib/hero/progress.ts');
  const spring = await import('@/lib/hero/spring.ts');
  const geometry = await import('@/lib/hero/geometry.ts');
  const domMod = await import('@/lib/hero/dom.ts');
  const planeMod = await import('@/lib/hero/plane.ts');
  const flightMod = await import('@/lib/hero/flight.ts');

  const base = { left: 0, top: 60, width: 364, height: 257 };
  const makePlane = () => ({
    anchor: { appendChild() {}, remove() {} },
    scroller: { scrollTop: 0, scrollLeft: 0, clientHeight: 800 },
    host: { element: {}, left: 0, top: 0, width: 411, height: 800 },
    originLeft: 0,
    originTop: 0,
    viewportWidth: 411,
    viewportHeight: 800,
    scrollLeft: 0,
    scrollTop: 0,
    maxScrollTop: 0,
  });

  // 1. Pure keyframe resolution checks: forward (no switch), Card A (skip < 1.5px), Card B (circular), cropped (elliptical).
  const makeFlight = (clipEl) => ({
    layer: { remove() {}, style: { transformOrigin: '' }, dataset: {}, contains: () => false },
    compensator: { style: { transform: '', willChange: '' } },
    flyer: { style: { transform: '' }, animate: null },
    clip: clipEl,
    image: { style: { transform: '' }, animate: null },
    plane: makePlane(),
    base,
    sourceRadius: 16,
    targetRadius: 16,
    release() {},
  });

  const dummyClip = { style: { borderRadius: '' } };
  const f = makeFlight(dummyClip);

  const forwardLeg = flightMod.createHeroLeg({
    from: { left: 10, top: 200, width: 185.7, height: 131.3 },
    to: base,
    fromRadius: 16,
    toRadius: 16,
    direction: 'forward',
    duration: 308,
    startedAt: 0,
    baseAspect: base.width / base.height,
  });
  const forwardKf = flightMod.buildFlightKeyframes(f, forwardLeg);
  assert.equal(forwardKf.clipStaticRadius, '16px');
  assert.equal(forwardKf.clipSwitch, null, 'forward leg never switches clip corner');

  // Card A (endScale ~ 1.04 x 1.02): delta < 1.5px -> skips switch.
  const cardALeg = flightMod.createHeroLeg({
    from: base,
    to: { left: 16, top: 120, width: 378.5, height: 262.1 },
    fromRadius: 16,
    toRadius: 16,
    direction: 'back',
    duration: 308,
    startedAt: 0,
    baseAspect: base.width / base.height,
  });
  const cardAKf = flightMod.buildFlightKeyframes(f, cardALeg);
  assert.equal(cardAKf.clipStaticRadius, '16px');
  assert.equal(cardAKf.clipSwitch, null, 'near-1:1 card skips corner switch completely');

  // Card B (endScale ~ 0.51 x 0.51, aspect mismatch <= 15%): circular switch at 18% duration (~55ms).
  const cardBLeg = flightMod.createHeroLeg({
    from: base,
    to: { left: 12, top: 300, width: 185.64, height: 131.07 },
    fromRadius: 16,
    toRadius: 16,
    direction: 'back',
    duration: 308,
    startedAt: 0,
    baseAspect: base.width / base.height,
  });
  const cardBKf = flightMod.buildFlightKeyframes(f, cardBLeg);
  assert.equal(cardBKf.clipStaticRadius, '16px', 'starts at takeoff radius with zero takeoff jump');
  assert.deepEqual(cardBKf.clipSwitch, { delayMs: 55, radius: '31.37px' });

  // Strongly cropped thumbnail (aspect mismatch > 15%): exact elliptical rx / ry.
  const croppedLeg = flightMod.createHeroLeg({
    from: base,
    to: { left: 12, top: 300, width: 182, height: 64.25 },
    fromRadius: 16,
    toRadius: 16,
    direction: 'back',
    duration: 308,
    startedAt: 0,
    baseAspect: base.width / base.height,
  });
  const croppedKf = flightMod.buildFlightKeyframes(f, croppedLeg);
  assert.equal(croppedKf.clipStaticRadius, '16px');
  assert.equal(croppedKf.clipSwitch?.delayMs, 55);
  assert.equal(croppedKf.clipSwitch?.radius, '32px / 64px');

  // 2. HeroMotion runtime lifecycle: timer fires once at t=55ms, and cancels on reverse/rebuild/finish/dispose.
  const makeAnim = (element, keyframes, options) => {
    let resolveFinished;
    let rejectFinished;
    const finished = new Promise((resolve, reject) => {
      resolveFinished = resolve;
      rejectFinished = reject;
    });
    finished.catch(() => {});
    return {
      element,
      keyframes,
      options,
      playState: 'running',
      startTime: clock.now,
      currentTime: 0,
      ready: Promise.resolve(),
      finished,
      play() {
        this.playState = 'running';
      },
      pause() {
        this.playState = 'paused';
      },
      cancel() {
        this.playState = 'idle';
        rejectFinished(new Error('cancelled'));
      },
      finish() {
        this.playState = 'finished';
        resolveFinished();
      },
    };
  };
  const makeAnimEl = () => {
    const el = {
      isConnected: true,
      style: { transform: '', transformOrigin: '', willChange: '', borderRadius: '' },
      animate(keyframes, options) {
        return makeAnim(el, keyframes, options);
      },
      querySelector: () => null,
      querySelectorAll: () => [],
      contains: () => false,
      remove() {},
      appendChild() {},
    };
    return el;
  };
  const motionGlobals = {
    window: { setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout },
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    performance: clock.performance,
    document: { documentElement: { hasAttribute: () => false } },
    getComputedStyle: () => ({ opacity: '1', transform: 'none' }),
  };
  const appearanceStub = { motionScale: () => 1, motionTier: () => 'standard', scaledMs: (ms) => ms };
  const containerTracks = load(
    'lib/hero/containerTracks.ts',
    { './constants': constants, './geometry': geometry, './progress': progress, './spring': spring },
    motionGlobals,
  );
  const overlayTracks = load(
    'lib/hero/overlayTracks.ts',
    {
      './constants': constants,
      './containerTracks': containerTracks,
      './progress': progress,
      '@/lib/appearance': appearanceStub,
      '@/lib/sampledAnimation': sampling,
    },
    motionGlobals,
  );
  const backgroundTrack = load(
    'lib/hero/backgroundTrack.ts',
    {
      './constants': constants,
      './containerTracks': containerTracks,
      './dom': domMod,
      './geometry': geometry,
      './progress': progress,
      '@/lib/appearance': appearanceStub,
      '@/lib/sampledAnimation': sampling,
      '@/lib/utils': utils,
    },
    motionGlobals,
  );
  const { HeroMotion } = load(
    'lib/hero/motion.ts',
    {
      './constants': constants,
      './geometry': geometry,
      './flight': flightMod,
      './plane': planeMod,
      './progress': progress,
      './containerTracks': containerTracks,
      './overlayTracks': overlayTracks,
      './backgroundTrack': backgroundTrack,
      './follow': { followHeroWindowScroll: () => null },
      './probe': { heroProbeMark() {} },
      '@/lib/appearance': appearanceStub,
      '@/lib/utils': utils,
    },
    motionGlobals,
  );

  const makeLiveFlight = () => ({
    ...makeFlight(makeAnimEl()),
    flyer: makeAnimEl(),
    image: makeAnimEl(),
  });

  // Back flight switches once at t=55ms; back -> forward reverse restores 16px and leaves no timer.
  const live1 = makeLiveFlight();
  const m1 = new HeroMotion({
    flight: live1,
    from: base,
    to: { left: 12, top: 300, width: 185.64, height: 131.07 },
    direction: 'back',
    background: null,
    overlay: null,
    floatingBack: null,
  });
  assert.equal(live1.clip.style.borderRadius, '16px');
  const switchDelay = Math.round(m1.getLegDuration() * 0.18);
  assert.ok(switchDelay > 0);
  clock.advanceTo(clock.now + switchDelay - 1);
  assert.equal(live1.clip.style.borderRadius, '16px', 'must not switch before 0.18 * duration');
  clock.advanceTo(clock.now + 2);
  assert.equal(live1.clip.style.borderRadius, '31.37px', 'switches at peak velocity to landing circular radius');
  assert.equal(clock.timers.size, 0);

  // Reversing back -> forward restores 16px immediately.
  const revPromise = m1.reverse(base);
  assert.equal(live1.clip.style.borderRadius, '16px', 'reversing back -> forward restores detail radius');
  assert.equal(clock.timers.size, 0);
  m1.dispose();
  await revPromise;

  // Dispose before t=55ms cancels timer so no stale radius write fires.
  const live2 = makeLiveFlight();
  const m2 = new HeroMotion({
    flight: live2,
    from: base,
    to: { left: 12, top: 300, width: 185.64, height: 131.07 },
    direction: 'back',
    background: null,
    overlay: null,
    floatingBack: null,
  });
  assert.equal(clock.timers.size, 1);
  m2.dispose();
  assert.equal(clock.timers.size, 0);
  clock.advanceTo(clock.now + 100);
  assert.equal(live2.clip.style.borderRadius, '16px', 'disposed motion must never fire stale corner timer');

  // Rebuild after switch updates directly to new landing radius without flashing back to 16px.
  const live3 = makeLiveFlight();
  const m3 = new HeroMotion({
    flight: live3,
    from: base,
    to: { left: 12, top: 300, width: 185.64, height: 131.07 },
    direction: 'back',
    background: null,
    overlay: null,
    floatingBack: null,
  });
  clock.advanceTo(clock.now + 60);
  assert.equal(live3.clip.style.borderRadius, '31.37px');
  m3.rebuild({ left: 12, top: 300, width: 145.6, height: 102.8 });
  assert.equal(live3.clip.style.borderRadius, '40.00px', 'rebuild after switch updates directly without flashing 16px');
  assert.equal(clock.timers.size, 0);
  m3.dispose();

  // finish() before t=55ms cancels timer and snaps directly to landing radius.
  const live4 = makeLiveFlight();
  const m4 = new HeroMotion({
    flight: live4,
    from: base,
    to: { left: 12, top: 300, width: 185.64, height: 131.07 },
    direction: 'back',
    background: null,
    overlay: null,
    floatingBack: null,
  });
  m4.finish();
  assert.equal(live4.clip.style.borderRadius, '31.37px', 'finish() lands on exact card corner radius');
  assert.equal(clock.timers.size, 0);
  m4.dispose();
});

test('repaintHeroFrame aliases upgraded canvas keys within 6x LRU cap and warmHeroDetailFinalFrame warms post-idle', async () => {
  const clock = transferClock();
  class FakeImage {
    constructor(src, naturalWidth, naturalHeight) {
      this.src = src;
      this.currentSrc = src;
      this.naturalWidth = naturalWidth;
      this.naturalHeight = naturalHeight;
      this.complete = true;
      this.isConnected = true;
      this.listeners = new Map();
    }
    getAttribute(name) {
      return name === 'src' ? this.src : null;
    }
    getBoundingClientRect() {
      return { top: 0, bottom: 200, left: 0, right: 200, width: 200, height: 200 };
    }
    addEventListener(type, fn) {
      this.listeners.set(type, fn);
    }
    removeEventListener(type, fn) {
      if (this.listeners.get(type) === fn) this.listeners.delete(type);
    }
  }
  let drawCount = 0;
  let canvasSeq = 0;
  const makeCanvas = () => {
    const id = ++canvasSeq;
    const listeners = new Map();
    const ctx = {
      imageSmoothingEnabled: true,
      imageSmoothingQuality: 'high',
      isContextLost: () => false,
      drawImage() {
        drawCount += 1;
      },
    };
    return {
      id,
      width: 0,
      height: 0,
      getContext: () => ctx,
      addEventListener(type, fn) {
        listeners.set(type, fn);
      },
      dispatch(type) {
        listeners.get(type)?.();
      },
      remove() {},
      removeAttribute() {},
      getAnimations: () => [],
    };
  };
  const idleCallbacks = [];
  const window = {
    innerWidth: 1000,
    innerHeight: 1000,
    devicePixelRatio: 2,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    requestIdleCallback(cb) {
      idleCallbacks.push(cb);
      return idleCallbacks.length;
    },
    cancelIdleCallback(id) {
      idleCallbacks[id - 1] = null;
    },
  };
  const globals = {
    window,
    document: { createElement: () => makeCanvas() },
    HTMLImageElement: FakeImage,
    requestAnimationFrame: clock.requestAnimationFrame,
    cancelAnimationFrame: clock.cancelAnimationFrame,
  };
  const frameCache = load(
    'lib/hero/frameCache.ts',
    {
      './constants': {
        HERO_FRAME_CACHE_LIMIT: 6,
        HERO_FRAME_MAX_DIMENSION: 1152,
        HERO_FRAME_MAX_DPR: 1.875,
        HERO_MAX_HEIGHT_DVH: 80,
      },
      './dom': {
        getMediaPixelSize: (m) =>
          m.complete && m.naturalWidth > 0 ? { width: m.naturalWidth, height: m.naturalHeight } : null,
        getVisualMedia: (el) => el,
        getVisualMediaSrc: (m) => m.currentSrc,
        isVolatileVisualMedia: () => false,
      },
      './input': {
        initializeHeroInput() {},
        isHeroInteractionQuiet: () => true,
        subscribeHeroInteraction: () => () => {},
      },
      '@/lib/utils': utils,
    },
    globals,
  );

  // 1. Capture card thumbnail -> lease primary canvas -> repaintHeroFrame from finalImg -> keeps both keys aliased.
  const cardImg = new FakeImage('https://cdn.test/card-400.jpg', 400, 300);
  const finalImg = new FakeImage('https://cdn.test/final-1280.jpg', 1280, 960);
  const cardAsset = frameCache.captureHeroFrame(cardImg);
  assert.ok(cardAsset);
  assert.equal(drawCount, 1);
  const lease1 = cardAsset.acquire();
  assert.equal(frameCache.repaintHeroFrame(lease1.canvas, finalImg), true);
  assert.equal(drawCount, 2);
  assert.equal(cardAsset.source, finalImg.currentSrc, 'upgraded asset updates its reported source');
  assert.ok(cardAsset.width > 400 && cardAsset.pixels === cardAsset.width * cardAsset.height);
  lease1.release(true);

  // Close Frame 1 capturing finalImg AND repeat opens capturing cardImg both hit the warm upgraded canvas.
  const closeAsset = frameCache.captureHeroFrame(finalImg);
  assert.equal(closeAsset, cardAsset, 'Close Frame 1 reuses the aliased upgraded FrameAsset');
  const reopenAsset = frameCache.captureHeroFrame(cardImg);
  assert.equal(reopenAsset, cardAsset, 'repeat open reuses the aliased upgraded FrameAsset');
  assert.equal(drawCount, 2, 'zero extra drawImage on Close Frame 1 or repeat-open cache hit');
  const closeLease = closeAsset.acquire();
  assert.equal(closeLease.canvas, lease1.canvas, 'reuses the exact already-GPU-uploaded primary canvas');
  closeLease.release(true);

  // 2. Five more full 1152x1152 frames fit beside the 2-key aliased asset under HERO_FRAME_CACHE_LIMIT=6
  //    and HERO_FRAME_CACHE_MAX_PIXELS = 1152 * 1152 * 6 (aliases are not double-counted).
  const fullImgs = Array.from({ length: 5 }, (_, i) => new FakeImage(`https://cdn.test/full-${i}.jpg`, 1152, 1152));
  const fullAssets = fullImgs.map((img) => frameCache.captureHeroFrame(img));
  assert.equal(drawCount, 7);
  assert.equal(fullAssets[0].pixels, 1152 * 1152);
  assert.equal(frameCache.captureHeroFrame(finalImg), cardAsset, 'aliased asset stays cached at 6 full frames');
  for (let i = 0; i < fullImgs.length; i += 1) {
    assert.equal(frameCache.captureHeroFrame(fullImgs[i]), fullAssets[i], `full frame #${i} stays resident`);
  }
  assert.equal(drawCount, 7, 'zero evictions across 6 distinct full-size canvases');

  // Adding a 7th full-size canvas evicts the oldest distinct asset (including all aliases).
  const seventhImg = new FakeImage('https://cdn.test/full-6.jpg', 1152, 1152);
  const seventhAsset = frameCache.captureHeroFrame(seventhImg);
  assert.ok(seventhAsset);
  assert.equal(drawCount, 8);
  const recappedCard = frameCache.captureHeroFrame(cardImg);
  assert.notEqual(recappedCard, cardAsset, 'eviction dropped oldest aliased asset');
  assert.equal(drawCount, 9);

  // Context loss removes all aliased keys for the lost primary canvas.
  const lostCard = new FakeImage('https://cdn.test/lost-card.jpg', 400, 300);
  const lostFinal = new FakeImage('https://cdn.test/lost-final.jpg', 1280, 960);
  const lostAsset = frameCache.captureHeroFrame(lostCard);
  const lostLease = lostAsset.acquire();
  assert.equal(frameCache.repaintHeroFrame(lostLease.canvas, lostFinal), true);
  lostLease.release(true);
  lostLease.canvas.dispatch('contextlost');
  assert.equal(frameCache.isHeroFrameAlive(lostAsset), false);
  const drawsBeforeReload = drawCount;
  assert.notEqual(frameCache.captureHeroFrame(lostCard), lostAsset);
  assert.notEqual(frameCache.captureHeroFrame(lostFinal), lostAsset);
  assert.equal(drawCount, drawsBeforeReload + 2, 'contextlost purges every alias');

  // 3. warmHeroDetailFinalFrame waits 4 frames + idle slice before warming an uncached JPEG final image.
  const uncachedFinal = new FakeImage('https://cdn.test/uncached-1000.jpg', 1000, 750);
  const routeTarget = {
    isConnected: true,
    querySelector: (sel) => (sel === 'img.image-detail-final' ? uncachedFinal : null),
  };
  let active = true;
  const drawsBeforeWarm = drawCount;
  const stopWarm = frameCache.warmHeroDetailFinalFrame(routeTarget, () => active);
  await clock.frame();
  await clock.frame();
  await clock.frame();
  assert.equal(drawCount, drawsBeforeWarm, 'must stay off detail-idle settle tail frames');
  await clock.frame();
  assert.equal(idleCallbacks.length, 1, 'schedules idle warm after settle tail');
  idleCallbacks.shift()?.();
  assert.equal(drawCount, drawsBeforeWarm + 1, 'warms uncached JPEG final image during post-settle idle slice');
  // Subsequent close hits cache with 0 draws.
  frameCache.captureHeroFrame(uncachedFinal);
  assert.equal(drawCount, drawsBeforeWarm + 1);
  stopWarm();

  // warmImageHeroFrame also actively warms decoded gallery JPEG cards post-idle.
  const galleryCard = new FakeImage('https://cdn.test/gallery-card.jpg', 400, 300);
  const stopGalleryWarm = frameCache.warmImageHeroFrame(galleryCard);
  assert.equal(idleCallbacks.length, 1, 'schedules idle warm for decoded gallery JPEG');
  idleCallbacks.shift()?.();
  assert.equal(drawCount, drawsBeforeWarm + 2, 'warms gallery card into canvas cache');
  frameCache.captureHeroFrame(galleryCard);
  assert.equal(drawCount, drawsBeforeWarm + 2);
  stopGalleryWarm();

  // Cancels cleanly if active becomes false before settle tail ends.
  const uncachedFinal2 = new FakeImage('https://cdn.test/uncached-2.jpg', 1000, 750);
  const routeTarget2 = {
    isConnected: true,
    querySelector: () => uncachedFinal2,
  };
  active = false;
  frameCache.warmHeroDetailFinalFrame(routeTarget2, () => active);
  await clock.frame();
  assert.equal(idleCallbacks.length, 0);
  assert.equal(drawCount, drawsBeforeWarm + 2);
});

test('bindHeroDismissGesture primes on eligible pointerdown after reads, clears on tap/cancel, and avoids pre-commit writes', () => {
  const constants = {
    DISMISS_DISTANCE_PX: 120,
    DISMISS_MIN_FLING_DISTANCE_PX: 48,
    DISMISS_VELOCITY_PX_PER_MS: 0.5,
    DISMISS_RETREAT_VELOCITY_PX_PER_MS: 0.25,
    DRAG_ACTIVATION_PX: 6,
    MEDIA: { anyPointerCoarse: '(any-pointer: coarse)' },
    TOUCH_AXIS_LOCK_PX: 6,
  };
  const win = Object.assign(new EventTarget(), {
    setTimeout,
    clearTimeout,
    matchMedia: () => ({ matches: true }),
  });
  const docEl = { dataset: {} };
  let now = 100;
  const globals = {
    window: win,
    document: { documentElement: docEl },
    performance: { now: () => now },
    CSS: { supports: () => true },
    requestAnimationFrame: (cb) => {
      cb(16);
      return 1;
    },
    cancelAnimationFrame() {},
  };
  const { bindHeroDismissGesture } = load(
    'lib/hero/gestures.ts',
    {
      './constants': constants,
      './velocity': load('lib/hero/velocity.ts', {}, globals),
      './pull': {
        createPullSample: (y, x) => ({ raw: y, rawX: x, distance: y, x, opacity: 1, backgroundAmount: 0 }),
        PULL_REST: { raw: 0, rawX: 0, distance: 0, x: 0, opacity: 1, backgroundAmount: 0 },
      },
      './scheduler': {
        heroFrameScheduler: {
          request: (_o, { read, write }) => write(read()),
          cancel() {},
          settled: () => Promise.resolve(),
        },
      },
      './input': { noteHeroInteraction() {} },
    },
    globals,
  );

  const trace = [];
  let gestureStateDuringCommit = null;
  let resolveCommit = () => {};
  const scroller = Object.assign(new EventTarget(), {
    style: { touchAction: '' },
    classList: { contains: () => false },
    getBoundingClientRect: () => {
      trace.push('read:bounds');
      return { left: 0, top: 0, right: 400, bottom: 800 };
    },
  });
  Object.defineProperty(scroller, 'scrollTop', {
    get() {
      trace.push('read:scrollTop');
      return 0;
    },
  });
  const release = bindHeroDismissGesture({
    target: scroller,
    scroller,
    initialScrollTop: 0,
    canStart: () => true,
    onPull: () => trace.push('pull'),
    onCancel: () => trace.push('cancel'),
    onCommit: () => {
      gestureStateDuringCommit = docEl.dataset.imageHeroDismissGesture;
      trace.push('commit');
      return new Promise((resolve) => {
        resolveCommit = resolve;
      });
    },
    onCandidate: (ready) => trace.push(`candidate:${ready}`),
  });

  const makePointer = (type, { timeStamp, cancelable = false, ...rest }) => {
    const ev = Object.assign(new Event(type, { cancelable }), rest);
    Object.defineProperty(ev, 'timeStamp', { value: timeStamp });
    return ev;
  };

  // Case 1: Eligible touch pointerdown reads scrollTop + bounds before priming candidate layers;
  // a fast first move crossing TOUCH_AXIS_LOCK_PX (dy = 14) reads scrollTop without re-priming.
  scroller.dispatchEvent(
    makePointer('pointerdown', {
      pointerType: 'touch',
      isPrimary: true,
      pointerId: 1,
      clientX: 200,
      clientY: 100,
      timeStamp: 100,
    }),
  );
  assert.deepEqual(
    trace,
    ['read:scrollTop', 'read:bounds', 'candidate:true'],
    'pointerdown must read geometry before calling onCandidate(true)',
  );
  trace.length = 0;
  now = 116;
  win.dispatchEvent(
    makePointer('pointermove', {
      cancelable: true,
      pointerId: 1,
      clientX: 200,
      clientY: 114,
      timeStamp: 116,
    }),
  );
  assert.equal(trace[0], 'read:scrollTop');
  assert.equal(trace.includes('candidate:true'), false, 'claim move must not re-prime');

  // Releasing past dismiss distance must neither call onCandidate(false) nor flip <html> to
  // 'dismissing' before onCommit runs synchronously.
  trace.length = 0;
  now = 140;
  win.dispatchEvent(
    makePointer('pointermove', {
      cancelable: true,
      pointerId: 1,
      clientX: 200,
      clientY: 260,
      timeStamp: 140,
    }),
  );
  trace.length = 0;
  now = 156;
  win.dispatchEvent(
    makePointer('pointerup', {
      cancelable: true,
      pointerId: 1,
      clientX: 200,
      clientY: 260,
      timeStamp: 156,
    }),
  );
  assert.equal(trace.includes('candidate:false'), false, 'committed drag lets pull.reset() clear pull-ready');
  assert.equal(gestureStateDuringCommit, 'dragging', 'onCommit runs before mutating <html> to dismissing');
  assert.equal(docEl.dataset.imageHeroDismissGesture, 'dismissing', 'dismissing state publishes after commit starts');
  resolveCommit();

  // Case 2: Tap without drag (and pre-drag cancel) immediately clears candidate prime.
  trace.length = 0;
  scroller.dispatchEvent(
    makePointer('pointerdown', {
      pointerType: 'touch',
      isPrimary: true,
      pointerId: 2,
      clientX: 200,
      clientY: 100,
      timeStamp: 200,
    }),
  );
  assert.ok(trace.includes('candidate:true'));
  win.dispatchEvent(
    makePointer('pointerup', {
      cancelable: true,
      pointerId: 2,
      clientX: 200,
      clientY: 101,
      timeStamp: 220,
    }),
  );
  assert.ok(trace.includes('candidate:false'), 'tap releases candidate prime immediately');

  // Case 3: Horizontal swipe failing dragStillValid immediately clears candidate prime.
  trace.length = 0;
  scroller.dispatchEvent(
    makePointer('pointerdown', {
      pointerType: 'touch',
      isPrimary: true,
      pointerId: 3,
      clientX: 200,
      clientY: 100,
      timeStamp: 250,
    }),
  );
  win.dispatchEvent(
    makePointer('pointermove', {
      cancelable: true,
      pointerId: 3,
      clientX: 220,
      clientY: 102,
      timeStamp: 266,
    }),
  );
  assert.ok(trace.includes('candidate:false'), 'rejected axis clears candidate prime');
  release();
});

test('routes.seal({ omitInert: true }) hides, blurs, and sets aria-hidden without ever applying inert', async () => {
  const clock = transferClock();
  const window = { setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout };
  let blurred = false;
  const activeChild = {
    blur() {
      blurred = true;
    },
  };
  const makeEl = () => {
    const attrs = new Map();
    return {
      isConnected: true,
      style: { visibility: '', pointerEvents: '' },
      dataset: {},
      setAttribute(k, v) {
        attrs.set(k, v);
      },
      getAttribute(k) {
        return attrs.get(k) ?? null;
      },
      hasAttribute(k) {
        return attrs.has(k);
      },
      removeAttribute(k) {
        attrs.delete(k);
      },
      contains: (node) => node === activeChild,
    };
  };
  const domReal = load(
    'lib/hero/dom.ts',
    {
      './constants': {
        HERO_BACKGROUND_SELECTOR: '[data-image-detail-background]',
        HERO_BACKGROUND_VISUAL_SELECTOR: '[data-image-detail-background-visual]',
        HERO_UNCLIP_SELECTOR: '[data-image-detail-unclip]',
      },
    },
    { window },
  );
  const { HeroRouteRegistry } = load(
    'lib/hero/routes.ts',
    {
      './constants': { HERO_GALLERY_ANCHOR_SELECTOR: '[data-image-hero-gallery-anchor]' },
      './dom': domReal,
    },
    {
      window,
      document: { activeElement: activeChild },
      HTMLElement: Object,
      requestAnimationFrame: clock.requestAnimationFrame,
      cancelAnimationFrame: clock.cancelAnimationFrame,
    },
  );
  const registry = new HeroRouteRegistry(() => {});
  const overlay = makeEl();
  const route = registry.register(
    {
      surfaceId: 's-open-omit',
      imageId: 12,
      overlay,
      scroller: makeEl(),
      content: makeEl(),
      surface: makeEl(),
      floatingBack: null,
      target: null,
      previewPaintable: true,
      resolvedWithoutMedia: false,
    },
    '/pic/12',
  );
  const owner = Symbol('open');
  registry.seal(route, owner, { omitInert: true });
  assert.equal(blurred, true);
  assert.equal(overlay.style.visibility, 'hidden');
  assert.equal(overlay.style.pointerEvents, 'none');
  assert.equal(overlay.getAttribute('aria-hidden'), 'true');
  assert.equal(overlay.hasAttribute('inert'), false);
  assert.equal(clock.timers.size, 0, 'must schedule zero deferred inert timers');
  await clock.frame();
  await clock.advanceTo(clock.now + 200);
  assert.equal(overlay.hasAttribute('inert'), false, 'opening seal must never apply inert');
  registry.reveal(route, owner);
  assert.equal(overlay.style.visibility, '');
  assert.equal(overlay.style.pointerEvents, '');
  assert.equal(overlay.hasAttribute('aria-hidden'), false);
});

test('holdHeroMotion keeps armed Stage crossfade un-animated for pre-rasterization until release() attaches tracks', async () => {
  const createdAnimations = [];
  const makeAnim = (element, keyframes, options) => {
    let resolveFinished;
    const finished = new Promise((resolve) => {
      resolveFinished = resolve;
    });
    const anim = {
      element,
      keyframes,
      options,
      playState: 'running',
      startTime: null,
      currentTime: 0,
      ready: Promise.resolve(),
      finished,
      play() {
        this.playState = 'running';
      },
      pause() {
        this.playState = 'paused';
      },
      cancel() {
        this.playState = 'idle';
        resolveFinished();
      },
      finish() {
        this.playState = 'finished';
        resolveFinished();
      },
    };
    createdAnimations.push(anim);
    return anim;
  };
  const makeEl = (id, children = {}) => {
    const el = {
      id,
      isConnected: true,
      style: { transform: '', transformOrigin: '', willChange: '', borderRadius: '' },
      getBoundingClientRect: () => ({ top: 0, left: 0, width: 400, height: 800 }),
      animate(keyframes, options) {
        return makeAnim(el, keyframes, options);
      },
      querySelector: (sel) => children[sel] ?? null,
      querySelectorAll: () => [],
      contains: () => false,
      remove() {},
      appendChild() {},
    };
    return el;
  };

  const stageContent = makeEl('stage-content');
  const stageClip = makeEl('stage-clip');
  const stageUnclip = makeEl('stage-unclip');
  const stageOverlay = makeEl('stage-overlay', {
    '[data-image-detail-crossfade]': stageContent,
    '[data-image-detail-clip]': stageClip,
    '[data-image-detail-unclip]': stageUnclip,
  });
  const constants = await import('@/lib/hero/constants.ts');
  const progress = await import('@/lib/hero/progress.ts');
  const spring = await import('@/lib/hero/spring.ts');
  const geometry = await import('@/lib/hero/geometry.ts');
  const domMod = await import('@/lib/hero/dom.ts');
  const planeMod = await import('@/lib/hero/plane.ts');
  const flightMod = await import('@/lib/hero/flight.ts');
  const motionGlobals = {
    performance: { now: () => 1000 },
    document: { documentElement: { hasAttribute: () => false } },
    getComputedStyle: () => ({ opacity: '1', transform: 'none' }),
  };
  const appearanceStub = { motionScale: () => 1, motionTier: () => 'standard', scaledMs: (ms) => ms };
  const containerTracks = load(
    'lib/hero/containerTracks.ts',
    { './constants': constants, './geometry': geometry, './progress': progress, './spring': spring },
    motionGlobals,
  );
  const overlayTracks = load(
    'lib/hero/overlayTracks.ts',
    {
      './constants': constants,
      './containerTracks': containerTracks,
      './progress': progress,
      '@/lib/appearance': appearanceStub,
      '@/lib/sampledAnimation': sampling,
    },
    motionGlobals,
  );
  const backgroundTrack = load(
    'lib/hero/backgroundTrack.ts',
    {
      './constants': constants,
      './containerTracks': containerTracks,
      './dom': domMod,
      './geometry': geometry,
      './progress': progress,
      '@/lib/appearance': appearanceStub,
      '@/lib/sampledAnimation': sampling,
      '@/lib/utils': utils,
    },
    motionGlobals,
  );
  const { HeroMotion, holdHeroMotion } = load(
    'lib/hero/motion.ts',
    {
      './constants': constants,
      './geometry': geometry,
      './flight': flightMod,
      './plane': planeMod,
      './progress': progress,
      './containerTracks': containerTracks,
      './overlayTracks': overlayTracks,
      './backgroundTrack': backgroundTrack,
      './follow': { followHeroWindowScroll: () => null },
      './probe': { heroProbeMark() {} },
      '@/lib/appearance': appearanceStub,
      '@/lib/utils': utils,
    },
    motionGlobals,
  );

  const plane = {
    anchor: makeEl('anchor'),
    scroller: { scrollTop: 0, scrollLeft: 0, clientHeight: 800 },
    host: { element: {}, left: 0, top: 0, width: 400, height: 800 },
    originLeft: 0,
    originTop: 0,
    viewportWidth: 400,
    viewportHeight: 800,
    scrollLeft: 0,
    scrollTop: 0,
    maxScrollTop: 0,
  };
  const flight = {
    layer: makeEl('layer'),
    compensator: makeEl('compensator'),
    flyer: makeEl('flyer'),
    clip: makeEl('flyer-clip'),
    image: makeEl('flyer-image'),
    plane,
    base: { left: 0, top: 60, width: 400, height: 300 },
    sourceRadius: 16,
    targetRadius: 16,
    release() {},
  };

  const motion = holdHeroMotion(
    () =>
      new HeroMotion({
        flight,
        from: { left: 20, top: 200, width: 160, height: 120 },
        to: { left: 0, top: 60, width: 400, height: 300 },
        direction: 'forward',
        background: null,
        overlay: stageOverlay,
        floatingBack: null,
        container: {
          card: { left: 20, top: 200, width: 160, height: 120 },
          cardRadius: 16,
          host: { left: 0, top: 0, width: 400, height: 800 },
        },
      }),
  );

  // While armed (held): stageContent, stageClip, stageUnclip have NO opacity:0 or scaled clip tracks.
  assert.equal(
    createdAnimations.some((a) => a.element === stageContent || a.element === stageClip || a.element === stageUnclip),
    false,
    'armed Stage keeps crossfade un-zeroed and clip un-scaled for TileManager pre-rasterization',
  );
  let finishedSettled = false;
  void motion.finished.then(() => {
    finishedSettled = true;
  });
  await Promise.resolve();
  assert.equal(finishedSettled, false, 'sharedCompletion must not settle while overlay tracks are deferred');

  // On release(): deferred overlay & container tracks attach synchronously and start running.
  motion.release();
  assert.equal(
    createdAnimations.some((a) => a.element === stageContent && a.playState === 'running'),
    true,
    'release() attaches and runs Stage crossfade track',
  );
  assert.equal(
    createdAnimations.some((a) => a.element === stageClip && a.playState === 'running'),
    true,
    'release() attaches and runs Stage clip track',
  );
  assert.equal(
    createdAnimations.some((a) => a.element === stageUnclip && a.playState === 'running'),
    true,
    'release() attaches and runs Stage unclip track',
  );
  motion.dispose();
});

test('backgroundTrack retains will-change across detail-idle and defers release past gallery-idle settle', async () => {
  const clock = transferClock();
  const idles = [];
  const window = {
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    requestIdleCallback(cb) {
      idles.push(cb);
      return idles.length;
    },
    cancelIdleCallback(id) {
      idles[id - 1] = null;
    },
  };
  const bgTrack = load(
    'lib/hero/backgroundTrack.ts',
    {
      './constants': { HERO_BACKGROUND_SINK_SCALE: 0.96, HERO_PROGRESS_SAMPLES: 8 },
      './containerTracks': {
        animateScalar: () => ({ animation: { finished: Promise.resolve() } }),
        isHoldingHeroMotion: () => false,
      },
      './dom': { parseMatrix2D: () => null },
      './geometry': { getHeroBackgroundSinkTransform: (a) => `scale(${1 - 0.04 * a})` },
      './progress': { sampleProgress: () => [] },
      '@/lib/sampledAnimation': { sampledTrack: () => ({ keyframes: [], easing: 'linear' }) },
      '@/lib/utils': utils,
    },
    {
      window,
      requestAnimationFrame: clock.requestAnimationFrame,
      cancelAnimationFrame: clock.cancelAnimationFrame,
    },
  );

  const bg = {
    isConnected: true,
    style: { transform: 'scale(0.96)', transformOrigin: 'center 400px', willChange: 'transform' },
  };
  const owner = Symbol('open-1');
  bgTrack.claimHeroBackgroundOwner(bg, owner);

  // 1. Opening handoff -> detail-idle: clears transform immediately, keeps transformOrigin and will-change warm.
  bgTrack.disownHeroBackground(bg, owner, true, true);
  bgTrack.clearInactiveHeroBackground(bg, { keepWillChange: true });
  assert.equal(bg.style.transform, '');
  assert.equal(bg.style.transformOrigin, 'center 400px');
  assert.equal(bg.style.willChange, 'transform', 'keeps will-change warm across detail-idle');

  // 2. Close -> gallery-idle: clears transform/origin immediately, defers will-change release by 4 rAFs + idle.
  const closeOwner = Symbol('close-1');
  bgTrack.claimHeroBackgroundOwner(bg, closeOwner);
  bg.style.transform = 'scale(0.98)';
  bgTrack.disownHeroBackground(bg, closeOwner, true, true);
  bgTrack.clearInactiveHeroBackground(bg, { deferWillChangeRelease: true });
  assert.equal(bg.style.transform, '');
  assert.equal(bg.style.willChange, 'transform', 'holds will-change across gallery-idle Frame 0');

  for (let i = 0; i < 3; i += 1) {
    await clock.frame();
    assert.equal(bg.style.willChange, 'transform', `holds will-change on settle frame ${i + 1}`);
  }
  await clock.frame();
  assert.equal(bg.style.willChange, 'transform', 'waits for idle slice after 4th settle frame');
  assert.equal(idles.length, 1);
  idles.shift()();
  assert.equal(bg.style.willChange, '', 'releases will-change once gallery idle slice runs');

  // 3. Reopening during the 4-rAF post-gallery-idle window cancels the pending release.
  bg.style.willChange = 'transform';
  bgTrack.clearInactiveHeroBackground(bg, { deferWillChangeRelease: true });
  await clock.frame();
  const reopenOwner = Symbol('open-2');
  bgTrack.claimHeroBackgroundOwner(bg, reopenOwner);
  await clock.frame();
  await clock.frame();
  await clock.frame();
  assert.equal(bg.style.willChange, 'transform', 'new flight cancels deferred release');

  // 4. Default teardown clears will-change synchronously.
  bgTrack.disownHeroBackground(bg, reopenOwner, true, false);
  assert.equal(bg.style.willChange, '');
});

test('HeroHistoryDriver stops popstate propagation on same-URL guard <-> base pops without blocking background collapse', async () => {
  const h = historyHarness();
  let nextRouterPopCount = 0;
  h.window.addEventListener('popstate', () => {
    nextRouterPopCount += 1;
  });

  // 1. User Back from guard -> base (same /pic/7 URL & record): stopped ahead of Next.js onPopState.
  h.window.history.go(-1);
  await new Promise((resolve) => queueMicrotask(resolve));
  await new Promise((resolve) => queueMicrotask(resolve));
  assert.equal(h.getIndex(), 2);
  assert.equal(nextRouterPopCount, 0, 'guard -> base same-URL pop must not trigger redundant Next.js ACTION_RESTORE');

  // 2. Reversing back base -> guard (same /pic/7 URL & record): also stopped ahead of Next.js onPopState.
  assert.equal(await h.history.restoreGuard(h.record), true);
  assert.equal(h.getIndex(), 3);
  assert.equal(nextRouterPopCount, 0, 'base -> guard same-URL pop must not trigger redundant Next.js ACTION_RESTORE');

  // 3. Collapsing to the gallery background (/pic/7 -> /user/1): MUST propagate to Next.js onPopState.
  assert.equal(await h.history.ensureBackground(h.record), true);
  assert.equal(h.getIndex(), 0);
  assert.equal(nextRouterPopCount, 1, 'base/guard -> background pop must reach Next.js onPopState');
});

test('HeroPullSurface skips redundant commit writes when pose matches latest and exposes active pose', async () => {
  const heroConstants = await import('@/lib/hero/constants.ts');
  const heroProgress = await import('@/lib/hero/progress.ts');
  let transformWrites = 0;
  let probeMarks = 0;
  const pullTarget = {
    isConnected: true,
    dataset: {},
    style: new Proxy(
      { transform: '', opacity: '' },
      {
        set(target, prop, value) {
          if (prop === 'transform') transformWrites += 1;
          target[prop] = value;
          return true;
        },
      },
    ),
    closest: () => null,
  };
  const overlay = {
    isConnected: true,
    dataset: {},
    style: { transform: '', opacity: '' },
    querySelector: (sel) => (sel === '.image-detail-overlay-scroll' ? pullTarget : null),
    querySelectorAll: () => [],
  };
  class NoopObserver {
    observe() {}
    disconnect() {}
  }
  const pullMod = load(
    'lib/hero/pull.ts',
    {
      './constants': heroConstants,
      './backgroundTrack': { trackHeroBackgroundAnimation() {}, untrackHeroBackgroundAnimation() {} },
      './dom': { getHeroBackgroundVisual: () => null, leaseInlineStyles: () => ({ release() {} }) },
      './geometry': { getHeroBackgroundSinkTransform: (a) => `scale(${1 - 0.04 * a})` },
      './progress': heroProgress,
      '@/lib/appearance': { motionScale: () => 1, motionTier: () => 'standard' },
      '@/lib/sampledAnimation': { sampledTrack: () => ({ keyframes: [], easing: 'linear' }) },
      '@/lib/utils': utils,
      './probe': { heroProbeMark: () => (probeMarks += 1) },
    },
    { MutationObserver: NoopObserver, Element: class {} },
  );

  const surface = new pullMod.HeroPullSurface({ overlay, floatingBack: null });
  assert.equal(surface.getPose(), null);
  const sample = pullMod.createPullSample(168, 4);
  surface.applyImmediate(sample);
  assert.equal(transformWrites, 1);
  assert.equal(probeMarks, 1);
  assert.deepEqual({ ...surface.getPose() }, { x: sample.x, distance: sample.distance });

  // Identical sample on commit is a pure no-op (no style write, no probe mark).
  surface.commit(pullMod.createPullSample(168, 4));
  assert.equal(transformWrites, 1);
  assert.equal(probeMarks, 1);

  // Distinct sample still writes cleanly.
  const nextSample = pullMod.createPullSample(180, 4);
  surface.commit(nextSample);
  assert.equal(transformWrites, 2);
  assert.deepEqual({ ...surface.getPose() }, { x: nextSample.x, distance: nextSample.distance });
  surface.dispose();
  assert.equal(surface.getPose(), null);
});

test('HeroMotion defers followHeroWindowScroll on back launches until enableWindowScroll or Frame-1 scroll', async () => {
  const heroConstants = await import('@/lib/hero/constants.ts');
  const heroGeometry = await import('@/lib/hero/geometry.ts');
  const followCalls = [];
  let releasedFollows = 0;
  const scroller = Object.assign(new EventTarget(), {
    isConnected: true,
    scrollTop: 120,
    scrollLeft: 0,
    clientWidth: 400,
    clientHeight: 800,
    scrollWidth: 400,
    scrollHeight: 2000,
    style: {},
  });
  const clip = {
    isConnected: true,
    style: { borderRadius: '', transform: '' },
    animate: () => makeAnim(),
    contains: () => false,
  };
  const detailScroller = { isConnected: true, style: {} };
  const unclip = {
    isConnected: true,
    style: { transform: '' },
    animate: () => makeAnim(),
    querySelector: (sel) => (sel === '.image-detail-overlay-scroll' ? detailScroller : null),
  };
  const overlay = {
    isConnected: true,
    style: {},
    querySelector: (sel) =>
      sel.includes('clip') && !sel.includes('unclip') ? clip : sel.includes('unclip') ? unclip : null,
    querySelectorAll: () => [],
  };
  const makeAnim = () => ({
    currentTime: 0,
    startTime: 0,
    finished: new Promise(() => {}),
    ready: Promise.resolve(),
    cancel() {},
    finish() {},
    pause() {},
    play() {},
  });
  const makeNode = () => ({
    isConnected: true,
    style: { borderRadius: '', transform: '', willChange: '' },
    animate: () => makeAnim(),
    closest: () => null,
  });
  const motionMod = load(
    'lib/hero/motion.ts',
    {
      './constants': heroConstants,
      './geometry': heroGeometry,
      './flight': {
        applyFlightPose() {},
        buildFlightKeyframes: () => ({
          flyer: [],
          clipStaticRadius: '0px',
          clipSwitch: null,
          image: [],
        }),
        createHeroLeg: (o) => ({ ...o, bow: 0, progress: { kind: 'curve', x1: 0, y1: 0, x2: 1, y2: 1 } }),
        evaluateLeg: () => ({
          rect: { top: 0, left: 0, width: 100, height: 100 },
          radius: 0,
          speed: 0,
          elapsed: 0,
          pullOffset: 0,
        }),
        getFlightRadii: () => ({ from: 0, to: 16 }),
        moveFlightToPlane() {},
        setFlightRole() {},
      },
      './plane': {
        planeRectToScreen: (r) => r,
        readPlaneScroll: () => ({ top: scroller.scrollTop, left: 0 }),
        screenRectToPlane: (r) => r,
      },
      './progress': { progressAt: () => 0 },
      '@/lib/appearance': { motionScale: () => 1, motionTier: () => 'standard', scaledMs: (ms) => ms },
      '@/lib/utils': utils,
      './probe': { heroProbeMark() {} },
      './follow': {
        followHeroWindowScroll: (_source, _clip, _content, initial) => {
          followCalls.push(initial);
          return {
            offset: () => initial.top - scroller.scrollTop,
            release: () => {
              releasedFollows += 1;
            },
          };
        },
      },
      './containerTracks': {
        animateAt: () => ({ animation: makeAnim(), element: makeNode() }),
        animateContainerKeyframes: () => [{ animation: makeAnim(), element: clip }],
        buildContainerKeyframeSet: () => ({ clip: [], counter: [] }),
        createContainerLeg: (c) => ({
          clipFrom: c.host,
          clipTo: c.card,
          radiusFrom: 0,
          radiusTo: c.cardRadius,
          host: c.host,
          bow: 0,
        }),
        evaluateContainerLeg: () => ({ rect: { top: 0, left: 0, width: 100, height: 100 }, radius: 0 }),
        holdMotionTracks: (fn) => fn(),
        isHoldingHeroMotion: () => false,
        reverseContainerLeg: (p) => p,
        settle() {},
      },
      './overlayTracks': {
        buildOverlayAnimations: () => [],
        readHeroOverlayOpacities: () => new Map(),
        readOverlayPoses: () => new Map(),
      },
      './backgroundTrack': {
        buildBackgroundAnimation: () => ({ animation: makeAnim(), element: makeNode() }),
        cancelDeferredHeroBackgroundRelease() {},
        claimHeroBackgroundOwner() {},
        clearInactiveHeroBackground() {},
        disownHeroBackground() {},
        ownsHeroBackground: () => false,
        readBackgroundPivot: () => 400,
        readHeroBackgroundAmount: () => 0,
        scheduleDeferredHeroBackgroundRelease() {},
      },
    },
    { performance: { now: () => 1000 } },
  );

  const makeFlight = () => ({
    layer: makeNode(),
    compensator: makeNode(),
    flyer: makeNode(),
    clip: makeNode(),
    image: makeNode(),
    plane: {
      anchor: makeNode(),
      scroller,
      host: { element: scroller, top: 0, left: 0, width: 400, height: 800 },
      originLeft: 0,
      originTop: 120,
      scrollLeft: 0,
      scrollTop: 120,
      viewportWidth: 400,
      viewportHeight: 800,
      maxScrollLeft: 0,
      maxScrollTop: 1200,
    },
    base: { top: 0, left: 0, width: 300, height: 400 },
    sourceRadius: 16,
    targetRadius: 16,
    sessionId: 1,
    imageId: 7,
    role: 'foreground',
    release() {},
  });

  // 1. Deferred on construction, attaches on explicit enableWindowScroll() (Frame 2 exposeGallery).
  const m1 = new motionMod.HeroMotion({
    flight: makeFlight(),
    from: { top: 0, left: 0, width: 300, height: 400 },
    to: { top: 200, left: 20, width: 150, height: 200 },
    direction: 'back',
    background: null,
    overlay,
    floatingBack: null,
    container: {
      card: { top: 200, left: 20, width: 150, height: 200 },
      cardRadius: 16,
      host: { top: 0, left: 0, width: 400, height: 800 },
    },
    preread: { planeScroll: { top: 120, left: 0 }, opacities: new Map() },
    deferWindowScroll: true,
  });
  assert.equal(followCalls.length, 0, 'must not create ScrollTimeline on Close Frame 1');
  m1.enableWindowScroll();
  assert.equal(followCalls.length, 1, 'enableWindowScroll attaches followHeroWindowScroll on Frame 2');
  assert.deepEqual({ ...followCalls[0] }, { top: 120, range: 1200, currentTop: 120 });
  m1.enableWindowScroll();
  assert.equal(followCalls.length, 1, 'enableWindowScroll is idempotent');
  m1.dispose();
  assert.equal(releasedFollows, 1);

  // 2. Frame-1 gallery scroll attaches immediately before exposeGallery.
  const m2 = new motionMod.HeroMotion({
    flight: makeFlight(),
    from: { top: 0, left: 0, width: 300, height: 400 },
    to: { top: 200, left: 20, width: 150, height: 200 },
    direction: 'back',
    background: null,
    overlay,
    floatingBack: null,
    container: {
      card: { top: 200, left: 20, width: 150, height: 200 },
      cardRadius: 16,
      host: { top: 0, left: 0, width: 400, height: 800 },
    },
    preread: { planeScroll: { top: 120, left: 0 }, opacities: new Map() },
    deferWindowScroll: true,
  });
  scroller.scrollTop = 160;
  scroller.dispatchEvent(new Event('scroll'));
  assert.equal(followCalls.length, 2, 'Frame-1 gallery scroll attaches window-scroll follow immediately');
  assert.deepEqual({ ...followCalls[1] }, { top: 120, range: 1200, currentTop: 160 });
  m2.dispose();
  assert.equal(releasedFollows, 2);
});

test('close-ready layers pre-warm after detail-idle settle, exposeGallery keeps ScrollTimeline lazy, and PicDetail prunes body tail mid-close', async () => {
  const { readFileSync } = await import('node:fs');
  const css = readFileSync('app/globals.css', 'utf8');
  assert.match(
    css,
    /\[data-image-detail-overlay\]\[data-image-hero-close-ready\]\s+\.image-detail-clip/,
    'globals.css pre-promotes .image-detail-clip under close-ready',
  );
  assert.match(
    css,
    /\[data-image-detail-overlay\]\[data-image-hero-close-ready\]\s+\[data-image-detail-crossfade\]/,
    'globals.css pre-promotes [data-image-detail-crossfade] under close-ready for close and step',
  );

  const controllerSrc = readFileSync('lib/hero/controller.ts', 'utf8');
  const exposeStart = controllerSrc.indexOf('exposeGallery(session: HeroSession)');
  const exposeSlice = controllerSrc.slice(exposeStart, exposeStart + 450);
  assert.equal(
    exposeSlice.includes('enableWindowScroll'),
    false,
    'exposeGallery must not eagerly attach ScrollTimeline on Close Frame 2',
  );
  assert.ok(
    controllerSrc.includes("'data-image-hero-close-ready'"),
    'HeroController schedules data-image-hero-close-ready pre-warming after detail-idle',
  );

  const closingSrc = readFileSync('lib/hero/closingFlow.ts', 'utf8');
  const schedStart = closingSrc.indexOf('export function scheduleExposeGallery(');
  const schedSlice = closingSrc.slice(schedStart, schedStart + 1000);
  assert.ok(
    schedSlice.includes('cancelFrame = afterFirstFrame(expose)'),
    'scheduleExposeGallery runs expose via afterFirstFrame after flyer.ready to stay off Frame 2 BeginMainFrame',
  );

  const detailSrc = readFileSync('components/PicDetail.tsx', 'utf8');
  assert.ok(
    detailSrc.includes("runtime.phase === 'closing.flight' && runtime.direction === 'back'") &&
      detailSrc.includes('startTransition(() => setClosingPruned(true))'),
    'PicDetail prunes lower detail body and step chrome mid-close once content fade completes',
  );
  assert.ok(
    detailSrc.includes('onPrepareSwap:') && detailSrc.includes('setStepPrunedId(leavingId)'),
    'PicDetail prunes DetailBodyTail late in playStepExit before commitSwap flushSync',
  );
  const stepSrc = readFileSync('lib/hero/useDetailStep.ts', 'utf8');
  assert.ok(
    stepSrc.includes(
      'startTransition(() => {\n        setView((current) => ({ ...current, target: toId, stepping: true }))',
    ) ||
      /startTransition\(\(\)\s*=>\s*\{\s*setView\(\(current\)\s*=>\s*\(\{\s*\.\.\.current,\s*target:\s*toId,\s*stepping:\s*true\s*\}\)\)/.test(
        stepSrc,
      ),
    'useDetailStep wraps begin() target/stepping update in startTransition to stay off pointerup frame',
  );
  assert.ok(
    stepSrc.includes('optionsRef.current.onPrepareSwap?.()'),
    'useDetailStep notifies onPrepareSwap late in playStepExit before commitSwap',
  );
  assert.ok(
    stepSrc.includes('schedulePostFrameTask') && stepSrc.includes('committingSwapRef.current = {'),
    'useDetailStep decouples post-exit swap out of serviceScriptedAnimations microtasks and renders via startTransition',
  );
});

test('pull dismiss fades [data-image-detail-surface] smoothly to 0, preserves container returns, and reverses cleanly to full host bounds', async () => {
  const heroConstants = await import('@/lib/hero/constants.ts');
  const heroGeometry = await import('@/lib/hero/geometry.ts');
  const heroProgress = await import('@/lib/hero/progress.ts');

  const computedOpacities = new Map();
  const recordedAnimations = [];
  const makeAnim = (element, keyframes, timing) => {
    let resolveFinished;
    const finished = new Promise((resolve) => {
      resolveFinished = resolve;
    });
    const animation = {
      currentTime: 0,
      startTime: 0,
      finished,
      ready: Promise.resolve(),
      cancel() {
        resolveFinished();
      },
      finish() {
        resolveFinished();
      },
      pause() {},
      play() {},
    };
    recordedAnimations.push({ element, keyframes, timing, animation });
    return animation;
  };

  const makeEl = (name, opacity = 1) => {
    const el = {
      name,
      isConnected: true,
      style: { borderRadius: '', transform: '', willChange: '', opacity: '' },
      contains: () => false,
      closest: () => null,
      animate(keyframes, timing) {
        return makeAnim(this, keyframes, timing);
      },
    };
    computedOpacities.set(el, opacity);
    return el;
  };

  const detailSurface = makeEl('surface', 0.54);
  const reveal = makeEl('reveal', 0.14);
  const content = makeEl('content', 1);
  const floatingBack = makeEl('floatingBack', 0.14);
  const clip = makeEl('clip', 1);
  const unclip = makeEl('unclip', 1);
  const host = { top: 0, left: 0, width: 400, height: 800 };
  const card = { top: 200, left: 20, width: 150, height: 200 };
  const overlay = {
    isConnected: true,
    style: {},
    getBoundingClientRect: () => host,
    querySelector: (sel) => {
      if (sel === heroConstants.HERO_SURFACE_SELECTOR) return detailSurface;
      if (sel === heroConstants.HERO_CONTENT_SELECTOR) return content;
      if (sel === heroConstants.HERO_CLIP_SELECTOR) return clip;
      if (sel === heroConstants.HERO_UNCLIP_SELECTOR) return unclip;
      return null;
    },
    querySelectorAll: (sel) => (sel === heroConstants.HERO_REVEAL_SELECTOR ? [reveal] : []),
  };

  const overlayTracks = load(
    'lib/hero/overlayTracks.ts',
    {
      './constants': heroConstants,
      './containerTracks': {
        animateAt: (element, keyframes, timing) => ({ animation: makeAnim(element, keyframes, timing), element }),
        animateScalar: (element, track, duration) => ({
          animation: makeAnim(element, track.keyframes, { duration, easing: track.easing }),
          element,
        }),
      },
      './progress': heroProgress,
      '@/lib/appearance': { scaledMs: (ms) => ms },
      '@/lib/sampledAnimation': sampling,
    },
    {
      getComputedStyle: (el) => ({ opacity: String(computedOpacities.get(el) ?? 1) }),
    },
  );

  // 1. readHeroOverlayOpacities captures surface only for dismiss, never for ordinary container returns.
  const dismissReads = overlayTracks.readHeroOverlayOpacities(
    { overlay, floatingBack, choreography: 'dismiss' },
    'back',
  );
  assert.equal(dismissReads.get(detailSurface), 0.54);
  assert.equal(dismissReads.get(reveal), 0.14);
  assert.equal(dismissReads.get(floatingBack), 0.14);

  const containerReads = overlayTracks.readHeroOverlayOpacities(
    { overlay, floatingBack, choreography: 'container' },
    'back',
  );
  assert.equal(containerReads.has(detailSurface), false, 'container return must leave surface untouched');
  assert.equal(containerReads.get(floatingBack), 0.14);

  // 2. buildDismissAnimations fades surface from liveOpacity -> 0 and prefers fromCurrent across rebuild().
  const plain = (value) => JSON.parse(JSON.stringify(value));
  const sampleLeg = {
    direction: 'back',
    duration: 240,
    progress: heroConstants.HERO_FLIGHT_PROGRESS.back,
  };
  recordedAnimations.length = 0;
  overlayTracks.buildDismissAnimations(overlay, floatingBack, sampleLeg, dismissReads);
  const surfaceDismiss = recordedAnimations.find((entry) => entry.element === detailSurface);
  assert.ok(surfaceDismiss, 'buildDismissAnimations animates [data-image-detail-surface]');
  assert.deepEqual(plain(surfaceDismiss.keyframes), [{ opacity: 0.54 }, { opacity: 0 }]);
  assert.deepEqual(plain(surfaceDismiss.timing), { duration: 240, easing: heroConstants.HIDE_EASING });

  recordedAnimations.length = 0;
  const rebuiltPoses = new Map([
    [detailSurface, { opacity: 0.21 }],
    [reveal, { opacity: 0.05 }],
    [floatingBack, { opacity: 0.05 }],
  ]);
  overlayTracks.buildDismissAnimations(overlay, floatingBack, sampleLeg, dismissReads, rebuiltPoses);
  const rebuiltSurfaceDismiss = recordedAnimations.find((entry) => entry.element === detailSurface);
  assert.deepEqual(
    plain(rebuiltSurfaceDismiss.keyframes),
    [{ opacity: 0.21 }, { opacity: 0 }],
    'buildDismissAnimations prefers fromCurrent live opacity on rebuild()',
  );

  // 3. Ordinary container return does not touch [data-image-detail-surface].
  recordedAnimations.length = 0;
  overlayTracks.buildOverlayAnimations(
    { overlay, content, floatingBack, choreography: 'container', liveOpacity: containerReads },
    sampleLeg,
  );
  assert.equal(
    recordedAnimations.some((entry) => entry.element === detailSurface),
    false,
    'ordinary container return never animates [data-image-detail-surface]',
  );

  // 4. readOverlayPoses includes surface when includeReveal=true and skips it when false.
  computedOpacities.set(detailSurface, 0.22);
  assert.equal(overlayTracks.readOverlayPoses(overlay, content, floatingBack, false).has(detailSurface), false);
  const reversePoses = overlayTracks.readOverlayPoses(overlay, content, floatingBack, true);
  assert.deepEqual(plain(reversePoses.get(detailSurface)), { opacity: 0.22 });

  // 5. HeroMotion dismiss -> forward reversal keeps full-screen host clip (no reverseContainerLeg jump)
  // and fades [data-image-detail-surface] smoothly from its captured live opacity back to 1.
  let reverseContainerLegCalls = 0;
  const builtContainerLegs = [];
  const motionMod = load(
    'lib/hero/motion.ts',
    {
      './constants': heroConstants,
      './geometry': heroGeometry,
      './flight': {
        applyFlightPose() {},
        buildFlightKeyframes: () => ({
          flyer: [],
          clipStaticRadius: '0px',
          clipSwitch: null,
          image: [],
        }),
        createHeroLeg: (o) => ({ ...o, bow: 0, progress: heroConstants.HERO_FLIGHT_PROGRESS[o.direction] }),
        evaluateLeg: () => ({
          rect: { top: 80, left: 10, width: 240, height: 320 },
          radius: 16,
          speed: 0.4,
          elapsed: 90,
          pullOffset: 0,
        }),
        getFlightRadii: (_flight, dir) => ({ from: dir === 'back' ? 16 : 8, to: dir === 'back' ? 8 : 16 }),
        moveFlightToPlane() {},
        setFlightRole() {},
      },
      './plane': {
        planeRectToScreen: (r) => r,
        readPlaneScroll: () => ({ top: 0, left: 0 }),
        screenRectToPlane: (r) => r,
      },
      './progress': heroProgress,
      '@/lib/appearance': { motionScale: () => 1, motionTier: () => 'standard', scaledMs: (ms) => ms },
      '@/lib/utils': utils,
      './probe': { heroProbeMark() {} },
      './follow': { followHeroWindowScroll: () => ({ offset: () => 0, release() {} }) },
      './containerTracks': {
        animateAt: (element, keyframes, timing) => ({ animation: makeAnim(element, keyframes, timing), element }),
        animateContainerKeyframes: ({ clip: clipEl }) => [
          { animation: makeAnim(clipEl, [], { duration: 100 }), element: clipEl },
        ],
        buildContainerKeyframeSet: (containerLeg) => {
          builtContainerLegs.push(containerLeg);
          return { clip: [], counter: [] };
        },
        createContainerLeg: (c, dir) => ({
          clipFrom: dir === 'forward' ? c.card : c.host,
          clipTo: dir === 'forward' ? c.host : c.card,
          radiusFrom: dir === 'forward' ? c.cardRadius : 0,
          radiusTo: dir === 'forward' ? 0 : c.cardRadius,
          host: c.host,
          bow: 0,
        }),
        evaluateContainerLeg: () => ({ rect: card, radius: 8 }),
        holdMotionTracks: (fn) => fn(),
        isHoldingHeroMotion: () => false,
        reverseContainerLeg: (p) => {
          reverseContainerLegCalls += 1;
          return p;
        },
        settle(owners) {
          owners.forEach(({ animation }) => animation.cancel());
        },
      },
      './overlayTracks': overlayTracks,
      './backgroundTrack': {
        buildBackgroundAnimation: () => ({
          animation: makeAnim(makeEl('bg'), [], { duration: 100 }),
          element: makeEl('bg'),
        }),
        cancelDeferredHeroBackgroundRelease() {},
        claimHeroBackgroundOwner() {},
        clearInactiveHeroBackground() {},
        disownHeroBackground() {},
        ownsHeroBackground: () => false,
        readBackgroundPivot: () => 400,
        readHeroBackgroundAmount: () => 0,
        scheduleDeferredHeroBackgroundRelease() {},
      },
    },
    { performance: { now: () => 1000 } },
  );

  const scroller = { isConnected: true, scrollTop: 0, scrollLeft: 0 };
  const flight = {
    layer: makeEl('layer'),
    compensator: makeEl('compensator'),
    flyer: makeEl('flyer'),
    clip: makeEl('flyerClip'),
    image: makeEl('flyerImg'),
    plane: {
      anchor: makeEl('anchor'),
      scroller,
      host: { element: scroller, ...host },
      originLeft: 0,
      originTop: 0,
      scrollLeft: 0,
      scrollTop: 0,
      viewportWidth: host.width,
      viewportHeight: host.height,
      maxScrollLeft: 0,
      maxScrollTop: 0,
    },
    base: { top: 0, left: 0, width: 300, height: 400 },
    sourceRadius: 8,
    targetRadius: 16,
    sessionId: 1,
    imageId: 7,
    role: 'foreground',
    release() {},
  };

  computedOpacities.set(detailSurface, 0.54);
  recordedAnimations.length = 0;
  const motion = new motionMod.HeroMotion({
    flight,
    from: { top: 100, left: 50, width: 300, height: 400 },
    to: card,
    direction: 'back',
    background: null,
    overlay,
    floatingBack,
    choreography: 'dismiss',
    container: { card, cardRadius: 8, host },
  });
  assert.equal(builtContainerLegs.length, 0, 'dismiss choreography skips container clip tracks');
  assert.ok(
    recordedAnimations.some(
      (entry) =>
        entry.element === detailSurface && entry.keyframes[0]?.opacity === 0.54 && entry.keyframes[1]?.opacity === 0,
    ),
    'dismiss launch fades [data-image-detail-surface] from dragged opacity to 0',
  );

  // Mid-dismiss viewport rebuild: surface was at 0.31 before cancelShared dropped it back to 0.54.
  computedOpacities.set(detailSurface, 0.31);
  recordedAnimations.length = 0;
  motion.rebuild(card);
  const surfaceRebuild = recordedAnimations.find((entry) => entry.element === detailSurface);
  assert.ok(surfaceRebuild, 'mid-dismiss rebuild continues fading [data-image-detail-surface]');
  assert.deepEqual(
    plain(surfaceRebuild.keyframes),
    [{ opacity: 0.31 }, { opacity: 0 }],
    'mid-dismiss rebuild preserves live surface opacity instead of snapping back',
  );
  assert.equal(builtContainerLegs.length, 0, 'mid-dismiss rebuild still skips container clip tracks');

  // Mid-dismiss reopen: surface is now at 0.22; reverse() turns forward without jumping the clip box.
  computedOpacities.set(detailSurface, 0.22);
  recordedAnimations.length = 0;
  const reversePromise = motion.reverse({ top: 0, left: 50, width: 300, height: 400 });
  assert.equal(reverseContainerLegCalls, 0, 'dismiss -> forward reversal must not synthesize a mid-screen clip box');
  assert.equal(builtContainerLegs.length, 1);
  assert.deepEqual(plain(builtContainerLegs[0].clipFrom), host);
  assert.deepEqual(plain(builtContainerLegs[0].clipTo), host);
  assert.equal(builtContainerLegs[0].radiusFrom, 0);
  assert.equal(builtContainerLegs[0].radiusTo, 0);
  const surfaceReopen = recordedAnimations.find((entry) => entry.element === detailSurface);
  assert.ok(surfaceReopen, 'dismiss -> forward reversal restores [data-image-detail-surface] smoothly');
  assert.deepEqual(plain(surfaceReopen.keyframes), [{ opacity: 0.22 }, { opacity: 1 }]);
  assert.equal(surfaceReopen.timing.easing, heroConstants.REVEAL_EASING);

  motion.dispose();
  await reversePromise;
});
