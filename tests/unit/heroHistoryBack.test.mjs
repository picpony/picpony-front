/**
 * Deterministic regressions for mobile opening swipe-back double-back and overshoot recovery
 * across both Navigation API (Chrome 109+) and non-Navigation-API (Firefox 115 / Safari 16.4)
 * browsers, always anchored above a preceding `[0: /prev]` history entry (`index >= 1`).
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
import { loadTsModule } from '../helpers/vmLoader.mjs';

requireTypeStripping('heroHistoryBack');

const load = (file, overrides = {}, globals = {}) =>
  loadTsModule(file, { overrides, globals, jsx: false, resolveImports: false });

async function flushMicrotasks(turns = 10) {
  for (let i = 0; i < turns; i += 1) await Promise.resolve();
}

/**
 * Full-fidelity browser history + optional Navigation API + real `lib/historyLayers.ts` +
 * real `lib/hero/history.ts` harness with a FIFO traversal queue so concurrent `history.back()`
 * and `ensureBackground` / `traverseTo` IPC races are reproduced deterministically.
 */
function createHistorySuite({
  withNavigationApi = true,
  initialEntries = [
    { href: 'https://picpony.test/prev', state: { __NA: true, page: 'prev' } },
    { href: 'https://picpony.test/user/1', state: { __NA: true, page: 'gallery' } },
  ],
  initialIndex = 1,
  useRealHistoryLayers = true,
  manualQueue = false,
} = {}) {
  let keySeq = 0;
  const entries = initialEntries.map((entry) => ({
    key: `k${keySeq++}`,
    href: entry.href,
    state: entry.state,
  }));
  let index = initialIndex;
  let minIndexSeen = initialIndex;
  const historyCalls = [];
  const traverseCalls = [];
  const navigations = [];
  const ipcQueue = [];
  const winListeners = new Map();
  let nextTimer = 1;
  const timers = new Map();

  const dispatchWin = (event) => {
    for (const entry of [...(winListeners.get(event.type) ?? [])]) {
      entry.listener(event);
      if (event._stopped) break;
    }
  };

  const makePopEvent = (state) => ({
    type: 'popstate',
    state,
    _stopped: false,
    stopImmediatePropagation() {
      this._stopped = true;
    },
  });

  const applyLanding = (nextIndex) => {
    if (nextIndex < 0 || nextIndex >= entries.length) return false;
    index = nextIndex;
    if (index < minIndexSeen) minIndexSeen = index;
    window.location = new URL(entries[index].href);
    dispatchWin(makePopEvent(entries[index].state));
    return true;
  };

  let drainScheduled = false;
  const scheduleDrain = () => {
    if (manualQueue || drainScheduled) return;
    drainScheduled = true;
    queueMicrotask(() => {
      drainScheduled = false;
      drainIpc();
    });
  };

  const drainIpc = () => {
    while (ipcQueue.length > 0) {
      const task = ipcQueue.shift();
      task();
    }
  };

  const stepOneIpc = () => {
    const task = ipcQueue.shift();
    if (task) task();
    return Boolean(task);
  };

  const hasZeroTimers = () => {
    for (const entry of timers.values()) {
      if (entry.delay <= 0) return true;
    }
    return false;
  };

  const flushZeroTimers = () => {
    for (const [id, entry] of [...timers.entries()]) {
      if (entry.delay > 0) continue;
      if (entry.handle) clearTimeout(entry.handle);
      timers.delete(id);
      entry.cb();
    }
  };

  const settleQueue = async (maxRounds = 16) => {
    for (let i = 0; i < maxRounds; i += 1) {
      drainIpc();
      flushZeroTimers();
      await flushMicrotasks();
      if (ipcQueue.length === 0 && !hasZeroTimers()) break;
    }
  };

  const window = {
    location: new URL(entries[index].href),
    setTimeout(cb, delay = 0) {
      const id = nextTimer++;
      const handle =
        manualQueue && delay <= 0
          ? null
          : setTimeout(() => {
              timers.delete(id);
              cb();
            }, delay);
      timers.set(id, { handle, cb, delay });
      return id;
    },
    clearTimeout(id) {
      const entry = timers.get(id);
      if (entry) {
        if (entry.handle) clearTimeout(entry.handle);
        timers.delete(id);
      }
    },
    requestAnimationFrame: (cb) => window.setTimeout(cb, 0),
    cancelAnimationFrame: (id) => window.clearTimeout(id),
    addEventListener(type, listener, options) {
      let set = winListeners.get(type);
      if (!set) {
        set = new Set();
        winListeners.set(type, set);
      }
      const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
      set.add({ listener, capture });
    },
    removeEventListener(type, listener) {
      const set = winListeners.get(type);
      if (!set) return;
      for (const entry of [...set]) {
        if (entry.listener === listener) set.delete(entry);
      }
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
      const href = url == null || url === '' ? window.location.href : new URL(String(url), window.location.href).href;
      historyCalls.push({ kind: 'push', href, state });
      entries.splice(index + 1);
      entries.push({ key: `k${keySeq++}`, href, state });
      index += 1;
      window.location = new URL(href);
    },
    replaceState(state, _unused, url) {
      const href = url == null || url === '' ? window.location.href : new URL(String(url), window.location.href).href;
      historyCalls.push({ kind: 'replace', href, state });
      entries[index] = { ...entries[index], href, state };
      window.location = new URL(href);
    },
    go(delta) {
      historyCalls.push({ kind: 'go', delta });
      ipcQueue.push(() => {
        applyLanding(index + delta);
      });
      scheduleDrain();
    },
    back() {
      this.go(-1);
    },
    forward() {
      this.go(1);
    },
  };

  let abortNextTraverseTo = false;
  if (withNavigationApi) {
    window.navigation = {
      get currentEntry() {
        return { key: entries[index].key, index, url: entries[index].href };
      },
      entries() {
        return entries.map((entry, i) => ({ key: entry.key, index: i, url: entry.href }));
      },
      traverseTo(key) {
        traverseCalls.push(key);
        if (abortNextTraverseTo) {
          abortNextTraverseTo = false;
          const err = new Error('AbortError');
          return {
            committed: Promise.reject(err),
            finished: Promise.reject(err),
          };
        }
        let resolveCommitted;
        let rejectCommitted;
        let resolveFinished;
        let rejectFinished;
        const committed = new Promise((res, rej) => {
          resolveCommitted = res;
          rejectCommitted = rej;
        });
        const finished = new Promise((res, rej) => {
          resolveFinished = res;
          rejectFinished = rej;
        });
        ipcQueue.push(() => {
          const targetIdx = entries.findIndex((entry) => entry.key === key);
          if (targetIdx < 0) {
            const err = new Error('InvalidStateError');
            rejectCommitted(err);
            rejectFinished(err);
            return;
          }
          if (targetIdx !== index) {
            applyLanding(targetIdx);
          }
          const landed = { key: entries[index].key, index, url: entries[index].href };
          resolveCommitted(landed);
          resolveFinished(landed);
        });
        scheduleDrain();
        return { committed, finished };
      },
    };
  }

  let randomSeq = 0;
  let layerCleanup = null;
  const reactStub = {
    useRef: (initial) => ({ current: initial }),
    useLayoutEffect: (fn) => fn(),
    useEffect: (fn) => {
      layerCleanup?.();
      layerCleanup = fn() ?? null;
    },
  };
  const document = { documentElement: { dataset: {} } };
  const globals = { window, document, MessageChannel: undefined };

  const historyLayers = useRealHistoryLayers
    ? load(
        'lib/historyLayers.ts',
        {
          react: reactStub,
          '@/lib/utils': {
            randomId: () => `hl${++randomSeq}`,
            runWhenIdle: () => () => {},
          },
        },
        globals,
      )
    : {
        consumeHistoryLayerPop: () => false,
        historyLayerBeneath: () => null,
        isHistoryLayersIdle: () => true,
        registerPriorityPopState: (listener) => {
          window.addEventListener('popstate', listener, { capture: true });
          return () => window.removeEventListener('popstate', listener, { capture: true });
        },
        setHistoryLayerGate() {},
        settleHistoryLayers: async () => {},
      };

  const heroHistoryMod = load(
    'lib/hero/history.ts',
    {
      '@/lib/historyLayers': historyLayers,
      '@/lib/utils': { randomId: () => `hh${++randomSeq}` },
    },
    globals,
  );
  const history = heroHistoryMod.imageHeroHistory;
  history.initialize((nav) => navigations.push(nav));

  const cleanup = () => {
    for (const entry of timers.values()) {
      if (entry.handle) clearTimeout(entry.handle);
    }
    timers.clear();
  };

  return {
    window,
    document,
    entries,
    history,
    heroHistoryMod,
    historyLayers,
    historyCalls,
    traverseCalls,
    navigations,
    ipcQueue,
    drainIpc,
    stepOneIpc,
    flushZeroTimers,
    settleQueue,
    cleanup,
    getIndex: () => index,
    getMinIndexSeen: () => minIndexSeen,
    resetMinIndex: () => {
      minIndexSeen = index;
    },
    getKey: (i = index) => entries[i]?.key ?? null,
    setAbortNextTraverseTo: (value) => {
      abortNextTraverseTo = value;
    },
    /** Simulate silent swipe/BFCache landing without firing `popstate`. */
    jumpSilentlyTo: (nextIndex) => {
      index = nextIndex;
      window.location = new URL(entries[index].href);
    },
    openLayer: (onClose = () => {}) => historyLayers.useHistoryLayer(true, onClose),
    closeLayer: () => {
      layerCleanup?.();
      layerCleanup = null;
    },
  };
}

function makeRecord(history, id, sessionId = id) {
  return history.createRecord(
    { image: { id }, mediaType: 'image', canAnimate: true, createdAt: Date.now() },
    { pathname: '/user/1', search: '' },
    `/pic/${id}`,
    sessionId,
  );
}

async function waitSettle(promise, suite) {
  for (let i = 0; i < 40; i += 1) {
    suite.drainIpc();
    suite.flushZeroTimers();
    await flushMicrotasks();
    let done = false;
    let value;
    await Promise.race([
      promise.then((v) => {
        done = true;
        value = v;
      }),
      Promise.resolve(),
    ]);
    if (done) return value;
  }
  return promise;
}

// ===========================================================================
// Part A: Navigation API (Chrome 109+)
// ===========================================================================

for (const startRole of ['provisional', 'routedProvisional', 'base', 'guard']) {
  test(`Navigation API: concurrent history.back() + ensureBackground from ${startRole} never overshoots [1: gallery]`, async (t) => {
    const s = createHistorySuite({ withNavigationApi: true, manualQueue: true });
    t.after(s.cleanup);

    const bgKey = s.getKey(1);
    const record = makeRecord(s.history, 7, 1);
    assert.equal(s.history.claim(record), true);
    assert.equal(record.backgroundKey, bgKey);
    assert.equal(record.provisionalKey, s.getKey(2));

    if (startRole === 'routedProvisional') {
      s.window.history.pushState({ __NA: true, page: 'detail' }, '', '/pic/7');
      s.history.noteObservedLocation();
      assert.equal(s.getIndex(), 3);
    } else if (startRole === 'base' || startRole === 'guard') {
      s.window.history.pushState({ __NA: true, page: 'detail' }, '', '/pic/7');
      assert.equal(s.history.install(record), true);
      if (startRole === 'base') {
        s.window.history.back();
        s.drainIpc();
        await flushMicrotasks();
        assert.equal(s.getIndex(), 3);
      } else {
        assert.equal(s.getIndex(), 4);
      }
    }

    s.resetMinIndex();
    // Simulate real Chromium IPC race: user's swipe-Back queues right ahead of ensureBackground().
    s.window.history.back();
    const collapsePromise = s.history.ensureBackground(record);
    await flushMicrotasks();

    const ok = await waitSettle(collapsePromise, s);
    assert.equal(ok, true);
    assert.equal(s.getIndex(), 1, `must land on [1: /user/1], never [0: /prev] (from ${startRole})`);
    assert.equal(s.getKey(), bgKey, 'must land on the exact gallery entry key');
    assert.equal(s.window.location.pathname, '/user/1');
    assert.equal(s.history.currentMarker(), null);
    assert.ok(s.getMinIndexSeen() >= 1, `never dipped to index 0 (min=${s.getMinIndexSeen()})`);
  });
}

test('Navigation API: overshoot (including same-URL [0: /user/1] behind [1: /user/1]) is detected and recovered forward', async (t) => {
  for (const sameUrlPreceding of [false, true]) {
    const s = createHistorySuite({
      withNavigationApi: true,
      initialEntries: [
        {
          href: sameUrlPreceding ? 'https://picpony.test/user/1' : 'https://picpony.test/prev',
          state: { __NA: true, page: sameUrlPreceding ? 'earlier-gallery' : 'prev' },
        },
        { href: 'https://picpony.test/user/1', state: { __NA: true, page: 'gallery' } },
      ],
      initialIndex: 1,
    });
    t.after(s.cleanup);

    const bgKey = s.getKey(1);
    const record = makeRecord(s.history, 11, 1);
    assert.equal(s.history.claim(record), true);

    // Overshoot past [1: gallery] onto [0].
    s.window.history.go(-2);
    await s.settleQueue();
    assert.equal(s.getIndex(), 0);
    assert.equal(s.history.isAtRecordBackground(record), false, 'same-URL [0] must NOT pass as [1]');
    assert.equal(s.history.findBackgroundEntry(record)?.delta, 1);
    assert.equal(s.history.overshotBackground(record), true);

    // Both ensureBackground and recoverSkippedBackground step FORWARD onto [1: bgKey].
    assert.equal(await s.history.ensureBackground(record), true);
    assert.equal(s.getIndex(), 1);
    assert.equal(s.getKey(), bgKey);
    assert.equal(s.history.isAtRecordBackground(record), true);

    // Multi-entry overshoot recovered atomically by recoverSkippedBackground.
    s.window.history.go(-1);
    await s.settleQueue();
    assert.equal(s.getIndex(), 0);
    assert.equal(s.history.overshotBackground(record), true);
    assert.equal(await s.history.recoverSkippedBackground(record), true);
    assert.equal(s.getIndex(), 1);
    assert.equal(s.getKey(), bgKey);
  }
});

test('Navigation API: collapseToProvisional swaps [2] in place without exposing [1] or pushing unactivated entries', async (t) => {
  for (const fromRole of ['guard', 'base', 'routedProvisional', 'provisional']) {
    const s = createHistorySuite({ withNavigationApi: true });
    t.after(s.cleanup);

    const bgKey = s.getKey(1);
    const recordA = makeRecord(s.history, 21, 1);
    assert.equal(s.history.claim(recordA), true);
    const provKey = s.getKey(2);

    if (fromRole === 'routedProvisional') {
      s.window.history.pushState({ __NA: true, page: 'detailA' }, '', '/pic/21');
      s.history.noteObservedLocation();
    } else if (fromRole === 'base' || fromRole === 'guard') {
      s.window.history.pushState({ __NA: true, page: 'detailA' }, '', '/pic/21');
      assert.equal(s.history.install(recordA), true);
      if (fromRole === 'base') {
        s.window.history.back();
        await s.settleQueue();
      }
    }

    const pushesBefore = s.historyCalls.filter((c) => c.kind === 'push').length;
    s.resetMinIndex();

    const recordB = makeRecord(s.history, 22, 2);
    assert.equal(await s.history.collapseToProvisional(recordA, recordB), true);

    const pushesAfter = s.historyCalls.filter((c) => c.kind === 'push').length;
    assert.equal(pushesAfter, pushesBefore, `must not pushState when reusing [2] (from ${fromRole})`);
    assert.equal(s.getIndex(), 2);
    assert.equal(s.getKey(), provKey);
    assert.equal(s.getMinIndexSeen(), 2, 'must never expose unguarded [1: gallery]');
    assert.equal(recordB.backgroundKey, bgKey, 'inherits A backgroundKey');
    assert.equal(recordB.provisionalKey, provKey);
    assert.equal(recordB.backgroundDepth, 2);
    assert.equal(s.history.currentMarker()?.token, recordB.token);
    assert.equal(s.history.currentMarker()?.role, 'provisional');
    assert.equal(s.history.currentMarker()?.backgroundKey, bgKey);

    // A single user Back during B's opening pops [2] -> [1: gallery] cleanly.
    s.window.history.back();
    await s.settleQueue();
    assert.equal(s.getIndex(), 1);
    assert.equal(s.getKey(), bgKey);
    assert.equal(s.history.isAtRecordBackground(recordB), true);
  }
});

test('Navigation API: collapseToProvisional falls back to [1] + claim(B) when A has backgroundDepth === 1', async (t) => {
  const s = createHistorySuite({ withNavigationApi: true });
  t.after(s.cleanup);

  const bgKey = s.getKey(1);
  const recordA = makeRecord(s.history, 31, 1);
  recordA.backgroundKey = bgKey;
  recordA.backgroundDepth = 1;
  s.window.history.pushState({ __NA: true, page: 'detailA' }, '', '/pic/31');
  assert.equal(s.history.install(recordA), true);
  assert.equal(s.getIndex(), 3);

  const recordB = makeRecord(s.history, 32, 2);
  assert.equal(await s.history.collapseToProvisional(recordA, recordB), true);
  assert.equal(s.getIndex(), 2);
  assert.equal(recordB.backgroundKey, bgKey);
  assert.equal(recordB.backgroundDepth, 2);
  assert.equal(s.history.currentMarker()?.token, recordB.token);
  assert.equal(s.history.currentMarker()?.role, 'provisional');
});

test('Navigation API: collapseOrphanMarker and retarget preserve backgroundKey against concurrent Back', async (t) => {
  const s = createHistorySuite({ withNavigationApi: true, manualQueue: true });
  t.after(s.cleanup);

  const bgKey = s.getKey(1);
  const recordA = makeRecord(s.history, 41, 1);
  assert.equal(s.history.claim(recordA), true);
  const provKey = recordA.provisionalKey;
  s.window.history.pushState({ __NA: true, page: 'detailA' }, '', '/pic/41');
  assert.equal(s.history.install(recordA), true);

  // Step A -> B via retarget: inherits backgroundKey and provisionalKey.
  const retargetPromise = s.history.retarget(recordA, {
    imageId: 42,
    detailHref: '/pic/42',
    snapshot: { image: { id: 42 }, mediaType: 'image', canAnimate: true, createdAt: Date.now() },
  });
  const updated = await waitSettle(retargetPromise, s);
  assert.ok(updated);
  assert.equal(updated.backgroundKey, bgKey);
  assert.equal(updated.provisionalKey, provKey);
  const guardMarker = s.history.currentMarker();
  assert.equal(guardMarker?.backgroundKey, bgKey);

  // Simulate reload-collapse (orphan marker without live record) racing a user Back.
  s.history.forget(updated);
  s.resetMinIndex();
  s.window.history.back();
  const orphanCollapse = s.history.collapseOrphanMarker(guardMarker);
  assert.equal(await waitSettle(orphanCollapse, s), true);
  assert.equal(s.getIndex(), 1);
  assert.equal(s.getKey(), bgKey);
  assert.ok(s.getMinIndexSeen() >= 1);
});

test('Navigation API: aborted traverseTo settles cleanly without unhandled rejection or 4s hang', async (t) => {
  const s = createHistorySuite({ withNavigationApi: true });
  t.after(s.cleanup);

  let unhandled = null;
  const onUnhandled = (err) => {
    unhandled = err;
  };
  process.on('unhandledRejection', onUnhandled);
  t.after(() => process.off('unhandledRejection', onUnhandled));

  const record = makeRecord(s.history, 51, 1);
  assert.equal(s.history.claim(record), true);
  s.setAbortNextTraverseTo(true);

  const start = Date.now();
  const ok = await s.history.ensureBackground(record);
  assert.equal(ok, false);
  assert.ok(Date.now() - start < 1000, 'must settle immediately when committed rejects');
  await flushMicrotasks();
  assert.equal(unhandled, null, 'must never emit unhandledRejection');
});

// ===========================================================================
// Part B: Non-Navigation-API Fallback (Firefox 115 ESR / Safari 16.4)
// ===========================================================================

test('Non-Nav-API: same-URL Next.js replaceState preserves __picponyImageHero while cross-URL does not', (t) => {
  const s = createHistorySuite({ withNavigationApi: false, useRealHistoryLayers: true });
  t.after(s.cleanup);

  const record = makeRecord(s.history, 61, 1);
  assert.equal(s.history.claim(record), true);
  assert.equal(s.getIndex(), 2);

  // Next.js HistoryUpdater calls replaceState({ __NA: true, ... }) without __picponyImageHero.
  s.window.history.replaceState(
    { __NA: true, __PRIVATE_NEXTJS_INTERNALS_TREE: ['gallery-tree'] },
    '',
    'https://picpony.test/user/1',
  );
  assert.equal(s.history.currentMarker()?.token, record.token, 'provisional marker survives same-URL router replace');
  assert.equal(s.history.currentMarker()?.role, 'provisional');
  assert.equal(s.history.isAtRecordBackground(record), false, '[2] is still distinguished from [1]');

  // Stepping back to [1] reaches the unmarked gallery entry.
  s.jumpSilentlyTo(1);
  assert.equal(s.history.isAtRecordBackground(record), true);

  // Cross-URL replaceState must NOT copy a Hero marker onto an unrelated URL.
  s.jumpSilentlyTo(2);
  s.window.history.replaceState(
    { __NA: true, __PRIVATE_NEXTJS_INTERNALS_TREE: ['other'] },
    '',
    'https://picpony.test/about',
  );
  assert.equal(s.history.currentMarker(), null, 'cross-URL replace drops the Hero marker');
});

test('Non-Nav-API: stale observeRoute without popstate causes 0 traversals in ensureBackground', async (t) => {
  const s = createHistorySuite({ withNavigationApi: false });
  t.after(s.cleanup);

  const record = makeRecord(s.history, 71, 1);
  assert.equal(s.history.claim(record), true);

  // Simulate mobile swipe Back landing on [1: /user/1] with delayed/coalesced popstate.
  s.jumpSilentlyTo(1);
  s.history.noteObservedLocation();

  const gosBefore = s.historyCalls.filter((c) => c.kind === 'go').length;
  assert.equal(s.history.isAtRecordBackground(record), true);
  assert.equal(await s.history.ensureBackground(record), true);
  const gosAfter = s.historyCalls.filter((c) => c.kind === 'go').length;
  assert.equal(gosAfter, gosBefore, 'ensureBackground must issue 0 traversals from unmarked [1: /user/1]');
  assert.equal(s.getIndex(), 1);
});

test('Non-Nav-API: stale position === provisional never overwrites [1: gallery] in claim()', (t) => {
  const s = createHistorySuite({ withNavigationApi: false });
  t.after(s.cleanup);

  const record1 = makeRecord(s.history, 81, 1);
  assert.equal(s.history.claim(record1), true);

  // Simulate BFCache restore / non-detail nav landing on unmarked [1: /user/1] WITHOUT even calling noteObservedLocation.
  s.jumpSilentlyTo(1);
  assert.equal(s.history.currentMarker(), null);

  const record2 = makeRecord(s.history, 82, 2);
  assert.equal(s.history.claim(record2), true);
  assert.equal(s.getIndex(), 2, 'next claim() must pushState [2], NEVER replaceState [1: gallery]');
  assert.equal(s.entries[1].state.__picponyImageHero, undefined, '[1: gallery] stays clean and unmarked');
  assert.equal(s.history.currentMarker()?.token, record2.token);
});

test('Non-Nav-API: claim() during active historyLayers traversal returns false without enqueueing into held[]', async (t) => {
  const s = createHistorySuite({ withNavigationApi: false, useRealHistoryLayers: true, manualQueue: true });
  t.after(s.cleanup);

  // Open a modal/sheet history layer over [1: /user/1] -> pushes [2: layer].
  s.openLayer();
  await flushMicrotasks();
  assert.equal(s.getIndex(), 2);
  assert.equal(s.historyLayers.isHistoryLayerState(s.window.history.state), true);
  assert.equal(s.historyLayers.isHistoryLayersIdle(), false);

  // Claim while layer is open must fail cleanly without pushing.
  const whileOpen = makeRecord(s.history, 91, 1);
  assert.equal(s.history.claim(whileOpen), false);

  // Start closing the layer: historyLayers queues history.go(-1) and traversal is in flight.
  s.closeLayer();
  assert.equal(s.historyLayers.isHistoryLayersIdle(), false);

  const duringClose = makeRecord(s.history, 92, 2);
  assert.equal(s.history.claim(duringClose), false, 'claim() rejects while layer traversal is in flight');

  // Now let the layer close popstate finish: [1: /user/1] must NOT receive a replayed abandoned Hero marker!
  s.drainIpc();
  await flushMicrotasks();
  assert.equal(s.getIndex(), 1);
  assert.equal(s.historyLayers.isHistoryLayersIdle(), true);
  assert.equal(s.history.currentMarker(), null, 'no rogue provisional marker replayed onto [1: gallery]');

  // Once idle, a fresh claim succeeds cleanly.
  const fresh = makeRecord(s.history, 93, 3);
  assert.equal(s.history.claim(fresh), true);
  assert.equal(s.getIndex(), 2);
});

test('Non-Nav-API: concurrent history.back() + ensureBackground(-2) overshoot is detected & recovered immediately', async (t) => {
  const s = createHistorySuite({ withNavigationApi: false, manualQueue: true });
  t.after(s.cleanup);

  const record = makeRecord(s.history, 101, 1);
  assert.equal(s.history.claim(record), true);
  s.window.history.pushState({ __NA: true, page: 'detail' }, '', '/pic/101');
  assert.equal(s.history.install(record), true);
  // Move onto [3: base] so ensureBackground computes steps = -2.
  s.window.history.back();
  s.drainIpc();
  await flushMicrotasks();
  assert.equal(s.getIndex(), 3);

  // Race: user Back moves [3] -> [2: prov], then ensureBackground's go(-2) overshoots [2] -> [0: /prev]!
  const start = Date.now();
  s.window.history.back();
  const collapsePromise = s.history.ensureBackground(record);
  await flushMicrotasks();

  const ok = await waitSettle(collapsePromise, s);
  assert.equal(ok, true);
  assert.ok(Date.now() - start < 1000, 'must detect overshoot immediately without 4000ms timeout');
  assert.equal(s.getIndex(), 1, 'immediately recovered forward +1 onto [1: /user/1]');
  assert.equal(s.window.location.pathname, '/user/1');
  assert.equal(s.history.currentMarker(), null);
});

// ===========================================================================
// Part C: Controller + historyReconcile + openingFlow Integration
// ===========================================================================

function createOpeningFlowHarness({ withNavigationApi = true, sameUrlPreceding = false } = {}) {
  const suite = createHistorySuite({
    withNavigationApi,
    initialEntries: [
      {
        href: sameUrlPreceding ? 'https://picpony.test/user/1' : 'https://picpony.test/prev',
        state: { __NA: true, page: sameUrlPreceding ? 'earlier-gallery' : 'prev' },
      },
      { href: 'https://picpony.test/user/1', state: { __NA: true, page: 'gallery' } },
    ],
    initialIndex: 1,
    useRealHistoryLayers: true,
    manualQueue: true,
  });

  const pushed = [];
  const replaced = [];
  const reversed = [];
  let resolveLanded;
  let landedPromise = new Promise((r) => {
    resolveLanded = r;
  });
  let resolveReverse;
  let reversePromise = Promise.resolve();

  const motionStub = () => {
    landedPromise = new Promise((r) => {
      resolveLanded = r;
    });
    return {
      landed: landedPromise,
      flight: { layer: { style: {} } },
      release() {},
      measurePose: () => ({}),
      readReverseInputs: () => ({}),
      reverse: () => {
        reversePromise = new Promise((r) => {
          resolveReverse = r;
        });
        return reversePromise;
      },
      handOver: () => ({}),
      setRole() {},
      fadeOutRetiring() {},
      retire() {},
      dispose() {},
    };
  };

  const globals = {
    window: suite.window,
    document: suite.document,
    performance: { now: () => Date.now() },
    requestAnimationFrame: (cb) => suite.window.setTimeout(cb, 0),
    cancelAnimationFrame: (id) => suite.window.clearTimeout(id),
    MessageChannel: undefined,
  };

  const sessionTypes = load(
    'lib/hero/sessionTypes.ts',
    {
      '@/lib/constants': { LS_KEYS: { detailMobilePullDismiss: 'k' } },
      './dom': {
        findImageHeroThumbnail: () => null,
        getHeroBackgroundVisual: () => null,
        getHeroRectWithoutAncestorTransform: () => ({ top: 0, left: 0, width: 100, height: 100 }),
      },
      './runtime': { INITIAL_HERO_RUNTIME: { stage: { phase: 'idle', snapshot: null, sessionId: null } } },
    },
    globals,
  );

  const historyReconcile = load(
    'lib/hero/historyReconcile.ts',
    {
      './backgroundScroll': { DETAIL_PATHNAME: /^\/pic\/(\d+)$/ },
      './dom': { getVisualMedia: () => null },
      './frameCache': { captureHeroFrame: () => null, isHeroFrameAlive: () => false },
      './history': suite.heroHistoryMod,
      './sessionTypes': sessionTypes,
    },
    globals,
  );

  const openingFlow = load(
    'lib/hero/openingFlow.ts',
    {
      '@/lib/afterFirstFrame': { afterFirstFrame: () => () => {} },
      './constants': {
        HERO_DETAIL_ROUTE_TIMEOUT_MS: 4000,
        HERO_HANDOFF_FOLLOW_MAX_MS: 1500,
        HERO_HANDOFF_SCROLL_DEFER_MAX_MS: 600,
        HERO_HANDOFF_SCROLL_QUIET_MS: 120,
        HERO_LANDED_ROUTE_DEFER_MAX_MS: 400,
        HERO_ROUTE_TIMEOUT_MS: 4000,
      },
      './dom': {
        combineHeroLeases: () => ({ release() {} }),
        getHeroRect: () => ({ top: 10, left: 10, width: 120, height: 120 }),
        leaseAttribute: () => ({ release() {} }),
        leaseHeroCardChrome: () => ({ release() {} }),
        leaseHeroVisibility: () => ({ release() {} }),
        leaseInlineStyles: () => ({ release() {} }),
      },
      './follow': { canFollowHeroScroll: () => false },
      './gestures': { bindHeroDismissGesture: () => () => {} },
      './history': suite.heroHistoryMod,
      './input': {
        isHeroInteractionQuiet: () => true,
        waitForHeroInputRelease: async () => true,
        waitForHeroInteractionQuiet: async () => 'quiet',
      },
      './plane': { getGalleryScrollPlane: () => null },
      './probe': { heroProbeMark() {} },
      './pull': { HeroPullSurface: class {} },
      './scroll': { HeroScrollContinuity: class {} },
      './scrollBridge': {
        createOpeningScrollBridge: () => ({ release() {}, returnToGallery() {} }),
        getOpeningPlane: () => ({ viewportWidth: 390, viewportHeight: 844, scrollTop: 0, scrollLeft: 0 }),
        readOpeningScroll: () => null,
      },
      './session': load(
        'lib/hero/session.ts',
        { './scheduler': { heroFrameScheduler: { request() {}, cancel() {} } } },
        globals,
      ),
      './upgrade': { watchImageHeroFlightUpgrade: () => () => {} },
      './armedOpen': {
        adoptArmed: () => null,
        buildOpeningMotion: () => ({
          plane: { viewportWidth: 390, viewportHeight: 844, scrollTop: 0, scrollLeft: 0 },
          targetRect: { top: 0, left: 0, width: 390, height: 390 },
          flight: { image: {}, layer: { style: {} }, release() {} },
          motion: motionStub(),
        }),
        claimArmedBackground() {},
        dropPreparedFlight() {},
        releaseArmedBackground() {},
        takePreparedFlight: () => null,
      },
      './openingAdoption': { adoptOpeningRoute() {}, promoteAdoption() {}, releaseAdoption() {} },
      './sessionTypes': sessionTypes,
    },
    globals,
  );

  const fakeNode = () => ({ isConnected: true, style: {}, dataset: {}, toggleAttribute() {} });
  const makeStage = (sessionId) => ({
    sessionId,
    nodes: {
      overlay: fakeNode(),
      scroller: { scrollLeft: 0, scrollTop: 0, style: {} },
      content: { scrollHeight: 800, style: {} },
      surface: fakeNode(),
      floatingBack: null,
      target: fakeNode(),
      anchor: fakeNode(),
    },
  });

  const events = new (load(
    'lib/hero/session.ts',
    { './scheduler': { heroFrameScheduler: { request() {}, cancel() {} } } },
    globals,
  ).HeroSignal)();

  const ctx = {
    sessionSequence: 0,
    armed: null,
    events,
    routes: {
      currentEpoch: 1,
      sealAllExcept() {},
      seal() {},
      reveal: () => true,
      findByImage: () => null,
      bumpEpoch() {},
    },
    stage: null,
    retainedStageVisuals: new Map(),
    foreground: null,
    retiring: null,
    pendingOpen: null,
    closePreparation: null,
    returnedScroll: null,
    revealFocusFrame: 0,
    replayShieldTapFrame: 0,
    detailRecord: null,
    currentSnapshot: null,
    observedHref: '/user/1',
    retiringOpenings: new Set(),
    router: null,
    viewportFrameOwner: {},
    lifecycleAbort: new AbortController(),
    backgroundScroll: { remember() {}, scheduleRestore() {}, applyPending() {} },
    stepSync: { isBusy: false, promise: null, targetImageId: null, abort() {} },
    idleRecovery: null,
    runtime: {
      phase: 'gallery-idle',
      direction: null,
      sessionId: null,
      imageId: null,
      background: null,
      galleryExposed: true,
      stage: { phase: 'idle', snapshot: null, sessionId: null },
    },
    initialize() {},
    owns(session) {
      return this.foreground === session && !session.retired && !session.reversing;
    },
    clearDetailFinalWarm() {},
    cancelRevealFocus() {},
    cancelReplayShieldTap() {},
    disarmOpen() {},
    releaseReturnedScroll() {},
    concealRetainedStage() {},
    teardownSession(session) {
      session.motion?.dispose();
      session.motion = null;
      session.shared.dispose();
      session.visual.dispose();
    },
    setPhase(phase, session, background, imageId = session?.snapshot.image.id ?? null, stage) {
      this.runtime.phase = phase;
      this.runtime.background = background;
      this.runtime.imageId = imageId;
      if (stage) this.runtime.stage = stage;
      if (phase === 'opening.flight' && session && this.stage?.sessionId !== session.id) {
        this.stage = makeStage(session.id);
      }
      this.events.notify();
    },
    isRecordBackground: (record) => historyReconcile.isRecordBackground(record),
    reconcileIdleLocation: (repairGuard, stage) => historyReconcile.reconcileIdleLocation(ctx, repairGuard, stage),
    waitForRouterCommit: async (href) => {
      ctx.observedHref = suite.heroHistoryMod.normalizeHeroHref(href);
      return true;
    },
    startOpening(intent, options) {
      openingFlow.startOpening(ctx, intent, options);
    },
    reverseOpening(session, navigationHandled, restoreRecord) {
      reversed.push({ id: session.snapshot.image.id, navigationHandled });
      return openingFlow.reverseOpening(ctx, session, navigationHandled, restoreRecord);
    },
    findOpeningRoute: () => null,
    queuePendingOpen() {},
    waitForGalleryIdle: async () => true,
  };

  suite.history.initialize((nav) => {
    suite.navigations.push(nav);
    historyReconcile.handleHistoryNavigation(ctx, nav);
  });

  const makeIntent = (id) => ({
    snapshot: {
      image: { id },
      previewSrc: `/img/${id}.jpg`,
      previewFrame: { pixels: 100 },
      sourceKey: `card:${id}`,
      mediaType: 'image',
      canAnimate: true,
      createdAt: Date.now(),
    },
    source: fakeNode(),
    detailHref: `/pic/${id}`,
    background: { pathname: '/user/1', search: '' },
    navigation: {
      push(href) {
        pushed.push(href);
        suite.window.history.pushState({ __NA: true, page: href }, '', href);
        ctx.observedHref = href;
      },
      replace(href) {
        replaced.push(href);
        suite.window.history.replaceState({ __NA: true, page: href }, '', href);
        ctx.observedHref = href;
      },
    },
  });

  return {
    suite,
    ctx,
    openingFlow,
    historyReconcile,
    pushed,
    replaced,
    reversed,
    makeIntent,
    settle: () => suite.settleQueue(),
    resolveLanded: () => resolveLanded?.(),
    resolveReverse: () => resolveReverse?.(),
  };
}

for (const mode of [
  { label: 'Nav API different-URL [0: /prev]', withNavigationApi: true, sameUrlPreceding: false },
  { label: 'Nav API same-URL [0: /user/1]', withNavigationApi: true, sameUrlPreceding: true },
  { label: 'Non-Nav-API [0: /prev]', withNavigationApi: false, sameUrlPreceding: false },
]) {
  test(`Integration (${mode.label}): double & triple Back during opening.flight + reversing stays on [1: /user/1]`, async (t) => {
    const h = createOpeningFlowHarness(mode);
    t.after(h.suite.cleanup);
    const bgKey = h.suite.getKey(1);

    // Open card -> synchronous claim pushes [2: provisional], router.push deferred until opening.landed.
    h.ctx.startOpening(h.makeIntent(3000));
    assert.equal(h.suite.getIndex(), 2);
    assert.deepEqual(h.pushed, [], 'router.push deferred until opening.landed');

    // Back #1 during opening.flight pops [2] -> [1] and starts reversing.
    h.suite.window.history.back();
    await h.settle();
    assert.equal(h.suite.getIndex(), 1);
    assert.equal(h.ctx.foreground?.reversing, true);

    // Back #2 during reversing pops [1] -> [0] (overshoot!). Must be recovered forward onto [1]!
    h.suite.window.history.back();
    await h.settle();
    assert.equal(h.suite.getIndex(), 1, 'Back #2 overshoot recovered forward onto [1]');
    assert.equal(h.suite.getKey(), bgKey);
    assert.equal(h.ctx.foreground?.reversing, true, 'still reversing until animation completes');

    // Back #3 during the SAME reversing flight pops [1] -> [0] again — must ALSO recover to [1]!
    h.suite.window.history.back();
    await h.settle();
    assert.equal(h.suite.getIndex(), 1, 'Back #3 overshoot also recovered forward onto [1]');
    assert.equal(h.suite.getKey(), bgKey);

    // Now the reversing animation lands -> settles cleanly to gallery-idle at exact [1: bgKey].
    h.resolveReverse();
    await h.settle();
    assert.equal(h.suite.getIndex(), 1);
    assert.equal(h.suite.getKey(), bgKey);
    assert.equal(h.suite.window.location.pathname, '/user/1');
    assert.equal(h.ctx.runtime.phase, 'gallery-idle');
  });
}

test('Integration: parallel collapse (close-A -> open-B) protects B mid-flight without calling router.push early', async (t) => {
  const h = createOpeningFlowHarness({ withNavigationApi: true });
  t.after(h.suite.cleanup);
  const bgKey = h.suite.getKey(1);

  // Set up open detail A at [4: guard A].
  const recordA = makeRecord(h.suite.history, 3001, 1);
  assert.equal(h.suite.history.claim(recordA), true);
  h.suite.window.history.pushState({ __NA: true, page: 'A' }, '', '/pic/3001');
  assert.equal(h.suite.history.install(recordA), true);
  assert.equal(h.suite.getIndex(), 4);

  // Tap B while A is closing: collapseToProvisional runs immediately in parallel with opening.flight.
  h.ctx.startOpening(h.makeIntent(3002), { collapseRecord: recordA });
  await h.settle();

  assert.equal(h.suite.getIndex(), 2, 'B already holds [2: provisional] while still in opening.flight');
  assert.equal(h.suite.history.currentMarker()?.imageId, 3002);
  assert.equal(h.suite.history.currentMarker()?.role, 'provisional');
  assert.deepEqual(h.pushed, [], 'router.push(/pic/3002) waits until opening.landed');

  // User swipes Back during B's opening.flight -> pops [2] -> [1], lands cleanly on bgKey.
  h.suite.window.history.back();
  await h.settle();
  h.resolveReverse();
  await h.settle();
  assert.equal(h.suite.getIndex(), 1);
  assert.equal(h.suite.getKey(), bgKey);
  assert.equal(h.ctx.runtime.phase, 'gallery-idle');
});

test('Integration: resumeOpening & retargetReversing claim synchronously with zero unguarded window', async (t) => {
  const h = createOpeningFlowHarness({ withNavigationApi: true });
  t.after(h.suite.cleanup);
  const bgKey = h.suite.getKey(1);

  // 1. Open A -> Back to [1] (reversing) -> tap A (resumeOpening): must claim synchronously!
  const intentA = h.makeIntent(4001);
  h.ctx.startOpening(intentA);
  assert.equal(h.suite.getIndex(), 2);
  h.suite.window.history.back();
  await h.settle();
  assert.equal(h.suite.getIndex(), 1);
  const reversingA = h.ctx.foreground;
  assert.equal(reversingA?.reversing, true);

  assert.equal(h.openingFlow.resumeOpening(h.ctx, reversingA, intentA), true);
  assert.equal(h.suite.getIndex(), 2, 'resumeOpening claimed [2: provisional] synchronously inside tap handler');
  assert.equal(h.suite.history.currentMarker()?.imageId, 4001);

  // Back again reverses back onto exact [1: bgKey].
  h.suite.window.history.back();
  await h.settle();
  h.resolveReverse();
  await h.settle();
  assert.equal(h.suite.getIndex(), 1);
  assert.equal(h.suite.getKey(), bgKey);
  assert.equal(h.ctx.runtime.phase, 'gallery-idle');

  // 2. Open A -> Back to [1] (reversing) -> tap B (retargetReversing): must claim synchronously!
  h.ctx.startOpening(h.makeIntent(4002));
  assert.equal(h.suite.getIndex(), 2);
  h.suite.window.history.back();
  await h.settle();
  assert.equal(h.suite.getIndex(), 1);
  assert.equal(h.ctx.foreground?.reversing, true);

  assert.equal(h.openingFlow.retargetReversing(h.ctx, h.ctx.foreground, h.makeIntent(4003)), true);
  assert.equal(h.suite.getIndex(), 2, 'retargetReversing claimed [2: provisional B] synchronously inside tap handler');
  assert.equal(h.suite.history.currentMarker()?.imageId, 4003);
  assert.deepEqual(
    h.pushed.filter((p) => p === '/pic/4003'),
    [],
    'router.push deferred on retarget until opening.landed',
  );

  h.suite.window.history.back();
  await h.settle();
  h.resolveReverse();
  await h.settle();
  assert.equal(h.suite.getIndex(), 1);
  assert.equal(h.suite.getKey(), bgKey);
  assert.equal(h.ctx.runtime.phase, 'gallery-idle');

  // 3. Open A -> Escape (still at [2: provisional A], reversing) -> tap B (retargetReversing): reuses [2] in place!
  h.ctx.startOpening(h.makeIntent(4004));
  assert.equal(h.suite.getIndex(), 2);
  const provKey = h.suite.getKey(2);
  void h.ctx.reverseOpening(h.ctx.foreground, false);
  assert.equal(h.ctx.foreground?.reversing, true);
  assert.equal(h.suite.getIndex(), 2);

  const pushesBefore = h.suite.historyCalls.filter((c) => c.kind === 'push').length;
  assert.equal(h.openingFlow.retargetReversing(h.ctx, h.ctx.foreground, h.makeIntent(4005)), true);
  const pushesAfter = h.suite.historyCalls.filter((c) => c.kind === 'push').length;
  assert.equal(pushesAfter, pushesBefore, 'retarget from [2: prov A] reuses [2] via replaceState without pushState');
  assert.equal(h.suite.getIndex(), 2);
  assert.equal(h.suite.getKey(), provKey);
  assert.equal(h.suite.history.currentMarker()?.imageId, 4005);

  h.suite.window.history.back();
  await h.settle();
  h.resolveReverse();
  await h.settle();
  assert.equal(h.suite.getIndex(), 1);
  assert.equal(h.suite.getKey(), bgKey);
  assert.equal(h.ctx.runtime.phase, 'gallery-idle');

  // 4. Open A -> router pushed [3: /pic/4006] -> Escape (reversing from [3]) -> tap B (retargetReversing):
  //    collapseToProvisional steps [3] -> [2] and replaces [2] with B in place without exposing [1]!
  h.ctx.startOpening(h.makeIntent(4006));
  const provKey4 = h.suite.getKey(2);
  h.suite.window.history.pushState({ __NA: true, page: '/pic/4006' }, '', '/pic/4006');
  h.ctx.observedHref = '/pic/4006';
  h.suite.history.noteObservedLocation();
  h.ctx.foreground.routeNavigationStarted = true;
  assert.equal(h.suite.getIndex(), 3);
  void h.ctx.reverseOpening(h.ctx.foreground, false);
  assert.equal(h.ctx.foreground?.reversing, true);

  h.suite.resetMinIndex();
  assert.equal(h.openingFlow.retargetReversing(h.ctx, h.ctx.foreground, h.makeIntent(4007)), true);
  await h.settle();
  assert.equal(h.suite.getIndex(), 2, 'retarget from [3: /pic/A] collapsed directly onto [2: prov B]');
  assert.equal(h.suite.getKey(), provKey4);
  assert.equal(h.suite.getMinIndexSeen(), 2, 'never exposed unguarded [1: gallery]');
  assert.equal(h.suite.history.currentMarker()?.imageId, 4007);

  h.suite.window.history.back();
  await h.settle();
  h.resolveReverse();
  await h.settle();
  assert.equal(h.suite.getIndex(), 1);
  assert.equal(h.suite.getKey(), bgKey);
  assert.equal(h.ctx.runtime.phase, 'gallery-idle');
});

test('Integration (Non-Nav-API): handleHistoryNavigation recovers overshoot from any previous position', async (t) => {
  for (const previous of ['provisional', 'base', 'guard', 'background']) {
    const h = createOpeningFlowHarness({ withNavigationApi: false });
    t.after(h.suite.cleanup);

    h.ctx.startOpening(h.makeIntent(5000));
    const session = h.ctx.foreground;
    session.reversing = true;
    // Simulate landing on [0: /prev] from any `previous` cursor state.
    h.suite.jumpSilentlyTo(0);
    h.historyReconcile.handleHistoryNavigation(h.ctx, {
      previous,
      position: 'background',
      marker: null,
      record: null,
      programmatic: false,
      programmaticToken: null,
      late: false,
      href: '/prev',
    });

    await h.settle();
    assert.equal(h.suite.getIndex(), 1, `overshoot from previous=${previous} recovered forward to [1]`);
    assert.equal(h.suite.window.location.pathname, '/user/1');
  }
});

test('Integration: returnToBackground guards entire fallback chain with !onBackground', async (t) => {
  const h = createOpeningFlowHarness({ withNavigationApi: false });
  t.after(h.suite.cleanup);

  h.ctx.startOpening(h.makeIntent(6000));
  const session = h.ctx.foreground;
  // Move cleanly to [1: /user/1] via Back.
  h.suite.window.history.back();
  await h.settle();
  assert.equal(h.suite.getIndex(), 1);

  const gosBefore = h.suite.historyCalls.filter((c) => c.kind === 'go').length;
  const ok = await h.openingFlow.returnToBackground(h.ctx, session, true);
  const gosAfter = h.suite.historyCalls.filter((c) => c.kind === 'go').length;
  assert.equal(ok, true);
  assert.equal(gosAfter, gosBefore, 'returnToBackground must execute 0 traversals when already on [1: gallery]');
  assert.equal(h.suite.getIndex(), 1);
});

test('Non-Nav-API: collapseToProvisional swaps [2] in place from guard/base and recovers concurrent Back overshoot', async (t) => {
  // Normal swap from guard A -> [2: provisional B] without touching [1: gallery] or pushState.
  const s1 = createHistorySuite({ withNavigationApi: false });
  t.after(s1.cleanup);
  const recordA = makeRecord(s1.history, 7001, 1);
  assert.equal(s1.history.claim(recordA), true);
  s1.window.history.pushState({ __NA: true, page: 'A' }, '', '/pic/7001');
  assert.equal(s1.history.install(recordA), true);
  assert.equal(s1.getIndex(), 4);

  const pushesBefore = s1.historyCalls.filter((c) => c.kind === 'push').length;
  s1.resetMinIndex();
  const recordB = makeRecord(s1.history, 7002, 2);
  assert.equal(await s1.history.collapseToProvisional(recordA, recordB), true);
  assert.equal(s1.historyCalls.filter((c) => c.kind === 'push').length, pushesBefore);
  assert.equal(s1.getIndex(), 2);
  assert.equal(s1.getMinIndexSeen(), 2);
  assert.equal(s1.history.currentMarker()?.token, recordB.token);
  assert.equal(s1.history.currentMarker()?.role, 'provisional');

  // Concurrent Back while stepping from base A (-1) lands on [1: gallery] -> pushes [2: prov B] cleanly.
  const s2 = createHistorySuite({ withNavigationApi: false, manualQueue: true });
  t.after(s2.cleanup);
  const recA2 = makeRecord(s2.history, 7003, 3);
  assert.equal(s2.history.claim(recA2), true);
  s2.window.history.pushState({ __NA: true, page: 'A2' }, '', '/pic/7003');
  assert.equal(s2.history.install(recA2), true);
  s2.window.history.back(); // Move to [3: base]
  s2.drainIpc();
  await flushMicrotasks();
  assert.equal(s2.getIndex(), 3);

  // Race: user Back moves [3] -> [2], then collapseToProvisional's go(-1) moves [2] -> [1: gallery].
  s2.window.history.back();
  const recB2 = makeRecord(s2.history, 7004, 4);
  const collapse2 = s2.history.collapseToProvisional(recA2, recB2);
  await flushMicrotasks();
  assert.equal(await waitSettle(collapse2, s2), true);
  assert.equal(s2.getIndex(), 2);
  assert.equal(s2.history.currentMarker()?.token, recB2.token);
  assert.equal(s2.history.currentMarker()?.role, 'provisional');
});

test('Integration: reconcileIdleLocation clears stale provisional cursor via reconcileLocation', (t) => {
  const h = createOpeningFlowHarness({ withNavigationApi: false });
  t.after(h.suite.cleanup);

  const record = makeRecord(h.suite.history, 8001, 1);
  assert.equal(h.suite.history.claim(record), true);
  // Silent landing on unmarked [1: /user/1] (e.g. BFCache restore).
  h.suite.jumpSilentlyTo(1);
  h.ctx.reconcileIdleLocation();
  assert.equal(h.suite.history.reconcileLocation().position, 'background');
  assert.equal(h.ctx.runtime.phase, 'gallery-idle');
});
