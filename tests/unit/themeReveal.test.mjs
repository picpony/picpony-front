/**
 * Theme reveal (`lib/motion/theme.ts`): plays the View Transition wipe on idle gallery and
 * settled image-detail screens alike, stands down only during active Hero flights or pull-to-dismiss
 * drags, and yields cleanly if a Hero flight starts while a wipe is still expanding.
 */
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
import { deferred, flush, installBrowserEnv } from '../helpers/env.mjs';

requireTypeStripping('themeReveal');

const appendedStyles = new Set();
let pullingActive = false;
let transitions = [];

function createElementMock(tag) {
  const node = {
    tagName: String(tag).toUpperCase(),
    id: '',
    dataset: {},
    textContent: '',
    style: { cssText: '' },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 800 }),
    setAttribute() {},
    remove() {
      appendedStyles.delete(node);
    },
  };
  return node;
}

const env = installBrowserEnv({
  installFetch: false,
  window: { innerWidth: 1280, innerHeight: 800 },
  document: {
    querySelector: (selector) => (selector === '[data-image-hero-pulling]' && pullingActive ? {} : null),
    createElement: createElementMock,
    head: {
      append(node) {
        appendedStyles.add(node);
      },
      appendChild(node) {
        appendedStyles.add(node);
      },
    },
  },
});
env.root.clientWidth = 1280;
env.root.clientHeight = 800;
env.root.appendChild = (node) => node;

function installViewTransitionMock({ deferUpdate = false } = {}) {
  transitions = [];
  env.document.startViewTransition = (update) => {
    const ready = deferred();
    const updateCallbackDone = deferred();
    const finished = deferred();
    let skipped = false;
    let updateRan = false;
    const runUpdate = () => {
      if (updateRan) return;
      updateRan = true;
      update();
      updateCallbackDone.resolve();
    };
    if (!deferUpdate) runUpdate();
    const entry = {
      ready: ready.promise,
      updateCallbackDone: updateCallbackDone.promise,
      finished: finished.promise,
      runUpdate,
      finish() {
        runUpdate();
        ready.resolve();
        finished.resolve();
      },
      get skipped() {
        return skipped;
      },
      skipTransition() {
        skipped = true;
        ready.reject(new Error('skipped'));
        finished.resolve();
      },
    };
    transitions.push(entry);
    return entry;
  };
}

const heroRuntime = await import('@/lib/hero/runtime.ts');
const { circularReveal } = await import('@/lib/motion/theme.ts');

function setHeroState(phase, background = null) {
  heroRuntime.publishImageHeroRuntime({
    ...heroRuntime.INITIAL_HERO_RUNTIME,
    phase,
    background,
    imageId: phase === 'gallery-idle' ? null : 42,
  });
}

beforeEach(() => {
  env.reset();
  env.root.dataset.motion = 'standard';
  env.root.clientWidth = 1280;
  env.root.clientHeight = 800;
  appendedStyles.clear();
  pullingActive = false;
  setHeroState('gallery-idle', null);
  installViewTransitionMock();
});

after(() => {
  setHeroState('gallery-idle', null);
  env.restore();
});

test('circularReveal plays the circular View Transition on settled overlay and direct detail pages', async () => {
  for (const state of [
    { label: 'gallery-idle', phase: 'gallery-idle', background: null },
    { label: 'overlay detail-idle', phase: 'detail-idle', background: { pathname: '/', search: '' } },
    { label: 'direct detail-idle', phase: 'detail-idle', background: null },
  ]) {
    setHeroState(state.phase, state.background);
    installViewTransitionMock();
    let applied = 0;

    circularReveal(
      () => {
        applied += 1;
      },
      { x: 120, y: 32 },
    );

    assert.equal(applied, 1, `${state.label}: applies theme update`);
    assert.equal(transitions.length, 1, `${state.label}: starts View Transition`);
    assert.ok(env.root.dataset.themeVt, `${state.label}: sets data-theme-vt during transition`);
    assert.equal(appendedStyles.size, 1, `${state.label}: injects reveal keyframe stylesheet`);
    const [style] = [...appendedStyles];
    assert.match(style.textContent, /clip-path: circle\(/, `${state.label}: emits circular clip-path keyframes`);

    transitions[0].finish();
    await flush();
    assert.equal(env.root.dataset.themeVt, undefined, `${state.label}: clears data-theme-vt on finish`);
    assert.equal(appendedStyles.size, 0, `${state.label}: removes keyframe stylesheet on finish`);
  }
});

test('circularReveal stands down during active Hero flights and pull-to-dismiss drags', () => {
  const flightPhases = [
    'opening.flight',
    'opening.landed',
    'opening.handoff',
    'closing.flight',
    'reversing',
    'recovering',
  ];

  for (const phase of flightPhases) {
    setHeroState(phase, { pathname: '/', search: '' });
    installViewTransitionMock();
    let applied = 0;

    circularReveal(() => {
      applied += 1;
    });

    assert.equal(applied, 1, `${phase}: still applies theme change`);
    assert.equal(transitions.length, 0, `${phase}: skips View Transition mid-flight`);
    assert.equal(appendedStyles.size, 0, `${phase}: injects no style`);
    assert.equal(env.root.dataset.themeVt, undefined, `${phase}: leaves data-theme-vt unset`);
  }

  setHeroState('detail-idle', { pathname: '/', search: '' });
  pullingActive = true;
  installViewTransitionMock();
  let appliedWhilePulling = 0;
  circularReveal(() => {
    appliedWhilePulling += 1;
  });
  assert.equal(appliedWhilePulling, 1, 'pulling: still applies theme change');
  assert.equal(transitions.length, 0, 'pulling: skips View Transition during drag');
});

test('circularReveal skips an active wipe immediately if a Hero flight starts mid-reveal', async () => {
  setHeroState('detail-idle', { pathname: '/', search: '' });
  installViewTransitionMock();
  let applied = 0;

  circularReveal(
    () => {
      applied += 1;
    },
    { x: 120, y: 32 },
  );

  assert.equal(applied, 1);
  assert.equal(transitions.length, 1);
  assert.ok(env.root.dataset.themeVt);
  assert.equal(appendedStyles.size, 1);

  setHeroState('closing.flight', { pathname: '/', search: '' });

  assert.equal(transitions[0].skipped, true, 'skips View Transition as soon as closing flight starts');
  assert.equal(env.root.dataset.themeVt, undefined, 'clears data-theme-vt synchronously before flight paints');
  assert.equal(appendedStyles.size, 0, 'removes reveal stylesheet synchronously');
  await flush();
  assert.equal(env.root.dataset.themeVt, undefined);
});

test('superseding a pending reveal before its update callback cannot leak data-theme-vt', async () => {
  setHeroState('detail-idle', { pathname: '/', search: '' });
  installViewTransitionMock({ deferUpdate: true });
  const order = [];

  circularReveal(() => order.push('first'), { x: 100, y: 32 });
  circularReveal(() => order.push('second'), { x: 120, y: 32 });

  assert.equal(transitions.length, 2);
  assert.equal(transitions[0].skipped, true);
  assert.equal(appendedStyles.size, 1);

  // First transition's update callback runs after it was superseded; it must still commit
  // its state change without stamping the old transition id onto <html>.
  transitions[0].runUpdate();
  assert.equal(env.root.dataset.themeVt, undefined);

  transitions[1].runUpdate();
  const secondId = env.root.dataset.themeVt;
  assert.ok(secondId);

  transitions[1].finish();
  await flush();
  assert.deepEqual(order, ['first', 'second']);
  assert.equal(env.root.dataset.themeVt, undefined);
  assert.equal(appendedStyles.size, 0);
});

test('circularReveal respects reduced and off motion tiers on detail pages', async () => {
  setHeroState('detail-idle', { pathname: '/', search: '' });

  env.root.dataset.motion = 'reduced';
  installViewTransitionMock();
  circularReveal(() => {}, { x: 120, y: 32 });
  assert.equal(transitions.length, 1);
  const [reducedStyle] = [...appendedStyles];
  assert.match(reducedStyle.textContent, /from \{ opacity: 0; \}/, 'reduced tier cross-fades instead of clipping');
  transitions[0].finish();
  await flush();

  env.root.dataset.motion = 'off';
  installViewTransitionMock();
  let appliedOff = 0;
  circularReveal(() => {
    appliedOff += 1;
  });
  assert.equal(appliedOff, 1);
  assert.equal(transitions.length, 0, 'off tier applies immediately without a View Transition');
});
