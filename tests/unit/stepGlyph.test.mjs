/** StepGlyph fastSpatial impulse physics and PicDetail immediate step-arrow strike contracts. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
import { REPO_ROOT, flush, readRepoFile } from '../helpers/env.mjs';
import { createReactHarness, findAllElements, findElement, loadTsModule } from '../helpers/vmLoader.mjs';

requireTypeStripping('stepGlyph');

const hostRequire = createRequire(import.meta.url);
const load = (file, overrides = {}, globals = {}) => loadTsModule(file, { overrides, globals, resolveImports: false });

const loadClock = (appearance, impulse, raf) =>
  load('components/icons/glyphClock.ts', { '@/lib/appearance': appearance, './impulseSpring': impulse }, raf);

function parseTranslateX(transform) {
  if (!transform) return 0;
  const match = /^translate\((-?\d+(?:\.\d+)?) 0\)$/.exec(transform);
  assert.ok(match, `unexpected transform: ${transform}`);
  return Number(match[1]);
}

function createClockedRaf(initialNow = 1000) {
  let now = initialNow;
  let nextId = 1;
  const callbacks = new Map();
  return {
    performance: { now: () => now },
    requestAnimationFrame(fn) {
      const id = nextId++;
      callbacks.set(id, fn);
      return id;
    },
    cancelAnimationFrame(id) {
      callbacks.delete(id);
    },
    pendingCount() {
      return callbacks.size;
    },
    stepTo(timestamp) {
      now = timestamp;
      const entries = [...callbacks.entries()];
      callbacks.clear();
      for (const [, fn] of entries) fn(timestamp);
      return entries.length;
    },
  };
}

function createFakeSvgNode() {
  const attrs = new Map();
  return {
    setAttribute(name, value) {
      attrs.set(name, value);
    },
    removeAttribute(name) {
      attrs.delete(name);
    },
    getAttribute(name) {
      return attrs.get(name) ?? null;
    },
  };
}

test('impulseSpring crests at target peak and settles within threshold for underdamped and critically damped springs', () => {
  const spring = load('lib/spring.ts');
  const impulse = load('components/icons/impulseSpring.ts', { '@/lib/spring': spring });

  for (const spec of [spring.SPRINGS.fastSpatial, spring.SPRINGS.layout, spring.BELL_SPRING]) {
    const peak = 3;
    const launch = impulse.strikeSpeed(spec, peak);
    assert.equal(impulse.swingAt(spec, 0, launch, 0), 0, 'starts smoothly at rest with no teleport');

    let maxSeen = 0;
    for (let t = 0; t <= 0.5; t += 0.0005) {
      const x = impulse.swingAt(spec, 0, launch, t);
      if (x > maxSeen) maxSeen = x;
    }
    assert.ok(Math.abs(maxSeen - peak) < 0.01, `expected peak ~${peak}, got ${maxSeen}`);

    const threshold = peak * spring.SETTLE_THRESHOLD;
    const settle = impulse.impulseSettle(spec, 0, launch, threshold);
    assert.ok(settle > 0.1 && settle < 3, `unexpected settle time ${settle}s`);
    for (let dt = 0; dt <= 0.5; dt += 0.01) {
      const residual = Math.abs(impulse.swingAt(spec, 0, launch, settle + dt));
      assert.ok(residual <= threshold * 1.01, `residual ${residual} exceeded ${threshold} at settle+${dt}s`);
    }
  }

  // Sub-threshold critically damped impulse returns 0 instead of NaN.
  const tinyLaunch = impulse.strikeSpeed(spring.SPRINGS.layout, 0.5 * spring.SETTLE_THRESHOLD);
  assert.equal(impulse.impulseSettle(spring.SPRINGS.layout, 0, tinyLaunch, spring.SETTLE_THRESHOLD), 0);
});

test('Row fades reverse from painted opacity and close the clip on a same-frame cancellation', async () => {
  const spring = load('lib/spring.ts');
  const impulse = load('components/icons/impulseSpring.ts', { '@/lib/spring': spring });
  const hooks = createReactHarness();
  const raf = createClockedRaf();
  let standard = true;
  const appearance = { glyphMotion: () => standard, motionScale: () => 1 };
  const { useSolidStyle } = load(
    'components/icons/useSolidStyle.ts',
    {
      react: hooks.react,
      '@/lib/appearance': appearance,
      '@/lib/spring': spring,
      './glyphClock': loadClock(appearance, impulse, raf),
    },
    raf,
  );
  let radius = 1;
  const render = async (on) => {
    const style = hooks.render(() =>
      useSolidStyle(on, () => {
        radius = 0;
      }),
    );
    await hooks.effects();
    return style;
  };
  const state = await render(true);
  state.outlined.current = { ...createFakeSvgNode(), closest: () => null };
  const solid = state.solidLayer;
  solid.current = createFakeSvgNode();
  await render(false);
  raf.stepTo(1100);
  const amount = () => Number(solid.current.getAttribute('opacity'));
  const halfway = amount();
  assert.ok(halfway > 0 && halfway < 1);
  assert.equal(state.begin(), false, 'a fading arrival must not launch another full fill');
  await render(true);
  assert.equal(amount(), halfway);
  raf.stepTo(1120);
  assert.ok(amount() > halfway && amount() < 1);
  raf.stepTo(1600);
  assert.equal(radius, 1);
  assert.equal(solid.current.getAttribute('opacity'), null);
  assert.ok(state.begin());
  await render(false);
  standard = false;
  state.markSolid();
  state.settle();
  assert.equal(radius, 0);
  assert.equal(raf.pendingCount(), 0);
  hooks.dispose();
});

test('Symmetric turns never accelerate by a full revolution at the overshoot boundary', () => {
  const spring = load('lib/spring.ts');
  const { glyphTurn } = load('components/icons/launchedSpring.ts', { '@/lib/spring': spring });
  for (const degrees of [90, 120, 360, -360]) {
    for (const fraction of [0, 0.25, 0.495, 0.505, 0.995, 1, 1.005, 1.025]) {
      const from = fraction * degrees;
      const turn = glyphTurn(from, degrees);
      assert.equal(turn(0), from);
      assert.ok(Math.abs(turn(1) / degrees - Math.round(turn(1) / degrees)) < 1e-6);
      assert.ok((turn(1) - from) / degrees <= 1.5);
      const speed = (turn(0.001) - from) / degrees;
      assert.ok(Math.abs(speed / (glyphTurn(0, degrees)(0.001) / degrees) - 1) < 0.01);
    }
  }
});

test('Action glyphs share one clock, stagger their parts, retarget and stop with feedback', async () => {
  const spring = load('lib/spring.ts');
  const impulse = load('components/icons/impulseSpring.ts', { '@/lib/spring': spring });
  const hooks = createReactHarness();
  const raf = createClockedRaf();
  let enabled = true;
  let speed = 1;
  const appearance = { glyphMotion: () => enabled, motionScale: () => speed };
  const trigger = load('components/icons/rowGlyph.ts', { react: hooks.react, '@/lib/appearance': appearance });
  const { useGlyphImpulse } = load(
    'components/icons/useGlyphImpulse.ts',
    {
      react: hooks.react,
      '@/lib/appearance': appearance,
      './glyphClock': loadClock(appearance, impulse, raf),
      '@/lib/spring': spring,
      '@/lib/motionTokens': { HANDOFF_MS: 70 },
      './impulseSpring': impulse,
      './rowGlyph': trigger,
    },
    raf,
  );
  const button = Object.assign(new EventTarget(), { matches: () => false, closest: () => null });
  const click = () => button.dispatchEvent(new Event('click'));
  const parts = [createFakeSvgNode(), createFakeSvgNode()];
  const pose = (i) => parts[i].getAttribute('transform');
  const group = hooks.render(() => useGlyphImpulse((amount) => String(amount), true));
  group.current = { children: parts, closest: () => button };
  await hooks.effects();
  assert.equal(raf.pendingCount(), 0);
  click();
  raf.stepTo(1200);
  assert.ok(Number(pose(0)) > 0 && Number(pose(0)) < 0.5, 'a slow picker mount cannot skip the launch');
  raf.stepTo(1232);
  const peak = Number(pose(0));
  assert.ok(peak > 0.99 && peak <= 1);
  assert.equal(pose(1), null);
  click();
  raf.stepTo(1232);
  assert.equal(Number(pose(0)), peak, 're-strike keeps the current pose');
  assert.equal(raf.pendingCount(), 1);
  speed = 1.4;
  raf.stepTo(1260);
  assert.equal(pose(1), null, '60 ms on the shared clock is still before handoff');
  raf.stepTo(1330);
  const followerPeak = Number(pose(1));
  assert.ok(followerPeak > 0.99, 'a second click cannot postpone a pending follower');
  click();
  raf.stepTo(1372);
  assert.ok(Number(pose(1)) < followerPeak - 0.1, 'a moving follower is not held during the next handoff');
  raf.stepTo(2200);
  assert.equal(raf.pendingCount(), 0);
  assert.deepEqual([pose(0), pose(1)], [null, null]);

  click();
  raf.stepTo(2230);
  enabled = false;
  raf.stepTo(2240);
  assert.equal(pose(0), null);
  click();
  assert.equal(raf.pendingCount(), 0);
  enabled = true;
  click();
  raf.stepTo(2280);
  assert.ok(Number(pose(0)) > 0);
  hooks.dispose();
  click();
  assert.equal(raf.pendingCount(), 0, 'disposal cancels the pending frame and detaches the button');
  assert.equal(pose(0), null);
});

test('StepGlyph launches smoothly on fastSpatial, stays bounded on rapid strikes, and respects tier/speed gates', async () => {
  const spring = load('lib/spring.ts');
  const impulse = load('components/icons/impulseSpring.ts', { '@/lib/spring': spring });
  const raf = createClockedRaf(1000);
  let motionAllowed = true;
  let scale = 1;

  const hooks = createReactHarness();
  hooks.react.useImperativeHandle = (ref, factory) => {
    if (ref && typeof ref === 'object') ref.current = factory();
  };

  const { StepGlyph } = load(
    'components/icons/StepGlyph.tsx',
    {
      react: hooks.react,
      'react/jsx-runtime': hooks.jsxRuntime,
      './glyphClock': loadClock({ glyphMotion: () => motionAllowed, motionScale: () => scale }, impulse, raf),
      '@/lib/appearance': {
        glyphMotion: () => motionAllowed,
        motionScale: () => scale,
      },
      '@/lib/spring': spring,
      './impulseSpring': impulse,
      './SvgIcon': { SvgIcon: 'SvgIcon' },
    },
    {
      performance: raf.performance,
      requestAnimationFrame: raf.requestAnimationFrame,
      cancelAnimationFrame: raf.cancelAnimationFrame,
    },
  );

  const handleRef = { current: null };
  const fakeG = createFakeSvgNode();
  const render = (direction = 1) => {
    const tree = hooks.render(() => StepGlyph({ d: 'M0 0', direction }, handleRef));
    const gEl = findElement(tree, (el) => el.type === 'g');
    gEl.props.ref.current = fakeG;
    return tree;
  };

  render(1);
  await hooks.effects();
  assert.ok(handleRef.current && typeof handleRef.current.strike === 'function');

  // 1. No instant teleport on strike; Frame 1 already advances briskly in the pointing direction.
  handleRef.current.strike();
  assert.equal(fakeG.getAttribute('transform'), null, 'does not teleport before the first rAF tick');
  assert.equal(raf.pendingCount(), 1);

  // Even if the first rAF timestamp trails performance.now() (same-frame click after vsync),
  // a fresh launch from rest leads smoothly into motion on Frame 0 instead of stalling at 0.
  raf.stepTo(999);
  const f0 = parseTranslateX(fakeG.getAttribute('transform'));
  assert.ok(f0 > 0.9 && f0 < 1.5, `expected smooth Frame-0 launch, got ${f0}`);

  raf.stepTo(1015);
  const f1 = parseTranslateX(fakeG.getAttribute('transform'));
  assert.ok(f1 > 2.3 && f1 < 2.9, `expected responsive second-frame excursion, got ${f1}`);

  raf.stepTo(1032);
  const crest = parseTranslateX(fakeG.getAttribute('transform'));
  assert.ok(crest > 2.9 && crest <= 3.01, `expected smooth crest near 3, got ${crest}`);

  // 2. Rapid mid-flight strike continues from the painted pose without snapping or clipping past MAX_NUDGE.
  handleRef.current.strike();
  raf.stepTo(1032);
  assert.ok(
    Math.abs(parseTranslateX(fakeG.getAttribute('transform')) - crest) < 0.01,
    'mid-flight strike starts continuously from the painted pose',
  );
  let maxRapid = crest;
  for (let i = 0; i < 6; i += 1) {
    raf.stepTo(1032 + (i + 1) * 30);
    const x = parseTranslateX(fakeG.getAttribute('transform'));
    if (x > maxRapid) maxRapid = x;
    handleRef.current.strike();
  }
  assert.ok(maxRapid > 3 && maxRapid <= 4.5, `rapid clicks stay responsive and bounded: ${maxRapid}`);

  // Settles back cleanly and removes transform attribute.
  raf.stepTo(2500);
  assert.equal(fakeG.getAttribute('transform'), null, 'transform removed once settled');
  assert.equal(raf.pendingCount(), 0);

  // 3. Respects feedback speed scaling (1.4x slow takes longer to reach the same phase).
  scale = 1.4;
  handleRef.current.strike();
  raf.stepTo(2680);
  const slowF0 = parseTranslateX(fakeG.getAttribute('transform'));
  assert.ok(slowF0 > 0.8, 'a slow first paint still shows direction');
  assert.ok(slowF0 < f0, `slow speed (${slowF0}) advances less on Frame 0 than default (${f0})`);
  raf.stepTo(4000);
  assert.equal(fakeG.getAttribute('transform'), null);

  // 4. Reduced / off tier (glyphMotion === false) plays nothing.
  motionAllowed = false;
  scale = 1;
  handleRef.current.strike();
  assert.equal(raf.pendingCount(), 0);
  assert.equal(fakeG.getAttribute('transform'), null);

  hooks.dispose();
});

test('StepGlyph honours a strike requested before effect mount and survives StrictMode remount', async () => {
  const spring = load('lib/spring.ts');
  const impulse = load('components/icons/impulseSpring.ts', { '@/lib/spring': spring });
  const raf = createClockedRaf(2000);
  const hooks = createReactHarness();
  hooks.react.useImperativeHandle = (ref, factory) => {
    if (ref && typeof ref === 'object') ref.current = factory();
  };

  const { StepGlyph } = load(
    'components/icons/StepGlyph.tsx',
    {
      react: hooks.react,
      'react/jsx-runtime': hooks.jsxRuntime,
      './glyphClock': loadClock({ glyphMotion: () => true, motionScale: () => 1 }, impulse, raf),
      '@/lib/appearance': { glyphMotion: () => true, motionScale: () => 1 },
      '@/lib/spring': spring,
      './impulseSpring': impulse,
      './SvgIcon': { SvgIcon: 'SvgIcon' },
    },
    {
      performance: raf.performance,
      requestAnimationFrame: raf.requestAnimationFrame,
      cancelAnimationFrame: raf.cancelAnimationFrame,
    },
  );

  const handleRef = { current: null };
  const fakeG = createFakeSvgNode();
  const tree = hooks.render(() => StepGlyph({ d: 'M0 0', direction: -1 }, handleRef));
  findElement(tree, (el) => el.type === 'g').props.ref.current = fakeG;

  // Parent layout effect calls strike() before StepGlyph's useEffect has run.
  handleRef.current.strike();
  assert.equal(raf.pendingCount(), 0);

  // First mount effect schedules rAF, then StrictMode cleans up and re-runs effect before any frame ticks.
  await hooks.effects();
  assert.equal(raf.pendingCount(), 1);
  // Simulate StrictMode cleanup + remount by changing direction (or re-running mount) before tick.
  const tree2 = hooks.render(() => StepGlyph({ d: 'M0 0', direction: 1 }, handleRef));
  findElement(tree2, (el) => el.type === 'g').props.ref.current = fakeG;
  await hooks.effects();
  assert.equal(raf.pendingCount(), 1, 'pending strike survives pre-tick cleanup and re-schedules');

  raf.stepTo(2180);
  assert.ok(
    parseTranslateX(fakeG.getAttribute('transform')) > 0.9,
    'even a late first paint shows the pointing direction',
  );
  hooks.dispose();
});

test('PicDetail strikes step arrows immediately on accepted clicks and on spinner return without waiting for imageId', async () => {
  const hooks = createReactHarness();
  hooks.react.startTransition = (fn) => fn();
  hooks.react.useSyncExternalStore = (_sub, getSnapshot) => getSnapshot();

  let currentLoading = null;
  let stepResolver = null;
  let nextStepPromise = () => Promise.resolve(true);
  const image = {
    id: 42,
    width: 800,
    height: 600,
    format: 'png',
    view_url: '/img/42.png',
    representations: {},
    tags: [],
    upvotes: 1,
    downvotes: 0,
    faves: 0,
    comment_count: 0,
    created_at: '2026-01-01T00:00:00Z',
    uploader: 'tester',
  };

  const { default: PicDetail } = load(
    'components/PicDetail.tsx',
    {
      react: hooks.react,
      'react/jsx-runtime': hooks.jsxRuntime,
      'next/dynamic': { default: () => 'PicLightbox' },
      'next/navigation': {
        useParams: () => ({ id: '42' }),
        useRouter: () => ({ push() {}, replace() {} }),
      },
      'next/offline': { useOffline: () => false },
      '@/components/Button': { default: 'Button' },
      '@/components/DetailBack': { default: 'DetailBack' },
      '@/components/DetailHeader': { default: 'DetailHeader' },
      '@/components/DetailImage': { default: 'DetailImage' },
      '@/components/DetailVideo': { default: 'DetailVideo' },
      '@/components/SignInRequired': { default: 'SignInRequired' },
      '@/components/EmptyState': { default: 'EmptyState' },
      '@/components/ErrorRetry': { default: 'ErrorRetry' },
      '@/components/IconButton': { default: 'IconButton' },
      '@/components/PageBack': { default: 'PageBack' },
      '@/components/ScrollArea': { default: 'ScrollArea' },
      '@/components/Skeleton': { default: 'Skeleton' },
      '@/components/LoadingIndicator': { MediaLoadingPlaceholder: 'MediaLoadingPlaceholder' },
      '@/components/Toast': { showToast() {} },
      '@/components/detail/DetailActions': { default: 'DetailActions' },
      '@/components/detail/DetailActionsBar': { default: 'DetailActionsBar' },
      '@/components/detail/DetailBodyTail': { default: 'DetailBodyTail' },
      '@/components/detail/DetailTagSections': { default: 'DetailTagSkeleton' },
      '@/components/detail/DetailVotes': { default: 'DetailVotes' },
      '@/components/detail/ImageTranslationStatus': { default: 'ImageTranslationStatus' },
      '@/components/icons/common': { CHEVRON_LEFT: 'CHEVRON_LEFT', CHEVRON_RIGHT: 'CHEVRON_RIGHT' },
      '@/components/icons/StepGlyph': { StepGlyph: 'StepGlyph' },
      '@/components/MarkdownRenderer': { warmMarkdownDocument: () => Promise.resolve() },
      '@/lib/api/errors': { apiErrorMessage: () => 'err', isNotFound: () => false, isRetryable: () => false },
      '@/lib/api/picpony': { addBrowsingHistory: () => Promise.resolve() },
      '@/lib/appearance': { scaledMs: (ms) => ms },
      '@/lib/backNavigation': { useBackOrParent: () => () => {} },
      '@/lib/detail': {
        detailStillPreview: () => undefined,
        mediaFacts: () => ({ isVideo: false, imageSrc: image.view_url, videoSrc: '', videoPosterSrc: null }),
        peekImageDetail: () => ({ image }),
        peekImageDetailError: () => null,
        prefetchImageDetail: () => Promise.resolve(),
        primeImageDetailFromRow() {},
        seedImageDetail() {},
        subscribeImageDetail: () => () => {},
      },
      '@/lib/detailAccess': { useDetailViewer: () => ({ check: () => 'allowed' }) },
      '@/lib/download': { downloadOriginal: () => Promise.resolve() },
      '@/lib/imageDescription': { describeImage: () => 'desc' },
      '@/lib/mediaSize': { microImageSource: () => '', isAnimatedImage: () => false },
      '@/lib/mediaSizeStore': { useDetailImageSize: () => 'large', useDetailVideoSize: () => 'follow' },
      '@/lib/mediaSizeContext': { useMediaUrl: () => (src) => src },
      '@/lib/hero/constants': {
        HERO_DURATIONS: { forward: 268, back: 268 },
        HERO_RETURN_FADE: { start: 0, end: 0.3 },
        HIDE_CONTENT_DURATION_MS: 138,
      },
      '@/lib/hero/mediaBox': { getHeroMediaStyle: () => ({}) },
      '@/lib/hero/useDetailStep': {
        useDetailStep: () => ({
          imageId: 42,
          neighbours: { inSequence: true, previous: 41, next: 43, canLoadPrevious: false, canLoadNext: true },
          loading: currentLoading,
          step: (dir) => nextStepPromise(dir),
          bindSwipe() {},
          isStepping: () => false,
        }),
      },
      '@/lib/detailTransit': {
        findDetailOriginLink: () => null,
        opensFromDetailOrigin: () => false,
        playDetailEntrance: () => () => {},
      },
      '@/lib/hero': {
        bindImageHeroDismissGesture: () => () => {},
        findImageHeroCardLink: () => null,
        getImageHeroOrigin: () => null,
        getImageHeroRuntime: () => ({ phase: 'detail-idle', direction: null, sessionId: 1 }),
        interruptImageHero: () => false,
        isImageHeroDetailBodyPublishable: () => true,
        isImageHeroDetailDataPublishable: () => true,
        isImageHeroPublicationQuiet: () => true,
        leaveImageHeroOrphanLadder: () => null,
        markImageHeroRoutePreviewPaintable() {},
        markImageHeroRouteResolvedWithoutMedia() {},
        publishWhenHeroSettled: () => () => {},
        registerImageDetailClose: () => () => {},
        registerImageHeroRoute: () => () => {},
        requestImageHeroClose: () => Promise.resolve(),
        subscribeImageHeroRuntime: () => () => {},
        updateImageHeroRouteTarget() {},
      },
      '@/lib/hero/probe': { heroProbeMark() {} },
      '@/lib/hero/runtime': { isImageHeroStepAnimating: () => false },
      '@/lib/hooks': {
        useEscapeBack() {},
        useHashEntityId: () => null,
        useSession: () => ({ token: null, ready: true }),
      },
      '@/lib/ime': { isImeEvent: () => false },
      '@/lib/overlay': { useMounted: () => true, useOverlayLayer() {} },
      '@/lib/resources': { translateSwitch: { peek: () => true, subscribe: () => () => {} } },
      '@/lib/settingsSync': { useSyncedSetting: () => true },
      '@/lib/tagTranslations': { rememberTagGlossary() {} },
      '@/lib/translation': {
        useImageTranslation: () => ({ url: null, shown: false, reportBroken() {}, toggle() {} }),
      },
      '@/lib/utils': { cn: (...parts) => parts.filter(Boolean).join(' '), runWhenIdle: () => () => {} },
      '@/lib/videoFormat': { buildVideoSources: () => [], supportsWebmVideo: () => true },
    },
    {
      document: {
        title: '',
        activeElement: null,
        documentElement: { hasAttribute: () => false },
      },
      window: {
        setTimeout: () => 1,
        clearTimeout() {},
        addEventListener() {},
        removeEventListener() {},
      },
      queueMicrotask,
    },
  );

  const strikes = [];
  const syncArrowRefs = (tree) => {
    const buttons = findAllElements(tree, (el) => el.props?.['data-image-detail-step-arrow'] !== undefined);
    const prevBtn = buttons.find((b) => b.props['aria-label'] === '上一张');
    const nextBtn = buttons.find((b) => b.props['aria-label'] === '下一张');
    assert.ok(prevBtn && nextBtn);
    // Simulate IconButton mounting StepGlyph only when loading is false.
    prevBtn.props.icon.props.ref.current = prevBtn.props.loading ? null : { strike: () => strikes.push(-1) };
    nextBtn.props.icon.props.ref.current = nextBtn.props.loading ? null : { strike: () => strikes.push(1) };
    return { prevBtn, nextBtn };
  };

  let tree = hooks.render(() => PicDetail({ presentation: 'overlay' }));
  let { prevBtn, nextBtn } = syncArrowRefs(tree);
  await hooks.effects();

  // 1. Immediate strike on accepted click without waiting for imageId to change.
  nextBtn.props.onClick();
  await flush();
  assert.deepEqual(strikes, [1], 'accepted click strikes immediately without waiting for imageId commit');

  // Rapid second click before imageId changes also strikes immediately.
  nextBtn.props.onClick();
  await flush();
  assert.deepEqual(strikes, [1, 1], 'rapid consecutive clicks each strike immediately');

  // 2. Refused click strikes nothing.
  nextStepPromise = () => Promise.resolve(false);
  prevBtn.props.onClick();
  await flush();
  assert.deepEqual(strikes, [1, 1], 'refused step strikes nothing');

  // 3. Page-boundary load: spinner unmounts glyph during load, then successful load strikes when spinner clears.
  nextStepPromise = () =>
    new Promise((resolve) => {
      stepResolver = resolve;
    });
  nextBtn.props.onClick();
  currentLoading = 1;
  tree = hooks.render(() => PicDetail({ presentation: 'overlay' }));
  ({ prevBtn, nextBtn } = syncArrowRefs(tree));
  await hooks.effects();
  assert.deepEqual(strikes, [1, 1], 'no strike while spinner is active');

  // Step resolves before React commits loading=null.
  stepResolver(true);
  await flush();
  assert.deepEqual(strikes, [1, 1], 'defers strike until glyph remounts');

  currentLoading = null;
  tree = hooks.render(() => PicDetail({ presentation: 'overlay' }));
  ({ prevBtn, nextBtn } = syncArrowRefs(tree));
  await hooks.effects();
  assert.deepEqual(strikes, [1, 1, 1], 'strikes on the commit that returns the glyph from spinner');

  // 4. Failed page-boundary load does not strike when spinner clears.
  nextBtn.props.onClick();
  currentLoading = 1;
  tree = hooks.render(() => PicDetail({ presentation: 'overlay' }));
  ({ prevBtn, nextBtn } = syncArrowRefs(tree));
  await hooks.effects();
  stepResolver(false);
  await flush();
  currentLoading = null;
  tree = hooks.render(() => PicDetail({ presentation: 'overlay' }));
  ({ prevBtn, nextBtn } = syncArrowRefs(tree));
  await hooks.effects();
  assert.deepEqual(strikes, [1, 1, 1], 'failed page load does not strike when spinner clears');

  hooks.dispose();
});

test('React Compiler compiles the shared glyphs and impulse hook with zero CompileErrors', () => {
  const { transformSync } = hostRequire('@babel/core');
  const rawCompiler = hostRequire('babel-plugin-react-compiler');
  const compiler = rawCompiler.default ?? rawCompiler;

  for (const file of [
    'components/icons/StepGlyph.tsx',
    'components/icons/MenuGlyph.tsx',
    'components/icons/StackGlyph.tsx',
    'components/icons/DownloadGlyph.tsx',
    'components/icons/SchemeGlyph.tsx',
    'components/icons/useRadialGlyph.ts',
    'components/icons/useSolidStyle.ts',
    'components/icons/BellGlyph.tsx',
    'components/icons/SearchGlyph.tsx',
    'components/icons/useGlyphImpulse.ts',
    'components/icons/actionGlyphs.tsx',
    'components/icons/adjustGlyphs.tsx',
    'components/icons/composerGlyphs.tsx',
    'components/icons/AddToCartGlyph.tsx',
  ]) {
    const errors = [];
    const source = readRepoFile(file);
    transformSync(source, {
      filename: path.join(REPO_ROOT, file),
      configFile: false,
      babelrc: false,
      parserOpts: { plugins: ['typescript', 'jsx'] },
      plugins: [
        [
          compiler,
          {
            target: '19',
            logger: {
              logEvent(_filename, event) {
                if (event?.kind === 'CompileError') errors.push(event);
              },
            },
          },
        ],
      ],
    });
    assert.deepEqual(errors, [], `${file} must compile under React Compiler with 0 CompileErrors`);
  }
});
