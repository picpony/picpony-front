/** The shell's pure contracts: masonry placement, the home pill's history model, the tab strip's motion, the maintenance read. */
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { test } from 'node:test';
import { flush, plain } from '../helpers/env.mjs';
import {
  createReactHarness,
  createTsLoader,
  findAllElements,
  findElement,
  loadTsModule,
} from '../helpers/vmLoader.mjs';

const load = (file, overrides = {}, globals = {}) => loadTsModule(file, { overrides, globals, resolveImports: false });

// A picture opened without a hero flight still remembers its original list after visiting
// another route. The shell must not reinterpret the route just left as the picture's source.
test('plain detail origins follow history entries across a visit to another page', () => {
  const window = {
    location: { pathname: '/pic/7', search: '' },
    history: { state: { tree: ['search', 'q=pony'] } },
    navigation: { currentEntry: { key: 'picture-a' } },
  };
  const memory = load(
    'lib/detailBackground.ts',
    { '@/lib/historyLayers': { isHistoryLayerState: (s) => Boolean(s?.layer) } },
    { window },
  );
  memory.rememberDetailBackground('/pic/7', { pathname: '/search', search: 'q=pony&page=3' });
  window.location.pathname = '/admin';
  window.navigation.currentEntry.key = 'admin';
  memory.rememberDetailBackground('/pic/7', { pathname: '/admin', search: '' });
  assert.equal(memory.readDetailBackground('/pic/7'), null, 'a pending old render cannot name a new entry');
  window.location.pathname = '/pic/7';
  window.navigation.currentEntry.key = 'picture-a';
  window.history.state = { tree: ['search', 'q=pony'], replaced: true };
  assert.equal(memory.readDetailBackground('/pic/7').pathname, '/search');
  assert.equal(memory.readDetailBackground('/pic/7').search, 'q=pony&page=3');
  window.navigation.currentEntry.key = 'picture-b';
  window.history.state = { tree: ['favorites', '12'] };
  memory.rememberDetailBackground('/pic/7', { pathname: '/favorites/folder/12', search: 'page=2' });
  assert.equal(memory.readDetailBackground('/pic/7').pathname, '/favorites/folder/12');
  window.navigation.currentEntry.key = 'picture-a';
  assert.equal(memory.readDetailBackground('/pic/7').pathname, '/search');
});

test('without Navigation API, opaque restored state separates one picture opened from two queries', () => {
  const window = {
    location: { pathname: '/pic/7', search: '' },
    history: { state: { tree: ['search', { q: 'first' }] } },
  };
  const memory = load(
    'lib/detailBackground.ts',
    { '@/lib/historyLayers': { isHistoryLayerState: (s) => Boolean(s?.layer) } },
    { window },
  );
  memory.rememberDetailBackground('/pic/7', { pathname: '/search', search: 'q=first' });
  window.history.state = { tree: ['search', { q: 'second' }] };
  memory.rememberDetailBackground('/pic/7', { pathname: '/search', search: 'q=second' });
  assert.equal(memory.readDetailBackground('/pic/7').search, 'q=second');
  window.history.state = JSON.parse('{"tree":["search",{"q":"first"}]}');
  assert.equal(memory.readDetailBackground('/pic/7').search, 'q=first');
  window.history.state = { layer: true, tree: ['search', { q: 'first' }] };
  memory.rememberDetailBackground('/pic/7', { pathname: '/admin', search: '' });
  assert.equal(memory.readDetailBackground('/pic/7'), null, 'modal entries have no origin of their own');
  window.history.state = { tree: ['search', { q: 'first' }] };
  assert.equal(memory.readDetailBackground('/pic/7').search, 'q=first');
});

test('server rendering never reads or records another browser document’s detail origin', () => {
  const memory = load('lib/detailBackground.ts', {
    '@/lib/historyLayers': { isHistoryLayerState: () => false },
  });
  memory.rememberDetailBackground('/pic/7', { pathname: '/search', search: 'q=private' });
  assert.equal(memory.readDetailBackground('/pic/7'), null);
});

test('Next restored-tree refresh hints cannot change a no-Navigation-API detail origin', () => {
  const state = (query, restored = false) => ({
    __NA: true,
    __PRIVATE_NEXTJS_INTERNALS_TREE: {
      tree: [
        '',
        {
          children: [
            'search',
            {
              children: [
                `__PAGE__?${JSON.stringify({ q: query })}`,
                {},
                restored ? [`/search?q=${query}`, `?q=${query}`] : null,
                null,
                4096,
              ],
            },
            null,
            null,
            4096,
          ],
          imageDetail: [
            '(__SLOT__)',
            {
              children: [
                '(.)pic',
                {
                  children: [['id', '7', 'd', []], { children: ['__PAGE__', {}, null, null, 4096] }, null, null, 4096],
                },
                null,
                null,
                4096,
              ],
            },
            null,
            null,
            4096,
          ],
        },
        null,
        null,
        restored ? 4116 : 4096,
      ],
      renderedSearch: '',
    },
  });
  const window = {
    location: { pathname: '/pic/7', search: '' },
    history: { state: state('first') },
  };
  const memory = load(
    'lib/detailBackground.ts',
    { '@/lib/historyLayers': { isHistoryLayerState: () => false } },
    { window },
  );
  memory.rememberDetailBackground('/pic/7', { pathname: '/search', search: 'q=first' });
  window.history.state = state('second');
  memory.rememberDetailBackground('/pic/7', { pathname: '/search', search: 'q=second' });
  window.history.state = state('first', true);
  assert.equal(memory.readDetailBackground('/pic/7').search, 'q=first');
  window.history.state = state('second', true);
  assert.equal(memory.readDetailBackground('/pic/7').search, 'q=second');
});

// --- lib/masonry.ts -----------------------------------------------------------------------

test('masonry places every card for all three column counts, shortest column first', () => {
  const { masonryLayout, MASONRY_COLUMN_COUNTS } = load('lib/masonry.ts', {
    '@/lib/utils': { clamp: (v, lo, hi) => Math.min(hi, Math.max(lo, v)) },
  });
  assert.deepEqual(plain(MASONRY_COLUMN_COUNTS), [2, 3, 4]);
  // Aspect ratios (height / width): 1, 2, 0.5, 1, 1.5
  const items = [
    { width: 100, height: 100 },
    { width: 100, height: 200 },
    { width: 200, height: 100 },
    { width: 50, height: 50 },
    { width: 100, height: 150 },
  ];
  const { grid, items: placed } = masonryLayout(items);
  assert.equal(placed.length, items.length);

  // Two columns: 0→c0, 1→c1, 2→c0 (1 < 2), 3→c0 (1.5 < 2), 4→c1 (2 < 2.5).
  assert.deepEqual(
    placed.map((p) => p['--mc2']),
    ['0', '1', '0', '0', '1'],
  );
  assert.deepEqual(
    placed.map((p) => p['--ma2']),
    ['0', '0', '1', '1.5', '2'],
  );
  assert.deepEqual(
    placed.map((p) => p['--mk2']),
    ['0', '0', '1', '2', '1'],
  );
  assert.equal(
    grid['--mh2'],
    'max(calc(2.5 * var(--masonry-w) + 2 * var(--masonry-gap)), calc(3.5 * var(--masonry-w) + 1 * var(--masonry-gap)))',
  );

  // Four columns: the first four take one column each (ties go left), the fifth the shortest.
  assert.deepEqual(
    placed.map((p) => p['--mc4']),
    ['0', '1', '2', '3', '2'],
  );
  assert.equal(placed[4]['--ma4'], '0.5');
  assert.equal(placed[4]['--mk4'], '1');

  // The server and the client must serialise the identical strings.
  assert.equal(JSON.stringify(masonryLayout(items)), JSON.stringify({ grid, items: placed }));
});

test('masonry treats a card without dimensions as square and an empty grid as zero height', () => {
  const { masonryLayout } = load('lib/masonry.ts', {
    '@/lib/utils': { clamp: (v, lo, hi) => Math.min(hi, Math.max(lo, v)) },
  });
  const { grid, items } = masonryLayout([{}, { width: 0, height: 0 }]);
  assert.deepEqual(
    items.map((p) => p['--mc2']),
    ['0', '1'],
  );
  assert.equal(
    grid['--mh3'],
    'max(calc(1 * var(--masonry-w) + 0 * var(--masonry-gap)), calc(1 * var(--masonry-w) + 0 * var(--masonry-gap)))',
  );
  assert.equal(masonryLayout([]).grid['--mh2'], '0px');
  const one = masonryLayout([{ width: 100, height: 50 }]);
  assert.equal(one.grid['--mh4'], 'calc(0.5 * var(--masonry-w) + 0 * var(--masonry-gap))');
});

// --- lib/homeTabs.ts ----------------------------------------------------------------------

function fakeBrowser(entries, index) {
  const list = entries.map((url) => ({ url }));
  const calls = [];
  const listeners = new Map();
  const origin = 'http://app.test';
  const location = {
    origin,
    get pathname() {
      return new URL(list[index].url, origin).pathname;
    },
    get search() {
      return new URL(list[index].url, origin).search;
    },
    get hash() {
      return new URL(list[index].url, origin).hash;
    },
  };
  const history = {
    get state() {
      return list[index].state;
    },
    get length() {
      return list.length;
    },
    pushState(state, _title, url = list[index].url) {
      calls.push(['push', url]);
      list.splice(index + 1, Infinity, { url, state });
      index += 1;
    },
    replaceState(state, _title, url = list[index].url) {
      calls.push(['replace', url]);
      list[index] = { url, state };
    },
    back() {
      calls.push(['back']);
      this.go(-1);
    },
    go(delta) {
      index += delta;
      setImmediate(() => (listeners.get('popstate') ?? []).forEach((fn) => fn()));
    },
  };
  const window = {
    location,
    history,
    navigation: {
      get currentEntry() {
        return { url: new URL(list[index].url, origin).href, index, key: `entry:${index}` };
      },
      entries: () => list.map((entry, i) => ({ url: new URL(entry.url, origin).href, index: i })),
    },
    addEventListener(type, fn) {
      listeners.set(type, [...(listeners.get(type) ?? []), fn]);
    },
    removeEventListener(type, fn) {
      listeners.set(
        type,
        (listeners.get(type) ?? []).filter((f) => f !== fn),
      );
    },
    /* A frame and a task, each one turn of the event loop here — the write waits for both. */
    requestAnimationFrame: (fn) => setImmediate(fn),
    cancelAnimationFrame: (handle) => clearImmediate(handle),
    setTimeout: (fn) => setImmediate(fn),
    clearTimeout: (handle) => clearImmediate(handle),
  };
  const dispatch = (type) => (listeners.get(type) ?? []).forEach((fn) => fn());
  return { window, calls, dispatch, url: () => list[index].url, index: () => index };
}

/* Long enough for the settled overlay check, the frame and the task behind it. */
const settle = async () => {
  for (let i = 0; i < 6; i += 1) await flush();
};

function loadHomeTabs(browser) {
  return createTsLoader({
    overrides: {
      '@/lib/historyLayers': { settleHistoryLayers: () => Promise.resolve() },
    },
    globals: { window: browser.window },
    jsx: false,
  })('lib/homeTabs.ts');
}

test('session pagination restores the visited page and its filters without putting private state into history', async () => {
  const browser = fakeBrowser(['/history'], 0);
  const { window } = browser;
  delete window.navigation;
  const hooks = createReactHarness();
  const loadPage = createTsLoader({ overrides: hooks.dependencies, globals: { window } });
  const { usePageState, useScreenPage, clearScreenState } = loadPage('lib/screenState.ts');
  const { currentPageRun } = loadPage('lib/pageHistory.ts');
  const render = async () => {
    const result = hooks.render(() => {
      const [date, setDate] = usePageState('history:date', '');
      return { ...useScreenPage('history:page', 'private-owner'), date, setDate };
    });
    await hooks.effects();
    return result;
  };
  const visit = async (delta) => {
    window.history.go(delta);
    await flush();
    return render();
  };
  const first = await render();
  first.setDate('2026-01-01');
  (await render()).turnPage(4);
  const fourth = await render();
  assert.equal(fourth.page, 4);
  fourth.turnPage(4);
  fourth.turnPage(0);
  assert.equal(window.history.length, 2);
  assert.equal(browser.url(), '/history');
  assert.doesNotMatch(JSON.stringify(window.history.state), /private-owner|2026-01-01/);
  fourth.turnPage(2);
  const second = await render();
  second.setDate('2026-02-02');
  second.setPage(1);
  await render();
  assert.equal(window.history.length, 3, 'internal adjustments do not push');
  const back = await visit(-1);
  assert.equal(back.page, 4);
  assert.equal(back.date, '2026-01-01');
  assert.equal(currentPageRun().depth, 1);
  const forward = await visit(1);
  assert.equal(forward.page, 1);
  assert.equal(forward.date, '2026-02-02');
  assert.equal((await visit(-2)).page, 1);
  assert.equal(currentPageRun().depth, 0);
  hooks.dispose();
  clearScreenState();
  const signedOut = await visit(1);
  assert.equal(signedOut.page, 1);
  assert.equal(signedOut.date, '');
  hooks.dispose();
});

test('leaving a deleted thread skips its reply turns but never jumps to an unverified origin', () => {
  for (const origin of ['in-app', 'cold', 'unknown']) {
    const urls = origin === 'cold' ? ['/forum/5'] : ['/?tab=forum', '/forum/5'];
    const browser = fakeBrowser(urls, urls.length - 1);
    if (origin === 'unknown') delete browser.window.navigation;
    const replaced = [];
    const router = { back: () => browser.window.history.back(), replace: (...args) => replaced.push(args) };
    const loadPage = createTsLoader({
      globals: { window: browser.window },
      overrides: { react: { useCallback: (fn) => fn }, 'next/navigation': { useRouter: () => router } },
    });
    const { writePageUrl } = loadPage('lib/pageHistory.ts');
    const { useBackOrParent } = loadPage('lib/backNavigation.ts');
    writePageUrl('/forum/5', 4, 'push');
    writePageUrl('/forum/5', 2, 'push');
    useBackOrParent('/?tab=forum')();
    assert.equal(browser.url(), '/forum/5?page=4', 'ordinary Back is one turn');
    browser.window.history.go(1);
    useBackOrParent('/?tab=forum', { skipPageTurns: true })();
    if (origin === 'in-app') {
      assert.equal(browser.url(), '/?tab=forum');
      assert.equal(replaced.length, 0);
    } else {
      assert.deepEqual(plain(replaced), [['/?tab=forum', { scroll: false }]]);
    }
  }
});

test('page URLs keep unrelated parameters, ignore background writes and correct in place', () => {
  const { window, calls, url } = fakeBrowser(['/?view=discussed&keep=yes'], 0);
  const { writePageUrl } = createTsLoader({ globals: { window } })('lib/pageHistory.ts');
  writePageUrl('/', 3, 'push', { view: 'discussed' });
  writePageUrl('/', 3, 'push');
  writePageUrl('/favorites/folder/1', 7, 'push');
  writePageUrl('/', 1, 'replace', { view: null });
  assert.deepEqual(calls, [
    ['push', '/?view=discussed&keep=yes&page=3'],
    ['replace', '/?keep=yes'],
  ]);
  assert.equal(url(), '/?keep=yes');
});

test('the home pill pushes 论坛 once and goes back to 图库, never accumulating entries', async () => {
  const browser = fakeBrowser(['/settings', '/'], 1);
  const tabs = loadHomeTabs(browser);
  tabs.writeHomeTab('forum');
  await settle();
  assert.deepEqual(browser.calls, [['push', '/?tab=forum']]);
  tabs.writeHomeTab('gallery');
  await settle();
  assert.deepEqual(browser.calls.at(-1), ['back']);
  assert.equal(browser.url(), '/');
  tabs.writeHomeTab('forum');
  await settle();
  assert.deepEqual(browser.calls.at(-1), ['push', '/?tab=forum']);
  assert.equal(browser.window.history.length, 3, 'the forward entry is replaced, not stacked');
});

test('论坛 reached from another screen goes to 图库 by replacing, so Back still leaves', async () => {
  const browser = fakeBrowser(['/about', '/?tab=forum'], 1);
  const tabs = loadHomeTabs(browser);
  tabs.writeHomeTab('gallery');
  await settle();
  assert.deepEqual(browser.calls, [['replace', '/']]);
});

test('a burst of taps settles on the last one', async () => {
  const browser = fakeBrowser(['/'], 0);
  const tabs = loadHomeTabs(browser);
  tabs.writeHomeTab('forum');
  assert.equal(tabs.homeTabTarget(), 'forum');
  assert.equal(tabs.homeTabSettled('gallery'), false);
  assert.equal(tabs.isHomeTabWaypoint('home-discussed'), false);
  tabs.writeHomeTab('gallery');
  assert.equal(tabs.homeTabTarget(), 'gallery');
  assert.equal(tabs.homeTabSettled('gallery'), true, 'no route commit will clear the cancelled selection');
  await settle();
  assert.deepEqual(browser.calls, [], 'the last request is the tab already shown');
});

test('a newer home tap wins while the gallery traversal is still pending', async () => {
  const browser = fakeBrowser(['/', '/?tab=forum'], 1);
  const tabs = loadHomeTabs(browser);
  const history = browser.window.history;
  const land = history.back.bind(history);
  history.back = () => {};
  tabs.writeHomeTab('gallery');
  await settle();
  assert.equal(browser.url(), '/?tab=forum');
  assert.equal(tabs.homeTabTarget(), 'gallery');
  tabs.writeHomeTab('forum');
  assert.equal(tabs.homeTabSettled('forum'), false);
  land();
  assert.equal(browser.url(), '/');
  assert.equal(tabs.isHomeTabWaypoint('gallery'), true);
  assert.equal(tabs.homeTabTarget(), 'forum');
  await settle();
  assert.equal(browser.url(), '/?tab=forum');
  assert.equal(tabs.homeTabSettled('forum'), true);
  assert.equal(tabs.homeTabTarget(), 'forum');
});

test('the write waits for the first frame of the tap, not for its own task', async () => {
  const browser = fakeBrowser(['/'], 0);
  const tabs = loadHomeTabs(browser);
  tabs.writeHomeTab('forum');
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(browser.calls, [], 'nothing written inside the tap');
  await settle();
  assert.deepEqual(browser.calls, [['push', '/?tab=forum']]);
});

test('the next input writes a waiting URL at once, before its own handlers run', async () => {
  const browser = fakeBrowser(['/'], 0);
  const tabs = loadHomeTabs(browser);
  tabs.writeHomeTab('forum');
  await Promise.resolve();
  await Promise.resolve();
  browser.dispatch('pointerdown');
  assert.deepEqual(browser.calls, [['push', '/?tab=forum']], 'written synchronously by the pointerdown');
  await settle();
  assert.equal(browser.calls.length, 1, 'and only once');
});

test('a traversal before the frame cancels the waiting write', async () => {
  const browser = fakeBrowser(['/'], 0);
  const tabs = loadHomeTabs(browser);
  tabs.writeHomeTab('forum');
  await Promise.resolve();
  await Promise.resolve();
  browser.dispatch('popstate');
  await settle();
  assert.deepEqual(browser.calls, [], 'the entry it was meant for is gone');
  tabs.writeHomeTab('forum');
  await settle();
  assert.deepEqual(browser.calls, [['push', '/?tab=forum']], 'and the next request writes normally');
});

test('a cold entry at /?tab=forum gets the gallery put beneath it, once', async () => {
  const browser = fakeBrowser(['/?tab=forum&sort=score'], 0);
  const tabs = loadHomeTabs(browser);
  tabs.ensureHomeBackStack();
  await flush();
  assert.deepEqual(browser.calls, [
    ['replace', '/?sort=score'],
    ['push', '/?tab=forum&sort=score'],
  ]);
  tabs.ensureHomeBackStack();
  await flush();
  assert.equal(browser.calls.length, 2, 'idempotent: the forum entry is no longer the first');

  const later = fakeBrowser(['/about', '/?tab=forum'], 1);
  loadHomeTabs(later).ensureHomeBackStack();
  await flush();
  assert.deepEqual(later.calls, [], 'an entry with the app behind it is left alone');
});

test('home tab URLs keep every other parameter', () => {
  const browser = fakeBrowser(['/'], 0);
  const tabs = loadHomeTabs(browser);
  assert.equal(tabs.homeTabHref('forum', '?sort=score'), '/?sort=score&tab=forum');
  assert.equal(tabs.homeTabHref('gallery', '?tab=forum&sort=score'), '/?sort=score');
  assert.equal(tabs.homeTabHref('gallery', ''), '/');
  assert.equal(tabs.homeTabOf('?tab=forum'), 'forum');
  assert.equal(tabs.homeTabOf('?tab=nonsense'), 'gallery');
});

// --- lib/tabStrip.ts ---------------------------------------------------------------------

function loadStrip() {
  return createTsLoader({
    overrides: {
      '@/lib/utils': { clamp01: (v) => Math.min(1, Math.max(0, v)) },
    },
    jsx: false,
  })('lib/tabStrip.ts');
}

const FRAME_MS = 1000 / 60;

/** Per-frame travel of a leg at 60 Hz, as fractions of the window, toward its own target. */
function framesOf(strip, leg, count) {
  const out = [];
  let previous = strip.stripPose(leg, 0).p;
  for (let k = 1; k <= count; k += 1) {
    const { p } = strip.stripPose(leg, k * FRAME_MS);
    out.push((p - previous) * Math.sign(leg.to - leg.from));
    previous = p;
  }
  return out;
}

test('the tab strip leaves at its fastest without lunging, and only slows from there', () => {
  const strip = loadStrip();
  const full = strip.STRIP_DURATION_MS;
  const leg = strip.freshStripLeg(full);
  const frames = framesOf(strip, leg, Math.ceil(full / FRAME_MS));
  /* `emphasized` over 500ms moved 0.9% of the window in its first frame and 23.6% in its sixth:
     nothing, then a lurch. The launch-2 strip after it moved 9.5% in its first frame and gained
     speed for 34ms: an even glide that was halfway only after 82ms, which read on a phone as the
     page dragging behind the finger. Thrown at 4.5 over 300ms it moved 22.7% in its first frame and
     was 90% there by 133ms: a lunge. Between the two, and never gaining speed. */
  assert.ok(frames[0] >= 0.13 && frames[0] <= 0.18, `first frame ${(frames[0] * 100).toFixed(1)}% of the window`);
  for (let k = 1; k < frames.length; k += 1) {
    assert.ok(
      frames[k] <= frames[k - 1] + 1e-12,
      `frame ${k + 1} carries no more than frame ${k}: ${frames
        .slice(0, 8)
        .map((v) => (v * 100).toFixed(1))
        .join(' ')}%`,
    );
  }
  let half = null;
  let most = null;
  let previous = 0;
  for (let ms = 0; ms <= full; ms += 0.5) {
    const { p } = strip.stripPose(leg, ms);
    assert.ok(p >= previous - 1e-12 && p <= 1 + 1e-12, `monotone and never past its end, at ${ms}ms`);
    if (half === null && p >= 0.5) half = ms;
    if (most === null && p >= 0.9) most = ms;
    previous = p;
  }
  assert.ok(half !== null && half >= 50 && half <= 70, `halfway at ${half}ms`);
  assert.ok(most !== null && most >= 150 && most <= 190, `90% of the way at ${most}ms`);
  assert.equal(strip.stripPose(leg, full).p, 1);
});

test('no launch the strip can take overshoots its side', () => {
  const strip = loadStrip();
  for (let launch = 0; launch <= strip.STRIP_MAX_LAUNCH + 1e-9; launch += 0.25) {
    const progress = strip.stripProgress(launch);
    let previous = 0;
    for (let i = 0; i <= 1000; i += 1) {
      const value = progress(i / 1000);
      assert.ok(value <= 1 + 1e-12 && value >= previous - 1e-12, `launch ${launch} at ${i / 1000}`);
      previous = value;
    }
  }
  assert.ok(strip.stripLaunchFor(1e9) <= strip.STRIP_MAX_LAUNCH);
  assert.equal(strip.stripLaunchFor(0), 0);
});

test('a second tap turns the strip from where it is, the other way at once', () => {
  const strip = loadStrip();
  const full = strip.STRIP_DURATION_MS;
  const leg = strip.freshStripLeg(full);
  const fresh = strip.STRIP_LAUNCH / full;
  for (const elapsed of [0, 10, 30, 60, 120, 200, 300, 399, 450]) {
    const before = strip.stripPose(leg, elapsed);
    const next = strip.turnStrip(leg, elapsed, full);
    assert.ok(Math.abs(next.from - before.p) < 1e-12, `continuous at ${elapsed}ms`);
    assert.equal(next.to, 0);
    for (let ms = 0; ms <= next.duration; ms += 2) {
      assert.ok(strip.stripPose(next, ms).p <= before.p + 1e-12, `never the old way, ${elapsed}ms in`);
    }
    if (before.p >= 0.3) {
      const start = strip.stripPose(next, 0).speed;
      /* Or as fast as a leg of that length can leave without overshooting the side it returns to:
         a tap's launch over a short way back would pass the critically damped ceiling. */
      const ceiling = strip.stripPose({ ...next, launch: strip.STRIP_MAX_LAUNCH }, 0).speed;
      assert.ok(start >= Math.min(fresh, ceiling) * 0.99, `leaves at a fresh tap's speed or more, ${elapsed}ms in`);
      assert.ok(start >= before.speed * 0.95, `and no slower than it was going, ${elapsed}ms in`);
      /* `Animation.reverse` played a late tap back through the tail: 1–1.6% per frame. */
      assert.ok(framesOf(strip, next, 1)[0] >= 0.05, `moves in its first frame, ${elapsed}ms in`);
    }
  }
});

test('rapid alternation starts every leg moving', () => {
  const strip = loadStrip();
  const full = strip.STRIP_DURATION_MS;
  let leg = strip.freshStripLeg(full);
  for (const gap of [250, 250, 250, 120, 120, 60]) {
    leg = strip.turnStrip(leg, gap, full);
    const [first] = framesOf(strip, leg, 1);
    const remaining = Math.abs(leg.to - leg.from);
    assert.ok(
      first >= Math.min(0.05, remaining * 0.2),
      `first frame ${(first * 100).toFixed(1)}% of ${(remaining * 100).toFixed(0)}% to go`,
    );
  }
});

test('on a wide screen the strip slides past the column and a faded margin, out of sight at both ends', () => {
  const strip = loadStrip();
  const inner = (width) => ({ left: 0, right: width });
  const centred = (width, column) => ({ left: (width - column) / 2, right: (width + column) / 2 });
  /* A list column on a 1920 desktop, the drawer docked: the full fade, the window well inside. */
  const wide = strip.columnWindow(centred(1588, 896), inner(1588));
  assert.deepEqual(plain(wide), { width: 896 + 2 * 120, reach: 120, fade: 96 });
  /* The same column at 1440: the fade takes what room there is and ends at the scroller's edge. */
  const laptop = strip.columnWindow(centred(1116, 896), inner(1116));
  assert.equal(laptop.fade, 86);
  assert.equal(laptop.width, 1116);
  /* A phone's column is the scroller less its gutter: the scroller stays the window. */
  assert.equal(strip.columnWindow(centred(390, 358), inner(390)), null);
  assert.equal(strip.columnWindow(centred(1012, 964), inner(1012)), null);
  /* Each side is out of sight at its end of the run: the arriving pane starts its own reach past
     the window, the leaving one ends there — however wide the column, a gutter's bleed included. */
  for (const [scroller, column] of [
    [1588, 896],
    [1588, 1280],
    [2248, 896],
    [1116, 896],
    [1012, 896],
  ]) {
    const at = centred(scroller, column);
    const window = strip.columnWindow(at, inner(scroller));
    if (!window) continue;
    const bleed = strip.STRIP_EDGE_CLEAR;
    assert.ok(
      at.left + window.width - bleed >= at.right + window.reach,
      `${column} in ${scroller}: arrives from out of sight`,
    );
    assert.ok(
      at.right - window.width + bleed <= at.left - window.reach,
      `${column} in ${scroller}: leaves out of sight`,
    );
    assert.ok(
      at.left - window.reach >= 0 && at.right + window.reach <= scroller,
      `${column} in ${scroller}: inside the scroller`,
    );
  }
});

test('a block leans by a small continuous function of its height, top first', () => {
  const strip = loadStrip();
  const view = { top: 64, height: 836 };
  assert.equal(strip.leanDepth(64, view.top, view.height), 0);
  assert.equal(strip.leanDepth(64 + 20, view.top, view.height), 0, 'the top band rides its pane');
  assert.equal(strip.leanDepth(64 + 2000, view.top, view.height), 1, 'capped below the fold');
  let previous = -1;
  for (let top = 0; top <= 1200; top += 8) {
    const depth = strip.leanDepth(top, view.top, view.height);
    assert.ok(depth >= previous, `each depth leans further than the one above (${top}px)`);
    previous = depth;
  }
  /* Tops within a band — masonry cards that read as one row — move together. */
  assert.equal(strip.leanDepth(64 + 640, view.top, view.height), strip.leanDepth(64 + 660, view.top, view.height));
});

/** A block's lag, linear between its samples. */
const lagOf = (samples, t) => {
  if (t <= samples[0][0]) return samples[0][1];
  for (let i = 1; i < samples.length; i += 1) {
    const [t0, v0] = samples[i - 1];
    const [t1, v1] = samples[i];
    if (t <= t1) return v0 + ((v1 - v0) * (t - t0)) / (t1 - t0);
  }
  return samples.at(-1)[1];
};

test('a leaning block eases after its pane: it moves at once, leans, and lands from behind', () => {
  const strip = loadStrip();
  const full = strip.STRIP_DURATION_MS;
  const history = [{ leg: strip.freshStripLeg(full), start: 0 }];
  const lag = strip.lagSampler(history, 0);
  const px = 1 / 1204;
  const fine = lag(1, 0.05 * px);
  const samples = lag(1, 1.5 * px);
  assert.equal(samples[0][0], 0);
  assert.equal(samples[0][1], 0, 'no lag before the strip moves');
  assert.equal(samples.at(-1)[1], 0, 'it lands on its pane');
  const end = samples.at(-1)[0];
  assert.ok(end > full - 20 && end < full + 40, `and lands with the strip, at ${end.toFixed(0)}ms`);
  /* The delay it replaced held the bottom of the view still for the first frame and then jumped to
     full speed; smoothing moves it from the first frame. */
  const frame = 1000 / 60;
  const moved = strip.stripAt(history, frame) - lagOf(samples, frame);
  assert.ok(
    moved > 0.25 * strip.stripAt(history, frame),
    `the bottom of the view moves in the first frame: ${(moved * 100).toFixed(1)}%`,
  );
  let behind = 0;
  let ahead = 0;
  for (const [, value] of samples) {
    behind = Math.max(behind, value);
    ahead = Math.min(ahead, value);
  }
  /* About an eighth of the window: a lean that reads without looking exaggerated (the old 31%).
     And never past its pane: the spring it replaced carried the lower rows 2.3% past and back, a
     wobble while the top was already still. */
  assert.ok(behind > 0.1 && behind < 0.14, `peak lean ${(behind * 100).toFixed(1)}% of the window`);
  assert.ok(ahead > -1e-9, `never ahead of its pane (${(ahead * 100).toFixed(3)}%)`);
  /* Straight lines between the samples stay within the run's pixel and a half of the lag itself. */
  for (let t = 0; t <= end; t += 0.5) {
    assert.ok(Math.abs(lagOf(samples, t) - lagOf(fine, t)) / px < 1.6, `within tolerance at ${t}ms`);
  }
  /* Lower down, further behind: each depth leans further, and the lowest lands last. */
  let previous = { behind: 0, end: 0 };
  for (const depth of [0.25, 0.5, 0.75, 1]) {
    const own = lag(depth, 1.5 * px);
    const peak = Math.max(...own.map(([, value]) => value));
    assert.ok(peak > previous.behind, `leans further at ${depth}`);
    previous = { behind: peak, end: own.at(-1)[0] };
  }
  assert.ok(previous.end >= lag(0.25, 1.5 * px).at(-1)[0], 'the lowest lands last');
});

test('sampled lean stays monotonic top-to-bottom at every frame on phone widths too', () => {
  const strip = loadStrip();
  const full = strip.STRIP_DURATION_MS;
  const history = [{ leg: strip.freshStripLeg(full), start: 0 }];
  for (const distance of [450, 486, 1136]) {
    const lag = strip.lagSampler(history, 0);
    const tolerance = 1.5 / distance;
    const depths = [0.08, 0.16, 0.25, 0.33, 0.41, 0.57, 0.74, 1];
    const curves = depths.map((depth) => lag(depth, tolerance));
    const end = Math.max(...curves.map((samples) => samples.at(-1)[0]));
    for (let t = 0; t <= end; t += 2) {
      let previous = -Infinity;
      for (let i = 0; i < curves.length; i += 1) {
        const value = lagOf(curves[i], t);
        assert.ok(
          value + 1e-12 >= previous,
          `depth ${depths[i]} fell ahead of ${depths[i - 1]} at t=${t}ms (dist=${distance}): ${(value * distance).toFixed(2)}px < ${(previous * distance).toFixed(2)}px`,
        );
        previous = value;
      }
    }
  }
});

test('a turn carries every leaning block on from where it is, top first', () => {
  const strip = loadStrip();
  const full = strip.STRIP_DURATION_MS;
  const fresh = strip.freshStripLeg(full);
  const px = 1 / 1204;
  for (const at of [40, 100, 200, 330]) {
    const turned = strip.turnStrip(fresh, at, full);
    const before = strip.lagSampler([{ leg: fresh, start: 0 }], 0);
    const history = [
      { leg: fresh, start: 0 },
      { leg: turned, start: at },
    ];
    const after = strip.lagSampler(history, at);
    for (const depth of [0.25, 0.5, 1]) {
      const was = lagOf(before(depth, 0.02 * px), at);
      const samples = after(depth, 0.5 * px);
      /* The block's own position is continuous through the tap. */
      assert.ok(Math.abs(samples[0][1] - was) < 2 * px, `no jump at the turn (${at}ms, depth ${depth})`);
      assert.equal(samples.at(-1)[1], 0, 'landing on its pane');
      if (at <= 100 && depth === 1) {
        /* Mid-flight, the lowest block is still behind its pane, so it goes on the old way until
           the pane comes back past it: the lean reverses top first. */
        const position = (t) => strip.stripAt(history, t) - lagOf(samples, t);
        assert.ok(position(at + 4) >= position(at) - 1e-9, `still leaving just after the tap (${at}ms)`);
        assert.ok(position(at + 120) < position(at + 4), `and on its way back after (${at}ms)`);
      }
    }
  }
});

test('leanPlan ignores zero-height sticky slots while still descending through display:contents', () => {
  const strip = loadStrip();
  class FakeElement {
    constructor(name, rect, style = {}, children = []) {
      this.name = name;
      this.rect = rect;
      this.style = {
        backgroundColor: 'rgba(0, 0, 0, 0)',
        backgroundImage: 'none',
        boxShadow: 'none',
        borderTopWidth: '0px',
        borderRightWidth: '0px',
        borderBottomWidth: '0px',
        borderLeftWidth: '0px',
        overflowX: 'visible',
        overflowY: 'visible',
        contain: 'none',
        position: 'static',
        zIndex: 'auto',
        opacity: '1',
        transform: 'none',
        filter: 'none',
        isolation: 'auto',
        mixBlendMode: 'normal',
        display: 'block',
        ...style,
      };
      this.children = children;
    }
    hasAttribute() {
      return false;
    }
    getBoundingClientRect() {
      return this.rect;
    }
  }
  const rect = (top, height, width = 358) => ({
    left: 16,
    right: 16 + width,
    top,
    bottom: top + height,
    width,
    height,
  });
  const surface = { backgroundColor: 'rgb(245, 240, 240)' };
  const row1 = new FakeElement('row1', rect(200, 120), surface);
  const row2 = new FakeElement('row2', rect(330, 120), surface);
  const row3 = new FakeElement('row3', rect(460, 120), surface);
  const contentsWrap = new FakeElement('contents', rect(0, 0, 0), { display: 'contents' }, [row2, row3]);
  const grid = new FakeElement('grid', rect(200, 900), {}, [row1, contentsWrap]);
  const stickySlot = new FakeElement('sticky-slot', rect(700, 0), {
    position: 'sticky',
    zIndex: '20',
  });
  const header = new FakeElement('header', rect(120, 40), surface);
  const root = new FakeElement('root', rect(120, 1000), {}, [header, grid, stickySlot]);
  const pane = new FakeElement('pane', rect(120, 1000), {}, [root]);

  const { leanPlan } = load(
    'lib/motion/tabGeometry.ts',
    { '@/lib/tabStrip': strip, '@/lib/tabPaneVisibility': load('lib/tabPaneVisibility.ts') },
    { HTMLElement: FakeElement, getComputedStyle: (el) => el.style },
  );
  const plan = leanPlan(pane, 64, 844, 0, 120);
  assert.deepEqual(
    Array.from(plan.blocks, (block) => block.el.name),
    ['row1', 'row2', 'row3'],
  );
  assert.ok(plan.blocks[0].depth < plan.blocks[1].depth && plan.blocks[1].depth < plan.blocks[2].depth);
});

// --- lib/bootstrap.server.ts --------------------------------------------------------------

function bootstrapPayload(maintenance = { maintenance_mode: false, maintenance_message: '' }) {
  return {
    routing_policy: {
      policy: {
        api_policy: 'auto',
        third_party_url: null,
      },
      revision: 1,
    },
    maintenance,
    block_tags: {
      tags: [],
      filters: { safe: [], spoilers: [], banAnthro: [], banDiscomfort: [], onlyPony: [] },
    },
    image_blocklist: {
      revision: 1,
      blocks: [],
      page: 1,
      limit: 1000,
      total_count: 0,
      total_pages: 0,
      has_more: false,
    },
  };
}

function loadBootstrap({ respond, env = {}, cookie, readForcedMediaMethod = () => null } = {}) {
  const requests = [];
  const fetch = async (url, init) => {
    requests.push({ url, revalidate: init?.next?.revalidate, hasSignal: Boolean(init?.signal) });
    return respond();
  };
  const blockFilters = load('lib/blockFilters.ts');
  const seasonalThemes = loadTsModule('lib/seasonalThemes.ts');
  const mod = load(
    'lib/bootstrap.server.ts',
    {
      react: { cache: (fn) => fn },
      'next/headers': {
        cookies: async () => ({
          get: (name) => (name === 'devMaintenancePreview' && cookie !== undefined ? { value: cookie } : undefined),
        }),
      },
      '@/lib/constants': { SITE_STATUS_CACHE_TAG: 'site-status' },
      '@/lib/mediaQuota.server': { readForcedMediaMethod },
      '@/lib/routePlan': load('lib/routePlan.ts'),
      '@/lib/serverMemo': { cacheSeconds: (s) => s },
      '@/lib/upstream.server': { upstreamOrigin: () => 'https://picpony.top' },
      '@/lib/blockFilters': blockFilters,
      '@/lib/blockFilters.server': {
        BLOCK_FILTERS_CACHE_TAG: 'block-filters',
        PUBLIC_BLACKLIST_CACHE_TAG: 'public-blacklist',
        setRequestBootstrap: () => {},
      },
      '@/lib/seasonalThemes': seasonalThemes,
    },
    { fetch, process: { env: { NODE_ENV: 'production', ...env } } },
  );
  return { readSiteBootstrap: mod.readSiteBootstrap, requests };
}

const json = (body, ok = true) => ({ ok, json: async () => body });

test('the bootstrap read reports the maintenance switch and the trimmed message', async () => {
  const { readSiteBootstrap, requests } = loadBootstrap({
    respond: () => json(bootstrapPayload({ maintenance_mode: true, maintenance_message: '  正在维护……  ' })),
  });
  const boot = await readSiteBootstrap();
  assert.deepEqual(plain(boot.maintenance), { active: true, message: '正在维护……' });
  assert.equal(
    requests[0].url,
    'https://picpony.top/api/v1/bootstrap',
    'the consolidated public bootstrap (`site::bootstrap`): the server has no session',
  );
  assert.equal(requests[0].revalidate, 30);
  assert.ok(requests[0].hasSignal, 'bounded by a timeout');
});

test('SSR reads only the local method, and only while the Rust switch is on', async () => {
  const payload = bootstrapPayload();
  const policy = payload.routing_policy.policy;
  policy.forced_media_method = 'worker';
  let reads = 0;
  let selected = 'relay';
  const { readSiteBootstrap, requests } = loadBootstrap({
    respond: () => json(payload),
    readForcedMediaMethod: () => {
      reads++;
      return selected;
    },
  });
  assert.equal((await readSiteBootstrap()).routePolicy.forcedMediaMethod, null);
  assert.equal(reads, 0);
  policy.force_media_acceleration = true;
  assert.equal((await readSiteBootstrap()).routePolicy.forcedMediaMethod, 'relay');
  selected = null;
  const { routePolicy } = await readSiteBootstrap();
  assert.equal(routePolicy.forceMediaAcceleration, true);
  assert.equal(routePolicy.forcedMediaMethod, null);
  assert.equal(reads, 2);
  assert.equal(requests.length, 3);
});

test('SSR preconnects only the effective external accelerator and seeds the same method', async () => {
  const lib = createTsLoader({
    globals: { process: { env: { NEXT_PUBLIC_PICPONY_MEDIA_RELAY_ORIGIN: 'https://media-relay.invalid' } } },
  });
  const { COOKIE_KEYS } = lib('lib/constants');
  const { mediaOrigin } = lib('lib/mediaRoute');
  const routePolicy = { api: 'auto' };
  const cookies = new Map();
  const font = () => ({ variable: '' });
  const { default: layout } = loadTsModule('app/layout.tsx', {
    fallbackProxy: true,
    overrides: {
      ...createReactHarness().dependencies,
      'next/font/google': { Geist: font, Geist_Mono: font, Noto_Sans_SC: font },
      'next/headers': { cookies: async () => cookies, headers: async () => new Headers() },
      '@/components/SsrMediaProviders': { MediaSizeProvider: 'MediaSizeProvider' },
      '@/lib/bootstrap.server': {
        readSiteBootstrapOnce: async () => ({ routePolicy, maintenance: { active: false }, seasonalThemes: [] }),
      },
      '@/lib/constants': lib('lib/constants'),
      '@/lib/mediaRoute': lib('lib/mediaRoute'),
      '@/lib/mediaSize': lib('lib/mediaSize'),
      '@/lib/sidebarMode': lib('lib/sidebarMode'),
      '@/lib/motionPreferences': lib('lib/motionPreferences'),
      '@/lib/generated/themeColors': lib('lib/generated/themeColors'),
      '@/lib/skyPalette': lib('lib/skyPalette'),
      '@/lib/seasonalThemes': lib('lib/seasonalThemes'),
      '@/lib/paletteSpec': lib('lib/paletteSpec'),
      '@/lib/route.server': lib('lib/route.server'),
    },
  });
  for (const [forced, device, pin, expected] of [
    [true, 'worker', 'relay', 'relay'],
    [true, 'relay', 'worker', 'worker'],
    [true, 'worker', 'taiwan', 'taiwan'],
    [true, 'taiwan', null, 'taiwan'],
    [true, 'relay', null, 'relay'],
    [false, 'worker', 'relay', 'worker'],
  ]) {
    cookies.set(COOKIE_KEYS.mediaMethod, { value: device });
    routePolicy.forceMediaAcceleration = forced;
    routePolicy.forcedMediaMethod = pin;
    const tree = await layout({});
    const provider = findElement(tree, (el) => el.type === 'MediaSizeProvider');
    assert.equal(provider.props.accelerated, forced);
    assert.equal(provider.props.method, expected);
    const links = findAllElements(tree, (el) => el.props?.rel === 'preconnect').map((el) => el.props.href);
    assert.deepEqual(
      links,
      forced && expected !== 'relay' ? [mediaOrigin(false), mediaOrigin(true, expected)] : [mediaOrigin(false)],
    );
  }
});

test('the bootstrap read fails open', async () => {
  const cases = [
    () => json(bootstrapPayload({ maintenance_mode: false, maintenance_message: '' })),
    () => json({ error: { code: 'DATABASE_UNAVAILABLE', message: '数据库暂时不可用' } }, false),
    () => json({}, false),
    () => {
      throw new Error('offline');
    },
    () => ({
      ok: true,
      json: async () => {
        throw new SyntaxError('html');
      },
    }),
  ];
  for (const respond of cases) {
    const { readSiteBootstrap } = loadBootstrap({ respond });
    assert.deepEqual(plain((await readSiteBootstrap()).maintenance), { active: false, message: '' });
  }
});

test('the development preview cookie is honoured in development only', async () => {
  const dev = loadBootstrap({
    env: { NODE_ENV: 'development' },
    cookie: encodeURIComponent('预计 30 分钟'),
    respond: () => json(bootstrapPayload()),
  });
  assert.deepEqual(plain((await dev.readSiteBootstrap()).maintenance), { active: true, message: '预计 30 分钟' });
  const malformed = loadBootstrap({
    env: { NODE_ENV: 'development' },
    cookie: '%E4%',
    respond: () => json(bootstrapPayload()),
  });
  assert.equal((await malformed.readSiteBootstrap()).maintenance.message, '%E4%');
  const prod = loadBootstrap({
    cookie: '1',
    respond: () => json(bootstrapPayload({ maintenance_mode: false, maintenance_message: '' })),
  });
  assert.equal((await prod.readSiteBootstrap()).maintenance.active, false);
});

// --- lib/overlayScrollbar.ts --------------------------------------------------------------

function loadOverlayScrollbar({
  dpr = 1,
  runtime,
  stepAnimating = false,
  globals = {},
  runWhenIdle,
  overrides = {},
} = {}) {
  const heroState = runtime ?? {
    phase: 'gallery-idle',
    stage: { phase: 'idle' },
  };
  let isStepAnimating = stepAnimating;
  const runtimeListeners = new Set();
  const stageListeners = new Set();
  const mod = load(
    'lib/overlayScrollbar.ts',
    {
      react: { useEffect() {}, useRef: (v) => ({ current: v }) },
      '@/lib/appearance': { motionTier: () => 'standard', scaledMs: (ms) => ms },
      '@/lib/constants': { MEDIA: { pointerCoarse: '(pointer: coarse)' } },
      '@/lib/hero/runtime': {
        getImageHeroRuntime: () => heroState,
        isImageHeroStepAnimating: () => isStepAnimating,
        subscribeImageHeroRuntime: (fn) => {
          runtimeListeners.add(fn);
          return () => runtimeListeners.delete(fn);
        },
        subscribeImageHeroStage: (fn) => {
          stageListeners.add(fn);
          return () => stageListeners.delete(fn);
        },
      },
      '@/lib/utils': { runWhenIdle: runWhenIdle ?? (() => () => {}) },
      ...overrides,
    },
    { window: { devicePixelRatio: dpr, matchMedia: () => ({ matches: false }) }, ...globals },
  );
  return {
    ...mod,
    heroState,
    setStepAnimating: (next) => {
      isStepAnimating = Boolean(next);
      runtimeListeners.forEach((fn) => fn());
    },
    notifyRuntime: () => runtimeListeners.forEach((fn) => fn()),
    notifyStage: () => stageListeners.forEach((fn) => fn()),
  };
}

function makeFakeBar(classes = []) {
  const set = new Set(classes);
  return {
    classes: set,
    classList: {
      contains: (c) => set.has(c),
      toggle: (c, force) => {
        if (force) set.add(c);
        else set.delete(c);
      },
    },
  };
}

function makeFakeViewport({ clientW = 1280, clientH = 668, scrollW = 1280, scrollH = 3409, isConnected = true } = {}) {
  const attrs = new Map();
  return {
    isConnected,
    clientWidth: clientW,
    clientHeight: clientH,
    scrollWidth: scrollW,
    scrollHeight: scrollH,
    attrs,
    getAttribute: (k) => attrs.get(k) ?? null,
    setAttribute: (k, v) => attrs.set(k, String(v)),
    removeAttribute: (k) => attrs.delete(k),
  };
}

test('buildScrollbarOptions exposes the unstyled geometry-sync attribute alongside ignoreMutation', () => {
  const { buildScrollbarOptions } = loadOverlayScrollbar();
  const opts = buildScrollbarOptions('y', 'auto', true);
  assert.deepEqual(plain(opts.update.attributes), ['data-os-sync']);
  assert.equal(typeof opts.update.ignoreMutation, 'function');
  assert.equal(opts.update.ignoreMutation(), true);
});

test('syncScrollbarGeometry nudges native update without force when total height changes', () => {
  const { syncScrollbarGeometry } = loadOverlayScrollbar();
  const viewport = makeFakeViewport({ clientH: 668, scrollH: 1134 });
  const hBar = makeFakeBar(['os-scrollbar-auto-hide']);
  const vBar = makeFakeBar(['os-scrollbar-auto-hide']);
  const state = {
    destroyed: false,
    overflowEdge: { x: 1280, y: 668 },
    overflowAmount: { x: 0, y: 2741 },
    hasOverflow: { x: false, y: true },
  };
  const calls = [];
  const instance = {
    state: () => state,
    elements: () => ({
      scrollbarHorizontal: { scrollbar: hBar },
      scrollbarVertical: { scrollbar: vBar },
    }),
    update: (force) => {
      calls.push(Boolean(force));
      // Simulate OverlayScrollbars' content MutationObserver reading the sync attribute
      // and updating overflowAmount to match the shorter route.
      state.overflowEdge.y = viewport.clientHeight;
      state.overflowAmount.y = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
      state.hasOverflow.y = state.overflowAmount.y > 0;
      return true;
    },
  };

  assert.equal(syncScrollbarGeometry(viewport, instance, 'y'), true);
  assert.deepEqual(calls, [false], 'uses non-forced native update path');
  assert.equal(viewport.getAttribute('data-os-sync'), '1');
  assert.equal(state.overflowAmount.y, 466);

  // Subsequent sync with unchanged dimensions is a cheap no-op.
  assert.equal(syncScrollbarGeometry(viewport, instance, 'y'), false);
  assert.deepEqual(calls, [false]);

  // Shrinking to non-overflowing clears hasOverflow; off-axis x overflow is ignored on axis="y".
  viewport.scrollHeight = 668;
  viewport.scrollWidth = 1600;
  assert.equal(syncScrollbarGeometry(viewport, instance, 'y'), true);
  assert.equal(viewport.getAttribute('data-os-sync'), '0');
  assert.equal(state.hasOverflow.y, false);
  assert.equal(syncScrollbarGeometry(viewport, instance, 'y'), false, 'off-axis overflow does not loop');
});

test('syncScrollbarGeometry preserves auto-hide classes when falling back to forced refresh', () => {
  const { syncScrollbarGeometry } = loadOverlayScrollbar();
  const viewport = makeFakeViewport({ clientH: 668, scrollH: 3409 });
  const hBar = makeFakeBar(['os-scrollbar-auto-hide', 'os-scrollbar-auto-hide-hidden']);
  const vBar = makeFakeBar(['os-scrollbar-auto-hide']);
  const state = {
    destroyed: false,
    overflowEdge: { x: 1280, y: 668 },
    overflowAmount: { x: 0, y: 2232 },
    hasOverflow: { x: false, y: true },
  };
  const calls = [];
  const instance = {
    state: () => state,
    elements: () => ({
      scrollbarHorizontal: { scrollbar: hBar },
      scrollbarVertical: { scrollbar: vBar },
    }),
    update: (force) => {
      calls.push(Boolean(force));
      if (force) {
        // Mirror OverlayScrollbars' update(true) side effects on auto-hide classes.
        hBar.classes.delete('os-scrollbar-auto-hide');
        vBar.classes.delete('os-scrollbar-auto-hide');
        vBar.classes.add('os-scrollbar-auto-hide-hidden');
        state.overflowAmount.y = viewport.scrollHeight - viewport.clientHeight;
      }
      return Boolean(force);
    },
  };

  assert.equal(syncScrollbarGeometry(viewport, instance, 'y'), true);
  assert.deepEqual(calls, [false, true]);
  assert.equal(vBar.classes.has('os-scrollbar-auto-hide'), true, 'keeps auto-hide active');
  assert.equal(vBar.classes.has('os-scrollbar-auto-hide-hidden'), false, 'does not hide active bar');
  assert.equal(hBar.classes.has('os-scrollbar-auto-hide'), true);
  assert.equal(hBar.classes.has('os-scrollbar-auto-hide-hidden'), true);
});

test('syncScrollbarGeometry respects fractional-DPR tolerance and skips hidden viewports', () => {
  const { syncScrollbarGeometry } = loadOverlayScrollbar({ dpr: 1.25 });
  const viewport = makeFakeViewport({ clientH: 668, scrollH: 669 });
  let updates = 0;
  const instance = {
    state: () => ({
      destroyed: false,
      overflowEdge: { x: 1280, y: 668.4 },
      overflowAmount: { x: 0, y: 0 },
      hasOverflow: { x: false, y: false },
    }),
    elements: () => ({
      scrollbarHorizontal: { scrollbar: makeFakeBar() },
      scrollbarVertical: { scrollbar: makeFakeBar() },
    }),
    update: () => {
      updates += 1;
      return true;
    },
  };
  assert.equal(syncScrollbarGeometry(viewport, instance, 'y'), false);
  assert.equal(updates, 0);

  const hidden = makeFakeViewport({ clientW: 0, clientH: 0, scrollH: 2000 });
  assert.equal(syncScrollbarGeometry(hidden, instance, 'y'), false);
  assert.equal(updates, 0);

  const sleeping = {
    ...instance,
    state: () => ({
      destroyed: false,
      sleeping: true,
      overflowEdge: { x: 1280, y: 668 },
      overflowAmount: { x: 0, y: 0 },
      hasOverflow: { x: false, y: false },
    }),
  };
  assert.equal(syncScrollbarGeometry(makeFakeViewport({ clientH: 668, scrollH: 3000 }), sleeping, 'y'), false);
  assert.equal(updates, 0);
});

test('mountSlottedScrollbar defers lazy attachment while Hero is active or pulling and resumes once settled', async () => {
  const listeners = new Map();
  const rafs = [];
  const docAttrs = new Map();
  const viewport = {
    tagName: 'DIV',
    isContentEditable: false,
    isConnected: true,
    children: [],
    hasAttribute: () => false,
    removeAttribute: () => {},
    querySelectorAll: () => [],
    addEventListener: (type, fn) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener: (type, fn) => {
      listeners.get(type)?.delete(fn);
    },
  };
  const slot = { isConnected: true };
  let idleCallback = null;
  const idleCalls = [];

  const ctx = loadOverlayScrollbar({
    runtime: { phase: 'opening.flight', stage: { phase: 'opening' } },
    runWhenIdle: (cb, timeoutMs) => {
      const entry = { cb, timeoutMs, cancelled: false };
      idleCalls.push(entry);
      idleCallback = cb;
      return () => {
        entry.cancelled = true;
        if (idleCallback === cb) idleCallback = null;
      };
    },
    globals: {
      document: {
        documentElement: {
          hasAttribute: (k) => docAttrs.has(k),
        },
      },
      requestAnimationFrame: (cb) => {
        rafs.push(cb);
        return rafs.length;
      },
      cancelAnimationFrame: () => {},
    },
  });
  // Override dynamic import('overlayscrollbars') by testing via deferred scroll/idle gating:
  // While Hero is in opening.flight, firing scroll must NOT kick off module loading or attach.
  const handle = ctx.mountSlottedScrollbar(viewport, slot, { axis: 'y', defer: true });
  assert.equal(listeners.get('scroll')?.size, 1);
  // Trigger scroll mid-flight: listeners detach and attachment defers until Hero settles.
  for (const fn of [...(listeners.get('scroll') ?? [])]) fn();
  assert.equal(listeners.get('scroll')?.size, 0, 'scroll listener cleaned up once deferred');
  assert.equal(idleCallback, null, 'idle timer cancelled once deferred');
  assert.equal(rafs.length, 0, 'no attach scheduled while Hero is in opening.flight');

  // Still busy while dismiss gesture is active even on detail-idle.
  ctx.heroState.phase = 'detail-idle';
  ctx.heroState.stage = { phase: 'idle' };
  docAttrs.set('data-image-hero-dismiss-gesture', 'dragging');
  ctx.notifyRuntime();
  assert.equal(rafs.length, 0, 'stays deferred while pull gesture is active');

  // Settled to detail-idle with no gesture: yields lazy initial attach to an idle slice (not frame-1 rAF).
  docAttrs.delete('data-image-hero-dismiss-gesture');
  ctx.notifyRuntime();
  assert.equal(rafs.length, 0, 'lazy initial attach does not fire on frame-1 settle rAF');
  assert.equal(idleCalls.length, 2, 'schedules attach resume via runWhenIdle after Hero settles');
  assert.equal(idleCalls[1].timeoutMs, 240);
  assert.equal(idleCalls[1].cancelled, false);
  handle.destroy();
  assert.equal(idleCalls[1].cancelled, true, 'destroy cancels pending post-Hero idle attach');
});

test('mountSlottedScrollbar and mountWrappedScrollbar resume on stage-only disarmOpen without runtime notification', () => {
  const createEl = () => {
    const listeners = new Map();
    return {
      tagName: 'DIV',
      isContentEditable: false,
      isConnected: true,
      children: [],
      listeners,
      hasAttribute: () => false,
      removeAttribute: () => {},
      querySelectorAll: () => [],
      addEventListener: (type, fn) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
      },
      removeEventListener: (type, fn) => {
        listeners.get(type)?.delete(fn);
      },
    };
  };
  const rafs = [];
  const resumeIdles = [];
  const ctx = loadOverlayScrollbar({
    // armOpen state: runtime.phase stays gallery-idle, only stage.phase changes to 'armed'.
    runtime: { phase: 'gallery-idle', stage: { phase: 'armed' } },
    runWhenIdle: (cb, timeoutMs) => {
      const entry = { cb, timeoutMs, cancelled: false };
      if (timeoutMs === 240) resumeIdles.push(entry);
      return () => {
        entry.cancelled = true;
      };
    },
    globals: {
      document: { documentElement: { hasAttribute: () => false } },
      requestAnimationFrame: (cb) => {
        rafs.push(cb);
        return rafs.length;
      },
      cancelAnimationFrame: () => {},
    },
  });

  const viewport = createEl();
  const slot = { isConnected: true };
  const wrappedHost = createEl();

  const slottedHandle = ctx.mountSlottedScrollbar(viewport, slot, { axis: 'y', defer: true });
  const wrappedHandle = ctx.mountWrappedScrollbar(wrappedHost, { axis: 'x', defer: true });

  // Simulate scroll triggering lazy start while press is armed.
  for (const fn of [...(viewport.listeners.get('scroll') ?? [])]) fn();
  for (const fn of [...(wrappedHost.listeners.get('scroll') ?? [])]) fn();
  assert.equal(rafs.length, 0, 'both scrollbars stay deferred while Stage is armed');
  assert.equal(resumeIdles.length, 0, 'no idle resume scheduled while Stage is armed');

  // Cancelled press (disarmOpen): ONLY stageListeners fire, NOT runtimeListeners.
  ctx.heroState.stage = { phase: 'idle' };
  ctx.notifyStage();
  assert.equal(rafs.length, 0, 'disarmOpen yields lazy initial attach to idle instead of frame-1 rAF');
  assert.equal(resumeIdles.length, 2, 'stage-only disarmOpen wakes both slotted and wrapped scrollbars via idle');

  slottedHandle.destroy();
  wrappedHandle.destroy();
  assert.equal(
    resumeIdles.every((entry) => entry.cancelled),
    true,
    'destroy cancels idle resume callbacks',
  );
});

test('mountSlottedScrollbar suppresses focus reflow in destroy, avoids sleep() bombs on pull/step, and never pauses unrelated scrollers', async () => {
  const docAttrs = new Map();
  const overlayAttrs = new Map();
  const mutationObservers = [];
  const resizeObservers = [];
  const rafs = [];
  const idleCalls = [];
  let focusCalls = 0;

  class FakeMutationObserver {
    constructor(cb) {
      this.cb = cb;
      this.targets = [];
      this.disconnected = false;
      mutationObservers.push(this);
    }
    observe(target, opts) {
      this.disconnected = false;
      this.targets.push({ target, opts });
    }
    disconnect() {
      this.disconnected = true;
    }
  }

  class FakeResizeObserver {
    constructor(cb) {
      this.cb = cb;
      this.observed = [];
      this.disconnected = false;
      resizeObservers.push(this);
    }
    observe(target) {
      this.disconnected = false;
      this.observed.push(target);
    }
    disconnect() {
      this.disconnected = true;
      this.observed.length = 0;
    }
  }

  const activeProto = {
    focus() {
      focusCalls += 1;
    },
  };
  const activeElement = Object.create(activeProto);
  const overlay = {
    hasAttribute: (k) => overlayAttrs.has(k),
  };

  const makeOsInstance = (vp) => {
    const hBar = makeFakeBar(['os-scrollbar-auto-hide', 'os-scrollbar-auto-hide-hidden']);
    const vBar = makeFakeBar(['os-scrollbar-auto-hide']);
    hBar.addEventListener = () => {};
    hBar.removeEventListener = () => {};
    vBar.addEventListener = () => {};
    vBar.removeEventListener = () => {};
    const state = {
      destroyed: false,
      sleeping: false,
      overflowEdge: { x: 400, y: 600 },
      overflowAmount: { x: 0, y: 400 },
      hasOverflow: { x: false, y: true },
    };
    const record = { sleepCalls: [], updateCalls: 0, destroyCalls: 0, state, vBar };
    record.instance = {
      state: () => state,
      elements: () => ({
        viewport: vp,
        scrollbarHorizontal: { scrollbar: hBar },
        scrollbarVertical: { scrollbar: vBar },
      }),
      options() {},
      update() {
        record.updateCalls += 1;
        state.overflowAmount.y = Math.max(0, vp.scrollHeight - vp.clientHeight);
        state.hasOverflow.y = state.overflowAmount.y > 0;
        return true;
      },
      sleep(flag) {
        record.sleepCalls.push(flag);
        state.sleeping = flag;
      },
      destroy() {
        record.destroyCalls += 1;
        state.destroyed = true;
        // Mirror OverlayScrollbars' unconditional `focusElement(document.activeElement)` in `destroy()`.
        activeElement.focus({ preventScroll: true, focusVisible: false });
      },
    };
    return record;
  };

  class FakeHTMLElement {
    matches() {
      return false;
    }
  }

  const makeViewport = ({ id = '', inOverlay = false } = {}) => {
    const attrs = new Map();
    const child = new FakeHTMLElement();
    return {
      id,
      tagName: 'DIV',
      isContentEditable: false,
      isConnected: true,
      clientWidth: 400,
      clientHeight: 600,
      scrollWidth: 400,
      scrollHeight: 1200,
      children: [child],
      attrs,
      hasAttribute: (k) => attrs.has(k),
      getAttribute: (k) => attrs.get(k) ?? null,
      setAttribute: (k, v) => attrs.set(k, String(v)),
      removeAttribute: (k) => attrs.delete(k),
      querySelectorAll: () => [],
      addEventListener: () => {},
      removeEventListener: () => {},
      contains: () => false,
      closest: (sel) => {
        if (!inOverlay) return null;
        if (sel === '[data-image-detail-overlay]') return overlay;
        if (sel === '[data-image-hero-pulling]') return overlayAttrs.has('data-image-hero-pulling') ? overlay : null;
        return null;
      },
    };
  };

  const detailViewport = makeViewport({ inOverlay: true });
  const mainViewport = makeViewport({ id: 'app-main', inOverlay: false });
  const sidebarViewport = makeViewport({ id: 'app-sidebar', inOverlay: false });
  const instances = new Map([
    [detailViewport, makeOsInstance(detailViewport)],
    [mainViewport, makeOsInstance(mainViewport)],
    [sidebarViewport, makeOsInstance(sidebarViewport)],
  ]);

  const fakeOverlayScrollbars = Object.assign(
    (target) => {
      if (instances.has(target)) return undefined;
      return instances.get(target.target)?.instance;
    },
    { plugin() {} },
  );

  const fakeDocument = {
    activeElement,
    body: {},
    documentElement: {
      hasAttribute: (k) => docAttrs.has(k),
    },
    querySelector: (sel) => (sel === '[data-image-detail-overlay]' ? overlay : null),
  };

  const ctx = loadOverlayScrollbar({
    runtime: { phase: 'detail-idle', stage: { phase: 'idle' } },
    runWhenIdle: (cb, timeoutMs) => {
      const entry = { cb, timeoutMs, cancelled: false, ran: false };
      idleCalls.push(entry);
      return () => {
        entry.cancelled = true;
      };
    },
    overrides: {
      overlayscrollbars: {
        OverlayScrollbars: fakeOverlayScrollbars,
        ClickScrollPlugin: {},
      },
    },
    globals: {
      document: fakeDocument,
      HTMLElement: FakeHTMLElement,
      MutationObserver: FakeMutationObserver,
      ResizeObserver: FakeResizeObserver,
      requestAnimationFrame: (cb) => {
        rafs.push(cb);
        return rafs.length;
      },
      cancelAnimationFrame: () => {},
    },
  });

  await ctx.loadOverlayScrollbars();
  const detailHandle = ctx.mountSlottedScrollbar(detailViewport, { isConnected: true }, { axis: 'y', defer: false });
  const mainHandle = ctx.mountSlottedScrollbar(mainViewport, { isConnected: true }, { axis: 'y', defer: false });
  const sidebarHandle = ctx.mountSlottedScrollbar(sidebarViewport, { isConnected: true }, { axis: 'y', defer: false });

  const [detailRo, mainRo, sidebarRo] = resizeObservers;
  const detailRec = instances.get(detailViewport);
  const mainRec = instances.get(mainViewport);
  const sidebarRec = instances.get(sidebarViewport);

  assert.equal(resizeObservers.length, 3);
  assert.equal(detailRo.observed.length, 1, 'observes detail direct children at rest');
  assert.equal(mainRo.observed.length, 1);
  assert.equal(sidebarRo.observed.length, 1);

  // Seed initial child size so unchanged reconnect observations stay silent.
  detailRo.cb([{ target: detailViewport.children[0], borderBoxSize: [{ inlineSize: 400, blockSize: 1200 }] }]);
  assert.equal(rafs.length, 1);
  rafs.shift()();
  assert.equal(detailRec.updateCalls, 1, 'initial size syncs geometry once');

  // 1. Clean pull-cancel (no dirty pendingSync): pauses detail RO only, ZERO sleep(), ZERO post-pull sync bomb.
  overlayAttrs.set('data-image-hero-pulling', '');
  docAttrs.set('data-image-hero-dismiss-gesture', 'dragging');
  const pauseWatcher = mutationObservers.find((m) => m.targets.some((t) => t.target === overlay));
  assert.ok(pauseWatcher, 'observes enclosing detail overlay for pull state');
  pauseWatcher.cb([]);
  assert.deepEqual(detailRec.sleepCalls, [], 'never calls instance.sleep(true) on pull');
  assert.deepEqual(mainRec.sleepCalls, [], 'never sleeps #app-main on pull');
  assert.deepEqual(sidebarRec.sleepCalls, [], 'never sleeps #app-sidebar on pull');
  assert.equal(detailRo.disconnected, true, 'pauses detail child ResizeObserver during pull');
  assert.equal(mainRo.disconnected, false, 'never pauses unrelated #app-main during detail pull');
  assert.equal(sidebarRo.disconnected, false, 'never pauses unrelated #app-sidebar during detail pull');

  overlayAttrs.delete('data-image-hero-pulling');
  docAttrs.delete('data-image-hero-dismiss-gesture');
  pauseWatcher.cb([]);
  assert.equal(detailRo.disconnected, false, 'resumes detail child ResizeObserver after pull');
  assert.equal(rafs.length, 0, 'clean pull settle schedules zero frame-1 rAFs');
  assert.equal(idleCalls.length, 0, 'clean pull settle without dirty pendingSync schedules zero idle syncs');
  // Reconnect ResizeObserver delivers the same dimensions: deduplicated cleanly.
  detailRo.cb([{ target: detailViewport.children[0], borderBoxSize: [{ inlineSize: 400, blockSize: 1200 }] }]);
  assert.equal(rafs.length, 0, 'unchanged reconnect ResizeObserver entry does not schedule a sync');
  assert.deepEqual(detailRec.sleepCalls, [], 'never calls instance.sleep(false) after pull');

  // 2. Pull with dirty update(): defers while pulling, resumes via runWhenIdle once settled.
  overlayAttrs.set('data-image-hero-pulling', '');
  pauseWatcher.cb([]);
  detailViewport.scrollHeight = 1500;
  detailHandle.update();
  assert.equal(rafs.length, 0, 'does not schedule flush rAF while pulling');
  assert.equal(detailRec.updateCalls, 1);

  overlayAttrs.delete('data-image-hero-pulling');
  pauseWatcher.cb([]);
  assert.equal(rafs.length, 0, 'resumes dirtied geometry via idle instead of frame-1 rAF');
  assert.equal(idleCalls.length, 1, 'schedules one runWhenIdle sync when pendingSync was dirtied');
  assert.equal(idleCalls[0].timeoutMs, 240);
  idleCalls.shift().cb();
  assert.equal(detailRec.updateCalls, 2, 'idle resume reconciles dirty geometry once');
  assert.deepEqual(detailRec.sleepCalls, [], 'zero sleep() calls across dirty pull resume');

  // 3. In-place detail step (`isImageHeroStepAnimating`): pauses ONLY the detail scroller, never #app-main/#app-sidebar.
  ctx.setStepAnimating(true);
  assert.equal(detailRo.disconnected, true, 'pauses detail child ResizeObserver during detail step');
  assert.equal(mainRo.disconnected, false, 'never pauses covered #app-main during overlay detail step');
  assert.equal(sidebarRo.disconnected, false, 'never pauses #app-sidebar during overlay detail step');
  assert.deepEqual(detailRec.sleepCalls, [], 'never calls sleep() during detail step');
  assert.deepEqual(mainRec.sleepCalls, []);
  assert.deepEqual(sidebarRec.sleepCalls, []);

  ctx.setStepAnimating(false);
  assert.equal(detailRo.disconnected, false, 'resumes detail child ResizeObserver after detail step');
  assert.equal(rafs.length, 0, 'clean step settle schedules zero frame-1 rAFs');
  assert.equal(idleCalls.length, 0, 'clean step settle without dirty update schedules zero idle syncs');

  // Destroying a slotted scrollbar suppresses `activeElement.focus()` forced reflow and restores prototype focus.
  detailHandle.destroy();
  mainHandle.destroy();
  sidebarHandle.destroy();
  assert.equal(detailRec.destroyCalls, 1);
  assert.equal(focusCalls, 0, 'slotted destroy never triggers redundant activeElement.focus() reflow');
  assert.equal(
    Object.prototype.hasOwnProperty.call(activeElement, 'focus'),
    false,
    'restores focus descriptor cleanly',
  );
  activeElement.focus();
  assert.equal(focusCalls, 1, 'subsequent focus() calls remain intact');
});

test('mountSlottedScrollbar suppresses per-frame ResizeObserver sync while FollowHeight animates and syncs once on settle', async () => {
  const mutationObservers = [];
  const resizeObservers = [];
  const rafs = [];
  const idleCalls = [];

  class FakeMutationObserver {
    constructor(cb) {
      this.cb = cb;
      this.targets = [];
      mutationObservers.push(this);
    }
    observe(target, opts) {
      this.targets.push({ target, opts });
    }
    disconnect() {}
  }

  class FakeResizeObserver {
    constructor(cb) {
      this.cb = cb;
      this.observed = [];
      this.disconnected = false;
      resizeObservers.push(this);
    }
    observe(target) {
      this.disconnected = false;
      this.observed.push(target);
    }
    disconnect() {
      this.disconnected = true;
      this.observed.length = 0;
    }
  }

  class FakeHTMLElement {
    matches() {
      return false;
    }
  }

  const attrs = new Map();
  const child = new FakeHTMLElement();
  const viewport = {
    id: '',
    tagName: 'DIV',
    isContentEditable: false,
    isConnected: true,
    clientWidth: 411,
    clientHeight: 763,
    scrollWidth: 411,
    scrollHeight: 1029,
    children: [child],
    hasAttribute: (k) => attrs.has(k),
    getAttribute: (k) => attrs.get(k) ?? null,
    setAttribute: (k, v) => attrs.set(k, String(v)),
    removeAttribute: (k) => attrs.delete(k),
    querySelectorAll: () => [],
    addEventListener: () => {},
    removeEventListener: () => {},
    contains: () => false,
    closest: () => null,
  };

  const osState = {
    destroyed: false,
    sleeping: false,
    overflowEdge: { x: 411, y: 763 },
    overflowAmount: { x: 0, y: 266 },
    hasOverflow: { x: false, y: true },
  };
  let updateCalls = 0;
  const hBar = makeFakeBar(['os-scrollbar-auto-hide']);
  const vBar = makeFakeBar(['os-scrollbar-auto-hide']);
  hBar.addEventListener = () => {};
  hBar.removeEventListener = () => {};
  vBar.addEventListener = () => {};
  vBar.removeEventListener = () => {};

  const fakeInstance = {
    state: () => osState,
    elements: () => ({
      viewport,
      scrollbarHorizontal: { scrollbar: hBar },
      scrollbarVertical: { scrollbar: vBar },
    }),
    options() {},
    update() {
      updateCalls += 1;
      osState.overflowAmount.y = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
      osState.hasOverflow.y = osState.overflowAmount.y > 0;
      return true;
    },
    destroy() {
      osState.destroyed = true;
    },
  };
  const fakeOs = Object.assign((target) => (target === viewport ? undefined : fakeInstance), { plugin() {} });

  const ctx = loadOverlayScrollbar({
    runtime: { phase: 'detail-idle', stage: { phase: 'idle' } },
    runWhenIdle: (cb, timeoutMs) => {
      const entry = { cb, timeoutMs, cancelled: false };
      idleCalls.push(entry);
      return () => {
        entry.cancelled = true;
      };
    },
    overrides: {
      overlayscrollbars: { OverlayScrollbars: fakeOs, ClickScrollPlugin: {} },
    },
    globals: {
      document: { documentElement: { hasAttribute: () => false }, activeElement: null, body: {} },
      HTMLElement: FakeHTMLElement,
      MutationObserver: FakeMutationObserver,
      ResizeObserver: FakeResizeObserver,
      requestAnimationFrame: (cb) => {
        rafs.push(cb);
        return rafs.length;
      },
      cancelAnimationFrame: () => {},
    },
  });

  await ctx.loadOverlayScrollbars();
  const handle = ctx.mountSlottedScrollbar(viewport, { isConnected: true }, { axis: 'y', defer: false });
  const ro = resizeObservers[0];
  const pauseWatcher = mutationObservers.find((m) =>
    m.targets.some((t) => t.target === viewport && t.opts?.attributeFilter?.includes('data-follow-height-running')),
  );
  assert.ok(pauseWatcher, 'observes data-follow-height-running on viewport');

  // FollowHeight starts animating height (1029 -> 1425 across 25 frames).
  attrs.set('data-follow-height-running', 'true');
  pauseWatcher.cb([]);
  assert.equal(ro.disconnected, true, 'disconnects child ResizeObserver while FollowHeight is animating');

  // Even explicit updates or stale RO deliveries during animation never flush per-frame.
  for (let height = 1050; height <= 1425; height += 25) {
    viewport.scrollHeight = height;
    ro.cb([{ target: child, borderBoxSize: [{ inlineSize: 411, blockSize: height }] }]);
    handle.update();
  }
  assert.equal(rafs.length, 0, 'schedules zero per-frame rAF flushes during FollowHeight');
  assert.equal(updateCalls, 0, 'runs zero forced geometry syncs during FollowHeight');

  // FollowHeight finishes: reconnects RO and schedules ONE single idle sync.
  attrs.delete('data-follow-height-running');
  for (const mo of mutationObservers) {
    if (mo.targets.some((t) => t.target === viewport)) mo.cb([]);
  }
  assert.equal(ro.disconnected, false, 'reconnects child ResizeObserver once FollowHeight settles');
  assert.equal(rafs.length, 0, 'yields post-FollowHeight sync to idle instead of frame-1 rAF');
  assert.equal(idleCalls.length, 1, 'schedules exactly one idle geometry sync on settle');

  // Reconnect RO entry arriving before the idle slice must NOT upgrade to a duplicate rAF flush.
  ro.cb([{ target: child, borderBoxSize: [{ inlineSize: 411, blockSize: 1425 }] }]);
  assert.equal(rafs.length, 0, 'coalesces reconnect RO entry into the pending idle sync');

  idleCalls[0].cb();
  assert.equal(updateCalls, 1, 'syncs OverlayScrollbars geometry exactly once after FollowHeight settles');
  assert.equal(osState.overflowAmount.y, 1425 - 763);

  handle.destroy();
});

test('mountWrappedScrollbar destroy preserves inner descendant focus when live but suppresses body/Hero-leaving refocus', async () => {
  let bodyFocusCalls = 0;
  let innerFocusCalls = 0;
  const body = Object.create({
    focus() {
      bodyFocusCalls += 1;
    },
  });
  const innerButton = Object.create({
    focus() {
      innerFocusCalls += 1;
    },
  });
  const fakeDocument = {
    activeElement: innerButton,
    body,
    documentElement: { hasAttribute: () => false },
  };
  const makeWrappedInstance = () => {
    const state = { destroyed: false, sleeping: false };
    return {
      state: () => state,
      elements: () => ({
        viewport: { removeAttribute() {} },
        scrollbarHorizontal: { scrollbar: { addEventListener() {}, removeEventListener() {} } },
        scrollbarVertical: { scrollbar: { addEventListener() {}, removeEventListener() {} } },
      }),
      options() {},
      update() {
        return false;
      },
      destroy() {
        state.destroyed = true;
        fakeDocument.activeElement.focus({ preventScroll: true });
      },
    };
  };
  // Wrapper mode calls `OverlayScrollbars(host, options)` with 2 arguments; check options to distinguish lookup vs init.
  const fakeOsInit = Object.assign((_target, opts) => (opts ? makeWrappedInstance() : undefined), { plugin() {} });

  const ctx = loadOverlayScrollbar({
    runtime: { phase: 'gallery-idle', stage: { phase: 'idle' } },
    overrides: { overlayscrollbars: { OverlayScrollbars: fakeOsInit, ClickScrollPlugin: {} } },
    globals: { document: fakeDocument },
  });
  await ctx.loadOverlayScrollbars();

  const makeHost = (containsInner, isConnected = true) => ({
    isConnected,
    contains: (el) => containsInner && el === innerButton,
    closest: () => null,
    addEventListener() {},
    removeEventListener() {},
  });

  // Live wrapper unwrap with focus on a descendant preserves focus restoration.
  const liveHandle = ctx.mountWrappedScrollbar(makeHost(true, true), { axis: 'x', defer: false });
  liveHandle.destroy();
  assert.equal(innerFocusCalls, 1, 'live wrapper unwrap keeps focus on inner descendant');

  // During Hero return (`closing.flight`), even an inner element is departing so refocus is suppressed.
  ctx.heroState.phase = 'closing.flight';
  const closingHandle = ctx.mountWrappedScrollbar(makeHost(true, true), { axis: 'x', defer: false });
  closingHandle.destroy();
  assert.equal(innerFocusCalls, 1, 'departing Hero close suppresses wrapper destroy refocus');

  // When focus sits on `document.body`, wrapper destroy skips redundant `body.focus()`.
  ctx.heroState.phase = 'gallery-idle';
  fakeDocument.activeElement = body;
  const bodyHandle = ctx.mountWrappedScrollbar(makeHost(false, true), { axis: 'x', defer: false });
  bodyHandle.destroy();
  assert.equal(bodyFocusCalls, 0, 'never refocuses document.body during destroy');
});

function createSnapshotHarness() {
  const DEFAULT_STYLE = {
    display: 'block',
    position: 'static',
    float: 'none',
    clear: 'none',
    overflowX: 'visible',
    overflowY: 'visible',
    contain: 'none',
    contentVisibility: 'visible',
    opacity: '1',
    containerType: 'normal',
    containerName: 'none',
    marginTop: '0px',
    marginRight: '0px',
    marginBottom: '0px',
    marginLeft: '0px',
    paddingTop: '0px',
    paddingBottom: '0px',
    borderTopWidth: '0px',
    borderBottomWidth: '0px',
    verticalAlign: 'baseline',
    gridColumn: 'auto',
    gridRow: 'auto',
    alignSelf: 'auto',
    justifySelf: 'auto',
  };

  function makeEl(
    tag,
    {
      rect = { left: 0, top: 0, width: 100, height: 40 },
      style = {},
      attrs = {},
      cls = '',
      scrollTop = 0,
      scrollHeight = rect.height,
      clientHeight = rect.height,
    } = {},
  ) {
    const classSet = new Set(cls ? cls.split(/\s+/).filter(Boolean) : []);
    const attrMap = new Map(Object.entries(attrs));
    let rectReads = 0;
    const el = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      style: {},
      scrollTop,
      scrollHeight,
      clientHeight,
      scrollLeft: 0,
      parentElement: null,
      children: [],
      childNodes: [],
      get firstChild() {
        return this.childNodes[0] ?? null;
      },
      get lastChild() {
        return this.childNodes.at(-1) ?? null;
      },
      get firstElementChild() {
        return this.children[0] ?? null;
      },
      get lastElementChild() {
        return this.children.at(-1) ?? null;
      },
      get nextSibling() {
        const list = this.parentElement?.childNodes ?? [];
        return list[list.indexOf(this) + 1] ?? null;
      },
      get previousSibling() {
        const list = this.parentElement?.childNodes ?? [];
        return list[list.indexOf(this) - 1] ?? null;
      },
      get nextElementSibling() {
        const list = this.parentElement?.children ?? [];
        return list[list.indexOf(this) + 1] ?? null;
      },
      get previousElementSibling() {
        const list = this.parentElement?.children ?? [];
        return list[list.indexOf(this) - 1] ?? null;
      },
      get className() {
        return [...classSet].join(' ');
      },
      set className(value) {
        classSet.clear();
        for (const token of String(value).split(/\s+/).filter(Boolean)) classSet.add(token);
      },
      classList: {
        contains: (name) => classSet.has(name),
        add: (name) => classSet.add(name),
        remove: (name) => classSet.delete(name),
      },
      get attributes() {
        return [...attrMap.entries()].map(([name, value]) => ({ name, value }));
      },
      getAttribute: (name) => (attrMap.has(name) ? attrMap.get(name) : null),
      hasAttribute: (name) => attrMap.has(name),
      setAttribute: (name, value) => attrMap.set(name, String(value)),
      removeAttribute: (name) => attrMap.delete(name),
      closest: () => null,
      addEventListener(type, listener) {
        this[`on${type}`] = listener;
      },
      append(...nodes) {
        for (const child of nodes) {
          child.parentElement = this;
          this.childNodes.push(child);
          if (child.nodeType === 1) this.children.push(child);
        }
        return this;
      },
      replaceWith(next) {
        const parent = this.parentElement;
        if (!parent) return;
        next.parentElement = parent;
        const ci = parent.children.indexOf(this);
        if (ci >= 0) parent.children.splice(ci, 1, next);
        const ni = parent.childNodes.indexOf(this);
        if (ni >= 0) parent.childNodes.splice(ni, 1, next);
        this.parentElement = null;
      },
      contains(target) {
        let cur = target;
        while (cur) {
          if (cur === this) return true;
          cur = cur.parentElement;
        }
        return false;
      },
      getBoundingClientRect() {
        rectReads += 1;
        return {
          left: rect.left,
          top: rect.top,
          width: rect.width,
          height: rect.height,
          right: rect.left + rect.width,
          bottom: rect.top + rect.height,
        };
      },
      get rectReads() {
        return rectReads;
      },
      _computed: { ...DEFAULT_STYLE, ...style },
      getElementsByTagName(selector) {
        const out = [];
        const walk = (node) => {
          for (const child of node.children) {
            if (selector === '*' || child.tagName === selector.toUpperCase()) out.push(child);
            walk(child);
          }
        };
        walk(this);
        return out;
      },
      querySelectorAll(selector) {
        if (selector === '[data-tab-panel]') {
          return this.getElementsByTagName('*').filter((node) => node.hasAttribute('data-tab-panel'));
        }
        if (selector === ':scope > [data-tab-pane]') {
          return this.children.filter((node) => node.hasAttribute('data-tab-pane'));
        }
        if (selector === '.ripple, .os-scrollbar') return [];
        return [];
      },
      cloneNode(deep) {
        const copy = makeEl(this.tagName, {
          rect,
          style: this._computed,
          attrs: Object.fromEntries(attrMap),
          cls: this.className,
        });
        copy.style = { ...this.style };
        if (deep) {
          for (const child of this.childNodes) copy.append(child.cloneNode(true));
        }
        return copy;
      },
    };
    return el;
  }

  const fakeDocument = {
    createElement: (tag) => makeEl(tag),
    createTreeWalker(root) {
      const nodes = [root, ...root.getElementsByTagName('*')];
      let index = 0;
      return {
        get currentNode() {
          return nodes[index] ?? null;
        },
        nextNode() {
          index += 1;
          return nodes[index] ?? null;
        },
      };
    },
  };
  const api = load(
    'lib/pageSnapshot.ts',
    {},
    {
      document: fakeDocument,
      NodeFilter: { SHOW_ELEMENT: 1 },
      getComputedStyle: (el) => el._computed,
      HTMLElement: Object,
    },
  );
  return { ...api, makeEl };
}

test('captureVisualClone keeps out-of-flow pruned nodes hidden and preserves in-flow margins and .m3-row seams', () => {
  const { makeEl, captureVisualClone } = createSnapshotHarness();
  const host = makeEl('div', { rect: { left: 0, top: 76, width: 1000, height: 800 } });
  const source = makeEl('div', { rect: { left: 0, top: -600, width: 1000, height: 2000 } });
  const header = makeEl('div', { rect: { left: 0, top: -500, width: 1000, height: 600 } });
  // Out-of-flow hero avatar above viewTop (host.top - 200 = -124)
  const avatar = makeEl('div', {
    rect: { left: 16, top: -300, width: 128, height: 128 },
    style: { position: 'absolute' },
  });
  // Off-screen block wrapper whose first/last child margin collapses out
  const collapsedWrap = makeEl('div', { rect: { left: 0, top: -400, width: 800, height: 40 } });
  const collapsedInner = makeEl('p', {
    rect: { left: 0, top: -400, width: 800, height: 40 },
    style: { marginTop: '16px', marginBottom: '20px' },
  });
  collapsedWrap.append(collapsedInner);
  // Off-screen Tabs bar carrying mb-6
  const tabs = makeEl('div', {
    rect: { left: 0, top: -260, width: 800, height: 48 },
    style: { marginBottom: '24px' },
  });
  header.append(avatar, collapsedWrap, tabs);

  // Tab panel with one concealed pane and one visible comments pane
  const panel = makeEl('div', {
    rect: { left: 0, top: -200, width: 800, height: 1200 },
    attrs: { 'data-tab-panel': '' },
  });
  const hiddenPane = makeEl('div', {
    rect: { left: 0, top: 0, width: 800, height: 999 },
    style: { contentVisibility: 'hidden' },
    attrs: { 'data-tab-pane': 'uploads' },
  });
  const activePane = makeEl('div', {
    rect: { left: 0, top: -200, width: 800, height: 1200 },
    attrs: { 'data-tab-pane': 'comments', 'data-tab-pane-active': '' },
  });
  const offscreenRow = makeEl('article', {
    rect: { left: 0, top: -240, width: 800, height: 80 },
    style: { marginTop: '2px' },
    cls: 'm3-row',
    attrs: { 'data-forum-row': 'comment:100' },
  });
  const visibleRow = makeEl('article', {
    rect: { left: 0, top: 200, width: 800, height: 80 },
    style: { marginTop: '2px' },
    cls: 'm3-row',
    attrs: { 'data-forum-row': 'comment:101' },
  });
  activePane.append(offscreenRow, visibleRow);
  panel.append(hiddenPane, activePane);
  source.append(header, panel);

  const snapshot = captureVisualClone(source, host);
  assert.ok(snapshot);
  const [cloneHeader, clonePanel] = snapshot.node.children;
  const [avatarSpacer, collapsedSpacer, tabsSpacer] = cloneHeader.children;
  assert.equal(avatarSpacer.style.display, 'none', 'off-screen absolute element must not inject flow height');
  assert.equal(collapsedSpacer.style.height, '40px');
  assert.equal(collapsedSpacer.style.marginTop, '16px', 'collapsed block top margin survives pruning');
  assert.equal(collapsedSpacer.style.marginBottom, '20px', 'collapsed block bottom margin survives pruning');
  assert.equal(tabsSpacer.style.height, '48px');
  assert.equal(tabsSpacer.style.marginBottom, '24px', 'off-screen Tabs mb-6 survives pruning');

  const [hiddenPaneSpacer, cloneActivePane] = clonePanel.children;
  assert.equal(hiddenPaneSpacer.style.display, 'none', 'concealed tab pane is replaced by a hidden placeholder');
  assert.equal(hiddenPane.rectReads, 0, 'concealed tab pane never has getBoundingClientRect called');

  const [rowSpacer, survivingRow] = cloneActivePane.children;
  assert.equal(rowSpacer.classList.contains('m3-row'), true, 'pruned .m3-row keeps m3-row for sibling seams/corners');
  assert.equal(rowSpacer.style.marginTop, '2px');
  assert.equal(rowSpacer.style.height, '80px');
  assert.equal(survivingRow.getAttribute('data-forum-row'), 'comment:101');
});

test('captureVisualClone skips pruned descendants and preserves mixed content, media and offsets', () => {
  const { captureVisualClone, makeEl, restoreSnapshotScroll } = createSnapshotHarness();
  const host = makeEl('div');
  const source = makeEl('section');
  const prunedChild = () => {
    const child = makeEl('img', { attrs: { src: 'never-load.jpg' } });
    child.cloneNode = () => assert.fail('pruned descendants must never be cloned');
    Object.defineProperty(child, 'scrollTop', { get: () => assert.fail('pruned descendants must not be measured') });
    return child;
  };
  const panel = makeEl('div', { attrs: { 'data-tab-panel': '' } });
  panel.append(
    makeEl('div', { attrs: { 'data-tab-pane': 'hidden' }, style: { display: 'none' } }).append(prunedChild()),
  );
  const offscreen = makeEl('article', { rect: { left: 0, top: 500, width: 100, height: 25 } }).append(prunedChild());
  const video = makeEl('video', { attrs: { src: 'movie.webm', poster: 'frame.jpg' } });
  video.cloneNode = () => assert.fail('replace media without arming its sources');
  const text = { nodeType: 3, textContent: 'before', cloneNode: () => ({ nodeType: 3, textContent: 'before' }) };
  const icon = makeEl('svg').append(makeEl('path', { attrs: { id: 'path' } }));
  const cloneIcon = icon.cloneNode.bind(icon);
  icon.cloneNode = (deep) => {
    assert.equal(deep, true, 'intact branches should be deep-cloned natively');
    return cloneIcon(deep);
  };
  const image = makeEl('img', { attrs: { src: 'base.jpg', srcset: 'other.jpg 2x', sizes: '100vw' } });
  Object.assign(image, { complete: true, naturalWidth: 100, currentSrc: 'decoded.jpg' });
  const strip = makeEl('div', { attrs: { 'data-image-hero-id': '1' } }).append(image);
  strip.scrollLeft = 27;
  source.append(panel, offscreen, text, video, icon, strip);

  const snapshot = captureVisualClone(source, host, { keepImages: true });
  const [panelCopy, spacer, textCopy, videoBox, svg, scroller] = snapshot.node.childNodes;
  assert.equal(panelCopy.firstElementChild.style.display, 'none');
  assert.equal(spacer.style.height, '25px');
  assert.equal(textCopy.textContent, 'before');
  assert.notEqual(textCopy, text);
  assert.equal(videoBox.tagName, 'DIV');
  assert.equal(videoBox.style.height, '40px');
  assert.equal(svg.firstElementChild.tagName, 'PATH');
  assert.equal(svg.firstElementChild.hasAttribute('id'), false);
  assert.equal(scroller.hasAttribute('data-image-hero-id'), false);
  assert.equal(scroller.firstElementChild.getAttribute('src'), 'decoded.jpg');
  assert.equal(scroller.firstElementChild.hasAttribute('srcset'), false);
  assert.equal(scroller.firstElementChild.getAttribute('decoding'), 'sync');
  restoreSnapshotScroll(snapshot);
  assert.equal(scroller.scrollLeft, 27);
});

test('captureVisualClone disarms unfinished images except the requested loading mode', () => {
  const { captureVisualClone, makeEl } = createSnapshotHarness();
  const host = makeEl('div');
  const lazy = makeEl('img', { attrs: { src: 'lazy.jpg', srcset: 'lazy.jpg 1x', sizes: '100vw' } });
  lazy.loading = 'lazy';
  const eager = makeEl('img', { attrs: { src: 'eager.jpg' } });
  const rich = makeEl('img', { attrs: { src: 'pending.jpg', 'data-loading': '' } });
  const source = makeEl('section').append(lazy, eager, rich);
  const images = (options) => captureVisualClone(source, host, options).node.children;
  for (const image of images()) {
    for (const attr of ['src', 'srcset', 'sizes']) assert.equal(image.hasAttribute(attr), false);
    assert.equal(image.style.visibility, 'hidden');
  }
  const [lazyCopy, eagerCopy] = images({ keepLoading: true });
  assert.equal(lazyCopy.hasAttribute('src'), false);
  assert.equal(eagerCopy.getAttribute('src'), 'eager.jpg');
  const [cover, , richCopy] = images({ keepImages: true });
  assert.equal(cover.getAttribute('loading'), 'eager');
  assert.equal(richCopy.hasAttribute('src'), false);
  cover.naturalWidth = 100;
  cover.onload();
  assert.equal(cover.style.visibility, 'visible');
  assert.equal(lazy.getAttribute('src'), 'lazy.jpg', 'the source tree remains untouched');
});

test('a second navigation fades the painted arrival and releases the shared-axis press listener', () => {
  const { captureVisualClone, makeEl, restoreSnapshotScroll } = createSnapshotHarness();
  const source = makeEl('div', { style: { opacity: '0.42', visibility: 'visible' } });
  Object.assign(source.style, { opacity: '0', visibility: 'hidden' });
  const snapshot = captureVisualClone(source, makeEl('div'));
  assert.equal(snapshot.node.style.visibility, 'visible');
  assert.equal(snapshot.node.style.opacity, '0.42');

  const frames = [];
  const animate = (keyframes) => {
    frames.push(keyframes);
    return { finished: new Promise(() => {}), cancel() {} };
  };
  const page = Object.assign(new EventTarget(), { style: {}, animate });
  Object.assign(snapshot.node, { dataset: {}, animate });
  const layer = { appendChild() {} };
  let start, stop, settle;
  const { playRouteCrossFade } = load(
    'lib/routeCrossFadePlay.ts',
    {
      '@/lib/motion/sharedAxis': {
        playSharedAxis({ onSettle }) {
          settle = onSettle;
          return { finish: onSettle };
        },
      },
      '@/lib/motionTokens': { HANDOFF_MS: 1, TRAVEL_PX: { standard: 16 } },
      '@/lib/appearance': { motionTier: () => 'standard', scaledMs: (ms) => ms },
      '@/lib/springTiming': { springTiming: () => ({}) },
      '@/lib/appScroller': {},
      '@/lib/pageTransit': { setRouteTransit() {}, takeRouteContainerExpectation: () => false },
      '@/lib/routeCrossFade': {
        arm(_, cleanup) {
          stop = cleanup;
        },
        cancelRouteCrossFade() {
          const cleanup = stop;
          stop = null;
          cleanup?.();
        },
        routeMove: () => ({ axis: 'y', direction: 1 }),
        settleEntryAnimations() {},
      },
      '@/lib/pageSnapshot': { restoreSnapshotScroll },
      '@/lib/tabStrip': {},
      '@/lib/maskStyle': {},
    },
    {
      document: { querySelector: (selector) => (selector === '[data-page-content]' ? page : null) },
      requestAnimationFrame(callback) {
        start = callback;
        return 1;
      },
      cancelAnimationFrame() {},
    },
  );
  playRouteCrossFade(layer, snapshot, '/', '/');
  start();
  assert.equal(frames[0][0].opacity, '0.42', 'the outgoing frame never jumps back to opaque');
  playRouteCrossFade(layer, snapshot, '/', '/search');
  assert.equal(getEventListeners(page, 'pointerdown').length, 1);
  settle();
  assert.equal(getEventListeners(page, 'pointerdown').length, 0);
  assert.equal(page.style.visibility, '');
});

function loadScrollTo(globals) {
  return load(
    'lib/scrollTo.ts',
    {
      '@/lib/appScroller': { getAppScroller: () => null },
      '@/lib/appearance': { motionTier: () => 'off' },
      '@/lib/tabStrip': { stripProgress: () => (t) => t, STRIP_LAUNCH: 0.5 },
      '@/lib/utils': { clamp: (v, lo, hi) => Math.max(lo, Math.min(hi, v)) },
    },
    globals,
  );
}

test('top-aligned anchors clear sticky detail controls and respect an explicit offset', () => {
  const scroller = {
    scrollTop: 0,
    scrollHeight: 2000,
    clientHeight: 800,
    getBoundingClientRect: () => ({ top: 100 }),
  };
  const target = { getBoundingClientRect: () => ({ top: 500 - scroller.scrollTop, height: 100 }) };
  let scrollPaddingTop = '73px';
  const { scrollAppToElement } = loadScrollTo({ getComputedStyle: () => ({ scrollPaddingTop }) });
  scrollAppToElement(target, { scroller });
  assert.equal(scroller.scrollTop, 400 - 73 - 8);
  scrollAppToElement(target, { scroller, offset: 20 });
  assert.equal(scroller.scrollTop, 400 - 20);
  scrollPaddingTop = 'auto';
  scrollAppToElement(target, { scroller });
  assert.equal(scroller.scrollTop, 400 - 8);
});

test('comfortableAnchorOffset places short rows around the upper third, centers tall rows and clamps at minOffset', () => {
  const { comfortableAnchorOffset } = loadScrollTo();
  // Short row on desktop viewport (~760px): lands around 34% down (~258px), showing context above.
  assert.equal(comfortableAnchorOffset(96, 760), 258);
  // Medium-tall row (~320px): centered vertically (220px) so the full row stays in view.
  assert.equal(comfortableAnchorOffset(320, 760), 220);
  // Very tall row (~700px): never pushed above minOffset (88px) so reading starts cleanly below top chrome.
  assert.equal(comfortableAnchorOffset(700, 760), 88);
  // Mobile viewport (~640px), short row (~110px): upper third (~218px).
  assert.equal(comfortableAnchorOffset(110, 640), 218);
  // Degenerate zero viewport falls back cleanly to minOffset.
  assert.equal(comfortableAnchorOffset(100, 0), 88);
});

test('captureVisualClone prunes deep off-screen comment rows inside nested scrollers before gating MAX_CLONE_NODES', () => {
  const { captureVisualClone, makeEl, restoreSnapshotScroll } = createSnapshotHarness();

  // Mirror `<section data-image-detail-overlay>` nesting: 13 wrappers down to comment list,
  // with an inner scroll viewport at depth 4 (`scrollHeight > clientHeight`) wrapped by
  // viewport-sized non-overflowing clip/unclip/ScrollArea boxes.
  const host = makeEl('div', { rect: { left: 0, top: 0, width: 390, height: 844 } });
  const overlay = makeEl('section', { rect: { left: 0, top: 0, width: 390, height: 844 } });
  let cur = overlay;
  for (let depth = 1; depth <= 13; depth += 1) {
    const isViewport = depth === 4;
    const isContent = depth >= 5;
    const wrapper = makeEl('div', {
      rect: isContent
        ? { left: 0, top: -2400, width: 390, height: 6000 }
        : { left: 0, top: 0, width: 390, height: 844 },
      scrollTop: isViewport ? 2400 : 0,
      scrollHeight: isViewport ? 6000 : isContent ? 6000 : 844,
      clientHeight: isViewport ? 844 : isContent ? 6000 : 844,
    });
    cur.append(wrapper);
    cur = wrapper;
  }

  // 70 comment rows × 35 descendants = 2,450+ raw nodes (> MAX_CLONE_NODES = 2,000).
  // Only rows 28..35 sit inside [-200, 1044]; rows 0..27 are above and 36..69 are below.
  let visibleRowLeaf = null;
  for (let i = 0; i < 70; i += 1) {
    const top = -2400 + i * 80;
    const article = makeEl('article', {
      rect: { left: 0, top, width: 390, height: 76 },
      attrs: { 'data-comment-key': `picpony-${500 + i}` },
    });
    for (let j = 0; j < 34; j += 1) {
      const child = makeEl('span', { rect: { left: 0, top, width: 100, height: 18 } });
      if (i === 32 && j === 0) visibleRowLeaf = child;
      article.append(child);
    }
    cur.append(article);
  }
  assert.ok(overlay.getElementsByTagName('*').length > 2000, 'raw tree exceeds MAX_CLONE_NODES');

  const snapshot = captureVisualClone(overlay, host);
  assert.ok(snapshot, 'deep off-screen comments must be pruned so the exit clone succeeds');
  assert.equal(snapshot.scroll.length, 1, 'the nested viewport is the only scroller');
  const viewport = snapshot.scroll[0].node;
  assert.equal(viewport.scrollTop, 0);
  restoreSnapshotScroll(snapshot);
  assert.equal(viewport.scrollTop, 2400);
  const surviving = snapshot.node.getElementsByTagName('*');
  assert.ok(surviving.length < 1000, `expected pruned clone < 1000 nodes, got ${surviving.length}`);
  assert.equal(
    visibleRowLeaf.rectReads,
    0,
    'fully-visible non-overflowing comment row skips descending into its leaf spans',
  );
  assert.equal(
    surviving.some((el) => el.getAttribute('data-comment-key') === 'picpony-532'),
    true,
    'visible target comment survives in the clone',
  );
  assert.equal(
    surviving.some((el) => el.getAttribute('data-comment-key') === 'picpony-500'),
    false,
    'off-screen comment above viewport is replaced by a spacer',
  );

  // A flat tree with > 2,000 *visible* surviving nodes is still rejected cleanly.
  const hugeVisible = makeEl('div', { rect: { left: 0, top: 0, width: 390, height: 844 } });
  for (let i = 0; i < 2050; i += 1) {
    hugeVisible.append(makeEl('span', { rect: { left: 0, top: 10, width: 20, height: 16 } }));
  }
  assert.equal(captureVisualClone(hugeVisible, host), null);
});

function createHistoryLayersHarness({ pushLimit = Infinity, withNavigationApi = true, canIntercept = true } = {}) {
  const entries = [{ key: 'k0', href: 'https://picpony.test/', state: { __NA: true, page: 'home' } }];
  let index = 0;
  let seq = 0;
  let nativePushCount = 0;
  let navNavigateCount = 0;
  let navCanceledCount = 0;
  const interceptOptions = [];
  const traversals = [];
  const winListeners = new Map();
  const navListeners = new Set();

  const dispatchWin = (event) => {
    for (const listener of [...(winListeners.get(event.type) ?? [])]) listener(event);
  };

  const window = {
    location: new URL(entries[0].href),
    setTimeout,
    clearTimeout,
    requestAnimationFrame: (cb) => setTimeout(cb, 0),
    addEventListener(type, listener) {
      let set = winListeners.get(type);
      if (!set) {
        set = new Set();
        winListeners.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener(type, listener) {
      winListeners.get(type)?.delete(listener);
    },
  };

  window.history = {
    get state() {
      return entries[index].state;
    },
    get length() {
      return entries.length;
    },
    pushState(state, _unused, url) {
      nativePushCount += 1;
      if (nativePushCount > pushLimit) {
        // Simulate Quark / U4 Chromium silently dropping `history.pushState` without throwing.
        return;
      }
      seq += 1;
      const href = url == null || url === '' ? window.location.href : new URL(String(url), window.location.href).href;
      entries.splice(index + 1);
      entries.push({ key: `k${seq}`, href, state });
      index += 1;
      window.location = new URL(href);
    },
    replaceState(state, _unused, url) {
      const href = url == null || url === '' ? window.location.href : new URL(String(url), window.location.href).href;
      entries[index] = { ...entries[index], href, state };
      window.location = new URL(href);
    },
    go(delta) {
      traversals.push(delta);
      queueMicrotask(() => {
        const next = index + delta;
        if (next < 0 || next >= entries.length) return;
        index = next;
        window.location = new URL(entries[index].href);
        const event = {
          type: 'popstate',
          state: entries[index].state,
          stopped: false,
          stopImmediatePropagation() {
            this.stopped = true;
          },
        };
        dispatchWin(event);
      });
    },
  };

  if (withNavigationApi) {
    window.navigation = {
      get currentEntry() {
        return { key: entries[index].key, index };
      },
      addEventListener(type, listener, options) {
        if (type === 'navigate') navListeners.add({ listener, once: Boolean(options?.once) });
      },
      removeEventListener(type, listener) {
        for (const entry of [...navListeners]) {
          if (entry.listener === listener) navListeners.delete(entry);
        }
      },
      navigate(url, options) {
        navNavigateCount += 1;
        const href = new URL(String(url), window.location.href).href;
        let intercepted = false;
        const event = {
          type: 'navigate',
          canIntercept,
          cancelable: true,
          navigationType: options?.history ?? 'push',
          destination: { url: href },
          intercept(opts) {
            intercepted = true;
            interceptOptions.push(opts);
          },
          preventDefault() {
            navCanceledCount += 1;
          },
        };
        for (const entry of [...navListeners]) {
          if (entry.once) navListeners.delete(entry);
          entry.listener(event);
        }
        if (intercepted) {
          seq += 1;
          entries.splice(index + 1);
          entries.push({ key: `k${seq}`, href, state: null });
          index += 1;
          window.location = new URL(href);
        }
        return {
          committed: Promise.resolve(),
          finished: Promise.reject(new Error('AbortError')),
        };
      },
    };
  }

  const layerCleanups = [];
  let effectSeq = 0;
  const reactStub = {
    useRef: (initial) => ({ current: initial }),
    useLayoutEffect: (fn) => fn(),
    useEffect: (fn) => layerCleanups.push(fn()),
  };
  const document = { documentElement: { dataset: {} } };
  const mod = load(
    'lib/historyLayers.ts',
    {
      react: reactStub,
      '@/lib/utils': {
        randomId: () => `id${++effectSeq}`,
        runWhenIdle: () => () => {},
      },
    },
    { window, document },
  );

  return {
    mod,
    window,
    entries,
    traversals,
    interceptOptions,
    getIndex: () => index,
    getNavNavigateCount: () => navNavigateCount,
    getNavCanceledCount: () => navCanceledCount,
    openHookLayer: (onClose = () => {}) => mod.useHistoryLayer(true, onClose),
    closeHookLayer: () => layerCleanups.pop()?.(),
  };
}

test('historyLayers preserves write order and cancels stale reads across nested dismissals', async () => {
  const h = createHistoryLayersHarness({ withNavigationApi: false });
  h.window.history.replaceState({ __NA: true }, '', '/messages?tab=chat');
  h.openHookLayer();
  h.openHookLayer();
  await flush();

  const reads = [];
  const read = () => reads.push(h.window.location.pathname);
  h.mod.afterHistoryWrites(read);
  assert.deepEqual(reads, ['/messages'], 'an open layer alone does not block reads');
  assert.deepEqual(h.traversals, []);

  // The first replay lands on the parent layer, so navigation has to wait a second time.
  h.closeHookLayer();
  h.window.history.pushState({ __NA: true }, '', '/pic/1');
  const cancel = h.mod.afterHistoryWrites(read);
  cancel();
  h.window.history.replaceState({ __NA: true }, '', '/pic/2');
  h.mod.afterHistoryWrites(read);
  assert.deepEqual(reads, ['/messages']);
  await flush();
  assert.deepEqual(reads, ['/messages', '/pic/2']);
  assert.deepEqual(
    h.entries.map((entry) => new URL(entry.href).pathname),
    ['/messages', '/pic/2'],
  );
  assert.deepEqual(h.traversals, [-1, -1]);
});

test('a held same-URL replace releases reads without closing the parent layer', async () => {
  const h = createHistoryLayersHarness();
  h.openHookLayer();
  h.openHookLayer();
  await flush();
  h.closeHookLayer();
  h.window.history.replaceState({ __NA: true, page: 'updated' }, '', '/');
  const reads = [];
  h.mod.afterHistoryWrites(() => reads.push(h.window.history.state.page));
  await flush();
  assert.deepEqual(reads, ['updated']);
  assert.equal(h.mod.isHistoryLayerState(h.window.history.state), true);
  assert.deepEqual(h.traversals, [-1]);
});

test('historyLayers falls back to Navigation API when history.pushState is silently dropped', async () => {
  const h = createHistoryLayersHarness({ pushLimit: 1, withNavigationApi: true });

  // First push succeeds natively without touching Navigation API.
  h.window.history.pushState({ __NA: true, page: 'favorites' }, '', '/favorites');
  assert.equal(h.getNavNavigateCount(), 0);
  assert.equal(h.window.location.pathname, '/favorites');
  assert.equal(h.getIndex(), 1);

  // Subsequent pushes are silently dropped by native `pushState`; fallback commits them via Navigation API.
  h.window.history.pushState({ __NA: true, page: 'folder' }, '', '/favorites/folder/9');
  assert.equal(h.getNavNavigateCount(), 1);
  assert.equal(h.window.location.pathname, '/favorites/folder/9');
  assert.deepEqual(h.window.history.state, { __NA: true, page: 'folder' });
  assert.equal(h.getIndex(), 2);
  assert.deepEqual(plain(h.interceptOptions[0]), { focusReset: 'manual', scroll: 'manual' });

  // Same-URL layer push also succeeds through the fallback and unwinds cleanly on close.
  h.openHookLayer();
  await flush();
  assert.equal(h.getNavNavigateCount(), 2);
  assert.equal(h.getIndex(), 3);
  assert.equal(h.mod.isHistoryLayerState(h.window.history.state), true);

  h.closeHookLayer();
  await flush();
  assert.deepEqual(h.traversals, [-1]);
  assert.equal(h.getIndex(), 2);
  assert.equal(h.window.location.pathname, '/favorites/folder/9');
  assert.equal(h.mod.isHistoryLayerState(h.window.history.state), false);
});

test('historyLayers never records a phantom entry when pushState is silently dropped without Navigation API', async () => {
  const h = createHistoryLayersHarness({ pushLimit: 0, withNavigationApi: false });

  h.openHookLayer();
  await flush();
  assert.equal(h.getIndex(), 0);
  assert.equal(h.mod.isHistoryLayerState(h.window.history.state), false);

  // Closing the layer must not traverse back off the underlying page.
  h.closeHookLayer();
  await flush();
  assert.deepEqual(h.traversals, []);
  assert.equal(h.getIndex(), 0);
});

test('historyLayers cancels a non-interceptable Navigation API fallback instead of reloading', async () => {
  const h = createHistoryLayersHarness({ pushLimit: 0, withNavigationApi: true, canIntercept: false });

  h.openHookLayer();
  await flush();
  assert.equal(h.getNavNavigateCount(), 1);
  assert.equal(h.getNavCanceledCount(), 1);
  assert.equal(h.getIndex(), 0);
  assert.equal(h.mod.isHistoryLayerState(h.window.history.state), false);

  h.closeHookLayer();
  await flush();
  assert.deepEqual(h.traversals, []);
});
