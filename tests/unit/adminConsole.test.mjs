/** Boundary contracts for the existing F4 console and Part 6 admin model regressions. All transports are local fixtures. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import { REPO_ROOT, plain, readRepoFile } from '../helpers/env.mjs';
import { createTsLoader } from '../helpers/vmLoader.mjs';

const root = REPO_ROOT;
function load(file, overrides = {}, cache = new Map()) {
  return createTsLoader({ jsx: false, overrides, cache })(file);
}

test('R9-026 blank coins are omitted, explicit zero is retained, and unsafe numbers are refused', () => {
  const { wholeNumber, wealthPayload } = load('components/admin/wealth.ts');
  for (const invalid of ['', ' ', '-1', '1.5', '1e3', 'Infinity', '9007199254740992'])
    assert.equal(wholeNumber(invalid), null);
  const user = { id: 5, experience: 10, coins: 100 };
  const form = {
    experience: '10',
    experienceReason: '',
    coinsOp: 'set',
    coinsValue: '',
    coinsReason: '',
  };
  assert.equal(wealthPayload(user, form), null);
  /* `PATCH /admin/users/{id}/wealth` names the balances it was made against (409 when they moved). */
  assert.deepEqual(plain(wealthPayload(user, { ...form, experience: '12', experienceReason: '活动' })), {
    expected_coins: 100,
    expected_experience: 10,
    experience: 12,
    experience_reason: '活动',
  });
  assert.deepEqual(plain(wealthPayload(user, { ...form, coinsValue: '0', coinsReason: '调整' })), {
    expected_coins: 100,
    expected_experience: 10,
    coins: { operation: 'set', amount: 0 },
    coins_reason: '调整',
  });
});

test('badge audiences reject a bad ID instead of silently granting to a shorter list', () => {
  const { parseUserIds, grantPayload } = load('components/admin/badges.ts');
  assert.deepEqual(plain(parseUserIds('2，3、2 4')), [2, 3, 4]);
  for (const text of ['2,0', '2,-3', '2,three', '2,1.5', '2,9007199254740992']) assert.equal(parseUserIds(text), null);
  const form = {
    name: ' 活动 ',
    color: '#abcdef',
    target: 'dates',
    userIds: '2,3',
    startDate: '2026-09-01',
    endDate: '2026-09-30',
    permanent: false,
    expiresAt: '2026-12-31',
  };
  assert.deepEqual(plain(grantPayload(form)), {
    name: '活动',
    color: '#abcdef',
    registered_from: '2026-09-01',
    registered_through: '2026-09-30',
    expires_on: '2026-12-31',
  });
  assert.deepEqual(plain(grantPayload({ ...form, target: 'users', permanent: true })), {
    name: '活动',
    color: '#abcdef',
    user_ids: [2, 3],
  });
});

test('R9-023 a malformed price or stock never becomes a free or unavailable item', () => {
  const { shopForm, shopPayload } = load('components/admin/shop.ts');
  const form = { ...shopForm(), name: '商品' };
  for (const field of ['price', 'stock'])
    for (const value of ['', '-1', '2.5', '1e3', '9007199254740992']) {
      const result = shopPayload({ ...form, [field]: value });
      assert.ok(result.errors[field]);
      assert.equal(result.payload, undefined);
    }
  assert.equal(shopPayload({ ...form, price: '0', stock: '0' }).payload.price, 0);
});

test('R9-033/035 glossary exports round-trip translated names and aliases, without inventing translations', () => {
  const { parseImport, exportText, pageSizeOf } = load('components/admin/glossary/model.ts');
  const tags = [
    { en: 'twilight sparkle', cn: '紫悦', aliases: ['暮光闪闪', 'ts'] },
    { en: 'pony', cn: '未翻译', aliases: [] },
  ];
  const result = parseImport(exportText(tags));
  assert.deepEqual(plain(result.tasks), [
    {
      en: 'twilight sparkle',
      cn: '紫悦',
      aliases: ['暮光闪闪', 'ts'],
      category: 'general',
      search_count: 0,
      description: '',
      sourceIndex: 1,
    },
  ]);
  assert.equal(result.skipped, 0);
  assert.equal(pageSizeOf('50'), 50);
  for (const value of ['', null, 'garbage', 3, 151]) assert.equal(pageSizeOf(value), 100);
  assert.equal(parseImport('TAG = 译名\ntag = 重复\ninvalid').tasks.length, 1);
});

test('glossary history formats RFC3339 UTC and Beijing timestamps in Beijing time', () => {
  const { historyTime } = load('components/admin/glossary/model.ts');
  assert.match(historyTime('2026-09-24T12:00:00Z'), /20:00/);
  assert.match(historyTime('2026-09-24T12:00:00+08:00'), /12:00/);
  assert.equal(historyTime('2026-09-24T17:30:00Z'), '2026/09/25 01:30', 'a UTC evening is the next Beijing morning');
  assert.equal(historyTime(null), '');
  assert.equal(historyTime('not a time'), 'not a time');
});

test('G4-018 RFC3339 UTC stamps and Beijing wall-clock stamps are parsed consistently by parseBackendTime', () => {
  const format = load('lib/format.ts');
  const iso = (date) => date.toISOString();
  /* An offset-less stamp is Beijing wall-clock; an explicit Z or offset is taken as written. */
  assert.equal(iso(format.parseBackendTime('2026-08-31 17:30:00')), '2026-08-31T09:30:00.000Z');
  assert.equal(iso(format.parseBackendTime('2026-08-31T17:30:00Z')), '2026-08-31T17:30:00.000Z');
  assert.equal(iso(format.parseBackendTime('2026-09-01T01:30:00+08:00')), '2026-08-31T17:30:00.000Z');
  assert.equal(iso(format.parseBackendTime('2026-09-01T01:30:00+0800')), '2026-08-31T17:30:00.000Z');
  assert.equal(format.parseBackendTime(''), null);
  assert.equal(format.parseBackendTime('0000-00-00 00:00:00'), null);
  assert.equal(iso(format.parseBackendTime(Date.UTC(2026, 8, 1))), '2026-09-01T00:00:00.000Z');
  assert.equal(format.formatDateTime('2026-09-24 12:00:00'), '2026/09/24 12:00');
});

test('G4-018 a late-night view lands on its Beijing day, and a day boundary splits where Beijing does', () => {
  const format = load('lib/format.ts');
  const errors = load('lib/api/errors.ts');
  const http = { api: async () => null, seg: String };
  const history = load('lib/api/history.ts', {
    './http': http,
    './errors': errors,
    '@/lib/utils': { randomId: () => 'k' },
  });
  /* The shape testPersonalScreens pins: ISO with Z, whole seconds kept whole. */
  assert.equal(history.utcStamp('2026-10-01T12:00:00Z'), '2026-10-01T12:00:00Z');
  assert.equal(history.utcStamp('2026-10-01T20:00:00+08:00'), '2026-10-01T12:00:00Z');
  assert.equal(history.utcStamp('garbage'), null);
  /* The backend's row: `viewed_at` is RFC3339 UTC. */
  const at = (stamp) =>
    history.historyEntryOf({
      image_id: 7,
      preview_url: '',
      uploader: '',
      viewed_at: stamp,
      previous_viewed_at: null,
    }).viewedAt;
  /* 17:30 UTC on 31 August is 01:30 on 1 September in Beijing: that day's group, at that clock. */
  assert.equal(format.beijingDateKey(at('2026-08-31T17:30:00Z')), '2026-09-01');
  assert.equal(format.formatClock(at('2026-08-31T17:30:00Z')), '01:30');
  /* The Beijing midnight is 16:00 UTC: 15:59 is still the 31st, 16:00 is the 1st. */
  assert.equal(format.beijingDateKey(at('2026-08-31T15:59:00Z')), '2026-08-31');
  assert.equal(format.beijingDateKey(at('2026-08-31T16:00:00Z')), '2026-09-01');
});

/* G4-015: a figure that did not arrive is never a zero in the console that sets it. */
test('G4-015 admin figures read absent as absent: tables print a dash, forms open empty', () => {
  const figures = load('components/admin/figures.ts');
  for (const absent of [undefined, null, '', '  ', true, false, 'abc', Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(figures.figureOf(absent), null, String(absent));
    assert.equal(figures.figureText(absent), '—');
    assert.equal(figures.figureField(absent), '');
  }
  assert.equal(figures.figureOf('0'), 0);
  assert.equal(figures.figureOf(-3), -3);
  assert.equal(figures.figureText(1234567), '1,234,567');
  assert.equal(figures.figureText('30'), '30');
  assert.equal(figures.figureField(0), '0');

  /* `GET /admin/shop/items` always answers integer prices and stock (`shop_items` NOT NULL), so the
     form reads them as they are; a field the operator clears is still refused. */
  const { shopForm, shopPayload } = load('components/admin/shop.ts');
  const present = shopForm({
    id: 4,
    name: 'x',
    description: '',
    image_url: null,
    price: 0,
    stock: 7,
    active: true,
  });
  assert.deepEqual([present.price, present.stock], ['0', '7']);
  assert.ok(shopPayload({ ...present, price: '' }, { id: 4 }).errors.price, 'a save cannot write a price nobody typed');

  const { teamForm } = load('components/admin/team.ts', {
    '@/lib/roles': { roleInfo: () => ({ label: '' }) },
  });
  /* `order_num` is a NOT NULL integer on `GET /team-members`. */
  assert.equal(teamForm({ id: 1, name: '成员', order_num: 0 }).order, '0');
  assert.equal(teamForm({ id: 1, name: '成员', order_num: -2 }).order, '-2');

  /* The wealth form always knows the balances (`GET /admin/users` answers both), so a blank field is
     simply "unchanged". */
  const { wealthPayload } = load('components/admin/wealth.ts');
  const form = {
    experience: '',
    experienceReason: '',
    coinsOp: 'set',
    coinsValue: '5',
    coinsReason: '补发',
  };
  assert.deepEqual(
    plain(wealthPayload({ id: 9, username: 'u', coins: 1, experience: 2 }, form)),
    {
      expected_coins: 1,
      expected_experience: 2,
      coins: { operation: 'set', amount: 5 },
      coins_reason: '补发',
    },
    'an experience left blank is not sent',
  );
});

/* G4-011: one rule for a failure's two lines, table or not. */
test('G4-011 a failure prints its title once and the own sentence of the error only when it adds one', () => {
  const queries = load('components/admin/queries.ts', {
    '@/lib/resource': {
      defineResource: (options) => options,
      SKIP: Symbol('skip'),
      useResource: () => ({}),
    },
    '@/lib/hooks': { readToken: () => 'token' },
  });
  assert.deepEqual(plain(queries.retryError('屏蔽库加载失败', '屏蔽库加载失败')), {
    title: '屏蔽库加载失败',
  });
  assert.deepEqual(plain(queries.retryError('屏蔽库加载失败', '网络连接失败，请检查网络后再试')), {
    title: '屏蔽库加载失败',
    message: '网络连接失败，请检查网络后再试',
  });
  assert.deepEqual(plain(queries.retryError('屏蔽库加载失败', undefined)), {
    title: '屏蔽库加载失败',
  });
  assert.deepEqual(plain(queries.tableError('屏蔽库加载失败', '屏蔽库加载失败')), {
    error: '屏蔽库加载失败',
  });
  assert.deepEqual(plain(queries.tableError('屏蔽库加载失败', undefined)), {});
});

test('R9-043 admin reads forward cancellation and the feedback queue reads by cursor', async () => {
  const requests = [];
  const controller = new AbortController();
  const errors = load('lib/api/errors.ts');
  const api = load('lib/api/admin.ts', {
    '@/lib/constants': { DERPIBOORU_API_BASE: 'https://fixture.invalid' },
    './client': {},
    './errors': errors,
    '@/lib/adminMutations': { adminWrite: async () => ({}), requestUuid: () => 'uuid' },
    './http': {
      api: async (method, apiPath, options) => {
        requests.push({ method, path: apiPath, options });
        if (apiPath === '/editor/dictionary/tags/exact')
          return { tag: options.query.name === 'pony' ? { en: 'PONY', id: 1, revision: 0 } : null };
        if (apiPath === '/editor/dictionary/feedback') return { feedback: [], next_cursor: null };
        if (apiPath === '/admin/notifications') return { notifications: [], total: 0, total_pages: 1 };
        if (apiPath === '/team-members' || apiPath === '/admin/team-members') return { revision: 1, members: [] };
        return {};
      },
      seg: (value) => encodeURIComponent(String(value)),
    },
  });
  await api.getTagFeedback('fixture', { status: 'pending', before: 41 }, controller.signal);
  assert.equal(await api.checkTagExists('fixture', 'pony', controller.signal), true);
  assert.equal(await api.checkTagExists('fixture', 'missing', controller.signal), false);
  assert.ok(requests.every(({ options }) => options.signal === controller.signal));
  const feedback = requests.find(({ path: p }) => p === '/editor/dictionary/feedback').options.query;
  assert.equal(feedback.status, 'pending');
  assert.equal(feedback.before, 41);
});

/* M1-031: DataTable's row presence. The DOM half (FLIP, collapse, fades) is measured in a browser;
   the list half — who is leaving, where a leaver stays, when the list is replaced outright — is
   the static `getDerivedStateFromProps`, run here against the real component. */
function loadDataTable(tier = 'standard') {
  const source = readFileSync(path.join(root, 'components/DataTable.tsx'), 'utf8');
  const code = ts.transpileModule(source, {
    fileName: 'DataTable.tsx',
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  const exports = {};
  const stub = () => null;
  const modules = {
    react: {
      Component: class {
        constructor(props) {
          this.props = props;
        }
      },
      Fragment: 'Fragment',
    },
    'react/jsx-runtime': { jsx: stub, jsxs: stub },
    '@/lib/utils': { cn: (...names) => names.filter(Boolean).join(' ') },
    '@/lib/appearance': { motionTier: () => tier },
    '@/lib/springTiming': { springTiming: () => ({ duration: 100, easing: 'linear' }) },
    '@/lib/tabPaneVisibility': { insideConcealedPane: () => false },
    '@/components/admin/tableMotion': {
      dropMove: stub,
      followersOf: () => [],
      markLayoutOwned: stub,
      precedersOf: () => [],
      startMove: stub,
    },
    './LoadingIndicator': { PageLoadingIndicator: stub },
    './EmptyState': stub,
    './ErrorRetry': stub,
  };
  vm.runInNewContext(
    code,
    {
      exports,
      document: {},
      require: (name) => {
        assert.ok(name in modules, `unmocked dependency: ${name}`);
        return modules[name];
      },
    },
    { filename: 'DataTable.tsx' },
  );
  const DataTable = exports.default;
  const base = { columns: [], rowKey: (row) => row.id };
  /** One render's derived state, from the previous one. */
  const step = (state, props) => ({
    ...state,
    ...DataTable.getDerivedStateFromProps({ ...base, ...props }, state),
  });
  const initial = (props) => step(new DataTable({ ...base, ...props }).state, props);
  const keys = (state) =>
    state.entries
      .map((entry) => (entry.leaving ? `(${entry.key})` : entry.key))
      .join(' ')
      .replace(/\u0000/g, '#');
  return { step, initial, keys };
}
const rowsOf = (...ids) => ids.map((id) => ({ id }));

test('M1-031 a deleted row stays where it was, leaving; a row put back is simply present', () => {
  const { step, initial, keys } = loadDataTable();
  let state = initial({ rows: rowsOf(1, 2, 3, 4) });
  assert.equal(keys(state), '1 2 3 4');
  assert.equal(state.animate, false, 'the first rows are not an arrival');
  state = step(state, { rows: rowsOf(1, 3, 4) });
  assert.equal(keys(state), '1 (2) 3 4');
  assert.equal(state.animate, true);
  const shape = state.shape;
  /* A re-render with an equal list (a new array, as `usePagedRows` slices one every render) moves nothing. */
  state = step(state, { rows: rowsOf(1, 3, 4) });
  assert.equal(keys(state), '1 (2) 3 4');
  assert.equal(state.shape, shape, 'no change of shape, so no snapshot');
  /* A second delete while the first still fades: both leave, each in its own place. */
  state = step(state, { rows: rowsOf(1, 4) });
  assert.equal(keys(state), '1 (2) (3) 4');
  /* 撤销: back where it was. */
  state = step(state, { rows: rowsOf(1, 3, 4) });
  assert.equal(keys(state), '1 (2) 3 4');
  /* An arrival is an entry like any other. */
  state = step(state, { rows: rowsOf(1, 3, 4, 5) });
  assert.equal(keys(state), '1 (2) 3 4 5');
});

test('M1-031 a new page, a new filter, a list with nothing in common and 关闭 replace the rows outright', () => {
  const { step, initial, keys } = loadDataTable();
  let state = initial({ rows: rowsOf(1, 2, 3), listKey: '0:1' });
  state = step(state, { rows: rowsOf(1, 3), listKey: '0:2' });
  assert.equal(keys(state), '1 3', 'a change of listKey');
  assert.equal(state.animate, false);
  state = step(state, { rows: rowsOf(7, 8), listKey: '0:2' });
  assert.equal(keys(state), '7 8', 'nothing in common with the rows on screen');
  assert.equal(state.animate, false);
  state = step(state, { rows: [], loading: true, listKey: '0:2' });
  assert.equal(keys(state), '', 'loading shows the skeleton');
  state = step(state, { rows: rowsOf(7), listKey: '0:2' });
  assert.equal(keys(state), '7');
  assert.equal(state.animate, false, 'rows landing after a skeleton are not an arrival');

  const off = loadDataTable('off');
  let quiet = off.initial({ rows: rowsOf(1, 2, 3) });
  quiet = off.step(quiet, { rows: rowsOf(1, 3) });
  assert.equal(off.keys(quiet), '1 3', '关闭 keeps no leaver');
  assert.equal(quiet.animate, false);
});

test('M1-031 the empty and failure rows come and go as entries; a leaving row keeps the editor it showed', () => {
  const { step, initial, keys } = loadDataTable();
  let state = initial({ rows: rowsOf(1) });
  state = step(state, { rows: [] });
  assert.equal(keys(state), '(1) #empty', 'the last row leaves where 暂无数据 arrives');
  state = step(state, { rows: rowsOf(9) });
  assert.equal(keys(state), '(1) (#empty) 9');

  const editor = { type: 'InlineEditorPanel' };
  let edited = initial({
    rows: rowsOf(1, 2),
    expandedRow: (row) => (row.id === 2 ? editor : null),
  });
  assert.equal(edited.expanded.get('2'), editor);
  /* Deleted from its own editor: the editor closes in the same commit the row goes in. */
  edited = step(edited, { rows: rowsOf(1), expandedRow: () => null });
  const leaver = edited.entries.find((entry) => entry.key === '2');
  assert.equal(leaver.leaving, true);
  assert.equal(leaver.expanded, editor, 'the editor leaves with its row instead of vanishing');

  let failed = initial({ rows: rowsOf(1, 2) });
  failed = step(failed, {
    rows: rowsOf(1, 2),
    error: '第 2 页加载失败',
    errorDetail: '请求超时，请稍后再试',
  });
  assert.equal(keys(failed), '#error 1 2', 'a failed page turn shows above the rows still on screen');
  failed = step(failed, { rows: rowsOf(1, 2) });
  const gone = failed.entries[0];
  assert.equal(keys(failed), '(#error) 1 2');
  assert.deepEqual(
    plain(gone.failure),
    { title: '第 2 页加载失败', detail: '请求超时，请稍后再试' },
    'it leaves with its own words',
  );
});

test("a dropped leaver's columns are held through the merges that follow, and let go by an outright replacement", () => {
  const { step, initial, keys } = loadDataTable();
  /* `drop` writes the widths it read with the leaver still laid out; the next renders must keep them. */
  let state = {
    ...initial({ rows: rowsOf(1, 2, 3), listKey: 'p1' }),
    held: [40, 523.5, 261.75, 260],
  };
  state = step(state, { rows: rowsOf(1, 3), listKey: 'p1' });
  assert.equal(keys(state), '1 (2) 3');
  assert.deepEqual(state.held, [40, 523.5, 261.75, 260], 'a delete, an undo or an arrival keeps the floor');
  state = step(state, { rows: rowsOf(1, 3, 4), listKey: 'p1' });
  assert.deepEqual(state.held, [40, 523.5, 261.75, 260]);
  for (const [label, props] of [
    ['a page turn', { rows: rowsOf(1, 3), listKey: 'p2' }],
    ['a list with nothing in common', { rows: rowsOf(8, 9), listKey: 'p1' }],
    ['loading', { rows: [], loading: true, listKey: 'p1' }],
  ]) {
    const replaced = step({ ...state, held: [1, 2, 3, 4] }, props);
    assert.equal(replaced.held, null, `${label} sizes its own tracks`);
  }
});

test('tableMotion stops at modal scroll containers and marks FLIP layout ownership across two frames', () => {
  const frames = [];
  class FakeElement {
    constructor(name, attrs = []) {
      this.name = name;
      this.attrs = new Set(attrs);
      this.parentElement = null;
      this.previousElementSibling = null;
      this.nextElementSibling = null;
    }
    hasAttribute(name) {
      return this.attrs.has(name);
    }
    setAttribute(name) {
      this.attrs.add(name);
    }
    removeAttribute(name) {
      this.attrs.delete(name);
    }
    getBoundingClientRect() {
      return { top: 100, bottom: 160, height: 60 };
    }
  }
  const source = readFileSync(path.join(root, 'components/admin/tableMotion.ts'), 'utf8');
  const code = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const exports = {};
  vm.runInNewContext(
    code,
    {
      exports,
      HTMLElement: FakeElement,
      getComputedStyle: () => ({ position: 'static', transform: 'none' }),
      requestAnimationFrame: (fn) => {
        frames.push(fn);
        return frames.length;
      },
      cancelAnimationFrame: (id) => {
        frames[id - 1] = null;
      },
      require: (name) => {
        assert.equal(name, '@/lib/tabPaneVisibility');
        return { insideConcealedPane: () => false };
      },
    },
    { filename: 'tableMotion.ts' },
  );

  const link = (parent, children) => {
    children.forEach((child, i) => {
      child.parentElement = parent;
      child.previousElementSibling = children[i - 1] ?? null;
      child.nextElementSibling = children[i + 1] ?? null;
    });
  };
  const modal = new FakeElement('modal');
  const header = new FakeElement('dialog-header');
  const body = new FakeElement('dialog-body', ['data-app-scroll-container']);
  const footer = new FakeElement('dialog-footer');
  link(modal, [header, body, footer]);

  const intro = new FakeElement('intro');
  const table = new FakeElement('table');
  const row = new FakeElement('row');
  const nextRow = new FakeElement('next-row');
  const note = new FakeElement('after-table');
  link(body, [intro, table, note]);
  link(table, [row, nextRow]);

  const band = { top: 0, bottom: 900 };
  assert.deepEqual(
    plain(exports.followersOf(row, band).map((el) => el.name)),
    ['next-row', 'after-table'],
    'modal table followers stay inside the dialog scroll body and never move dialog footer',
  );
  assert.deepEqual(
    plain(exports.precedersOf(row, band).map((el) => el.name)),
    ['intro'],
    'modal table preceders stop at the dialog scroll body and never move dialog header',
  );

  exports.markLayoutOwned(table);
  assert.equal(table.hasAttribute('data-layout-owned'), true);
  frames.shift()();
  assert.equal(table.hasAttribute('data-layout-owned'), true, 'still marked through the first paint frame');
  frames.shift()();
  assert.equal(table.hasAttribute('data-layout-owned'), false, 'cleared after two animation frames');
});

test('FollowHeight track never clips growing loading panes and holds primed presses silently', async () => {
  const resizeCallbacks = [];
  const mutationCallbacks = [];
  const frames = [];
  const timers = [];
  const animations = [];
  class FakeResizeObserver {
    constructor(cb) {
      this.cb = cb;
      resizeCallbacks.push(cb);
    }
    observe() {}
    disconnect() {}
  }
  class FakeMutationObserver {
    constructor(cb) {
      this.cb = cb;
      mutationCallbacks.push(cb);
    }
    observe() {}
    disconnect() {}
  }
  const makeNode = (height, attrs = {}, opts = {}) => {
    const listeners = new Map();
    const scroller = opts.scroller ?? null;
    const parentElement = opts.parentElement ?? { _minHeight: 552, _pad: 0 };
    return {
      _height: height,
      _top: opts.top ?? 112,
      _attrs: new Set(
        Object.entries(attrs)
          .filter(([, v]) => v)
          .map(([k]) => k),
      ),
      style: { height: '', clipPath: '' },
      parentElement,
      get offsetHeight() {
        const parsed = parseFloat(this.style.height);
        return Number.isFinite(parsed) ? parsed : this._height;
      },
      getBoundingClientRect() {
        const parsed = parseFloat(this.style.height);
        const h = Number.isFinite(parsed) ? parsed : this._height;
        const top = this._top - (scroller?.scrollTop ?? 0);
        return { top, bottom: top + h, height: h };
      },
      closest(sel) {
        return sel === '.app-scroller' ? scroller : null;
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
      dispatchEvent(event) {
        for (const fn of listeners.get(event.type) ?? []) fn(event);
        return true;
      },
      setAttribute(name) {
        this._attrs.add(name);
      },
      removeAttribute(name) {
        this._attrs.delete(name);
      },
      hasAttribute(name) {
        return this._attrs.has(name);
      },
      querySelector(sel) {
        if (sel === '[data-tab-primed]') return this._attrs.has('data-tab-primed') ? this : null;
        if (sel === '[data-tab-pane-leaving]') return this._attrs.has('data-tab-pane-leaving') ? this : null;
        if (sel === '[data-layout-owned]') return null;
        return null;
      },
      querySelectorAll(sel) {
        if (sel === '[data-page-loading]')
          return this._attrs.has('data-page-loading') ? [{ checkVisibility: () => true }] : [];
        return [];
      },
      animate(keyframes, options) {
        let resolveFinish;
        const finished = new Promise((r) => {
          resolveFinish = r;
        });
        const anim = {
          keyframes,
          options,
          cancelled: false,
          inlineHeightAtCancel: null,
          cancel() {
            this.cancelled = true;
            this.inlineHeightAtCancel = this._node.style.height;
            resolveFinish();
          },
          finish() {
            resolveFinish();
          },
          finished,
          _node: null,
        };
        anim._node = this;
        animations.push(anim);
        return anim;
      },
    };
  };
  const source = readFileSync(path.join(root, 'components/FollowHeight.tsx'), 'utf8');
  const code = ts.transpileModule(source, {
    fileName: 'FollowHeight.tsx',
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  const exports = {};
  const stub = () => null;
  const modules = {
    react: {
      Component: class {
        constructor(props) {
          this.props = props;
        }
      },
    },
    'react/jsx-runtime': { jsx: stub, jsxs: stub },
    '@/lib/appearance': { motionTier: () => 'standard' },
    '@/lib/hero/runtime': {
      getImageHeroRuntime: () => ({ phase: 'gallery-idle' }),
      isImageHeroStepAnimating: () => false,
      isImageHeroTransitionRunning: () => false,
    },
    '@/lib/springTiming': { springTiming: () => ({ duration: 200, easing: 'linear' }) },
  };
  vm.runInNewContext(
    code,
    {
      exports,
      ResizeObserver: FakeResizeObserver,
      MutationObserver: FakeMutationObserver,
      getComputedStyle: (el) => ({
        minHeight: `${el._minHeight ?? 0}px`,
        paddingTop: `${(el._pad ?? 0) / 2}px`,
        paddingBottom: `${(el._pad ?? 0) / 2}px`,
      }),
      requestAnimationFrame: (fn) => {
        frames.push(fn);
        return frames.length;
      },
      cancelAnimationFrame: (id) => {
        frames[id - 1] = null;
      },
      setTimeout: (fn) => {
        timers.push(fn);
        return timers.length;
      },
      clearTimeout: (id) => {
        timers[id - 1] = null;
      },
      require: (name) => {
        assert.ok(name in modules, `unmocked dependency: ${name}`);
        return modules[name];
      },
    },
    { filename: 'FollowHeight.tsx' },
  );

  const FollowHeight = exports.default;
  const fh = new FollowHeight({ track: true, children: null });
  const outer = makeNode(320);
  const inner = makeNode(320);
  fh.setNode(outer);
  fh.setInner(inner);
  fh.componentDidMount();
  const resize = (h) => {
    inner._height = h;
    outer._height = h;
    resizeCallbacks[0]([{ borderBoxSize: [{ blockSize: h }], contentRect: { height: h } }]);
  };

  /* 1. Growing into an unvisited loading pane expands immediately instead of holding & slicing. */
  inner.setAttribute('data-tab-pane-leaving');
  inner.setAttribute('data-page-loading');
  resize(900);
  assert.equal(animations.length, 1, 'growing loading pane animates instead of holding');
  assert.deepEqual(plain(animations[0].keyframes), [{ height: '552px' }, { height: '900px' }]);
  animations[0].finish();
  await Promise.resolve();

  /* 2. Shrinking into a shorter loading placeholder holds at 900 without clipping, then expands if chunk grows past 900. */
  inner.removeAttribute('data-tab-pane-leaving');
  resize(650);
  assert.equal(animations.length, 1, 'shrinking loading pane holds at 900');
  assert.equal(outer.style.height, '900px');
  resize(1100);
  assert.equal(animations.length, 2, 'growing past the held height releases and animates immediately');
  assert.deepEqual(plain(animations[1].keyframes), [{ height: '900px' }, { height: '1100px' }]);
  animations[1].finish();
  await Promise.resolve();

  /* 3. Settling back to 320, then priming a taller visited tab (1100) holds silently with zero animation on press & cancel. */
  inner.removeAttribute('data-page-loading');
  resize(320);
  animations[2].finish();
  await Promise.resolve();
  const beforePrime = animations.length;
  inner.setAttribute('data-tab-primed');
  inner.setAttribute('data-tab-pane-leaving');
  resize(1100);
  assert.equal(animations.length, beforePrime, 'primed press does not animate height before click');
  assert.equal(outer.style.height, '552px', 'primed press holds outgoing floor height');
  /* Cancelling the press clears flags and returns to 320 with zero bounce. */
  inner.removeAttribute('data-tab-primed');
  inner.removeAttribute('data-tab-pane-leaving');
  inner._height = 320;
  outer._height = 320;
  mutationCallbacks.at(-1)();
  while (frames.length) frames.shift()?.();
  assert.equal(animations.length, beforePrime, 'cancelled prime releases silently with no height animation');
  assert.equal(outer.style.height, '');
  assert.equal(outer.style.clipPath, '');

  /* 4. Clicking a primed taller tab removes data-tab-primed and expands smoothly in sync with playback. */
  inner.setAttribute('data-tab-primed');
  inner.setAttribute('data-tab-pane-leaving');
  resize(1100);
  assert.equal(animations.length, beforePrime);
  inner.removeAttribute('data-tab-primed');
  mutationCallbacks.at(-1)();
  while (frames.length) frames.shift()?.();
  assert.equal(animations.length, beforePrime + 1, 'playing a primed taller tab expands immediately');
  assert.deepEqual(plain(animations.at(-1).keyframes), [{ height: '552px' }, { height: '1100px' }]);
  animations.at(-1).finish();
  await Promise.resolve();

  /* 5. Sibling sticky rail floor (`data-follow-height-floor`) prevents mid-card slicing between
     tabs shorter than the rail, `fill: 'both'` prevents end-of-run snap-back, and growing past
     the viewport bottom lifts the starting height to at least the visible viewport reach. */
  const railFloor = { getBoundingClientRect: () => ({ height: 860 }) };
  const rowParent = {
    _minHeight: 600,
    _pad: 48,
    parentElement: {
      querySelectorAll: (sel) => (sel === ':scope > * > [data-follow-height-floor]' ? [railFloor] : []),
    },
    contains: () => false,
  };
  const scroller = {
    scrollTop: 0,
    clientHeight: 900,
    get scrollHeight() {
      return outerRail.offsetHeight + 160;
    },
    getBoundingClientRect: () => ({ top: 64, bottom: 924 }),
  };
  const fhRail = new FollowHeight({ track: true, children: null });
  const outerRail = makeNode(400, {}, { parentElement: rowParent, scroller });
  const innerRail = makeNode(400, {}, { parentElement: rowParent, scroller });
  fhRail.setNode(outerRail);
  fhRail.setInner(innerRail);
  fhRail.componentDidMount();
  const railResizeCb = resizeCallbacks.at(-1);
  const resizeRail = (h) => {
    innerRail._height = h;
    outerRail._height = h;
    railResizeCb([{ borderBoxSize: [{ blockSize: h }], contentRect: { height: h } }]);
  };
  const beforeRail = animations.length;
  /* Two tabs both under the 812px rail content floor (860 - 48): zero animation, zero clipping. */
  resizeRail(750);
  assert.equal(animations.length, beforeRail, 'tabs within the sticky rail floor never clip or animate');
  /* Growing past the rail floor animates from 812px (true card bottom), never 552px, with fill: both. */
  resizeRail(1300);
  assert.equal(animations.length, beforeRail + 1);
  assert.deepEqual(plain(animations.at(-1).keyframes), [{ height: '812px' }, { height: '1300px' }]);
  assert.equal(animations.at(-1).options.fill, 'both', 'WAAPI height animation fills both ways to prevent snap-back');
  animations.at(-1).finish();
  await Promise.resolve();
  assert.equal(animations.at(-1).cancelled, true, 'completed fill is cancelled after clearing inline height');
  assert.equal(animations.at(-1).inlineHeightAtCancel, '', 'inline height clears before WAAPI fill cancels');

  /* Growing past the viewport bottom under a short rail (e.g. narrow screen or 2-tab editor rail)
     starts from the visible viewport reach so arriving content is never clipped mid-screen. */
  const narrowParent = { _minHeight: 384, _pad: 32 };
  const narrowScroller = {
    scrollTop: 0,
    clientHeight: 740,
    get scrollHeight() {
      return outerNarrow.offsetHeight + 200;
    },
    getBoundingClientRect: () => ({ top: 104, bottom: 844 }),
  };
  const fhNarrow = new FollowHeight({ track: true, children: null });
  const outerNarrow = makeNode(360, {}, { parentElement: narrowParent, scroller: narrowScroller, top: 205 });
  const innerNarrow = makeNode(360, {}, { parentElement: narrowParent, scroller: narrowScroller, top: 205 });
  fhNarrow.setNode(outerNarrow);
  fhNarrow.setInner(innerNarrow);
  fhNarrow.componentDidMount();
  const narrowResizeCb = resizeCallbacks.at(-1);
  const resizeNarrow = (h) => {
    innerNarrow._height = h;
    outerNarrow._height = h;
    narrowResizeCb([{ borderBoxSize: [{ blockSize: h }], contentRect: { height: h } }]);
  };
  const beforeNarrow = animations.length;
  /* Short-to-short fitting inside the 639px viewport reach (844 - 205) animates smoothly from 360. */
  resizeNarrow(500);
  assert.equal(animations.length, beforeNarrow + 1);
  assert.deepEqual(plain(animations.at(-1).keyframes), [{ height: '360px' }, { height: '500px' }]);
  animations.at(-1).finish();
  await Promise.resolve();
  /* Growing past the viewport reach lifts the start to 639px so no visible portion is clipped. */
  resizeNarrow(2000);
  assert.equal(animations.length, beforeNarrow + 2);
  assert.deepEqual(plain(animations.at(-1).keyframes), [{ height: '639px' }, { height: '2000px' }]);
  animations.at(-1).finish();
  await Promise.resolve();

  /* Returning to a primed tall tab with restored scrollTop=500 releases synchronously via
     `picpony:tab-play` without clamping below the restored viewport reach. */
  resizeRail(400);
  animations.at(-1).finish();
  await Promise.resolve();
  innerRail.setAttribute('data-tab-primed');
  innerRail.setAttribute('data-tab-pane-leaving');
  resizeRail(1500);
  const beforePlay = animations.length;
  innerRail.removeAttribute('data-tab-primed');
  innerRail.dispatchEvent({ type: 'picpony:tab-play', detail: { scrollTop: 500 } });
  assert.equal(animations.length, beforePlay + 1, 'picpony:tab-play releases primed hold synchronously');
  const playStart = parseFloat(animations.at(-1).keyframes[0].height);
  assert.equal(playStart, 1288, `restored scroll floor (${playStart}px) keeps scrollTop=500 reachable`);
  animations.at(-1).finish();
  await Promise.resolve();

  /* `picpony:tab-settle` pins and animates synchronously before ResizeObserver fires, and the
     following duplicate ResizeObserver notification does not restart the running animation. */
  innerRail.removeAttribute('data-tab-pane-leaving');
  innerRail._height = 400;
  outerRail._height = 400;
  const beforeSettle = animations.length;
  innerRail.dispatchEvent({ type: 'picpony:tab-settle' });
  assert.equal(animations.length, beforeSettle + 1, 'picpony:tab-settle starts shrink synchronously');
  assert.equal(outerRail.style.height, '1500px', 'outer height is pinned synchronously before rAF');
  resizeRail(400);
  assert.equal(animations.length, beforeSettle + 1, 'duplicate ResizeObserver echo does not restart shrink');
  animations.at(-1).finish();
  await Promise.resolve();
});

test('admin registry loads panels lazily without Suspense throttling and recovers on chunk failure', async () => {
  const source = readFileSync(path.join(root, 'components/admin/registry.tsx'), 'utf8');
  assert.equal(
    /from ['"]next\/dynamic['"]/.test(source),
    false,
    'registry avoids next/dynamic Suspense 300ms fallback throttle',
  );

  const states = [];
  let cursor = 0;
  let pendingEffects = [];
  const react = {
    useState(initial) {
      const idx = cursor++;
      if (!(idx in states)) states[idx] = typeof initial === 'function' ? initial() : initial;
      return [
        states[idx],
        (next) => {
          states[idx] = typeof next === 'function' ? next(states[idx]) : next;
        },
      ];
    },
    useEffect(effect) {
      pendingEffects.push(effect);
    },
  };
  const jsx = (type, props) => ({ type, props });
  const exports = {};
  const code = ts.transpileModule(source + '\nexports._panel = panel;', {
    fileName: 'registry.tsx',
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  const sections = load('components/admin/sections.ts', {
    'react-icons/md': new Proxy({}, { get: (_, name) => name }),
  });
  vm.runInNewContext(
    code,
    {
      exports,
      require: (name) => {
        if (name === 'react') return react;
        if (name === 'react/jsx-runtime') return { jsx, jsxs: jsx, Fragment: 'Fragment' };
        if (name === '@/components/ErrorRetry') return { default: 'ErrorRetry' };
        if (name === './AdminPaneSkeleton') return { default: 'AdminPaneSkeleton' };
        if (name === './sections') return sections;
        if (name === '@/lib/icons') return { ICON: { standard: 24 } };
        return new Proxy({}, { get: (_, k) => (k === '__esModule' ? true : String(k)) });
      },
    },
    { filename: 'registry.tsx' },
  );

  let calls = 0;
  let resolveSecond;
  const Loaded = function LoadedTab() {
    return 'loaded';
  };
  const Lazy = exports._panel(() => {
    calls += 1;
    if (calls === 1) return Promise.reject(new Error('offline'));
    return new Promise((resolve) => {
      resolveSecond = () => resolve({ default: Loaded });
    });
  }, '商店管理');

  const render = () => {
    cursor = 0;
    pendingEffects = [];
    const tree = Lazy({ token: 't', role: 'super_admin', viewerId: 1, openTab() {} });
    const run = pendingEffects.splice(0);
    run.forEach((fn) => fn());
    return tree;
  };

  /* Initial render shows the section-labelled skeleton, then surfaces ErrorRetry when chunk fails. */
  const first = render();
  assert.equal(first.type, 'AdminPaneSkeleton');
  assert.equal(first.props.label, '正在加载商店管理…');
  await Promise.resolve();
  await Promise.resolve();
  const failed = render();
  assert.equal(failed.type, 'ErrorRetry');
  assert.equal(failed.props.title, '商店管理加载失败');

  /* Retrying restarts the import and switches straight to the loaded component on resolve. */
  failed.props.onRetry();
  const retrying = render();
  assert.equal(retrying.type, 'AdminPaneSkeleton');
  resolveSecond();
  await Promise.resolve();
  await Promise.resolve();
  const ready = render();
  assert.equal(ready.type, Loaded);
});

test('admin panes use natural height and reserve scroll-to-top for top-level switches', () => {
  const adminPage = readFileSync(path.join(root, 'app/admin/page.tsx'), 'utf8');
  assert.doesNotMatch(adminPage, /<FollowHeight|data-follow-height-floor/);
  assert.match(adminPage, /data-tab-window-smooth-top=""/);
  assert.doesNotMatch(adminPage, /data-tab-window-sticky-rail/);

  const tabScroll = {};
  const scrollSource = ts.transpileModule(readFileSync(path.join(root, 'lib/tabScroll.ts'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  let fakeScroller = {
    scrollTop: 320,
    scrollHeight: 2000,
    clientHeight: 800,
    getBoundingClientRect: () => ({ top: 0 }),
  };
  vm.runInNewContext(scrollSource, {
    exports: tabScroll,
    require: () => ({ getAppScroller: () => fakeScroller }),
  });

  const makePanel = ({ smoothTop, nested = false, top = 48 }) => ({
    closest: (selector) =>
      selector === '[data-tab-window]'
        ? { hasAttribute: (attr) => smoothTop && attr === 'data-tab-window-smooth-top' }
        : null,
    parentElement: {
      closest: (selector) => (selector === '[data-tab-panel]' && nested ? {} : null),
    },
    nextElementSibling: null,
    getBoundingClientRect: () => ({ top: top - fakeScroller.scrollTop }),
  });

  /* Bounded admin windows never snap-restore per-tab offsets. */
  assert.equal(tabScroll.tabMayRestore(makePanel({ smoothTop: true, top: 48 }), fakeScroller), false);
  assert.equal(tabScroll.tabMayRestore(makePanel({ smoothTop: false, top: 48 }), fakeScroller), false);

  /* Top-level admin switches glide smoothly to 0 on both wide (top=48) and narrow (top=97) layouts;
     nested sub-tabs inside a pane keep the reader's scroll offset untouched. */
  assert.equal(tabScroll.tabShouldSmoothScrollTop(makePanel({ smoothTop: true, top: 48 })), true);
  assert.equal(tabScroll.tabShouldSmoothScrollTop(makePanel({ smoothTop: true, top: 120 })), true);
  assert.equal(tabScroll.tabShouldSmoothScrollTop(makePanel({ smoothTop: true, nested: true, top: 180 })), false);
  assert.equal(tabScroll.tabShouldSmoothScrollTop(makePanel({ smoothTop: false, top: 48 })), false);

  /* Pre-engine fallback still returns top-level admin switches to 0 and leaves nested sub-tabs still. */
  fakeScroller.scrollTop = 320;
  tabScroll.applyInstantTabScroll(makePanel({ smoothTop: true, nested: true }), 'shop-purchases');
  assert.equal(fakeScroller.scrollTop, 320);
  tabScroll.applyInstantTabScroll(makePanel({ smoothTop: true }), 'welcome');
  assert.equal(fakeScroller.scrollTop, 0);
});

test('P6-F3: saving a tag without touching its names sends them as stored; 、 is not a separator', () => {
  const model = load('components/admin/glossary/model.ts', {
    '@/lib/format': { formatDateTime: String, parseBackendTime: () => null },
  });
  const tag = {
    id: 3,
    en: 'applejack',
    cn: '苹果嘉儿、AJ',
    aliases: ['小苹果，大苹果'],
    category: 'character',
    search_count: 1,
    description: '',
  };
  const form = { ...model.tagFormOf(tag), description: '只改简介' };
  const payload = plain(model.tagSavePayload(form, tag));
  assert.equal(payload.cn, '苹果嘉儿、AJ', 'a name with 、 is one name');
  assert.deepEqual(payload.aliases, ['小苹果，大苹果'], 'a stored alias with a comma survives a description-only save');
  assert.equal(payload.description, '只改简介');

  /* An edited field is parsed — on commas only. */
  assert.deepEqual(plain(model.parseTranslations('紫悦、暮光闪闪, ts，TS')), {
    cn: '紫悦、暮光闪闪',
    aliases: ['ts', 'TS'],
  });
  const edited = plain(model.tagSavePayload({ ...form, translations: '苹果嘉儿, AJ' }, tag));
  assert.deepEqual([edited.cn, edited.aliases], ['苹果嘉儿', ['AJ']]);
  /* 未翻译 untouched is still no translation — written as 未翻译, since the backend refuses an
     empty `cn` and reads 未翻译 as "no translation". */
  const untranslated = { ...tag, cn: '未翻译', aliases: [] };
  assert.equal(model.tagSavePayload(model.tagFormOf(untranslated), untranslated).cn, '未翻译');
  assert.equal(model.sameTag(' TAG-2 ', 'tag-2'), true);
  assert.equal(model.sameTag('tag-2', 'tag-20'), false);
});

test('P6-O1: the import tools, their proxy routes and the PHP proxy are gone with their backend', () => {
  for (const file of [
    'lib/adminCatalogTools/importClient.ts',
    'lib/adminCatalogTools/importProxy.ts',
    'app/admin/import-tools/images/route.ts',
    'app/admin/import-tools/dictionary/route.ts',
    'app/api.php/[[...path]]/route.ts',
  ]) {
    assert.throws(() => readRepoFile(file), /ENOENT/, file);
  }
});

test('P6-O2: a shop picture must be a media path or an HTTPS address without credentials', () => {
  const { shopPayload } = load('components/admin/shop.ts');
  const form = (imageUrl) => ({
    name: 'x',
    description: '',
    imageUrl,
    price: '1',
    stock: '1',
    active: true,
  });
  assert.ok(shopPayload(form('http://evil.example/a.png')).errors?.imageUrl);
  assert.ok(shopPayload(form('https://u:p@picpony.top/a.png')).errors?.imageUrl);
  assert.equal(shopPayload(form('/api/v1/media/shop-a')).payload?.image_url, '/api/v1/media/shop-a');
  assert.equal(
    shopPayload(form('https://cdn.example.test/shop/a.png')).payload?.image_url,
    'https://cdn.example.test/shop/a.png',
  );
  assert.equal(shopPayload(form('')).payload?.image_url, null, 'no picture is `null` on `POST /admin/shop/items`');
});

test('P6-O5: badge dates are checked against today and each other', () => {
  const { badgeDateProblems, beijingToday } = load('components/admin/badges.ts');
  assert.equal(beijingToday(Date.UTC(2026, 9, 8, 17, 0)), '2026-10-09', 'Beijing is already tomorrow');
  assert.ok(badgeDateProblems({ badgeExpiresAt: '2026-10-01' }, '2026-10-09').badgeExpiresAt);
  assert.ok(
    badgeDateProblems({ badgeExpiresAt: '2026-11-01', linkExpiresAt: '2026-12-01' }, '2026-10-09').badgeExpiresAt,
  );
  assert.deepEqual(
    plain(badgeDateProblems({ badgeExpiresAt: '2026-12-01', linkExpiresAt: '2026-11-01' }, '2026-10-09')),
    {},
  );
  assert.deepEqual(plain(badgeDateProblems({}, '2026-10-09')), {});
});

test("P6-O6: the glossary editor sets 限制级; a form without it carries the row's, and an edit names the revision", () => {
  const model = load('components/admin/glossary/model.ts', {
    '@/lib/format': { formatDateTime: String, parseBackendTime: () => null },
  });
  const tag = {
    id: 3,
    en: 'oc',
    cn: '原创角色',
    aliases: [],
    category: 'general',
    search_count: 0,
    description: '',
    restricted: true,
    revision: 7,
  };
  const form = model.tagFormOf(tag);
  assert.deepEqual(plain(form.flags), { restricted: true });
  const payload = plain(model.tagSavePayload({ ...form, flags: { restricted: false } }, tag));
  assert.equal(payload.restricted, false);
  assert.equal(payload.revision, 7);
  const { flags, ...withoutFlags } = form;
  void flags;
  assert.equal(model.tagSavePayload(withoutFlags, tag).restricted, true);
});

test('P6-O10: team order must be a safe integer', () => {
  const { teamPayload } = load('components/admin/team.ts');
  const values = {
    name: 'n',
    title: '',
    category: 'dev',
    userId: '',
    avatarUrl: '',
    order: '9007199254740993',
  };
  assert.ok(teamPayload(values).errors?.order);
  assert.equal(teamPayload({ ...values, order: '-3' }).payload?.order_num, -3);
});

test('D1: each flag is independent and old rows survive a partial form', () => {
  const m = load('components/admin/glossary/model.ts');
  const row = {
    id: 3,
    en: 'oc:littlepip',
    cn: '小皮',
    category: 'oc',
    description: '',
    search_count: 11,
    aliases: ['小马'],
    revision: 6,
    original_translation: true,
    sensitive: true,
    restricted: true,
  };
  for (const key of ['original_translation', 'sensitive', 'restricted']) {
    const form = m.tagFormOf(row);
    form.flags[key] = false;
    const body = m.tagSavePayload(form, row);
    const updated = m.savedTag(row, body, 7);
    assert.equal(body.revision, 6);
    assert.equal(updated.revision, 7);
    for (const flag of ['original_translation', 'sensitive', 'restricted']) {
      assert.equal(body[flag], key !== flag);
      assert.equal(updated[flag], key !== flag);
    }
  }
  const plainForm = { ...m.tagFormOf(row), flags: { restricted: false } };
  assert.equal(m.tagSavePayload(plainForm, row).original_translation, true);
  assert.equal(m.tagSavePayload(plainForm, row).sensitive, true);
});

test('feedback separates legacy suggestions, never copying the reason or duplicating an alias', () => {
  const { reportText, withSuggestion } = load('components/admin/glossary/model.ts');
  const legacy = reportText({ content: '原作译名\n建议的正确翻译：小皮' });
  assert.equal(legacy.reason, '原作译名');
  assert.equal(legacy.suggestion, '小皮');
  for (const content of ['请检查描述', '我认为建议的正确翻译：应该是……', '建议的正确翻译：\n请核实']) {
    assert.equal(reportText({ content }).suggestion, '');
  }
  assert.equal(reportText({ content: '建议的正确翻译：示例', suggestion: '' }).suggestion, '');
  assert.equal(reportText({ content: '建议的正确翻译：示例', suggestion: '小皮' }).suggestion, '小皮');
  assert.equal(withSuggestion('小皮，皮皮', '皮皮'), '小皮，皮皮');
  assert.equal(withSuggestion('', '小皮'), '小皮');
});

test('wiki comparison preserves empty fields, citation boundaries and flags', () => {
  const m = load('components/admin/glossary/model.ts');
  const form = { ...m.emptyTagForm(), translations: '旧名, old', description: '该标签的出处：1. 旧出处\n原正文' };
  const wiki = {
    original_dub: '新名',
    mandarin_dub: ' 新名 ',
    fan_citation: '同人',
    official_citation: '官方',
    description: '新正文',
  };
  assert.equal(m.applyWiki(form, wiki, 'source').description, '该标签的出处：1. 同人 2. 官方\n原正文');
  assert.equal(m.applyWiki(form, wiki, 'description').description, '该标签的出处：1. 旧出处\n新正文');
  const all = m.applyWiki(form, wiki, 'all');
  assert.equal(all.translations, '新名');
  assert.equal(all.flags, form.flags);
  assert.deepEqual(m.applyWiki(all, wiki, 'all'), all);
  assert.deepEqual(
    m.applyWiki(
      form,
      { original_dub: '0', mandarin_dub: '', fan_citation: '', official_citation: '', description: ' ' },
      'all',
    ),
    Object.assign(m.emptyTagForm(), form),
  );
});

test('selection snapshots are bounded, stable across refresh and isolate namespaced tags', () => {
  const model = load('components/admin/glossary/model.ts');
  const { changeSelection, MAX_SELECTION, toItem, describe } = load('components/admin/glossary/batchModel.ts', {
    './model': model,
  });
  const rows = Array.from({ length: MAX_SELECTION }, (_, n) => ({
    id: n + 1,
    en: 'oc:pony' + n,
    category: 'oc',
    revision: 1,
    sensitive: false,
    restricted: false,
  }));
  const initial = changeSelection(new Map(), rows, true);
  assert.equal(initial.size, 500);
  assert.equal(changeSelection(initial, [{ ...rows[0], id: 501 }], true), null);
  const kept = changeSelection(initial, [{ ...rows[0], revision: 3 }], true);
  assert.equal(kept.get(1).revision, 1);
  assert.equal(changeSelection(kept, [rows[1]], false).size, 499);
  assert.equal(kept.size, 500);
  const patch = toItem(kept.get(1), { restricted: false });
  assert.deepEqual(JSON.parse(JSON.stringify(patch)), { id: 1, expected_revision: 1, patch: { restricted: false } });
  assert.equal(describe({ status: 'changed', before: rows[0], after: { ...rows[0], restricted: true } }), '标记限制级');
  assert.equal(describe({ status: 'missing' }), '词条已被删除');
});

test('smart selection preserves the best complete English candidate, valuable metadata, namespaces and partial groups', () => {
  const model = load('components/admin/glossary/model.ts');
  const { redundantTags } = load('components/admin/glossary/batchModel.ts', { './model': model });
  const base = {
    en: 'pony',
    duplicate_key: 'pony',
    duplicate_size: 8,
    cn: '未翻译',
    description: '',
    aliases: [],
    category: 'general',
    restricted: false,
    sensitive: false,
    original_translation: false,
    search_count: 200,
  };
  const rows = [
    { cn: '小马', search_count: 1 },
    {},
    { aliases: ['马'] },
    { description: '介绍' },
    { category: 'artist' },
    { restricted: true },
    { sensitive: true },
    { original_translation: true },
  ].map((fields, n) => ({ ...base, id: n + 1, ...fields }));
  const ids = (members, existing = new Map()) => Array.from(redundantTags(members, existing), (row) => row.id);
  assert.deepEqual(ids(rows), [2]);
  assert.deepEqual(ids(rows.slice(1)), []);
  assert.deepEqual(ids(rows, new Map([[1, rows[0]]])), []);
  assert.deepEqual(ids([...rows.slice(0, -1), { ...rows[7], en: 'oc:pony' }]), []);
  assert.deepEqual(
    ids([
      { ...base, id: 5, duplicate_size: 2 },
      { ...base, id: 2, duplicate_size: 2 },
    ]),
    [5],
  );
  assert.deepEqual(
    ids([
      { ...base, id: 5, duplicate_size: 2, search_count: 800 },
      { ...base, id: 2, duplicate_size: 2 },
    ]),
    [2],
  );
});

test('glossary imports keep physical source lines across comments, blanks and invalid rows', () => {
  const { parseImport, parseJsonImport } = load('components/admin/glossary/model.ts');
  const one = JSON.stringify({ en: 'pony', cn: '小马' });
  assert.equal(parseJsonImport('\n' + one + '\n').tasks[0].sourceIndex, 2);
  const result = parseJsonImport(['# header', '', one, '// skip', '{bad}', one].join('\r\n'));
  assert.deepEqual(plain(result.invalid), [5]);
  assert.equal(result.tasks[0].sourceIndex, 3);
  assert.equal(result.skipped, 1);
  const txt = parseImport(['# header', '', 'a = 甲', 'a = 重复', 'invalid', '#!picpony-v1 ["b=b","乙"]'].join('\n'));
  assert.deepEqual(plain(txt.tasks.map((task) => task.sourceIndex)), [3, 6]);
});

test('JSON/JSONL imports preserve metadata and report invalid and duplicate source rows', () => {
  const { parseJsonImport } = load('components/admin/glossary/model.ts');
  const parsed = parseJsonImport(
    JSON.stringify({
      tags: [
        {
          en: 'OC:Nyx',
          cn: '妮克丝',
          aliases: ['夜空'],
          category: 'oc',
          search_count: 23,
          description: '',
          original_translation: true,
          restricted: false,
        },
        { en: 'oc:nyx', cn: 'other' },
        { en: 'bad', cn: '', aliases: [] },
        { en: 'pony', cn: '小马', aliases: [] },
        null,
      ],
    }),
  );
  assert.equal(parsed.tasks.length, 2);
  assert.equal(parsed.tasks[0].en, 'oc:nyx');
  assert.equal(parsed.tasks[0].original_translation, true);
  assert.equal(parsed.tasks[0].sourceIndex, 1);
  assert.equal(parsed.tasks[1].sourceIndex, 4);
  assert.equal(parsed.skipped, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(parsed.invalid)), [3, 5]);
  assert.deepEqual(
    JSON.parse(
      JSON.stringify(
        parseJsonImport(['{"en":"a","cn":"甲"}', '{bad}', '{"en":"b","cn":"乙"}'].join(String.fromCharCode(10)))
          .invalid,
      ),
    ),
    [2],
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(parseJsonImport('[{"en":"a","cn":"甲"}]').tasks.map((t) => t.sourceIndex))),
    [1],
  );
});

test('wiki text round trips multiline fields, retains physical offsets and refuses dangling quotes', () => {
  const { parseWikiText, formatWikiText } = load('components/admin/wiki/wikiText.ts');
  const row = { en: 'bird', original_dub: 'A, B', mandarin_dub: '甲', description: '第一行\n\n第二行 "甲",补充' };
  const raw = formatWikiText(row);
  const parsed = parseWikiText(raw + '\n\n ,bad');
  assert.equal(parsed.error, '');
  assert.deepEqual({ ...parsed.samples[0] }, row);
  assert.deepEqual([...parsed.lines], [raw, '', '', '', ' ,bad']);
  assert.match(parseWikiText('ok,,,\ninvalid,,,"bad').error, /第 2 行/);
  assert.equal(parseWikiText('x,,,a,b').samples[0].description, 'a,b');
});

test('translation updates retain source lines, skip repeated names, and never apply file metadata', () => {
  const { parseUpdates, compareUpdate } = load('components/admin/glossary/translationUpdate.ts');
  const parsed = parseUpdates(
    '// exported\n\n{"en":"OC:Pony","cn":"新名","search_count":0,"sensitive":false,"aliases":[]}\n{bad}\n{"en":"oc:pony","cn":"冲突"}\n{"en":"x","description":"说明"}',
  );
  assert.equal(parsed.tasks.length, 2);
  assert.equal(parsed.tasks[0].line, 3);
  assert.deepEqual([...parsed.invalid], [4]);
  assert.deepEqual([...parsed.duplicates], [5]);
  const tag = {
    id: 2,
    en: 'oc:pony',
    cn: '原名',
    aliases: ['保留'],
    revision: 9,
    category: 'oc',
    search_count: 12,
    description: '简介',
  };
  const review = compareUpdate(parsed.tasks[0], { matches: 1, tag });
  assert.equal(review.status, 'replace');
  const check = (source, before) =>
    compareUpdate({ line: 1, en: 'pony', ...source }, { matches: 1, tag: { ...tag, ...before } }).status;
  assert.equal(check({ description: '简介' }, { description: '' }), 'fill');
  assert.equal(check({ cn: '新名', aliases: ['保留'] }, { cn: '未翻译' }), 'fill');
  assert.equal(check({ description: '另一段' }, {}), 'replace');
  assert.equal(check({ aliases: ['新名'] }, {}), 'replace');
  assert.deepEqual({ ...review.after }, { ...tag, cn: '新名' });
  assert.equal(compareUpdate(parsed.tasks[0], { matches: 2, tag: null }).status, 'ambiguous');
  assert.equal(compareUpdate(parsed.tasks[0], { matches: 0, tag: null }).status, 'missing');
  assert.equal(compareUpdate(parsed.tasks[0], { matches: 1, tag: { ...tag, cn: '新名' } }).status, 'unchanged');
  assert.equal(parseUpdates('{"en":"pony","cn":"小马"}').tasks.length, 1);
  assert.equal(parseUpdates('[{"en":"pony","cn":"未翻译"}]').invalid.length, 1);
  assert.equal(parseUpdates('{"tags":[{"en":"pony","aliases":["a","A"]}]}').tasks[0].aliases.length, 1);
});

test('translation desk retains namespaces for source lookups, bounds references and preserves name order', () => {
  const m = load('components/admin/glossary/model.ts');
  const related = m.referenceNames({
    aliased_tag: 'oc:pony',
    aliases: ['star', null, 'star'],
    implied_tags: ['horse'],
  });
  assert.deepEqual([...related], ['oc:pony', 'star', 'horse']);
  assert.deepEqual([...m.translationTerms('OC:Blue-Star (blue)', related)], ['blue', 'star', 'oc:pony', 'horse']);
  assert.equal(
    m.translationTerms(
      'word',
      Array.from({ length: 80 }, (_, i) => 't' + i),
    ).length,
    24,
  );
  assert.equal(m.replaceName(['甲', '乙', '丙'], 2, true), '丙, 甲, 乙');
  assert.equal(m.replaceName(['甲', '乙', '丙'], 1, false), '甲, 丙');
});
