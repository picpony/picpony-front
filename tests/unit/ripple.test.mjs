import assert from 'node:assert/strict';
import { after, afterEach, beforeEach, test } from 'node:test';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
import { createEventTarget, installBrowserEnv } from '../helpers/env.mjs';

requireTypeStripping('ripple');
const env = installBrowserEnv({ installFetch: false, window: createEventTarget() });
const { startCenteredRipple, trackPress, TOUCH_PRESS_DELAY_MS, TOUCH_SLOP_PX } = await import('@/lib/ripple.ts');
const touch = { button: 0, pointerId: 1, pointerType: 'touch', clientX: 0, clientY: 0 };
const fire = (type, fields) => env.window.dispatchEvent({ ...touch, type, ...fields });

beforeEach((t) => {
  env.reset();
  t.mock.timers.enable({ apis: ['setTimeout'] });
});
afterEach(() => {
  for (const [type, listeners] of env.window.listeners) assert.equal(listeners.size, 0, `leaked ${type} listener`);
});
after(() => env.restore());

function watch(fields, delay) {
  const log = [];
  const cancel = trackPress(
    { ...touch, ...fields },
    {
      press: () => log.push('press'),
      tap: () => log.push('tap'),
      release: () => log.push('release'),
      cancel: () => log.push('cancel'),
    },
    delay,
  );
  return { log, cancel };
}

test('blur, scroll and disposal disarm a pending touch exactly once', (t) => {
  for (const type of ['blur', 'pointermove', 'pointercancel', 'dispose']) {
    const { log, cancel } = watch();
    if (type === 'dispose') cancel();
    else fire(type, { clientX: TOUCH_SLOP_PX + 1 });
    fire('pointerup');
    cancel();
    t.mock.timers.tick(TOUCH_PRESS_DELAY_MS);
    assert.deepEqual(log, ['cancel'], type);
  }
});

test('mouse and pen press immediately; only their own up or cancel ends the hold', () => {
  const mouse = watch({ pointerType: 'mouse' });
  const pen = watch({ pointerType: 'pen', pointerId: 2 });
  fire('pointermove', { clientX: 100 });
  fire('pointercancel', { pointerId: 2 });
  assert.deepEqual(mouse.log, ['press']);
  assert.deepEqual(pen.log, ['press', 'cancel']);
  fire('pointerup');
  mouse.cancel();
  assert.deepEqual(mouse.log, ['press', 'release']);
});

test('custom long press survives other pointers and releases only after its own delay', (t) => {
  const { log } = watch({}, 500);
  fire('pointermove', { pointerId: 2, clientX: 100 });
  fire('pointerup', { pointerId: 2 });
  fire('pointermove', { clientX: TOUCH_SLOP_PX });
  t.mock.timers.tick(499);
  assert.deepEqual(log, []);
  t.mock.timers.tick(1);
  fire('pointerup');
  assert.deepEqual(log, ['press', 'release']);
});

test('a quick tap measures once, plays one centred wave and releases without a held switch state', (t) => {
  const animations = [];
  let reads = 0;
  const host = {
    isConnected: true,
    getBoundingClientRect() {
      reads++;
      return { width: 40, height: 40 };
    },
    appendChild() {},
  };
  env.root.dataset.motion = 'reduced';
  env.root.dataset.motionSpeed = 'slow';
  env.window.getComputedStyle = () => ({ getPropertyValue: () => '' });
  env.document.createElement = () => ({
    style: { setProperty() {} },
    animate(frames, timing) {
      animations.push({ frames, timing });
      return { finished: Promise.resolve(), cancel() {} };
    },
    remove() {},
  });
  startCenteredRipple(touch, host, undefined, assert.fail);
  fire('pointerup');
  t.mock.timers.tick(TOUCH_PRESS_DELAY_MS);
  assert.equal(reads, 1);
  assert.equal(animations.length, 3);
  assert.ok(animations[1].frames[0].transform.startsWith('translate(0px, 0px)'));
  assert.equal(animations[2].timing.duration, 220 * 1.4);
});

test('off keeps switch press state without measuring, and scroll clears the held press', (t) => {
  env.root.dataset.motion = 'off';
  const states = [];
  const host = { isConnected: true, getBoundingClientRect: assert.fail };
  startCenteredRipple(touch, host, undefined, (pressed) => states.push(pressed));
  t.mock.timers.tick(TOUCH_PRESS_DELAY_MS);
  fire('pointermove', { clientX: TOUCH_SLOP_PX + 1 });
  fire('pointerup');
  assert.deepEqual(states, [true, false]);
});
