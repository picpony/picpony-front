/** Async page behavior against controlled responses; no browser or network. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deferred, flush, readRepoFile } from '../helpers/env.mjs';
import { createReactHarness, findElement, loadTsModule } from '../helpers/vmLoader.mjs';

const quietConsole = { ...console, error: () => {} };

/* The real `settle`: the screens branch on its outcome instead of holding a `try`. */
const settleModule = loadTsModule('lib/settle.ts', { jsx: false });
const formatModule = loadTsModule('lib/format.ts', { jsx: false });
const daysModule = loadTsModule('app/history/days.ts', {
  overrides: { '@/lib/format': formatModule },
  jsx: false,
});

function historyFixture() {
  const hooks = createReactHarness();
  let account = 'A';
  const confirmation = deferred();
  const response = deferred();
  const calls = [];
  const writes = [];
  const notices = [];
  const { default: History } = loadTsModule('app/history/page.tsx', {
    fallbackProxy: true,
    globals: { console: quietConsole },
    overrides: {
      ...hooks.dependencies,
      '@/lib/hooks': {
        useSession: () => ({ token: 'A', ready: true }),
        readToken: () => account,
        useNow: () => null,
      },
      '@/lib/screenState': {
        usePageState: (_, initial) => hooks.react.useState(initial),
        useScreenPage: () => {
          const [page, setPage] = hooks.react.useState(1);
          return { page, setPage, turnPage: setPage };
        },
      },
      '@/lib/resource': {
        SKIP: 'skip',
        useResource: () => ({
          data: {
            entries: [{ id: 7, previewUrl: null, uploader: null, viewedAt: null }],
            totalPages: 1,
          },
        }),
      },
      '@/lib/resources': {
        browsingHistory: {
          invalidate: () => writes.push('invalidate'),
          write: (...args) => writes.push(args),
          prefetch: () => {},
        },
      },
      './useHistoryDeletes': {
        useHistoryDeletes: () => ({
          hidden: new Set(),
          remove: () => {},
          forget: () => writes.push('forget'),
        }),
      },
      './useHistorySequence': { useHistorySequence: () => undefined },
      './days': daysModule,
      '@/lib/focusLanding': { focusLanding: () => true },
      '@/lib/detailAccess': { useVerifiedPreviews: () => new Map() },
      '@/lib/detailTransit': { findDetailOriginLink: () => null, rememberDetailOrigin: () => {} },
      '@/lib/imageSequence': { openFromSequence: () => {} },
      '@/lib/settle': settleModule,
      '@/lib/utils': { cn: (...parts) => parts.filter(Boolean).join(' ') },
      '@/lib/format': formatModule,
      '@/components/ConfirmDialog': {
        useConfirm: () => ({ confirm: () => confirmation.promise, confirmDialog: null }),
      },
      '@/components/Toast': { showToast: (...args) => notices.push(args) },
      '@/lib/api/history': {
        clearBrowsingHistory: (token) => {
          calls.push(token);
          return response.promise;
        },
      },
    },
  });
  const tree = hooks.render(History);
  const clear = findElement(tree, (node) => node.props?.children === '清空记录').props.onClick;
  return {
    hooks,
    confirmation,
    response,
    calls,
    writes,
    notices,
    clear,
    changeAccount: () => {
      account = 'B';
    },
  };
}

test('history confirmation cannot clear a newly selected account', async () => {
  const fixture = historyFixture();
  fixture.clear();
  fixture.changeAccount();
  fixture.confirmation.resolve(true);
  await flush();
  assert.deepEqual(fixture.calls, []);
  assert.deepEqual(fixture.writes, []);
  fixture.hooks.dispose();
});

test('a history response from the previous account cannot update the cache or report success', async () => {
  const fixture = historyFixture();
  fixture.clear();
  fixture.confirmation.resolve(true);
  await flush();
  assert.deepEqual(fixture.calls, ['A']);
  fixture.changeAccount();
  fixture.response.resolve(undefined);
  await flush();
  assert.deepEqual(fixture.writes, []);
  assert.deepEqual(fixture.notices, []);
  fixture.hooks.dispose();
});

test('a confirmed clear publishes the empty answer and reports success once', async () => {
  const fixture = historyFixture();
  fixture.clear();
  fixture.confirmation.resolve(true);
  await flush();
  fixture.response.resolve(undefined);
  await flush();
  assert.equal(fixture.writes[0], 'forget');
  assert.equal(fixture.writes[1], 'invalidate');
  assert.deepEqual(
    fixture.writes.slice(2).map(([args, value]) => [args.page, args.date, value.entries.length]),
    [
      [1, null, 0],
      [1, null, 0],
    ],
  );
  assert.deepEqual(fixture.notices, [['已清空浏览历史', 'success']]);
  fixture.hooks.dispose();
});

test('level rollover follows fill completion or cancellation and uses the latest progress', async () => {
  const hooks = createReactHarness();
  const frames = [];
  const timer = new Set();
  const fill = deferred();
  let transitions = [{ transitionProperty: 'transform', finished: fill.promise }];
  const { testComponent: Meter } = loadTsModule('app/tasks/page.tsx', {
    fallbackProxy: true,
    expose: 'LevelMeter',
    globals: {
      document: {},
      window: {
        setTimeout(fn) {
          timer.add(fn);
          return fn;
        },
        clearTimeout: (fn) => timer.delete(fn),
      },
      requestAnimationFrame: (fn) => frames.push(fn),
      cancelAnimationFrame() {},
    },
    overrides: {
      ...hooks.dependencies,
      '@/lib/appearance': { motionTier: () => 'standard', MOTION_SPEED_SCALE: { slow: 1.4 } },
      '@/app/settings/tabs': { settingsHref: (tab) => `/settings?tab=${tab}` },
      '@/lib/spring': { COMPONENT_SPRING_MS: { progress: 1200 } },
    },
  });
  const render = async (level, progress) => {
    const props = hooks.render(() => Meter({ level, progress })).props;
    props.fillRef.current = { getAnimations: () => transitions };
    await hooks.effects();
    return props.value;
  };
  const rollover = async (level) => {
    assert.equal(await render(level, 22), 0);
    frames.shift()();
    frames.shift()();
    assert.equal(await render(level, 22), 22);
    assert.equal(timer.size, 0);
  };
  await render(1, 90);
  await render(2, 5);
  assert.equal(await render(2, 8), 100);
  assert.equal(timer.size, 1);
  assert.equal(frames.length, 0);
  fill.reject(new Error('motion disabled'));
  await flush();
  await rollover(2);
  transitions = [{ transitionProperty: 'background-color', finished: deferred().promise }];
  await render(3, 5);
  assert.equal(await render(3, 20), 100);
  await rollover(3);
  hooks.dispose();
});

test('task claims reject duplicate clicks and show the acknowledged receipt before refresh', async () => {
  const hooks = createReactHarness();
  const reply = deferred();
  let claims = 0;
  let refreshes = 0;
  const notices = [];
  const sessionWrites = [];
  const data = {
    level: 1,
    experience: 0,
    coins: 0,
    progress: {
      novice: Object.fromEntries(
        ['bind_api', 'verify_api', 'set_bg'].map((id) => [id, { progress: 1, required: 1, claimed: false }]),
      ),
      daily: null,
      weekly: null,
    },
  };
  const { default: Tasks } = loadTsModule('app/tasks/page.tsx', {
    fallbackProxy: true,
    globals: { console: quietConsole },
    overrides: {
      ...hooks.dependencies,
      '@/lib/hooks': {
        useSession: () => ({ user: null, token: 'A', ready: true }),
        readToken: () => 'A',
        updateUserInfo: (_token, patch) => {
          sessionWrites.push(patch);
        },
        useNow: () => null,
      },
      '@/lib/screenState': { useScreenState: (_, initial) => hooks.react.useState(initial) },
      '@/lib/resource': { SKIP: 'skip', useResource: () => ({ data, refresh: () => {} }) },
      '@/lib/resources': {
        tasks: {
          expire: () => {
            refreshes++;
          },
          peek: () => ({ data }),
        },
        coinTransactions: { invalidate: () => {} },
      },
      '@/lib/settle': settleModule,
      '@/lib/userBadges': { parseEquippedBadges: () => [], wornBadges: () => [] },
      '@/app/settings/tabs': { settingsHref: (tab) => `/settings?tab=${tab}` },
      '@/components/Toast': { showToast: (...args) => notices.push(args) },
      '@/lib/api/tasks': {
        claimTask: () => {
          claims++;
          return reply.promise;
        },
      },
    },
  });
  const row = (tree) => findElement(tree, (node) => node.props?.task?.claimId === 'novice_bind_api');
  const claim = row(hooks.render(Tasks)).props.onClaim;
  claim();
  claim();
  await flush();
  assert.equal(claims, 1, 'a second press while the claim is out sends nothing');
  assert.equal(row(hooks.render(Tasks)).props.claiming, true);
  reply.resolve({ experience: 100, coins: 5, balance: 5 });
  await flush();
  const after = row(hooks.render(Tasks));
  assert.equal(after.props.claimed, true, 'the receipt shows before the re-read lands');
  assert.equal(after.props.claiming, false);
  assert.equal(refreshes, 1);
  assert.deepEqual(notices, [['已领取，经验 +100，金币 +5', 'success']]);
  assert.ok(
    sessionWrites.some((patch) => patch.coins === 5),
    'the balance after the claim goes into the session',
  );
  hooks.dispose();
});

test('Undo during a navigation-triggered history delete waits for the verdict and restores it', async () => {
  const hooks = createReactHarness();
  let unmounted = false;
  const react = {
    ...hooks.react,
    useState(initial) {
      const [value, setValue] = hooks.react.useState(initial);
      return [
        value,
        (next) => {
          if (!unmounted) setValue(next);
        },
      ];
    },
  };
  const response = deferred();
  const notices = [];
  const restored = [];
  let deletes = 0;
  const { useHistoryDeletes } = loadTsModule('app/history/useHistoryDeletes.ts', {
    fallbackProxy: true,
    globals: {
      console: quietConsole,
      window: { addEventListener() {}, removeEventListener() {} },
      document: { activeElement: null },
    },
    overrides: {
      ...hooks.dependencies,
      react,
      '@/lib/hooks': { readToken: () => 'A' },
      '@/lib/api/errors': { apiErrorMessage: () => 'fixture failure' },
      '@/lib/api/history': {
        deleteBrowsingHistoryItem: () => {
          deletes++;
          return response.promise;
        },
        restoreBrowsingHistoryItem: async (token, entry) => {
          restored.push([token, entry.id]);
        },
      },
      '@/lib/resources': { browsingHistory: { peek: () => ({}), invalidate() {}, expire() {} } },
      '@/components/Toast': { showToast: (...args) => notices.push(args) },
    },
  });
  const view = hooks.render(() => useHistoryDeletes('A', { page: 1, date: null }));
  await hooks.effects();
  view.remove({ id: 7 });
  const undo = notices[0][2].action.onClick;
  unmounted = true;
  hooks.dispose(); // Leaving the page sends the held deletion.
  assert.equal(deletes, 1);
  undo();
  await flush();
  assert.deepEqual(restored, [], 'do not race a restore ahead of the delete');
  response.resolve();
  await flush();
  await flush();
  assert.deepEqual(restored, [['A', 7]], 'the offered Undo is not lost while the delete is pending');
});

test('P5-O9 / P5-O11 / P5-O12: a cleared history arms no undo, no doubled full stop, receipts on the shown document', () => {
  const deletes = readRepoFile('app/history/useHistoryDeletes.ts');
  assert.match(deletes, /generation\.current \+= 1/);
  assert.match(deletes, /if \(generation\.current === startedIn\)\s+sent\.current/);
  assert.match(readRepoFile('app/claim-badge/ClaimBadgeContent.tsx'), /replace\(\/\[。\.！!\]\+\$\/, ''\)/);
  assert.match(readRepoFile('app/tasks/page.tsx'), /const shownDoc = tasks\.peek\(\{ token \}\)\.data/);
});
