/** Shared UI boundaries, with browser capabilities and snapshots controlled by the test. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
import { deferred, flush, plain, readRepoFile } from '../helpers/env.mjs';
import { createReactHarness, findElement, loadTsModule } from '../helpers/vmLoader.mjs';

requireTypeStripping('coreConsistency');

const { formatCount } = await import('@/lib/format.ts');
const heightMotion = await import('@/lib/heightMotion.ts');
const { validateNewPassword, passwordLength } = await import('@/lib/validation.ts');

const load = (file, overrides = {}, globals = {}) => loadTsModule(file, { overrides, globals, resolveImports: false });

const constants = { SITE_ORIGIN: 'https://picpony.top', LS_KEYS: {}, MEDIA: {} };

function videoPreviewHarness() {
  const events = () => {
    const listeners = new Map();
    return {
      listeners,
      addEventListener(name, listener) {
        if (!listeners.has(name)) listeners.set(name, new Set());
        listeners.get(name).add(listener);
      },
      removeEventListener(name, listener) {
        listeners.get(name)?.delete(listener);
      },
      emit(name) {
        for (const listener of [...(listeners.get(name) ?? [])]) listener();
      },
      count() {
        return [...listeners.values()].reduce((sum, set) => sum + set.size, 0);
      },
    };
  };
  const appearance = new Set();
  const hero = new Set();
  const subscribe = (set) => (listener) => {
    set.add(listener);
    return () => set.delete(listener);
  };
  const state = { tier: 'standard', saveData: false, imageId: null, covered: false };
  const document = { ...events(), visibilityState: 'visible' };
  const connection = events();
  const observers = [];
  class Observer {
    constructor(callback) {
      this.callback = callback;
      this.targets = [];
      this.live = true;
      observers.push(this);
    }
    observe(target, options) {
      this.targets.push({ target, options });
    }
    disconnect() {
      this.live = false;
    }
  }
  const requests = [];
  const video = {
    ...events(),
    isConnected: true,
    paused: true,
    hasAttribute: (name) => name === 'src',
    removeAttribute(name) {
      if (name === 'src') this.detached = true;
    },
    load() {
      this.reset = true;
    },
    readyState: 2,
    currentTime: 0.1,
    plays: 0,
    pauses: 0,
    parentElement: { parentElement: { parentElement: null } },
    closest: () => (state.covered ? {} : null),
    play() {
      this.plays += 1;
      this.paused = false;
      return new Promise((resolve, reject) => requests.push({ resolve, reject }));
    },
    pause() {
      this.pauses += 1;
      this.paused = true;
      this.emit('pause');
    },
  };
  const { startCardVideoPreview } = load(
    'lib/cardVideoPreview.ts',
    {
      '@/lib/appearance': {
        motionTier: () => state.tier,
        subscribeAppearance: subscribe(appearance),
      },
      '@/lib/hero/runtime': {
        getImageHeroRuntime: () => state,
        subscribeImageHeroRuntime: subscribe(hero),
      },
      '@/lib/imageLoader': { saveDataRequested: () => state.saveData },
    },
    {
      document,
      navigator: { connection },
      MutationObserver: Observer,
      IntersectionObserver: Observer,
    },
  );
  const activeSubscriptions = () => appearance.size + hero.size + document.count() + video.count() + connection.count();
  return {
    state,
    document,
    connection,
    video,
    requests,
    observers,
    appearance,
    hero,
    activeSubscriptions,
    start: () => startCardVideoPreview(video),
    emit(set) {
      for (const listener of [...set]) listener();
    },
  };
}

test('hover video stops on reduced motion, a hidden document/pane, a hero, data saver or leaving the viewport', async () => {
  const cases = {
    reduced: (h) => {
      h.state.tier = 'reduced';
      h.emit(h.appearance);
    },
    off: (h) => {
      h.state.tier = 'off';
      h.emit(h.appearance);
    },
    hidden: (h) => {
      h.document.visibilityState = 'hidden';
      h.document.emit('visibilitychange');
    },
    pane: (h) => {
      h.state.covered = true;
      h.observers[0].callback([]);
    },
    hero: (h) => {
      h.state.imageId = 42;
      h.emit(h.hero);
    },
    saver: (h) => {
      h.state.saveData = true;
      h.connection.emit('change');
    },
    offscreen: (h) => h.observers[1].callback([{ isIntersecting: false }]),
  };
  for (const [reason, hide] of Object.entries(cases)) {
    const h = videoPreviewHarness();
    const stop = h.start();
    h.requests[0].resolve();
    await Promise.resolve();
    h.video.currentTime = 3;
    hide(h);
    assert.equal(h.video.paused, true, reason);
    assert.ok(h.video.detached && h.video.reset, `${reason}: release the preview and reveal the poster`);
    assert.equal(h.activeSubscriptions(), 0, `${reason}: nothing listens after stopping`);
    assert.ok(
      h.observers.every((observer) => !observer.live),
      reason,
    );
    h.state.tier = 'standard';
    h.state.covered = false;
    h.state.imageId = null;
    h.state.saveData = false;
    h.document.visibilityState = 'visible';
    h.document.emit('visibilitychange');
    h.connection.emit('change');
    h.emit(h.appearance);
    h.emit(h.hero);
    assert.equal(h.video.plays, 1, `${reason}: restoring visibility never resumes on its own`);
    stop();
    assert.equal(h.video.pauses, 1, `${reason}: cleanup is idempotent`);
  }
});

test('video preview guards exist only during a hover, and observe ancestor attributes without a subtree', async () => {
  const h = videoPreviewHarness();
  assert.equal(h.activeSubscriptions(), 0);
  h.state.tier = 'reduced';
  h.start()();
  assert.equal(h.video.plays, 0);
  assert.equal(h.observers.length, 0);
  h.state.tier = 'standard';
  const stop = h.start();
  assert.equal(h.observers.length, 2, 'one ancestor observer and one visibility observer for the playing card');
  assert.equal(h.observers[0].targets.length, 2);
  for (const { options } of h.observers[0].targets) {
    assert.equal(options.attributes, true);
    assert.equal(options.subtree, undefined, 'decoding every other card is irrelevant');
    assert.deepEqual([...options.attributeFilter], ['inert', 'hidden', 'data-tab-pane-active']);
  }
  stop();
  h.requests[0].reject(new Error('The play request was interrupted'));
  await Promise.resolve();
  assert.equal(h.video.paused, true, 'leaving also cancels a pending play request');
  assert.equal(h.activeSubscriptions(), 0);
});

test('a refused play releases the hover guard, and a previous pause cannot stop a new hover', async () => {
  const h = videoPreviewHarness();
  h.start();
  h.requests[0].reject(new Error('Playback refused'));
  await Promise.resolve();
  assert.equal(h.activeSubscriptions(), 0);
  const stop = h.start();
  h.video.emit('pause');
  assert.equal(h.video.paused, false, 'queued pause from the previous hover has no authority over new playback');
  assert.ok(h.activeSubscriptions() > 0);
  stop();
  assert.equal(h.activeSubscriptions(), 0);
});

test('hero return targets the active profile pane and preserves the flight-hidden source', () => {
  let candidates = [];
  const { findImageHeroThumbnail } = load(
    'lib/hero/dom.ts',
    {
      './constants': { HERO_BACKGROUND_VISUAL_SELECTOR: '[data-image-detail-background]' },
    },
    {
      document: { querySelectorAll: () => candidates },
      CSS: { escape: (value) => value },
    },
  );
  const thumbnail = (active, hasLayout, sourceKey = 'card:42') => ({
    dataset: { imageHeroSourceKey: sourceKey },
    closest: () => (active === null ? null : { hasAttribute: () => active }),
    getClientRects: () => (hasLayout ? [{}] : []),
    // Visibility may be leased by the flight; it must not decide the target.
    style: { visibility: 'hidden' },
  });
  const uploads = thumbnail(false, true);
  const favourites = thumbnail(true, true);
  candidates = [uploads, favourites];
  assert.equal(findImageHeroThumbnail(42, 'card:42'), favourites);
  candidates = [thumbnail(true, false), favourites];
  assert.equal(findImageHeroThumbnail(42, 'card:42'), favourites);
  const featured = thumbnail(null, true, 'featured:42');
  candidates = [favourites, featured];
  assert.equal(findImageHeroThumbnail(42, 'featured:42'), featured);
  candidates = [uploads];
  assert.equal(findImageHeroThumbnail(42, 'card:42'), null);
});

test('stored preferences use stable SSR defaults and react to both settings and storage events', () => {
  const listeners = new Map();
  const values = new Map();
  let snapshot;
  let denied = false;
  const hooks = load(
    'lib/hooks.ts',
    {
      './hero/runtime': {
        getImageHeroRuntime: () => null,
        interruptImageHero: () => false,
        subscribeImageHeroRuntime: () => () => {},
      },
      './constants': constants,
      react: {
        useCallback: (callback) => callback,
        useSyncExternalStore: (subscribe, read, server) => {
          snapshot = { subscribe, read, server };
          return read();
        },
      },
    },
    {
      window: {
        addEventListener: (name, listener) => listeners.set(name, listener),
        removeEventListener: (name, listener) => {
          assert.equal(listeners.get(name), listener);
          listeners.delete(name);
        },
      },
      localStorage: {
        getItem: (key) => {
          if (denied) throw new Error('Storage denied');
          return values.get(key) ?? null;
        },
      },
    },
  );
  assert.equal(hooks.useStoredBoolean('counts'), false);
  assert.equal(snapshot.server(), 'false');
  assert.equal(hooks.useStoredBoolean('translations', true), true);
  values.set('translations', 'false');
  assert.equal(hooks.useStoredBoolean('translations', true), false);
  values.set('translations', 'damaged');
  assert.equal(hooks.useStoredBoolean('translations', true), true);
  values.set('filter', 'developer');
  assert.equal(hooks.useStoredValue('filter', 'safe'), 'developer');
  assert.equal(snapshot.server(), 'safe', 'hydration does not read device-only preferences');

  let updates = 0;
  const unsubscribe = snapshot.subscribe(() => updates++);
  listeners.get('storage')({ key: 'unrelated' });
  assert.equal(updates, 0);
  listeners.get('storage')({ key: 'filter' });
  listeners.get('storage')({ key: null });
  listeners.get('settings_updated')();
  assert.equal(updates, 3);
  unsubscribe();
  assert.equal(listeners.size, 0);
  denied = true;
  assert.equal(hooks.useStoredBoolean('translations', true), true);
  assert.equal(hooks.useStoredValue('filter', 'safe'), 'safe');
});

test('file validation does not read pixels, and failed or aborted readers never resolve as images', async () => {
  const readers = [];
  class Reader {
    constructor() {
      readers.push(this);
    }
    readAsDataURL(file) {
      this.file = file;
    }
  }
  const { validateImageFile, processImageFile } = load(
    'lib/utils.ts',
    { './constants': constants },
    { FileReader: Reader },
  );
  const file = { type: 'image/png', size: 1024 };
  validateImageFile(file);
  assert.equal(readers.length, 0);
  assert.throws(() => validateImageFile({ ...file, type: 'text/plain' }), /有效的图片/);
  assert.throws(() => validateImageFile({ ...file, size: 6 * 1024 * 1024 }), /5 MB/);
  await assert.rejects(processImageFile({ ...file, type: '' }), /有效的图片/);
  assert.equal(readers.length, 0);

  const success = processImageFile(file);
  readers.at(-1).result = 'data:image/png;base64,fixture';
  readers.at(-1).onload();
  assert.equal(await success, 'data:image/png;base64,fixture');
  for (const event of ['onerror', 'onabort', 'onload']) {
    const pending = processImageFile(file);
    readers.at(-1).result = null;
    readers.at(-1)[event]();
    await assert.rejects(pending, /读取图片失败/);
  }
});

test('clipboard fallback always removes staging and restores focus, including on a thrown copy', async () => {
  let removed = 0;
  let focused = 0;
  let appended = 0;
  let fail = false;
  class Element {
    isConnected = true;
    focus(options) {
      assert.equal(options.preventScroll, true);
      focused++;
    }
  }
  const clipboard = {
    writeText: async () => {
      throw new Error('Clipboard denied');
    },
  };
  const { copyText } = load(
    'lib/utils.ts',
    { './constants': constants },
    {
      navigator: { clipboard },
      window: { isSecureContext: true },
      HTMLElement: Element,
      document: {
        activeElement: new Element(),
        body: { appendChild: () => appended++ },
        createElement: () => ({
          style: {},
          setAttribute() {},
          select() {},
          remove: () => removed++,
        }),
        execCommand: () => {
          if (fail) throw new Error('Copy denied');
          return true;
        },
      },
    },
  );
  assert.equal(await copyText('example'), true);
  assert.equal(removed, 1);
  assert.equal(focused, 1);
  fail = true;
  assert.equal(await copyText('example'), false);
  assert.equal(removed, 2);
  assert.equal(focused, 2);
  clipboard.writeText = async () => {};
  assert.equal(await copyText('example'), true);
  assert.equal(appended, 2, 'native clipboard success needs no staging element');
});

test('all date shapes accept backend timestamps and ISO offsets without corrupting relative times', () => {
  /* Pinned to an absolute instant: PicPony writes Beijing wall-clock time with no offset, so the
     answers must not depend on the zone this test (or a server, or a visitor) runs in. */
  const now = new Date('2026-09-14T12:00:00+08:00').getTime();
  class ClockDate extends Date {
    static now() {
      return now;
    }
  }
  const format = load('lib/format.ts', {}, { Date: ClockDate, Intl });
  assert.equal(format.formatDateTime('2026-09-14 09:26:00'), '2026/09/14 09:26');
  assert.equal(format.formatShortDateTime('2026-09-14 09:26:00'), '09/14 09:26');
  assert.equal(format.formatDate('2026-09-14 09:26:00'), '2026/09/14');
  assert.equal(format.formatMonthDay('2026-09-14 09:26:00'), '09/14');
  assert.equal(format.formatClock('2026-09-14 09:26:00'), '09:26');
  for (const name of ['formatDateTime', 'formatShortDateTime', 'formatDate', 'formatMonthDay', 'formatCompactDate']) {
    assert.equal(format[name]('invalid date'), 'invalid date');
    assert.equal(format[name](new Date(NaN)), '');
  }
  /* Offset-less means Beijing; an explicit zone is taken as written and shown in Beijing. */
  assert.equal(format.parseBackendTime('2026-09-14 09:26:00').toISOString(), '2026-09-14T01:26:00.000Z');
  assert.equal(format.parseBackendTime('2026-09-14T09:26:00').toISOString(), '2026-09-14T01:26:00.000Z');
  assert.equal(format.parseBackendTime('2026-09-14').toISOString(), '2026-09-13T16:00:00.000Z');
  assert.equal(format.parseBackendTime('2026-09-14T01:26:00Z').toISOString(), '2026-09-14T01:26:00.000Z');
  assert.equal(format.parseBackendTime('2026-09-14T01:26:00+0000').toISOString(), '2026-09-14T01:26:00.000Z');
  assert.equal(format.parseBackendTime('2026-11-23T14:29:37.837878+00:00').toISOString(), '2026-11-23T14:29:37.837Z');
  assert.equal(format.formatDateTime('2026-09-14T01:26:00Z'), '2026/09/14 09:26');
  assert.equal(format.formatDateTime('2026-11-23T14:29:37.837878+00:00'), '2026/11/23 22:29');
  assert.equal(format.parseBackendTime(''), null);
  assert.equal(format.parseBackendTime('not a date'), null);
  assert.ok(
    format.backendTimeValue('2026-09-14 09:26:00') < format.backendTimeValue('2026-09-14T01:27:00Z'),
    'a Beijing stamp and a UTC one sort on one clock',
  );

  /* The year appears only when it is not this one. */
  assert.equal(format.formatCompactDateTime('2026-02-03 16:36:00'), '02/03 16:36');
  assert.equal(format.formatCompactDateTime('2013-02-03 16:36:00'), '2013/02/03');
  assert.equal(format.formatCompactDate('2026-02-03 16:36:00'), '02/03');
  assert.equal(format.formatCompactDate('2013-02-03T08:36:00Z'), '2013/02/03');

  /* A conversation's day, on Beijing calendar days. */
  assert.equal(format.formatDayLabel('2026-09-14 08:05:00'), '今天 08:05');
  assert.equal(format.formatDayLabel('2026-09-14 08:05:00', now, { clock: false }), '今天');
  assert.equal(format.formatDayLabel('2026-09-13 23:59:00'), '昨天');
  assert.equal(format.formatDayLabel('2026-09-10 10:00:00'), '周四');
  assert.equal(format.formatDayLabel('2026-03-04 10:00:00'), '3月4日');
  assert.equal(format.formatDayLabel('2024-03-04 10:00:00'), '2024年3月4日');

  /* One precision, and 在线 is a status rather than a time. */
  assert.equal(format.formatRelativeTime('2026-09-14 11:59:40'), '刚刚');
  assert.equal(format.formatRelativeTime('2026-09-14 11:48:00'), '12 分钟前');
  assert.equal(format.formatRelativeTime('2026-09-14 08:36:00'), '3 小时前');
  assert.equal(format.formatRelativeTime('2026-09-12 11:00:00'), '2 天前');
  assert.equal(format.formatRelativeTime('2026-07-20 10:00:00'), '2026/07/20');
  assert.equal(format.formatRelativeTime('2026-09-14 12:05:00'), '刚刚', 'a skewed future stamp is not negative');
  assert.deepEqual(plain(format.lastOnlineStatus('2026-09-14 11:57:00')), { online: true, text: '在线' });
  assert.deepEqual(plain(format.lastOnlineStatus('2026-09-14 11:48:00')), { online: false, text: '12 分钟前' });
  assert.equal(format.formatLastOnline(new Date(now - 12 * 60_000).toISOString()), '12 分钟前');
  assert.equal(format.formatLastOnline('2020-01-01T00:00:00Z'), '2020/01/01');
  assert.equal(format.formatLastOnline('invalid date'), 'invalid date');

  /* Numbers: one count shape, sizes in the unit that reads. */
  assert.equal(format.formatCount(4422), '4,422');
  assert.equal(format.formatCount(-2), '-2');
  assert.equal(format.formatCount(12_345), '1.2万');
  assert.equal(format.formatCount(10_000), '1万');
  assert.equal(format.formatCount(345_000_000), '3.5亿');
  assert.equal(format.formatCount(undefined), '0');
  assert.equal(format.formatBytes(512), '512 B');
  assert.equal(format.formatBytes(30 * 1024), '30 KB');
  assert.equal(format.formatBytes(1.5 * 1024 * 1024), '1.5 MB');
  assert.equal(format.formatBytes(12.4 * 1024 * 1024), '12 MB');
  assert.equal(format.formatBytes(null), '');
});

/** React hooks harness that retries render-phase `setState` updates until settled. */
function settlingHarness() {
  const base = createReactHarness();
  let changed = false;
  const react = {
    ...base.react,
    useState(initial) {
      const [value, setValue] = base.react.useState(initial);
      return [
        value,
        (next) => {
          setValue(next);
          changed = true;
        },
      ];
    },
    useSyncExternalStore: (_subscribe, read) => read(),
  };
  return {
    react,
    dependencies: { react, 'react/jsx-runtime': base.jsxRuntime },
    render(component) {
      for (let attempt = 0; attempt < 10; attempt++) {
        changed = false;
        const result = base.render(component);
        if (!changed) return result;
      }
      assert.fail('Render-phase state did not settle');
    },
    effects: () => base.effects(),
    dispose: () => base.dispose(),
  };
}

test('paged reads retain rows only within their resource and explicit account/filter scope', () => {
  const harness = settlingHarness();
  const { useResource, SKIP } = load('lib/resource.ts', { react: harness.react });
  const empty = { data: undefined, error: undefined, isLoading: false, isStale: false };
  const snapshots = new Map();
  const source = {
    keyOf: ({ page }) => String(page),
    peekKey: (key) => snapshots.get(key) ?? empty,
  };
  let page = 1;
  let scope = 'first-user:safe';
  let args = () => ({ page });
  const render = () => harness.render(() => useResource(source, args(), { keepPrevious: scope }));
  const first = ['page one'];
  snapshots.set('1', { ...empty, data: first });
  assert.equal(render().data, first);
  assert.equal(render().isPrevious, false, 'an answer for this key is not a previous one');
  page = 2;
  assert.equal(render().data, first, 'a page change keeps the list height');
  assert.equal(render().isPrevious, true, 'retained rows say they belong to another key');
  snapshots.set('2', { ...empty, error: new Error('Offline') });
  assert.equal(render().data, first, 'failed next pages keep the previous answer with the new error');
  assert.equal(render().error.message, 'Offline');
  assert.equal(render().isPrevious, true, 'a failed page turn is distinguishable from a loaded page');
  scope = 'first-user:developer';
  assert.equal(render().data, undefined, 'a filter change cannot retain the previous filter');
  scope = 'first-user:safe';
  assert.equal(render().data, undefined, 'switching back cannot resurrect discarded retention');
  snapshots.set('2', { ...empty, data: ['page two'] });
  render();
  scope = 'second-user:safe';
  page = 3;
  assert.equal(render().data, undefined, 'another profile cannot inherit the first profile');
  snapshots.set('3', { ...empty, data: null });
  render();
  page = 4;
  assert.equal(render().data, null, 'a legitimate null answer can be retained');
  args = () => SKIP;
  assert.equal(render().data, undefined);
  args = () => ({ page });
  assert.equal(render().data, undefined, 'disabled reads discard their previous account data');
  page = 1;
  scope = true;
  render();
  const otherResource = { ...source, peekKey: () => empty };
  assert.equal(harness.render(() => useResource(otherResource, { page }, { keepPrevious: true })).data, undefined);
});

test('Derpi upload pagination restores separate user/filter pages on a live switch and a return visit', () => {
  let filter = 'developer';
  let userId = 'first-user';
  let safeTotal = 10;
  let activeHarness;
  const react = {
    use: (value) => value,
    useState: (...args) => activeHarness.react.useState(...args),
    useLayoutEffect: (...args) => activeHarness.react.useLayoutEffect(...args),
    useCallback: (...args) => activeHarness.react.useCallback(...args),
    useEffect: (...args) => activeHarness.react.useEffect(...args),
    useMemo: (...args) => activeHarness.react.useMemo(...args),
    useRef: (...args) => activeHarness.react.useRef(...args),
    useId: () => 'derpi-profile',
  };
  // The store survives navigation, while each keyed component has fresh hook slots.
  const screenState = load('lib/screenState.ts', {
    react,
    '@/lib/pageHistory': { pageEntryKey() {}, pushPageEntry() {} },
  });
  const queries = [];
  const { jsxRuntime } = createReactHarness();
  const { default: Page } = load('app/derpi/user/[id]/page.tsx', {
    react,
    'react/jsx-runtime': jsxRuntime,
    'next/link': { default: 'Link' },
    'next/navigation': {
      useParams: () => ({ id: userId }),
      usePathname: () => `/derpi/user/${userId}`,
      useRouter: () => ({ back() {}, push() {} }),
    },
    'react-icons/md': {},
    '@/lib/hooks': { useEscapeBack() {}, useStoredValue: () => filter },
    '@/lib/imageSequence': { createPagedSequence: (options) => ({ key: options.key }) },
    '@/lib/listReveal': { useListReveal: () => async () => false },
    '@/lib/api/errors': load('lib/api/errors.ts'),
    '@/lib/format': { formatCount: String },
    '@/lib/backNavigation': { useBackOrParent: () => () => {} },
    '@/lib/constants': { LS_KEYS: { contentFilter: 'contentFilter' } },
    '@/lib/searchQuery': { parseContentFilter: (value) => value },
    '@/lib/screenState': screenState,
    '@/lib/resources': {
      derpiUserProfile: 'profile',
      derpiUserUploads: 'uploads',
      useBrowsingFingerprint: () => 'fingerprint',
    },
    '@/lib/resource': {
      SKIP: Symbol('skip'),
      useResource: (resource, args) => {
        if (resource === 'profile') {
          return {
            data: { id: args.id === 'first-user' ? 42 : 43, name: args.id, uploads_count: 90 },
            refresh() {},
          };
        }
        queries.push(args);
        const total = args.contentFilter === 'safe' ? safeTotal : 90;
        const images =
          args.page <= Math.ceil(total / args.perPage)
            ? [
                {
                  id: args.page * 100 + args.id,
                  score: 0,
                  representations: { small: '/fixture.png' },
                },
              ]
            : [];
        return { data: { images, total }, refresh() {}, isLoading: false };
      },
    },
    '@/components/Pagination': { default: 'Pagination' },
    '@/components/Skeleton': { default: 'Skeleton' },
    '@/components/MasonryGrid': { default: 'MasonryGrid' },
    '@/components/ImageGridSkeleton': { default: 'ImageGridSkeleton' },
    '@/components/Avatar': { default: 'Avatar' },
    '@/components/Badge': { default: 'Badge', MediaBadge: 'MediaBadge' },
    '@/components/Card': { default: 'Card' },
    '@/components/ErrorRetry': { default: 'ErrorRetry' },
    '@/components/PageBack': { default: 'PageBack' },
    '@/components/EmptyState': { default: 'EmptyState' },
    '@/components/Button': { default: 'Button', buttonClasses: () => '' },
    '@/components/ButtonLink': { default: 'ButtonLink' },
    '@/components/FailedTurnHold': { default: 'FailedTurnHold' },
    '@/components/Tooltip': {
      useTooltip: () => ({ anchorRef: null, anchorProps: {}, tooltip: null }),
    },
    '@/components/SectionHeading': { default: 'SectionHeading' },
    './DerpiDescription': { default: 'DerpiDescription' },
    './derpiLinks': {
      derpiProfileUrl: () => 'https://derpibooru.org/profiles/x',
      derpiFallbackUrl: () => 'https://derpibooru.org/profiles/x',
    },
    '@/lib/icons': { ICON: {} },
  });
  let instance;
  const render = () => {
    const element = Page({ params: { id: userId } });
    if (!instance || instance.key !== element.key || instance.type !== element.type) {
      instance?.hooks.dispose();
      instance = { key: element.key, type: element.type, hooks: settlingHarness() };
    }
    activeHarness = instance.hooks;
    return activeHarness.render(() => element.type(element.props));
  };
  const leave = () => {
    instance.hooks.dispose();
    instance = undefined;
  };
  const findByType = (tree, type) => findElement(tree, (node) => node.type === type);

  let tree = render();
  findByType(tree, 'Pagination').props.onPageChange(3);
  tree = render();
  assert.equal(queries.at(-1).page, 3);
  assert.equal(findByType(tree, 'Pagination').props.currentPage, 3);

  filter = 'safe';
  tree = render();
  assert.equal(queries.at(-1).page, 1, 'the first safe read cannot inherit developer page 3');
  assert.equal(queries.at(-1).contentFilter, 'safe');
  assert.equal(findByType(tree, 'EmptyState'), undefined, 'ten available uploads must not render as empty');
  assert.equal(findByType(tree, 'Pagination'), undefined, 'one page needs no pager');

  filter = 'developer';
  assert.equal(findByType(render(), 'Pagination').props.currentPage, 3);
  safeTotal = 50;
  filter = 'safe';
  findByType(render(), 'Pagination').props.onPageChange(2);
  assert.equal(findByType(render(), 'Pagination').props.currentPage, 2);
  filter = 'developer';
  assert.equal(findByType(render(), 'Pagination').props.currentPage, 3);
  userId = 'second-user';
  assert.equal(findByType(render(), 'Pagination').props.currentPage, 1, 'another user owns another page history');
  assert.equal(queries.at(-1).id, 43);

  userId = 'first-user';
  filter = 'safe';
  assert.equal(findByType(render(), 'Pagination').props.currentPage, 2);
  leave();
  assert.equal(findByType(render(), 'Pagination').props.currentPage, 2, 'a return visit restores the safe page');
  filter = 'developer';
  leave();
  tree = render();
  assert.equal(findByType(tree, 'Pagination').props.currentPage, 3, 'a return visit restores the developer page');
  assert.equal(queries.at(-1).page, 3);
  assert.equal(queries.at(-1).contentFilter, 'developer');
  assert.ok(findByType(tree, 'PageBack'), 'the page keeps its back affordance');
  leave();
});

test('developer-mode writes preserve accepted settings after closing without updating obsolete UI', async () => {
  const harness = settlingHarness();
  const requests = [];
  const notices = [];
  const grants = [];
  const stored = new Map();
  let token = 'account-a';
  let open = true;
  let statusSignal;
  const errorsModule = load('lib/api/errors.ts');
  const { default: DeveloperGuide } = load(
    'components/DeveloperGuideModal.tsx',
    {
      ...harness.dependencies,
      '@/components/Modal': { default: 'Modal' },
      '@/components/Button': { default: 'Button' },
      '@/components/FollowHeight': { default: 'FollowHeight' },
      '@/components/Input': { Input: 'Input' },
      '@/components/LoadingIndicator': { PageLoadingIndicator: 'PageLoadingIndicator' },
      '@/components/ErrorRetry': { default: 'ErrorRetry' },
      '@/components/Toast': { showToast: (...args) => notices.push(args) },
      // One realm for both modules, so `instanceof Error` holds across them as in the browser.
      '@/lib/api/errors': errorsModule,
      '@/lib/hooks': { useSession: () => ({ token, ready: true }), readToken: () => token },
      '@/lib/constants': { LS_KEYS: { developer: 'developer' } },
      '@/lib/resources': {
        sessionUser: {
          peek: () => ({ data: { kind: 'ok', user: { id: 1 } } }),
          write: ({ token }, data) => grants.push([token, data.user]),
        },
      },
      '@/lib/settingsSync': { enforceContentGate: () => {} },
      '@/lib/icons': { ICON: {} },
      'react-icons/md': {},
      '@/lib/api/picpony': {
        getDeveloperStatus: async (_token, signal) => {
          statusSignal = signal;
          return {
            active: false,
            banned: false,
            prerequisites: { logged_in: true, api_bound: true, level_gt_3: true },
          };
        },
        /* The Rust adapter resolves with the access state (`DeveloperState`) or throws `ApiError`. */
        enableDeveloperMode: (account, credential) =>
          new Promise((resolve, reject) => requests.push({ account, credential, resolve, reject })),
        disableDeveloperMode: async () => ({ active: false }),
      },
    },
    {
      Event,
      window: { dispatchEvent() {} },
      localStorage: {
        setItem: (key, value) => stored.set(key, value),
        removeItem: (key) => stored.delete(key),
      },
    },
  );
  const findByType = (tree, type) => findElement(tree, (node) => node.type === type);
  const render = () => harness.render(() => DeveloperGuide({ isOpen: open, onClose() {} }));
  async function fillPassword() {
    render();
    await harness.effects();
    findByType(render(), 'Input').props.onChange({ target: { value: '12345678' } });
    return findByType(render().props.footer, 'Button');
  }
  let button = await fillPassword();
  const first = button.props.onClick();
  await button.props.onClick();
  assert.equal(requests.length, 1, 'the ref lock closes the same-frame double-submit gap');
  open = false;
  render();
  await harness.effects();
  assert.equal(statusSignal.aborted, true);
  requests[0].resolve({ active: true });
  await first;
  assert.equal(stored.get('developer'), 'true', 'the same account keeps its accepted setting after closing');
  assert.deepEqual(
    grants.map(([key, user]) => [key, user.id, user.developer_access.active]),
    [['account-a', 1, true]],
  );
  assert.equal(notices.length, 0, 'closed forms cannot publish a success notice');

  // Start the failure case with the mode off on both sides.
  stored.clear();
  open = true;
  button = await fillPassword();
  const failed = button.props.onClick();
  requests[1].reject(
    new errorsModule.ApiError('http', {
      status: 403,
      code: 'DEVELOPER_PASSWORD_INVALID',
      serverMessage: '开启失败',
    }),
  );
  await failed;
  assert.equal(stored.size, 0, 'a refused grant cannot enable the local mode');
  assert.equal(grants.length, 1, 'a refused grant cannot change the account used by the detail viewer');
  assert.equal(findByType(render(), 'Input').props.error, '开启失败');

  button = findByType(render().props.footer, 'Button');
  token = 'account-b';
  await button.props.onClick();
  assert.equal(requests.length, 2, 'an old form cannot write into a different account');
  harness.dispose();
});

for (const kind of ['Image', 'Video']) {
  for (const finalFirst of [true, false]) {
    test(`detail ${kind.toLowerCase()} exposes a decoded final before handoff when its preview fails (${finalFirst ? 'final first' : 'error first'})`, async () => {
      const frames = new Map();
      let frameId = 0;
      const { jsxRuntime } = createReactHarness();
      const react = {
        useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
        useRef: (current) => ({ current }),
        useCallback: (callback) => callback,
        useEffect() {},
        useLayoutEffect() {},
        startTransition: (callback) => callback(),
      };
      const globals = {
        window: { setTimeout: () => 1, clearTimeout() {} },
        requestAnimationFrame: (callback) => {
          frames.set(++frameId, callback);
          return frameId;
        },
        cancelAnimationFrame: (id) => frames.delete(id),
        HTMLMediaElement: { HAVE_CURRENT_DATA: 2 },
      };
      const bridge = load(
        'components/detail/useDetailMediaHeroBridge.ts',
        { react, '@/lib/hero/constants': { HERO_PREVIEW_FALLBACK_MS: 1000 } },
        globals,
      );
      const dependencies = {
        react,
        'react/jsx-runtime': jsxRuntime,
        'next/image': { default: 'Image' },
        'react-icons/md': {},
        './IconButton': { default: 'IconButton' },
        './LoadingIndicator': { MediaLoadingPlaceholder: 'MediaLoadingPlaceholder' },
        './ErrorRetry': { default: 'ErrorRetry' },
        './detail/useDetailMediaHeroBridge': bridge,
        '@/lib/hero/constants': { HERO_PREVIEW_FALLBACK_MS: 1000 },
        '@/lib/mediaRoute': load('lib/mediaRoute.ts'),
        '@/lib/videoFormat': load('lib/videoFormat.ts'),
        '@/lib/imageLoader': {
          createInitialAttempt: (url) => ({ url, optimized: false, retries: 0, giveUp: false, delayMs: 0 }),
        },
        '@/lib/spring': { SPRING_MS: {} },
        '@/lib/appearance': { MOTION_SPEED_SCALE: {} },
        '@/lib/hero': {},
        '@/lib/utils': { cn: (...values) => values.filter(Boolean).join(' ') },
      };
      const { default: Detail } = load(`components/Detail${kind}.tsx`, dependencies, globals);
      const attributes = new Map([['data-image-detail-hero-active', 'true']]);
      const target = { setAttribute: (name, value) => attributes.set(name, value) };
      let handedOff = 0;
      let failed = 0;
      const tree = Detail({
        imageId: 4,
        surfaceId: 'test-surface',
        previewSrc: 'preview.png',
        finalSrc: 'final.png',
        width: 400,
        height: 300,
        alt: 'fixture',
        style: {},
        heroActive: true,
        // Intentionally leave React's state update pending, as a busy commit can do.
        onPreviewFailed: () => {
          failed++;
        },
        onPreviewReady: () => {
          handedOff++;
          assert.equal(attributes.get('data-image-detail-final-ready'), 'true');
          assert.equal(
            attributes.get('data-image-detail-hero-active'),
            'false',
            'Handoff must not expose the hidden final',
          );
        },
      });
      tree.props.ref.current = target;
      const children = tree.props.children.filter(Boolean);
      const preview = children.find((node) => node.props?.['data-image-detail-layer'] === 'preview');
      const final = children.find((node) => node.props?.['data-image-detail-layer'] === 'final');
      const decoded = {
        currentSrc: 'final.png',
        isConnected: true,
        complete: true,
        naturalWidth: 400,
        readyState: 2,
        decode: async () => {},
      };
      if (kind === 'Video') final.props.ref(decoded);
      const decode = async () => {
        (final.props.onLoad ?? final.props.onLoadedData)({ currentTarget: decoded });
        await flush();
        while (frames.size) {
          const work = [...frames.values()];
          frames.clear();
          work.forEach((callback) => callback());
        }
      };
      if (finalFirst) {
        await decode();
        assert.equal(handedOff, 0, 'A pending preview is still the visual authority');
        preview.props.onError();
      } else {
        preview.props.onError();
        assert.equal(handedOff, 0, 'A failed preview alone is not paintable');
        await decode();
      }
      assert.equal(failed, 1);
      assert.equal(handedOff, 1);
    });
  }
}

test('tag groups keep their distinct navigation actions and independent expansion limits', () => {
  const pushes = [];
  const selected = [];
  const expanded = [];
  const { jsxRuntime } = createReactHarness();
  /* One render, outside React: state is its initial value, effects do not run. */
  const react = {
    useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
    useRef: () => ({ current: null }),
    useEffect: () => {},
    useMemo: (factory) => factory(),
  };
  const tagSections = load('components/detail/DetailTagSections.tsx', {
    'react/jsx-runtime': jsxRuntime,
    '@/components/Skeleton': { default: 'Skeleton' },
  });
  const { default: TagList } = load('components/TagList.tsx', {
    react,
    'react-icons/md': { MdInfoOutline: 'Info' },
    '@/components/IconButton': { default: 'IconButton' },
    'react/jsx-runtime': jsxRuntime,
    '@/lib/hero/runtime': { getImageHeroNavigation: () => ({ push: (...args) => pushes.push(args) }) },
    '@/components/Button': { default: 'Button' },
    '@/components/Chip': { default: 'Chip' },
    '@/components/EmptyState': { default: 'EmptyState' },
    '@/components/FollowHeight': { default: 'FollowHeight' },
    '@/components/detail/DetailTagSections': tagSections,
    '@/components/Tooltip': {
      useTooltip: (label) => ({ anchorRef: null, anchorProps: { tip: label }, tooltip: null }),
    },
    '@/lib/format': { formatCount: (value) => String(value) },
    '@/lib/tagCategories': load('lib/tagCategories.ts'),
    '@/lib/tagTranslations': { tagTranslationKey: (name) => name.toLowerCase() },
  });
  const tree = TagList({
    tags: ['artist:one & two', 'artist:second', 'oc:pony', 'oc:other', 'smile', 'safe', 'spoiler:omit'],
    visibleTagLimits: { imageId: 4, artists: 1, ocs: 1, regular: 1 },
    translations: { safe: '安全' },
    counts: { safe: 0 },
    onTagClick: (tag) => selected.push(tag),
    onShowMore: (section) => expanded.push(section),
  });
  /* Function components (each chip) are expanded in place. */
  function collect(node, type) {
    if (Array.isArray(node)) return node.flatMap((child) => collect(child, type));
    if (!node || typeof node !== 'object') return [];
    if (typeof node.type === 'function') return collect(node.type(node.props), type);
    return [...(node.type === type ? [node] : []), ...collect(node.props?.children, type)];
  }
  const chips = collect(tree, 'Chip');
  assert.equal(chips.length, 3);
  chips.forEach((chip) => chip.props.onClick());
  assert.equal(new URL(pushes[0][0], 'https://app.invalid').searchParams.get('q'), 'artist:one & two');
  assert.equal(new URL(pushes[1][0], 'https://app.invalid').searchParams.get('q'), 'oc:pony');
  assert.deepEqual(selected, ['safe']);
  const entries = collect(tree, 'IconButton');
  assert.equal(entries.length, 2);
  entries.forEach((e) => e.props.onClick());
  assert.deepEqual(selected, ['safe', 'artist:one & two', 'oc:pony']);
  /* The glossary's name is shown, the real tag is named on demand, and the count sits outside the
     truncating label, so a long name cannot hide it. */
  const spans = collect(chips[2], 'span');
  assert.equal(spans.find((span) => span.props.className === 'truncate').props.children, '安全');
  assert.equal(spans.find((span) => String(span.props.className).includes('tabular-nums')).props.children, '0');
  assert.equal(chips[2].props.tip, 'safe');
  assert.equal(chips[2].props.colors, 'bg-accent-green text-on-accent-green');
  assert.equal(chips[0].props.tip, undefined);
  collect(tree, 'Button').forEach((button) => button.props.onClick());
  assert.deepEqual(expanded, ['artists', 'ocs', 'regular']);
});

function lottiePlayerMock(totalFrames) {
  const instances = [];
  let loads = 0;
  const loadAnimation = (options) => {
    loads += 1;
    const events = [];
    const instance = {
      options,
      totalFrames,
      frameRate: 60,
      isLoaded: true,
      destroyed: false,
      events,
      setSpeed: (speed) => events.push(['setSpeed', speed]),
      goToAndStop: (frame, isFrame) => events.push(['goToAndStop', frame, isFrame]),
      goToAndPlay: (frame, isFrame) => events.push(['goToAndPlay', frame, isFrame]),
      addEventListener() {},
      destroy() {
        this.destroyed = true;
        events.push(['destroy']);
      },
    };
    instances.push(instance);
    return instance;
  };
  return {
    instances,
    get loads() {
      return loads;
    },
    player: { default: { loadAnimation } },
  };
}

test('LottieIcon staticMode="last-frame" holds the final frame under reduced and off motion while default keeps fallback', async () => {
  for (const tier of ['reduced', 'off']) {
    const hooks = createReactHarness();
    const mock = lottiePlayerMock(267);
    const state = { tier, scale: tier === 'off' ? 0 : 1 };
    let artworkLoads = 0;
    const { default: LottieIcon } = load(
      'components/LottieIcon.tsx',
      {
        ...hooks.dependencies,
        '@/lib/utils': { cn: (...values) => values.filter(Boolean).join(' ') },
        '@/lib/appearance': {
          motionTier: () => state.tier,
          motionScale: () => state.scale,
          useMotionTier: () => state.tier,
          useMotionScale: () => state.scale,
        },
        '@/lib/lottieAssets': { loadLottiePlayer: async () => mock.player },
      },
      { performance: { now: () => 100 } },
    );

    const fallback = { type: 'Fallback', props: {} };
    const loadData = async () => {
      artworkLoads += 1;
      return { op: 267 };
    };
    const mount = (props) => {
      const tree = hooks.render(() => LottieIcon(props));
      tree.props.children[0].props.ref.current = { tagName: 'SPAN' };
      return tree;
    };

    // Default staticMode="fallback": never loads the player or artwork below standard.
    const defaultTree = mount({ load: loadData, fallback, aspect: 1.5 });
    await hooks.effects();
    assert.equal(mock.loads, 0, `${tier} default does not instantiate player`);
    assert.equal(artworkLoads, 0, `${tier} default does not fetch artwork`);
    assert.equal(defaultTree.props.children[1], fallback);
    hooks.dispose();

    // staticMode="last-frame": loads and freezes on totalFrames - 1 with no playback.
    const lastHooks = createReactHarness();
    const lastMock = lottiePlayerMock(267);
    let lastLoads = 0;
    const { default: LastFrameIcon } = load(
      'components/LottieIcon.tsx',
      {
        ...lastHooks.dependencies,
        '@/lib/utils': { cn: (...values) => values.filter(Boolean).join(' ') },
        '@/lib/appearance': {
          motionTier: () => state.tier,
          motionScale: () => state.scale,
          useMotionTier: () => state.tier,
          useMotionScale: () => state.scale,
        },
        '@/lib/lottieAssets': { loadLottiePlayer: async () => lastMock.player },
      },
      { performance: { now: () => 100 } },
    );

    const renderLast = () => {
      const tree = lastHooks.render(() =>
        LastFrameIcon({
          load: async () => {
            lastLoads += 1;
            return { op: 267 };
          },
          fallback,
          aspect: 3257 / 2148,
          staticMode: 'last-frame',
        }),
      );
      tree.props.children[0].props.ref.current = { tagName: 'SPAN' };
      return tree;
    };
    renderLast();
    await lastHooks.effects();
    assert.equal(lastLoads, 1, `${tier} last-frame fetches the normal artwork`);
    assert.equal(lastMock.loads, 1);
    assert.equal(lastMock.instances[0].options.autoplay, false);
    assert.deepEqual(lastMock.instances[0].events, [['goToAndStop', 266, true]]);
    const settled = renderLast();
    assert.equal(settled.props.children[1], false, `${tier} hides fallback once last frame is ready`);
    assert.ok(!String(settled.props.children[0].props.className).includes('invisible'));

    // Switching back to standard replays without tearing down, and returning snaps back to the last frame.
    state.tier = 'standard';
    state.scale = 1;
    renderLast();
    await lastHooks.effects();
    assert.equal(lastMock.loads, 1, 'tier switch reuses the loaded instance');
    const playEvents = lastMock.instances[0].events.slice(1);
    assert.ok(playEvents.some(([name, frame, isFrame]) => name === 'goToAndPlay' && frame === 0 && isFrame === true));
    assert.ok(playEvents.some(([name, speed]) => name === 'setSpeed' && speed === 1));

    state.tier = tier;
    state.scale = tier === 'off' ? 0 : 1;
    renderLast();
    await lastHooks.effects();
    assert.equal(lastMock.loads, 1);
    assert.deepEqual(lastMock.instances[0].events.at(-1), ['goToAndStop', 266, true]);
    lastHooks.dispose();
  }
});

test('About page TraceHeader holds logoNonParallel last frame under reduced/off/no-entrance and falls back only on load error', async () => {
  for (const scenario of [
    { name: 'reduced', tier: 'reduced', entrance: true },
    { name: 'off', tier: 'off', entrance: true },
    { name: 'no-entrance', tier: 'standard', entrance: false },
  ]) {
    const hooks = createReactHarness();
    const mock = lottiePlayerMock(140);
    const state = {
      tier: scenario.tier,
      scale: scenario.tier === 'off' ? 0 : 1,
      entrance: scenario.entrance,
    };
    const aboutDeps = (targetHooks, loadLottiePlayer) => ({
      ...targetHooks.dependencies,
      'next/link': { default: 'Link' },
      'react-icons/md': { MdChevronRight: 'MdChevronRight', MdOpenInNew: 'MdOpenInNew' },
      '@/components/FlutedGlass': { default: 'FlutedGlass' },
      '@/components/DeveloperGuideModal': { default: 'DeveloperGuideModal' },
      '@/lib/appearance': {
        entranceMotion: () => state.entrance,
        motionScale: () => state.scale,
        motionTier: () => state.tier,
        useEntranceMotion: () => state.entrance,
        useMotionScale: () => state.scale,
        useMotionTier: () => state.tier,
      },
      '@/lib/lottieAssets': { loadLottiePlayer },
      '@/lib/lottie/logoNonParallel.json': { default: { op: 140 } },
      '@/components/EmptyState': { default: 'EmptyState' },
      '@/components/ErrorRetry': { default: 'ErrorRetry' },
      '@/lib/api/errors': { apiErrorMessage: () => '', isRetryable: () => false },
      '@/components/Logo': {
        default: 'Logo',
        LogoKeyline: 'LogoKeyline',
        PLATE_KEYLINE_RADII: { '1x': 3, '2x': 3, '3x': 3 },
        logoKeylineStyle: () => ({}),
      },
      '@/lib/resource': { useResource: () => ({ data: [], error: undefined, refresh() {} }) },
      '@/lib/resources': { teamMembers: {} },
      '@/lib/hooks': { readToken: () => null },
      '@/lib/utils': { getAssetUrl: (u) => u },
      '@/lib/icons': { ICON: { dense: 16 } },
      '@/components/Avatar': { default: 'Avatar' },
      './AboutFrame': {
        default: 'AboutFrame',
        ROSTER_GRID: '',
        TeamCard: 'TeamCard',
        TeamSkeleton: 'TeamSkeleton',
      },
    });
    const { default: AboutContent } = load(
      'app/about/AboutContent.tsx',
      aboutDeps(hooks, async () => mock.player),
    );

    const extractTrace = (Component, targetHooks) => {
      const aboutTree = targetHooks.render(() => Component({ teamSeed: [] }));
      targetHooks.dispose();
      return aboutTree.props.children[0].props.plate.props.children[1].props.children;
    };
    const traceElement = extractTrace(AboutContent, hooks);
    /* The trace sits beside a `LogoKeyline` filter definition, so the mark is the wrapper's
       first child rather than its only one. */
    const firstChild = (tree) => (Array.isArray(tree.props.children) ? tree.props.children[0] : tree.props.children);
    const renderTrace = () => {
      const tree = hooks.render(() => traceElement.type(traceElement.props));
      const host = firstChild(tree);
      if (host?.props?.ref) host.props.ref.current = { tagName: 'DIV' };
      return tree;
    };

    const tree = renderTrace();
    assert.equal(firstChild(tree).type, 'div', `${scenario.name} renders the Lottie host instead of monochrome Logo`);
    await hooks.effects();
    assert.equal(mock.loads, 1);
    assert.equal(mock.instances[0].options.autoplay, false);
    assert.deepEqual(mock.instances[0].events, [['goToAndStop', 139, true]], `${scenario.name} stops on frame 139`);

    // Switching to standard + entrance plays; switching back snaps to the last frame.
    state.tier = 'standard';
    state.scale = 1;
    state.entrance = true;
    renderTrace();
    await hooks.effects();
    assert.equal(mock.loads, 1);
    const playEvents = mock.instances[0].events.slice(1);
    assert.ok(playEvents.some(([name, frame, isFrame]) => name === 'goToAndPlay' && frame === 0 && isFrame === true));
    assert.ok(playEvents.some(([name, speed]) => name === 'setSpeed' && speed === 1));

    state.tier = scenario.tier;
    state.scale = scenario.tier === 'off' ? 0 : 1;
    state.entrance = scenario.entrance;
    renderTrace();
    await hooks.effects();
    assert.deepEqual(mock.instances[0].events.at(-1), ['goToAndStop', 139, true]);
    hooks.dispose();

    // Load failure still falls back to Logo.
    const failHooks = createReactHarness();
    const { default: FailingAbout } = load(
      'app/about/AboutContent.tsx',
      aboutDeps(failHooks, async () => {
        throw new Error('chunk failed');
      }),
    );
    const failTrace = extractTrace(FailingAbout, failHooks);
    const renderFail = () => failHooks.render(() => failTrace.type(failTrace.props));
    renderFail();
    await failHooks.effects();
    const fallbackTree = renderFail();
    assert.equal(
      fallbackTree.props.children[0].props.children.type,
      'Logo',
      `${scenario.name} falls back to Logo on load error`,
    );
    failHooks.dispose();
  }

  // AuthModal uses login.json with staticMode="last-frame".
  const authSource = readRepoFile('components/AuthModal.tsx');
  assert.match(authSource, /@\/lib\/lottie\/login\.json/);
  assert.match(authSource, /staticMode="last-frame"/);
});

test('SettingsRow keeps @max-*/row wrap utilities on a descendant of @container/row', () => {
  const { jsxRuntime } = createReactHarness();
  const { SettingsRow } = load('app/settings/SettingsRow.tsx', {
    react: { forwardRef: (fn) => fn },
    'react/jsx-runtime': jsxRuntime,
    '@/components/Button': { default: 'Button' },
    '@/components/ToggleSwitch': { default: 'ToggleSwitch' },
    '@/components/SectionHeading': { default: 'SectionHeading' },
    '@/components/Tooltip': {
      useTooltip: () => ({ anchorRef: { current: null }, anchorProps: {}, tooltip: null }),
    },
    '@/lib/hooks': { useMediaQuery: () => true },
    '@/lib/constants': { MEDIA: { sm: '(min-width: 640px)' } },
    '@/lib/utils': { cn: (...parts) => parts.filter(Boolean).join(' ') },
  });
  for (const children of [undefined, { type: 'div', props: {} }]) {
    const tree = SettingsRow({
      label: '内容分级',
      supporting: '说明',
      action: 'control',
      wrap: 'md',
      children,
    });
    const outerClass = String(tree.props.className ?? '');
    assert.match(outerClass, /@container\/row/, 'outer row establishes @container/row');
    assert.doesNotMatch(outerClass, /@max-md\/row:flex-wrap/, 'container must not query itself');
    const inner = Array.isArray(tree.props.children) ? tree.props.children[0] : tree.props.children;
    assert.match(
      String(inner.props.className ?? ''),
      /@max-md\/row:flex-wrap/,
      'inner flex row wraps below breakpoint',
    );
  }
});

test('AnnouncementModal formats RFC3339 announcement timestamps instead of printing raw ISO strings', async () => {
  const format = load('lib/format.ts', {}, { Date, Intl });
  const hooks = createReactHarness();
  const react = { ...hooks.react, useSyncExternalStore: (_sub, read) => read() };
  const { default: AnnouncementModal } = load(
    'components/AnnouncementModal.tsx',
    {
      ...hooks.dependencies,
      react,
      '@/lib/api/picpony': {
        getAnnouncement: async () => ({
          id: 9,
          version: 'v2.4.0',
          title: '系统更新',
          content: '<p>正文</p>',
          date: '2026-11-23T14:29:37.837878+00:00',
        }),
      },
      './Modal': { default: 'Modal' },
      './Button': { default: 'Button' },
      '@/components/SectionHeading': { default: 'SectionHeading' },
      '@/lib/constants': { LS_KEYS: { readAnnouncementVersion: 'read_announcement_version' } },
      '@/lib/format': format,
      '@/lib/overlay': { isScreenQuiet: () => true, subscribeScreenQuiet: () => () => {} },
      './AnnouncementBody': { default: 'AnnouncementBody' },
      '@/lib/utils': {
        runWhenIdle: (fn) => {
          fn();
          return () => {};
        },
      },
    },
    { localStorage: { getItem: () => null, setItem() {} } },
  );

  hooks.render(AnnouncementModal);
  await hooks.effects();
  hooks.render(AnnouncementModal);
  const opened = hooks.render(AnnouncementModal);
  assert.equal(opened.props.isOpen, true);

  const flattenText = (node) => {
    if (node == null || typeof node === 'boolean') return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(flattenText).join('');
    return flattenText(node.props?.children);
  };

  const renderedText = flattenText(opened.props.children);
  assert.match(renderedText, /发布时间：2026\/11\/23 22:29/);
  assert.doesNotMatch(renderedText, /2026-11-23T14:29:37/);
  const timeEl = findElement(opened.props.children, (node) => node.type === 'time');
  assert.ok(timeEl, 'announcement timestamp renders inside a <time> element');
  assert.equal(timeEl.props.dateTime, '2026-11-23T14:29:37.837Z');
  assert.equal(flattenText(timeEl), '2026/11/23 22:29');
  hooks.dispose();
});

test('AnnouncementModal forwards saved readAnnouncementVersion as skipVersion and stays closed', async () => {
  const format = load('lib/format.ts', {}, { Date, Intl });
  const hooks = createReactHarness();
  const react = { ...hooks.react, useSyncExternalStore: (_sub, read) => read() };
  const calls = [];
  const { default: AnnouncementModal } = load(
    'components/AnnouncementModal.tsx',
    {
      ...hooks.dependencies,
      react,
      '@/lib/api/picpony': {
        getAnnouncement: async (signal, options) => {
          calls.push({ signal, options });
          return null;
        },
      },
      './Modal': { default: 'Modal' },
      './Button': { default: 'Button' },
      '@/components/SectionHeading': { default: 'SectionHeading' },
      '@/lib/constants': { LS_KEYS: { readAnnouncementVersion: 'read_announcement_version' } },
      '@/lib/format': format,
      '@/lib/overlay': { isScreenQuiet: () => true, subscribeScreenQuiet: () => () => {} },
      './AnnouncementBody': { default: 'AnnouncementBody' },
      '@/lib/utils': {
        runWhenIdle: (fn) => {
          fn();
          return () => {};
        },
      },
    },
    {
      localStorage: {
        getItem: (k) => (k === 'read_announcement_version' ? 'v2.4.0' : null),
        setItem() {},
      },
    },
  );

  hooks.render(AnnouncementModal);
  await hooks.effects();
  const after = hooks.render(AnnouncementModal);
  assert.equal(after.props.isOpen, false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options?.skipVersion, 'v2.4.0');
  hooks.dispose();
});

test('AnnouncementBody sends all content through the shared Markdown renderer, never raw HTML', () => {
  const hooks = createReactHarness();
  const { default: AnnouncementBody } = load('components/AnnouncementBody.tsx', {
    ...hooks.dependencies,
    '@/components/MarkdownRenderer': { default: 'MarkdownRenderer' },
  });
  for (const content of [
    '## 更新\n\n- **新增** [链接](https://example.com)',
    '<p><img src=x onerror=alert(1)><a href="javascript:alert(1)">链接</a></p>',
    '正文<br>第二行 `代码`',
  ]) {
    const rendered = AnnouncementBody({ content });
    assert.equal(rendered.type, 'MarkdownRenderer');
    assert.deepEqual(plain(rendered.props), { content });
  }
  hooks.dispose();
});

/* --- Review part 2 & 7 regressions --- */

test('P2-F6: a count that rounds up to 10,000万 reads as 1亿', () => {
  assert.equal(formatCount(99_999_999), '1亿');
  assert.equal(formatCount(99_999_500), '1亿');
  assert.equal(formatCount(99_995_000), '9,999.5万');
  assert.equal(formatCount(12_345), '1.2万');
  assert.equal(formatCount(9_999), '9,999');
  assert.equal(formatCount(250_000_000), '2.5亿');
});

test('P2-F8: the sign-in dialog uses the shared field-error hook rather than a private copy', () => {
  const source = readRepoFile('components/AuthForms.tsx');
  assert.match(source, /from '@\/lib\/useFieldErrors'/);
  assert.doesNotMatch(source, /function useFieldErrors/);
});

test('P2-O3: a new password is measured in bytes, as the backend measures it', () => {
  assert.equal(passwordLength('中中a1234'), 11);
  assert.equal(validateNewPassword('中中a1234'), null, 'seven characters, eleven bytes: the server accepts it');
  assert.match(
    validateNewPassword('中文中文中文中a'),
    /^密码需为 8 到 20 位$/,
    'eight characters, 22 bytes: the server refuses it',
  );
  assert.equal(validateNewPassword('abcdefg1'), null);
  assert.match(validateNewPassword('abc1'), /^密码需为 8 到 20 位$/);
});

test('P2-F9 follow-up: both session merges use the one credential rule', () => {
  for (const file of ['components/AppLayout.tsx', 'components/AuthForms.tsx']) {
    assert.match(readRepoFile(file), /mergeSessionUser\(/, file);
  }
});

test('P5-O5 / P5-O6 / P6-O13: the policies match the app, and nothing points outside the repository', () => {
  const pkg = JSON.parse(readRepoFile('package.json'));
  assert.ok(!('react-google-recaptcha' in pkg.dependencies));
  assert.ok(!('@types/react-google-recaptcha' in (pkg.devDependencies ?? {})));
  assert.doesNotMatch(readRepoFile('app/layout.tsx'), /recaptcha/i);
  const policy = readRepoFile('app/policy/PolicyScreen.tsx');
  assert.match(policy, /彩彩 AI 对话/);
  assert.doesNotMatch(policy, /by-nc-sa/);
  for (const file of ['public/companions/ORIGIN.md', 'lib/format.ts', 'AGENTS.md']) {
    assert.doesNotMatch(readRepoFile(file), /picpony-review\/|fix\/K1\//, file);
  }
});

test('FollowHeight skips dead pre-commit height writes, batches sibling animations in one microtask, and guards Hero flights', async () => {
  const runtimeState = { phase: 'detail-idle' };
  let heroRunning = false;
  let stepAnimating = false;
  const { default: FollowHeight } = load(
    'components/FollowHeight.tsx',
    {
      react: {
        Component: class {
          constructor(props) {
            this.props = props;
          }
        },
      },
      'react/jsx-runtime': createReactHarness().jsxRuntime,
      '@/lib/appearance': { motionTier: () => 'standard' },
      '@/lib/hero/runtime': {
        getImageHeroRuntime: () => runtimeState,
        isImageHeroStepAnimating: () => stepAnimating,
        isImageHeroTransitionRunning: () => heroRunning,
      },
      '@/lib/heightMotion': heightMotion,
      '@/lib/springTiming': { springTiming: () => ({ duration: 200, easing: 'linear' }) },
    },
    { queueMicrotask },
  );

  const ops = [];
  const makeBox = (name, initialHeight, hasPresence = false) => {
    let heightValue = '';
    const node = {
      isConnected: true,
      _height: initialHeight,
      style: {
        get height() {
          return heightValue;
        },
        set height(v) {
          heightValue = v;
          ops.push(`write-height:${name}:${v}`);
        },
        clipPath: '',
      },
      setAttribute() {},
      removeAttribute() {},
      querySelector: (sel) => (hasPresence && sel === '[data-presence-key]' ? {} : null),
      getBoundingClientRect() {
        ops.push(`read:${name}`);
        return { height: this._height };
      },
      animate(keyframes) {
        ops.push(`animate:${name}:${keyframes[0].height}->${keyframes[1].height}`);
        return {
          finished: new Promise(() => {}),
          cancel() {},
        };
      },
    };
    return node;
  };

  // Two sibling `<FollowHeight>`s without PresenceList: pure reads in getSnapshot + componentDidUpdate,
  // followed by batched animate() calls in one shared microtask.
  const a = new FollowHeight({ watch: 'pending', children: null });
  const b = new FollowHeight({ watch: 'pending', children: null });
  const nodeA = makeBox('a', 40);
  const nodeB = makeBox('b', 0);
  a.setNode(nodeA);
  b.setNode(nodeB);

  a.props = { watch: 'ready', children: null };
  b.props = { watch: 'ready', children: null };
  const snapA = a.getSnapshotBeforeUpdate({ watch: 'pending', children: null });
  const snapB = b.getSnapshotBeforeUpdate({ watch: 'pending', children: null });
  nodeA._height = 120;
  nodeB._height = 80;
  a.componentDidUpdate({ watch: 'pending', children: null }, null, snapA);
  b.componentDidUpdate({ watch: 'pending', children: null }, null, snapB);

  assert.deepEqual(
    ops,
    ['read:a', 'read:b', 'read:a', 'read:b'],
    'no style writes or animations interleave between sibling reads',
  );
  await Promise.resolve();
  assert.deepEqual(ops, ['read:a', 'read:b', 'read:a', 'read:b', 'animate:a:40px->120px', 'animate:b:0px->80px']);

  // A box containing a PresenceList retains its pre-commit pin so bottom-anchored FLIP stays honest.
  ops.length = 0;
  const sheet = new FollowHeight({ children: null });
  const sheetNode = makeBox('sheet', 200, true);
  sheet.setNode(sheetNode);
  const sheetSnap = sheet.getSnapshotBeforeUpdate({ children: null });
  assert.deepEqual(ops, ['read:sheet', 'write-height:sheet:200px']);
  sheetNode._height = 140;
  sheet.componentDidUpdate({ children: null }, null, sheetSnap);
  assert.equal(sheetNode.style.height, '');
  await Promise.resolve();
  assert.equal(ops.at(-1), 'animate:sheet:200px->140px');

  // While a Hero flight is active, FollowHeight suppresses layout reads and animations completely.
  ops.length = 0;
  heroRunning = true;
  runtimeState.phase = 'opening.flight';
  const c = new FollowHeight({ watch: 'a', children: null });
  const nodeC = makeBox('c', 40);
  c.setNode(nodeC);
  c.props = { watch: 'b', children: null };
  const snapC = c.getSnapshotBeforeUpdate({ watch: 'a', children: null });
  assert.equal(snapC, null);
  assert.deepEqual(ops, []);

  // While an in-place detail step is animating at detail-idle, FollowHeight also stays silent.
  heroRunning = false;
  runtimeState.phase = 'detail-idle';
  stepAnimating = true;
  c.props = { watch: 'c', children: null };
  assert.equal(c.getSnapshotBeforeUpdate({ watch: 'b', children: null }), null);
  assert.deepEqual(ops, []);

  // Back-to-back synchronous commits before the microtask batch flushes preserve the original `from` height
  // (`100 -> 150 -> 150`, `100 -> 150 -> 200`, and `100 -> 150 -> 100` revert).
  stepAnimating = false;
  const rapid = new FollowHeight({ watch: 'v1', children: null });
  const rapidNode = makeBox('rapid', 100);
  rapid.setNode(rapidNode);

  ops.length = 0;
  rapid.props = { watch: 'v2', children: null };
  const s1 = rapid.getSnapshotBeforeUpdate({ watch: 'v1', children: null });
  rapidNode._height = 150;
  rapid.componentDidUpdate({ watch: 'v1', children: null }, null, s1);
  // Second synchronous commit lands before microtask flush at the same height (150): must still animate 100->150.
  rapid.props = { watch: 'v3', children: null };
  const s2 = rapid.getSnapshotBeforeUpdate({ watch: 'v2', children: null });
  assert.equal(s2.from, 100);
  assert.equal(s2.pinned, true);
  rapid.componentDidUpdate({ watch: 'v2', children: null }, null, s2);
  await Promise.resolve();
  assert.deepEqual(
    ops.filter((op) => op.startsWith('animate:')),
    ['animate:rapid:100px->150px'],
  );

  // `100 -> 150 -> 200` collapses cleanly into one `100px->200px` animation without jumping 100->150.
  const rapidGrow = new FollowHeight({ watch: 'g1', children: null });
  const growNode = makeBox('grow', 100);
  rapidGrow.setNode(growNode);
  ops.length = 0;
  rapidGrow.props = { watch: 'g2', children: null };
  const g1 = rapidGrow.getSnapshotBeforeUpdate({ watch: 'g1', children: null });
  growNode._height = 150;
  rapidGrow.componentDidUpdate({ watch: 'g1', children: null }, null, g1);
  rapidGrow.props = { watch: 'g3', children: null };
  const g2 = rapidGrow.getSnapshotBeforeUpdate({ watch: 'g2', children: null });
  assert.equal(g2.from, 100);
  growNode._height = 200;
  rapidGrow.componentDidUpdate({ watch: 'g2', children: null }, null, g2);
  await Promise.resolve();
  assert.deepEqual(
    ops.filter((op) => op.startsWith('animate:')),
    ['animate:grow:100px->200px'],
  );

  // `100 -> 150 -> 100` cancels cleanly with zero animation.
  const rapidRevert = new FollowHeight({ watch: 'r1', children: null });
  const revertNode = makeBox('revert', 100);
  rapidRevert.setNode(revertNode);
  ops.length = 0;
  rapidRevert.props = { watch: 'r2', children: null };
  const r1 = rapidRevert.getSnapshotBeforeUpdate({ watch: 'r1', children: null });
  revertNode._height = 150;
  rapidRevert.componentDidUpdate({ watch: 'r1', children: null }, null, r1);
  rapidRevert.props = { watch: 'r3', children: null };
  const r2 = rapidRevert.getSnapshotBeforeUpdate({ watch: 'r2', children: null });
  revertNode._height = 100;
  rapidRevert.componentDidUpdate({ watch: 'r2', children: null }, null, r2);
  await Promise.resolve();
  assert.deepEqual(
    ops.filter((op) => op.startsWith('animate:')),
    [],
  );
});

test('passive Stage chrome (DetailBack, DetailHeader, DetailActions) allocates zero hooks', () => {
  const { jsxRuntime } = createReactHarness();
  let hookCalls = 0;
  const forbidHook = () => {
    hookCalls += 1;
    throw new Error('Stage passive path must not call hooks');
  };
  const zeroHookReact = {
    forwardRef: (fn) => fn,
    useState: forbidHook,
    useEffect: forbidHook,
    useLayoutEffect: forbidHook,
    useRef: forbidHook,
    useId: forbidHook,
    useCallback: forbidHook,
    useMemo: forbidHook,
    useSyncExternalStore: forbidHook,
  };
  const svgIconStub = {
    SvgIcon: 'SvgIcon',
    pathIcon: () => 'PathIcon',
  };

  const { default: DetailBack } = load('components/DetailBack.tsx', {
    react: zeroHookReact,
    'react/jsx-runtime': jsxRuntime,
    '@/components/icons/common': { MdArrowBack: 'MdArrowBack' },
    './IconButton': { default: 'IconButton', iconButtonClasses: () => 'btn-cls' },
  });
  const backTree = DetailBack({ passive: true, onClick: () => {} }, null);
  assert.equal(backTree.type, 'button', 'passive DetailBack renders a lean native button directly');
  assert.equal(backTree.props.tabIndex, -1);
  assert.equal(backTree.props['aria-hidden'], 'true');

  const { default: DetailHeader } = load('components/DetailHeader.tsx', {
    react: zeroHookReact,
    'react/jsx-runtime': jsxRuntime,
    'next/link': { default: 'Link' },
    '@/components/Skeleton': { default: 'Skeleton' },
    '@/components/icons/shell': { MdPerson: 'MdPerson' },
    '@/lib/icons': { ICON: { dense: 16 } },
    '@/lib/format': {
      formatBytes: (n) => `${n}B`,
      formatCompactDateTime: () => '08/20',
      formatDate: () => '2026/08/20',
      formatDateTime: () => '2026/08/20 12:00',
    },
    '@/lib/imageDescription': { describeImage: () => 'desc' },
    '@/lib/mediaSize': { imageFormatOf: () => 'PNG' },
    '@/lib/hooks': { useNow: forbidHook },
    '@/lib/utils': { cn: (...parts) => parts.filter(Boolean).join(' ') },
    '@/components/Tooltip': { OptionalTooltip: 'OptionalTooltip' },
  });
  const headerTree = DetailHeader({
    image: { id: 1, width: 800, height: 600, uploader: 'Twilight', uploader_id: 2, created_at: '2026-08-20T00:00:00Z' },
    layout: 'stage',
    referenceNow: Date.now(),
  });
  assert.equal(typeof headerTree.type, 'function');
  const renderedHeader = headerTree.type(headerTree.props);
  assert.equal(renderedHeader.props['data-image-detail-reveal'], 'header');

  const { default: DetailActions } = load('components/detail/DetailActions.tsx', {
    react: zeroHookReact,
    'react/jsx-runtime': jsxRuntime,
    '@/components/Button': { default: 'Button' },
    '@/components/buttonStyles': { buttonClasses: () => 'primary-btn' },
    '@/components/IconButton': { default: 'IconButton', iconButtonClasses: () => 'icon-btn' },
    '@/components/Tooltip': { useTooltip: forbidHook },
    '@/components/icons/DownloadGlyph': { DownloadGlyph: 'DownloadGlyph' },
    '@/components/icons/actionGlyphs': {
      LibraryAddIcon: 'LibraryAddIcon',
      ShareIcon: 'ShareIcon',
      SlideshowIcon: 'SlideshowIcon',
    },
    '@/components/icons/SvgIcon': svgIconStub,
    '@/lib/hero/runtime': {
      getImageHeroRuntime: () => ({ phase: 'opening.flight' }),
      subscribeImageHeroRuntime: () => () => {},
    },
    '@/lib/utils': { cn: (...parts) => parts.filter(Boolean).join(' ') },
  });
  const actionsTree = DetailActions({ passive: true, canTranslate: true });
  const renderedActions = actionsTree.type(actionsTree.props);
  assert.equal(renderedActions.props['data-image-detail-actions'], true);
  assert.equal(renderedActions.props.inert, true);
  for (const icon of ['LibraryAddIcon', 'ShareIcon', 'SlideshowIcon']) {
    assert.ok(
      findElement(renderedActions, (el) => el.type === icon),
      `passive Stage uses the static ${icon}`,
    );
  }
  assert.equal(hookCalls, 0, 'zero hooks called across passive Stage chrome');
});

test('Collapse holds the scroller only for its own height transition, including a reversal', async () => {
  const frames = [];
  const { default: Collapse } = load('components/Collapse.tsx', {
    'react/jsx-runtime': createReactHarness().jsxRuntime,
    '@/lib/heightMotion': load('lib/heightMotion.ts', {}, { requestAnimationFrame: (fn) => frames.push(fn) }),
    '@/lib/utils': { cn: (...args) => args.join(' ') },
  });
  const attrs = new Map();
  const scroller = { setAttribute: (k, v) => attrs.set(k, v), removeAttribute: (k) => attrs.delete(k) };
  const propertyName = 'grid-template-rows';
  const opening = deferred();
  const closing = deferred();
  let current = opening;
  const panel = {
    closest: () => scroller,
    getAnimations: () => [{ playState: 'running', transitionProperty: propertyName, finished: current.promise }],
  };
  const { onTransitionRun } = Collapse({ open: true, children: null }).props;
  const start = (target, property) =>
    onTransitionRun({ currentTarget: panel, nativeEvent: { target, propertyName: property } });
  start(panel, 'opacity');
  start({}, propertyName);
  assert.equal(attrs.size, 0);

  start(panel, propertyName);
  assert.equal(attrs.get('data-follow-height-running'), 'true');
  current = closing;
  start(panel, propertyName);
  opening.reject();
  await Promise.resolve();
  assert.equal(attrs.get('data-follow-height-running'), 'true');
  closing.resolve();
  await Promise.resolve();
  frames.shift()();
  assert.equal(attrs.get('data-follow-height-running'), 'true', 'cover the final ResizeObserver delivery');
  frames.shift()();
  assert.equal(attrs.size, 0);
});

test('FollowHeight ref-counts data-follow-height-running on its enclosing scroller across overlapping animations and unmount', async () => {
  const { default: FollowHeight } = load(
    'components/FollowHeight.tsx',
    {
      react: {
        Component: class {
          constructor(props) {
            this.props = props;
          }
        },
      },
      'react/jsx-runtime': createReactHarness().jsxRuntime,
      '@/lib/appearance': { motionTier: () => 'standard' },
      '@/lib/hero/runtime': {
        getImageHeroRuntime: () => ({ phase: 'detail-idle' }),
        isImageHeroStepAnimating: () => false,
        isImageHeroTransitionRunning: () => false,
      },
      '@/lib/heightMotion': heightMotion,
      '@/lib/springTiming': { springTiming: () => ({ duration: 200, easing: 'linear' }) },
    },
    { queueMicrotask },
  );

  const scrollerAttrs = new Map();
  const scroller = {
    setAttribute: (k, v) => scrollerAttrs.set(k, String(v)),
    removeAttribute: (k) => scrollerAttrs.delete(k),
    getAttribute: (k) => scrollerAttrs.get(k) ?? null,
  };
  const resolvers = [];
  const makeNode = (height) => ({
    isConnected: true,
    _height: height,
    style: { height: '', clipPath: '' },
    setAttribute() {},
    removeAttribute() {},
    closest: () => scroller,
    querySelector: () => null,
    getBoundingClientRect() {
      return { height: this._height };
    },
    animate() {
      let done;
      const finished = new Promise((resolve) => {
        done = resolve;
      });
      resolvers.push(done);
      return { finished, cancel() {} };
    },
  });

  const a = new FollowHeight({ watch: 'pending', children: null });
  const b = new FollowHeight({ watch: 'pending', children: null });
  const nodeA = makeNode(40);
  const nodeB = makeNode(0);
  a.setNode(nodeA);
  b.setNode(nodeB);

  a.props = { watch: 'ready', children: null };
  b.props = { watch: 'ready', children: null };
  const snapA = a.getSnapshotBeforeUpdate({ watch: 'pending', children: null });
  const snapB = b.getSnapshotBeforeUpdate({ watch: 'pending', children: null });
  nodeA._height = 160;
  nodeB._height = 90;
  a.componentDidUpdate({ watch: 'pending', children: null }, null, snapA);
  b.componentDidUpdate({ watch: 'pending', children: null }, null, snapB);
  await Promise.resolve();

  assert.equal(scroller.getAttribute('data-follow-height-running'), 'true');
  assert.equal(resolvers.length, 2);

  // First sibling finishes while second is still running: flag stays active.
  resolvers[0]();
  await Promise.resolve();
  assert.equal(scroller.getAttribute('data-follow-height-running'), 'true');

  // Second sibling unmounts mid-flight: ref count hits 0 and attribute clears cleanly.
  b.componentWillUnmount();
  assert.equal(scroller.getAttribute('data-follow-height-running'), null);
});

test('DetailBack activates on clean touch pointerup, consumes the trailing click, and leaves mouse/keyboard intact', () => {
  const hooks = createReactHarness();
  const winListeners = new Map();
  let now = 1000;
  const fakeWindow = {
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn);
    },
    setTimeout: () => 1,
    clearTimeout: () => {},
  };
  const { default: DetailBack } = load(
    'components/DetailBack.tsx',
    {
      react: { ...hooks.react, forwardRef: (fn) => fn },
      'react/jsx-runtime': hooks.jsxRuntime,
      '@/components/icons/common': { MdArrowBack: 'MdArrowBack' },
      './IconButton': { default: 'IconButton', iconButtonClasses: () => 'btn-cls' },
    },
    { window: fakeWindow, performance: { now: () => now } },
  );

  let clicks = 0;
  const renderLive = () => {
    const outer = DetailBack({ onClick: () => (clicks += 1) }, null);
    return hooks.render(() => outer.type(outer.props, null));
  };

  const btn = renderLive();
  // 1. Clean touch tap (<= 15px, <= 450ms): activates immediately on pointerup.
  btn.props.onPointerDown({
    pointerType: 'touch',
    isPrimary: true,
    button: 0,
    pointerId: 7,
    clientX: 28,
    clientY: 88,
    timeStamp: 1000,
    defaultPrevented: false,
  });
  btn.props.onPointerUp({
    pointerType: 'touch',
    isPrimary: true,
    button: 0,
    pointerId: 7,
    clientX: 32,
    clientY: 91,
    timeStamp: 1060,
    defaultPrevented: false,
  });
  assert.equal(clicks, 1, 'clean touch pointerup triggers Back immediately');

  // Trailing synthetic compatibility click within 400ms is consumed both at window capture and button level.
  now = 1073;
  let prevented = false;
  let stopped = false;
  let stoppedImmediate = false;
  for (const listener of [...(winListeners.get('click') ?? [])]) {
    listener({
      detail: 1,
      clientX: 32,
      clientY: 91,
      preventDefault: () => (prevented = true),
      stopPropagation: () => (stopped = true),
      stopImmediatePropagation: () => (stoppedImmediate = true),
    });
  }
  assert.equal(prevented && stopped && stoppedImmediate, true, 'window capture swallows trailing ghost click');
  let reactSwallowed = false;
  btn.props.onClick({
    detail: 1,
    preventDefault: () => (reactSwallowed = true),
    stopPropagation: () => {},
  });
  assert.equal(reactSwallowed, true, 'button onClick swallows duplicate trailing click');
  assert.equal(clicks, 1, 'trailing click never double-fires Back');

  // 2. Keyboard activation (`detail === 0`) is never swallowed.
  btn.props.onClick({ detail: 0, preventDefault() {}, stopPropagation() {} });
  assert.equal(clicks, 2, 'keyboard Enter/Space still triggers Back');

  // 3. Mouse pointerup never triggers early; mouse click fires normally.
  now = 2000;
  btn.props.onPointerDown({
    pointerType: 'mouse',
    isPrimary: true,
    button: 0,
    pointerId: 1,
    clientX: 28,
    clientY: 88,
    timeStamp: 2000,
    defaultPrevented: false,
  });
  btn.props.onPointerUp({
    pointerType: 'mouse',
    isPrimary: true,
    button: 0,
    pointerId: 1,
    clientX: 28,
    clientY: 88,
    timeStamp: 2040,
    defaultPrevented: false,
  });
  assert.equal(clicks, 2, 'mouse pointerup does not double-activate');
  btn.props.onClick({ detail: 1, preventDefault() {}, stopPropagation() {} });
  assert.equal(clicks, 3, 'mouse click activates normally');

  // 4. Touch drag (> 15px) or long press (> 450ms) never activates on pointerup.
  btn.props.onPointerDown({
    pointerType: 'touch',
    isPrimary: true,
    button: 0,
    pointerId: 8,
    clientX: 28,
    clientY: 88,
    timeStamp: 3000,
    defaultPrevented: false,
  });
  btn.props.onPointerMove({ pointerId: 8, clientX: 50, clientY: 88 });
  btn.props.onPointerUp({
    pointerType: 'touch',
    isPrimary: true,
    button: 0,
    pointerId: 8,
    clientX: 50,
    clientY: 88,
    timeStamp: 3080,
    defaultPrevented: false,
  });
  assert.equal(clicks, 3, 'drifted touch (>15px) does not activate');

  btn.props.onPointerDown({
    pointerType: 'touch',
    isPrimary: true,
    button: 0,
    pointerId: 9,
    clientX: 28,
    clientY: 88,
    timeStamp: 4000,
    defaultPrevented: false,
  });
  btn.props.onPointerUp({
    pointerType: 'touch',
    isPrimary: true,
    button: 0,
    pointerId: 9,
    clientX: 28,
    clientY: 88,
    timeStamp: 4520,
    defaultPrevented: false,
  });
  assert.equal(clicks, 3, 'long press (>450ms) yields to tooltip instead of activating Back');
  hooks.dispose();
});

test('FollowHeight skips sub-1px deltas and animates >= 1px expansions', async () => {
  const { default: FollowHeight } = load(
    'components/FollowHeight.tsx',
    {
      react: {
        Component: class {
          constructor(props) {
            this.props = props;
          }
        },
      },
      'react/jsx-runtime': createReactHarness().jsxRuntime,
      '@/lib/appearance': { motionTier: () => 'standard' },
      '@/lib/hero/runtime': {
        getImageHeroRuntime: () => ({ phase: 'detail-idle' }),
        isImageHeroStepAnimating: () => false,
        isImageHeroTransitionRunning: () => false,
      },
      '@/lib/heightMotion': heightMotion,
      '@/lib/springTiming': { springTiming: () => ({ duration: 200, easing: 'linear' }) },
    },
    { queueMicrotask },
  );

  const ops = [];
  const makeNode = (height) => ({
    isConnected: true,
    _height: height,
    style: { height: '', clipPath: '' },
    setAttribute() {},
    removeAttribute() {},
    closest: () => null,
    querySelector: () => null,
    getBoundingClientRect() {
      ops.push('read');
      return { height: this._height };
    },
    animate(keyframes) {
      ops.push(`animate:${keyframes[0].height}->${keyframes[1].height}`);
      return { finished: new Promise(() => {}), cancel() {} };
    },
  });

  // 1. Sub-1px rounding deltas skip WAAPI animation.
  const box = new FollowHeight({ watch: 'initial', children: null });
  const node = makeNode(100);
  box.setNode(node);
  box.props = { watch: 'subpixel', children: null };
  const subSnap = box.getSnapshotBeforeUpdate({ watch: 'initial', children: null });
  node._height = 100.8;
  box.componentDidUpdate({ watch: 'initial', children: null }, null, subSnap);
  await Promise.resolve();
  assert.deepEqual(
    ops.filter((op) => op.startsWith('animate:')),
    [],
    'sub-1px delta must not spawn a WAAPI height run',
  );

  // 2. Real expansion (>= 1px) animates normally.
  ops.length = 0;
  node._height = 100;
  box.props = { watch: 'expanded', children: null };
  const growSnap = box.getSnapshotBeforeUpdate({ watch: 'subpixel', children: null });
  node._height = 220;
  box.componentDidUpdate({ watch: 'subpixel', children: null }, null, growSnap);
  await Promise.resolve();
  assert.deepEqual(
    ops.filter((op) => op.startsWith('animate:')),
    ['animate:100px->220px'],
  );
});

test('HeroStageActive renders static non-shimmer tag placeholders matching the regular tag frame', () => {
  const { jsxRuntime } = createReactHarness();
  const react = {
    memo: (fn) => fn,
    useLayoutEffect() {},
    useRef: (current) => ({ current }),
  };
  const tagSections = load('components/detail/DetailTagSections.tsx', {
    'react/jsx-runtime': jsxRuntime,
    '@/components/Skeleton': { default: 'Skeleton' },
  });
  const { default: HeroStageActive } = load('components/HeroStageActive.tsx', {
    react,
    'react/jsx-runtime': jsxRuntime,
    '@/components/DetailHeader': { default: 'DetailHeader' },
    '@/components/DetailBack': { default: 'DetailBack' },
    '@/lib/hero/mediaBox': { getHeroMediaStyle: () => ({}) },
    '@/components/detail/DetailActions': { default: 'DetailActions' },
    '@/components/detail/DetailTagSections': tagSections,
    '@/components/detail/DetailVotes': { default: 'DetailVotes' },
    '@/lib/constants': { LS_KEYS: { detailMobilePullDismiss: 'detailMobilePullDismiss' } },
    '@/lib/detailRow': { completeDetailRow: (img) => img },
    '@/lib/hero/runtime': { interruptImageHero() {}, registerImageHeroStage: () => () => {} },
  });

  function expand(node) {
    if (Array.isArray(node)) return node.map(expand);
    if (!node || typeof node !== 'object') return node;
    if (typeof node.type === 'function') return expand(node.type(node.props));
    if (node.props?.children !== undefined) {
      return { ...node, props: { ...node.props, children: expand(node.props.children) } };
    }
    return node;
  }

  const tree = expand(
    HeroStageActive({
      phase: 'opening',
      sessionId: 1,
      snapshot: {
        createdAt: 1000,
        mediaType: 'image',
        image: { id: 42, width: 800, height: 600, view_url: '/42.png', tags: ['safe'] },
      },
    }),
  );

  const regularSection = findElement(tree, (el) => el.props?.['data-image-detail-tag-section'] === 'regular');
  assert.ok(regularSection, 'Stage keeps the regular tag section frame');
  const heading = findElement(regularSection, (el) => el.type === 'h2');
  assert.equal(heading.props.children, '标签');
  const shimmer = findElement(
    regularSection,
    (el) => el.type === 'Skeleton' || /\bskeleton\b/.test(String(el.props?.className ?? '')),
  );
  assert.equal(shimmer, undefined, 'Stage tag placeholders must not carry shimmer .skeleton classes');
  const pill1 = findElement(regularSection, (el) => String(el.props?.className ?? '').includes('w-16'));
  const pill2 = findElement(regularSection, (el) => String(el.props?.className ?? '').includes('w-24'));
  assert.ok(pill1 && pill2, 'Stage keeps both static placeholder pills');
});

test('root layout suppresses Next.js default viewport tag churn and renders static viewport/icon tags once', () => {
  const layoutSource = readRepoFile('app/layout.tsx');
  assert.match(
    layoutSource,
    /export const viewport:\s*Viewport\s*=\s*\{[\s\S]*?width:\s*undefined,[\s\S]*?initialScale:\s*undefined/,
    'export const viewport must explicitly clear width and initialScale to suppress Next.js default viewport emission',
  );
  assert.match(
    layoutSource,
    /<meta\s+name="viewport"\s+content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content"\s*\/>/,
    'static root <head> must render the single viewport meta tag once',
  );
  const metadataBlock = layoutSource.match(/export const metadata:\s*Metadata\s*=\s*\{[\s\S]*?\n\};/)?.[0] ?? '';
  assert.ok(metadataBlock.includes("template: '%s - PicPony'"), 'root metadata keeps the route title template');
  for (const field of ['applicationName', 'icons', 'appleWebApp']) {
    assert.equal(
      metadataBlock.includes(`${field}:`),
      false,
      `root metadata must not emit static ${field} tags through Next.js MetadataBoundary`,
    );
  }
});

test('app/globals.css forbids universal general-sibling (~ *) selectors that trigger whole-document invalidation', () => {
  const css = readRepoFile('app/globals.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const universalSibling = css.match(/[^\n{};]*~\s*\*[^\n{;]*/g) ?? [];
  assert.deepEqual(
    universalSibling,
    [],
    `app/globals.css must never declare universal sibling (~ *) rules: ${universalSibling.join(' | ')}`,
  );
  assert.match(
    css,
    /\.selection-peer:focus-visible\s*\+\s*\[data-selection-host\]/,
    'selection focus halo must use the direct adjacent .selection-peer + [data-selection-host] rule',
  );
  for (const file of ['components/Checkbox.tsx', 'components/Radio.tsx', 'components/ToggleSwitch.tsx']) {
    const source = readRepoFile(file);
    assert.ok(source.includes('selection-peer'), `${file} must mark its input with selection-peer`);
    assert.ok(source.includes('data-selection-host=""'), `${file} must mark its adjacent state host`);
    assert.ok(
      source.includes('var(--selection-focus-opacity,'),
      `${file} must drive [data-selection-tint] from --selection-focus-opacity`,
    );
  }
});

test('detail overlay uses size+layout+style containment and gallery anchor uses style-only containment', () => {
  const css = readRepoFile('app/globals.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const overlayMatch = css.match(/(?:^|\})\s*\[data-image-detail-overlay\]\s*\{([^}]*)\}/);
  assert.ok(overlayMatch, '[data-image-detail-overlay] base rule must exist in app/globals.css');
  assert.match(overlayMatch[1], /container\s*:\s*image-detail-chrome\s*\/\s*size\s*;/);
  assert.match(overlayMatch[1], /contain\s*:\s*layout\s+style\s*;/);

  const anchorBlocks = [...css.matchAll(/(?<=^|\})\s*([^{}]*\.image-hero-gallery-anchor[^{}]*)\{([^}]*)\}/g)].map(
    (m) => m[2],
  );
  assert.ok(anchorBlocks.length > 0, '.image-hero-gallery-anchor rule must exist in app/globals.css');
  const anchorDecls = anchorBlocks.join('\n');
  assert.match(anchorDecls, /contain\s*:\s*style\s*;/, '.image-hero-gallery-anchor must declare contain: style');
  assert.doesNotMatch(
    anchorDecls,
    /contain\s*:[^;]*\b(?:layout|paint|size|strict|content)\b/,
    '.image-hero-gallery-anchor must not add layout/paint/size containment that creates a stacking context',
  );

  const picDetail = readRepoFile('components/PicDetail.tsx');
  assert.equal(
    (picDetail.match(/data-image-detail-overlay/g) ?? []).length,
    1,
    'PicDetail emits data-image-detail-overlay strictly on its absolute overlay shell, not direct page view',
  );
  assert.match(picDetail, /style=\{\{\s*contentVisibility:\s*'visible',\s*contain:\s*'none'\s*\}\}/);
});

test('useBackgroundSearchParams stabilizes ReadonlyURLSearchParams identity by serialized query string', async () => {
  const { ReadonlyURLSearchParams } = await import('next/navigation.js');
  let frozenValue = null;
  let liveParams = new ReadonlyURLSearchParams();
  let memoEntry = null;
  const react = {
    createContext: (initial) => ({ _current: initial, Provider: 'Provider' }),
    useContext: () => frozenValue,
    useMemo: (factory, deps) => {
      if (memoEntry && deps.length === memoEntry.deps.length && deps.every((d, i) => Object.is(d, memoEntry.deps[i]))) {
        return memoEntry.value;
      }
      const value = factory();
      memoEntry = { deps, value };
      return value;
    },
  };
  const { useBackgroundSearchParams } = load('components/BackgroundLocation.tsx', {
    react,
    'react/jsx-runtime': createReactHarness().jsxRuntime,
    'next/navigation': { ReadonlyURLSearchParams, useSearchParams: () => liveParams },
  });

  const empty1 = useBackgroundSearchParams();
  assert.ok(empty1 instanceof ReadonlyURLSearchParams);
  assert.equal(empty1.toString(), '');
  assert.throws(() => empty1.set('a', '1'), /ReadonlyURLSearchParams/);

  liveParams = new ReadonlyURLSearchParams();
  assert.equal(useBackgroundSearchParams(), empty1, 'fresh empty live params keep identity');

  frozenValue = '';
  assert.equal(useBackgroundSearchParams(), empty1, 'freezing an empty query keeps identity');

  frozenValue = '?tab=forum';
  const forum1 = useBackgroundSearchParams();
  assert.notEqual(forum1, empty1);
  assert.equal(forum1.get('tab'), 'forum');

  frozenValue = null;
  liveParams = new ReadonlyURLSearchParams('tab=forum');
  assert.equal(useBackgroundSearchParams(), forum1, 'unfreezing to an identical live query keeps identity');

  liveParams = new ReadonlyURLSearchParams('tab=forum');
  assert.equal(useBackgroundSearchParams(), forum1, 'fresh live params with identical query keep identity');

  frozenValue = 'tab=forum&page=2';
  const page2 = useBackgroundSearchParams();
  assert.notEqual(page2, forum1);
  assert.equal(page2.get('page'), '2');
});

test('HomeContent isolates usePathname inside null-rendering GalleryUrlSync leaf', () => {
  const home = readRepoFile('app/HomeContent.tsx').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.equal((home.match(/\busePathname\s*\(/g) ?? []).length, 1, 'HomeContent should subscribe to usePathname once');
  assert.match(
    home,
    /function GalleryUrlSync\([\s\S]*?const ownEntry = usePathname\(\) === '\/';[\s\S]*?return null;\s*\}/,
    'usePathname() must live inside the null-rendering GalleryUrlSync leaf component',
  );
});
