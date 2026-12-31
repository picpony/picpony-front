/** Admin interaction regressions with controlled responses; no backend or credentials. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deferred, flush, readRepoFile } from '../helpers/env.mjs';
import { createTsLoader, findElement } from '../helpers/vmLoader.mjs';

/** Lets a fire-and-forget write (`void mutation.run(…)`) read its response and settle. */
const settle = async () => {
  for (let i = 0; i < 12; i++) await flush();
};

const rawLoad = createTsLoader({
  jsx: true,
  fallbackProxy: true,
  globals: {
    /* A form moves focus to its first invalid field by id; there is no DOM here to move it in. */
    document: { getElementById: () => null },
    /* A claim link is spelled on the page's own origin. */
    window: { location: { origin: 'https://picpony.test' } },
  },
});
const load = (file, dependencies = {}, expose = '') => rawLoad(file, dependencies, undefined, expose);

/** Keep hook slots and effect cleanup while exercising the real handlers. */
function harness() {
  const slots = [];
  const cleanups = [];
  let cursor = 0;
  let rendering = false;
  let rerender = false;
  let effects = [];
  const react = {
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
      return [
        slots[index],
        (next) => {
          const value = typeof next === 'function' ? next(slots[index]) : next;
          if (rendering && !Object.is(value, slots[index])) rerender = true;
          slots[index] = value;
        },
      ];
    },
    useRef(initial) {
      return (slots[cursor++] ??= { current: initial });
    },
    /* A slot like `useRef`, so an id is stable across renders and distinct per call (G4-031's region names). */
    useId() {
      const index = cursor++;
      return (slots[index] ??= `fixture-id-${index}`);
    },
    useMemo(factory, deps) {
      const index = cursor++;
      const previous = slots[index];
      if (!previous || deps.some((value, i) => !Object.is(value, previous.deps[i]))) {
        slots[index] = { deps, value: factory() };
      }
      return slots[index].value;
    },
    useCallback: (callback, deps) => react.useMemo(() => callback, deps),
    useEffect(effect, deps) {
      const index = cursor++;
      const previous = slots[index];
      if (!previous || deps.some((value, i) => !Object.is(value, previous[i]))) {
        slots[index] = deps;
        effects.push(() => {
          cleanups[index]?.();
          cleanups[index] = effect();
        });
      }
    },
  };
  const jsx = (type, props, key) => ({ type, props, key });
  return {
    dependencies: { react, 'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' } },
    render(component) {
      let result;
      let attempts = 0;
      do {
        assert.ok(attempts++ < 8, 'render-phase state must settle');
        cursor = 0;
        rerender = false;
        rendering = true;
        result = component();
        rendering = false;
      } while (rerender);
      return result;
    },
    effects() {
      const pending = effects;
      effects = [];
      pending.forEach((effect) => effect());
    },
    dispose() {
      cleanups.forEach((cleanup) => cleanup?.());
    },
  };
}

const mutationResponses = load('lib/adminMutations.ts');
const SKIP = Symbol('skip');
/* Import-free modules the panels call during render: loaded for real, not stubbed. */
const plainModules = {
  '@/lib/format': load('lib/format.ts'),
  '@/lib/roles': load('lib/roles.ts'),
  '@/lib/profileFields': load('lib/profileFields.ts'),
  '@/lib/validation': load('lib/validation.ts'),
};
/* The shop's picture rule is the catalog tools' (review P6-O2). */
plainModules['@/lib/adminCatalogTools/model'] = load('lib/adminCatalogTools/model.ts', {
  '@/lib/api/errors': load('lib/api/errors.ts'),
});

/**
 * Renders the panel's own local components (a dialog, a sub-pane) inline, as React would: they
 * are functions in this module rather than stubs, and their hooks take the slots after the
 * panel's, in a stable order.
 */
function expandTree(tree, names) {
  if (!names.length || !tree || typeof tree !== 'object') return tree;
  if (Array.isArray(tree)) return tree.map((child) => expandTree(child, names));
  if (typeof tree.type === 'function' && names.includes(tree.type.name))
    return expandTree(tree.type(tree.props), names);
  if (!tree.props) return tree;
  const props = {};
  for (const [key, value] of Object.entries(tree.props)) props[key] = expandTree(value, names);
  return { ...tree, props };
}

/** `usersQuery`'s value: one `GET /admin/users` answer, its rows and the `stats` beside them (G2-019). */
const usersOf = (rows) => ({ rows, stats: null });
/** `GET /admin/users/{id}`: the editor's account, with the revisions its writes name. */
const detailOf = (user) => ({
  bio: '',
  gender: '',
  race: '',
  birthday: null,
  active_sessions: 0,
  badges: [],
  account_revision: 3,
  upstream_credential: { revision: 2, has_key: false, key_hint: null, state: 'unbound' },
  ...user,
});
/** What `adminUpdateUser` answers: the parts it saved. */
const updated = (applied = ['资料']) => ({ applied, login_required: false });
const plainOf = (value) => JSON.parse(JSON.stringify(value));
function fixture(file, api = {}, initialData = {}, { expose = '', expand = [], modules = {} } = {}) {
  const hooks = harness();
  const session = { token: 'account-A' };
  const toasts = [];
  const resources = new Map();
  const reads = [];
  const refreshes = [];
  const confirmations = [];
  /** Every question a confirm asked — title, body and tone — in order. */
  const asked = [];
  const dictionaryCache = new Map();
  const data = { ...initialData };
  const dependencies = {
    ...hooks.dependencies,
    ...plainModules,
    // These fixtures exercise data writes; actual popup geometry has browser coverage.
    '@/components/Popover': {
      default: '@/components/Popover:default',
      estimateMenuHeight: () => 0,
      suggestionRow: () => ({ className: 'row', height: undefined }),
    },
    '@/components/Toast': { showToast: (...args) => toasts.push(args) },
    '@/components/ConfirmDialog': {
      useConfirm: () => ({
        confirmThen: (title, message, action, options) => {
          asked.push({ title, message, tone: options?.tone ?? 'danger' });
          const result = action();
          confirmations.push(result);
          return result;
        },
        confirm: async (options) => {
          asked.push({ ...options, tone: options.tone ?? 'danger' });
          return true;
        },
        confirmDialog: null,
      }),
      usePrompt: () => ({ prompt: async () => null, promptDialog: null }),
    },
    '@/components/InlineEditorPanel': {
      default: '@/components/InlineEditorPanel:default',
      captureInlineEditorLayout: () => {},
      editorReturnFocus: () => undefined,
    },
    '@/lib/hooks': {
      readToken: () => session.token,
      useSession: () => ({ token: session.token, user: { role: 'super_admin' }, ready: true }),
    },
    '@/lib/adminMutations': mutationResponses,
    '@/lib/api/admin': api,
    '@/lib/api/picpony': {
      getDictionary: async () => ({
        tags: data.dictionary ?? [],
        total_matches: data.dictionary?.length ?? 0,
        stats: null,
      }),
      ...api,
    },
    '@/lib/api/derpi': { searchDerpiTags: async () => ({ tags: [] }), ...api },
    '@/lib/tagTranslations': { clearTagGlossary: () => {} },
    '@/lib/resources': {
      tagSuggestions: { invalidate: () => {} },
      teamMembers: { invalidate: () => refreshes.push('team-members') },
      tagEntry: {
        invalidate: () => {
          dictionaryCache.clear();
          refreshes.push('dictionary-tag');
        },
      },
      userProfile: {
        name: 'user-profile',
        read: (args) =>
          api.userProfileRead ? api.userProfileRead(args) : Promise.resolve(data['user-profile'] ?? null),
      },
      translateSwitch: {
        name: 'translate-switch',
        invalidate: () => refreshes.push('translate-switch'),
      },
      shopItems: { name: 'shop-items', invalidate: () => refreshes.push('shop-items') },
    },
    '@/lib/resource': {
      SKIP,
      defineResource(options) {
        const resource = {
          ...options,
          peek: () => ({ data: data[options.name] }),
          invalidate: () => refreshes.push(options.name),
          expire: () => refreshes.push(options.name),
          write: (_, value) => {
            data[options.name] = typeof value === 'function' ? value(data[options.name]) : value;
          },
        };
        resources.set(options.name, resource);
        return resource;
      },
      useResource(resource, args) {
        reads.push({ name: resource.name, args });
        return {
          data: args === SKIP ? undefined : data[resource.name],
          refresh: () => refreshes.push(resource.name),
          isLoading: false,
        };
      },
    },
  };
  Object.assign(dependencies, typeof modules === 'function' ? modules(dependencies) : modules);
  dependencies['@/lib/api/errors'] = load('lib/api/errors.ts');
  dependencies['./queries'] = load('components/admin/queries.ts', dependencies);
  dependencies['./useAdminMutation'] = load('components/admin/useAdminMutation.ts', dependencies);
  dependencies['./useSettled'] = load('components/admin/useSettled.ts', dependencies);
  dependencies['./useRowEditor'] = load('components/admin/useRowEditor.ts', dependencies);
  dependencies['./paging'] = load('components/admin/paging.tsx', dependencies);
  dependencies['./figures'] = load('components/admin/figures.ts', dependencies);
  dependencies['./wealth'] = load('components/admin/wealth.ts', dependencies);
  dependencies['./badges'] = load('components/admin/badges.ts');
  dependencies['./team'] = load('components/admin/team.ts', dependencies);
  dependencies['./shop'] = load('components/admin/shop.ts', dependencies);
  dependencies['./sharedQueries'] = load('components/admin/sharedQueries.ts', dependencies);
  dependencies['./ColorField'] = dependencies['../ColorField'] = load('components/admin/ColorField.tsx', dependencies);
  dependencies['./rules'] = dependencies['./users/rules'] = load('components/admin/users/rules.ts', dependencies);
  dependencies['./users/UserEditor'] = load('components/admin/users/UserEditor.tsx', dependencies);
  /* The glossary's parts import their siblings one directory down. */
  for (const name of [
    'useAdminMutation',
    'useRowEditor',
    'useSettled',
    'queries',
    'AdminForm',
    'SectionHeader',
    'paging',
  ]) {
    if (dependencies[`./${name}`]) dependencies[`../${name}`] = dependencies[`./${name}`];
  }
  dependencies['./model'] = load('components/admin/glossary/model.ts', dependencies);
  dependencies['./batchModel'] = load('components/admin/glossary/batchModel.ts', dependencies);
  dependencies['./resources'] = load('components/admin/glossary/resources.ts', dependencies);
  dependencies['./UpdateDialog'] = 'UpdateDialog';
  dependencies['./TranslationProgress'] = 'TranslationProgress';
  dependencies['./TranslationDesk'] = 'TranslationDesk';
  dependencies['./WikiReference'] = 'WikiReference';
  dependencies['./TagEditor'] = load('components/admin/glossary/TagEditor.tsx', dependencies);
  if (file?.startsWith('siteTools/'))
    dependencies['./queries'] = load('components/admin/siteTools/queries.ts', dependencies);
  const loaded = file ? load(`components/admin/${file}.tsx`, dependencies, expose) : {};
  const Component = loaded.default;
  const viewer = { role: 'super_admin', viewerId: 1, active: true };
  return {
    hooks,
    session,
    toasts,
    resources,
    reads,
    refreshes,
    data,
    confirmations,
    asked,
    dictionaryCache,
    viewer,
    queries: dependencies['./queries'],
    errors: dependencies['@/lib/api/errors'],
    subject: loaded.testComponent,
    useMutation: dependencies['./useAdminMutation'].useAdminMutation,
    render: () =>
      hooks.render(() => expandTree(Component({ token: session.token, ...viewer, openTab: () => {} }), expand)),
  };
}

const find = findElement;
const byType = (tree, name) => find(tree, (node) => node.type === `@/components/${name}:default`);
const input = (tree, key, value) =>
  find(tree, (node) => node.type === '@/components/Input:Input' && node.props[key] === value);
const button = (tree, label) =>
  find(tree, (node) => node.type === '@/components/Button:default' && node.props.children === label);
const modal = (tree, title) =>
  find(tree, (node) => node.type === '@/components/Modal:default' && node.props.title === title);
const change = (node, value) => node.props.onChange({ target: { value } });
const actionCell = (tree, row) =>
  byType(tree, 'DataTable')
    .props.columns.find((column) => column.actions)
    .render(row);
/** The console's `<form>` (`AdminForm`), by its accessible name — its `aria-label`, or the heading its
 *  `aria-labelledby` names (G4-031); its `onSubmit` is what Enter and the submit button run. */
const adminForm = (tree, label) =>
  find(
    tree,
    (node) =>
      typeof node.type === 'string' &&
      node.type.endsWith('AdminForm:AdminForm') &&
      (label === undefined ||
        node.props['aria-label'] === label ||
        (node.props['aria-labelledby'] &&
          find(node, (child) => child.props?.id === node.props['aria-labelledby'] && child.props.children === label))),
  );
const iconButton = (tree, label) =>
  find(tree, (node) => node.type === '@/components/IconButton:default' && node.props['aria-label'] === label);

test('admin reads and writes surface the backend sentence; there is no envelope left to check', async () => {
  const fx = fixture();
  assert.equal(mutationResponses.requireAdminSuccess, undefined, 'the PHP `success` check is gone');
  assert.equal(fx.queries.adminData, undefined);
  assert.equal(fx.queries.adminList, undefined);
  const { ApiError } = fx.errors;
  /* A refusal reads as the backend's own words, under the panel's title only when it adds something. */
  const refusal = new ApiError('http', {
    status: 409,
    code: 'REVISION_CONFLICT',
    serverMessage: '内容已被修改，请刷新后重试',
  });
  assert.equal(refusal.message, '内容已被修改，请刷新后重试');
  assert.equal(refusal.retryable, true);
  assert.deepEqual(JSON.parse(JSON.stringify(fx.queries.retryError('用户列表加载失败', refusal.message))), {
    title: '用户列表加载失败',
    message: '内容已被修改，请刷新后重试',
  });
  assert.deepEqual(JSON.parse(JSON.stringify(fx.queries.tableError('用户列表加载失败', '用户列表加载失败'))), {
    error: '用户列表加载失败',
  });
  assert.deepEqual(JSON.parse(JSON.stringify(fx.queries.tableError('用户列表加载失败', undefined))), {});
  /* A forbidden read is not offered 重试. */
  assert.equal(new ApiError('http', { status: 403, serverMessage: '需要管理员权限' }).retryable, false);
});

test('mutation locks immediately, recovers after failure and ignores account/unmount continuations', async () => {
  const fx = fixture();
  const render = () => fx.hooks.render(() => fx.useMutation(fx.session.token));
  let mutation = render();
  fx.hooks.effects();
  const first = deferred();
  let requests = 0;
  let successes = 0;
  const request = () => {
    requests++;
    return first.promise;
  };
  const pending = mutation.run(request, () => {
    successes++;
  });
  assert.equal(mutation.isPending(), true);
  await mutation.run(request, () => {
    successes++;
  });
  assert.equal(requests, 1, 'two presses before render issue one write');
  assert.equal(render().busy, true);
  first.reject(new fx.errors.ApiError('http', { status: 409, serverMessage: '暂时失败' }));
  await pending;
  assert.equal(render().busy, false);
  assert.equal(successes, 0);
  assert.equal(fx.toasts.at(-1)[0], '暂时失败');

  const oldA = deferred();
  const pendingA = render().run(
    () => oldA.promise,
    () => {
      successes++;
    },
  );
  fx.session.token = 'account-B';
  mutation = render();
  fx.hooks.effects();
  assert.equal(mutation.busy, false);
  const oldB = deferred();
  const pendingB = mutation.run(
    () => oldB.promise,
    () => {
      successes++;
    },
  );
  fx.session.token = 'account-A';
  mutation = render();
  fx.hooks.effects();
  assert.equal(mutation.busy, false, 'A → B → A must not revive a pending flag');
  const current = deferred();
  const latest = mutation.run(
    () => current.promise,
    () => {
      successes++;
    },
  );
  oldA.resolve({});
  oldB.reject(new Error('obsolete failure'));
  await Promise.all([pendingA, pendingB]);
  assert.equal(render().busy, true, 'old completions cannot unlock a newer operation');
  assert.equal(successes, 0);
  assert.equal(fx.toasts.length, 1);
  current.resolve(undefined);
  await latest;
  assert.equal(successes, 1);

  const afterUnmount = deferred();
  const abandoned = render().run(
    () => afterUnmount.promise,
    () => {
      successes++;
    },
  );
  fx.hooks.dispose();
  afterUnmount.resolve({});
  await abandoned;
  assert.equal(successes, 1);
  assert.equal(fx.toasts.length, 1);
});

test('a committed write outlives its view while cache and UI continuations remain account-isolated', async () => {
  for (const changeAccount of [false, true]) {
    const fx = fixture();
    const mutation = fx.hooks.render(() => fx.useMutation(fx.session.token));
    fx.hooks.effects();
    const response = deferred();
    const committed = [];
    let uiUpdates = 0;
    const pending = mutation.run(
      () => response.promise,
      () => {
        uiUpdates++;
      },
      '保存失败',
      {
        onCommitted: (data) => committed.push(data.id),
      },
    );
    fx.hooks.dispose();
    if (changeAccount) fx.session.token = 'account-B';
    response.resolve({ id: 7 });
    await pending;
    assert.equal(committed.length, changeAccount ? 0 : 1);
    assert.equal(uiUpdates, 0);
    assert.equal(fx.toasts.length, 0);
  }
});

test('wealth changes submit once and preserve the form when the backend rejects them', async () => {
  const user = { id: 5, username: '测试用户', experience: 50, coins: 20 };
  const requests = [];
  const fx = fixture(
    'WealthTab',
    {
      adminUpdateWealth: (_, userId, payload) => {
        const result = deferred();
        requests.push({ userId, payload, ...result });
        return result.promise;
      },
    },
    { 'admin-users': usersOf([user]) },
    { expand: ['WealthDialog'] },
  );
  let tree = fx.render();
  fx.hooks.effects();
  button(actionCell(tree, user), '修改资产').props.onClick();
  tree = fx.render();
  const dialog = () => modal(fx.render(), '修改资产 · 测试用户');
  assert.equal(dialog().props.isOpen, true);
  assert.equal(
    input(dialog(), 'label', '增加金币的原因'),
    undefined,
    'a reason is asked for once there is a change to explain',
  );
  change(input(dialog(), 'label', '数值'), '25');
  assert.equal(input(dialog(), 'label', '数值').props.helper, '当前 20 → 修改后 45');
  change(input(dialog(), 'label', '增加金币的原因'), '活动奖励');

  const submit = adminForm(dialog(), '修改 测试用户 的资产').props.onSubmit;
  submit();
  submit();
  assert.equal(requests.length, 1, 'two submits before the busy render send one write');
  assert.equal(requests[0].userId, 5, 'the account is the path id');
  assert.deepEqual(
    JSON.parse(JSON.stringify(requests[0].payload)),
    {
      expected_coins: 20,
      expected_experience: 50,
      coins: { operation: 'add', amount: 25 },
      coins_reason: '活动奖励',
    },
    'coins only, a whole number, no experience when it did not change, guarded by the balances shown',
  );
  assert.equal(input(dialog(), 'label', '增加金币的原因').props.readOnly, true);
  requests[0].reject(new fx.errors.ApiError('http', { status: 400, serverMessage: '拒绝修改' }));
  await settle();
  assert.equal(dialog().props.isOpen, true);
  assert.equal(input(dialog(), 'label', '增加金币的原因').props.value, '活动奖励');
  assert.equal(fx.toasts.at(-1)[0], '拒绝修改');

  adminForm(dialog(), '修改 测试用户 的资产').props.onSubmit();
  requests[1].resolve({ user_id: 5, coins: 45, experience: 50 });
  await settle();
  assert.equal(dialog().props.isOpen, false);
  assert.deepEqual(fx.refreshes, ['admin-users']);
  assert.deepEqual(fx.toasts.at(-1), ['已更新「测试用户」的资产', 'success']);
  fx.hooks.dispose();
});

test('the wealth dialog refuses an empty change and a deduction below zero without sending', () => {
  const user = { id: 5, username: '测试用户', experience: 50, coins: 20 };
  const requests = [];
  const fx = fixture(
    'WealthTab',
    {
      adminUpdateWealth: (_, _userId, payload) => {
        requests.push(payload);
        return new Promise(() => {});
      },
    },
    { 'admin-users': usersOf([user]) },
    { expand: ['WealthDialog'] },
  );
  fx.render();
  fx.hooks.effects();
  button(actionCell(fx.render(), user), '修改资产').props.onClick();
  const dialog = () => modal(fx.render(), '修改资产 · 测试用户');
  adminForm(dialog()).props.onSubmit();
  assert.equal(requests.length, 0);
  assert.ok(
    find(dialog(), (node) => node.props?.role === 'alert'),
    'nothing to change is said in the dialog',
  );

  const op = find(dialog(), (node) => node.type === '@/components/Select:default' && node.props.label === '操作');
  op.props.onChange('sub');
  change(input(dialog(), 'label', '数值'), '30');
  change(input(dialog(), 'label', '扣除金币的原因'), '违规');
  adminForm(dialog()).props.onSubmit();
  assert.equal(requests.length, 0);
  assert.equal(input(dialog(), 'label', '数值').props.error, '扣除后金币为 -10，不能少于 0');

  change(input(dialog(), 'label', '设为'), '60');
  change(input(dialog(), 'label', '数值'), '');
  adminForm(dialog()).props.onSubmit();
  assert.equal(input(dialog(), 'label', '经验值变动的原因').props.error, '请填写经验值变动的原因');
  change(input(dialog(), 'label', '经验值变动的原因'), '补发');
  adminForm(dialog()).props.onSubmit();
  assert.deepEqual(JSON.parse(JSON.stringify(requests)), [
    { expected_coins: 20, expected_experience: 50, experience: 60, experience_reason: '补发' },
  ]);
  fx.hooks.dispose();
});

test('clearing a user search asks before a first-page draft falls outside the unfiltered page', () => {
  const people = Array.from({ length: 80 }, (_, i) => ({ id: i + 1, username: `member-${i + 1}`, role: 'user' }));
  const user = people.at(-1);
  const fx = fixture('UsersTab', {}, { 'admin-users': usersOf(people), 'admin-user-detail': detailOf(user) });
  const search = () => byType(fx.render(), 'SearchInput');
  search().props.onChange(user.username);
  iconButton(actionCell(fx.render(), user), `编辑用户 ${user.username}`).props.onClick({ currentTarget: {} });
  const table = () => byType(fx.render(), 'DataTable').props;
  table().expandedRow(user).props.onDirtyChange(true);
  search().props.onChange('');
  assert.equal(fx.asked.at(-1)?.title, '确认放弃修改');
  assert.equal(table().expandedRow(user), null);
  assert.equal(
    table().rows.some((row) => row.id === user.id),
    false,
  );
  fx.hooks.dispose();
});

test('renaming a filtered user keeps the closing editor mounted until exit completes', async () => {
  const user = {
    id: 7,
    username: 'Alice',
    email: 'a@example.test',
    role: 'user',
    is_banned: false,
  };
  const otherUser = { ...user, id: 8, username: 'Carol', email: 'c@example.test' };
  const requests = [];
  const fx = fixture(
    'UsersTab',
    {
      adminUpdateUser: (_, account, changes) => {
        const result = deferred();
        requests.push({ account, payload: changes, ...result });
        return result.promise;
      },
    },
    { 'admin-users': usersOf([user, otherUser]), 'admin-user-detail': detailOf(user) },
  );
  let tree = fx.render();
  fx.hooks.effects();
  const search = () => find(fx.render(), (node) => node.type === '@/components/SearchInput:default');
  search().props.onChange('Alice');
  tree = fx.render();
  await iconButton(actionCell(tree, user), '编辑用户 Alice').props.onClick({ currentTarget: {} });
  const editor = () => {
    const table = byType(fx.render(), 'DataTable');
    return expandTree(table.props.expandedRow(table.props.rows.find((row) => row.id === 7)), ['UserEditor']);
  };
  assert.equal(
    input(editor(), 'id', 'users-inline-7-password').props.autoComplete,
    'new-password',
    "the password field is a new password, so a manager does not fill the admin's own",
  );
  change(input(editor(), 'id', 'users-inline-7-username'), 'Bob');
  adminForm(editor()).props.onSubmit();
  assert.deepEqual(
    plainOf(requests[0].payload),
    { username: 'Bob' },
    'a save sends what changed, never the untouched fields',
  );
  assert.equal(requests[0].account.account_revision, 3, 'the write names the revision the editor read');
  requests[0].resolve(updated());
  await settle();
  assert.deepEqual(
    fx.refreshes.filter((name) => name === 'admin-users'),
    ['admin-users'],
    'the committed write refreshes before the editor closes',
  );
  assert.ok(
    fx.refreshes.includes('admin-user-detail'),
    'and the account read is dropped, so a reopen reads the new revision',
  );

  // The refreshed full list arrives before the closing animation finishes.
  const renamedUser = { ...user, username: 'Bob' };
  fx.data['admin-users'] = usersOf([renamedUser, otherUser]);
  tree = fx.render();
  const table = byType(tree, 'DataTable');
  assert.deepEqual(
    table.props.rows.map((row) => row.id),
    [7],
    'only the closing row temporarily bypasses the old-name filter',
  );
  const closing = table.props.expandedRow(table.props.rows[0]);
  assert.equal(closing.props.closing, true);
  assert.equal(expandTree(closing, ['UserEditor']).props.id, 'users-inline-7-editor');

  closing.props.onExitComplete();
  assert.equal(byType(fx.render(), 'DataTable').props.rows.length, 0, 'the old-name filter applies after exit');
  search().props.onChange('');
  tree = fx.render();
  assert.equal(byType(tree, 'DataTable').props.rows.length, 2);
  assert.equal(
    byType(tree, 'DataTable').props.expandedRow(renamedUser),
    null,
    'clearing the filter cannot resurrect the closed editor',
  );
  assert.deepEqual(
    fx.refreshes.filter((name) => name === 'admin-users'),
    ['admin-users'],
    'closing does not send a duplicate refresh',
  );
  fx.hooks.dispose();
});

test('the user editor validates what changed and sends nothing for an untouched form', async () => {
  const user = {
    id: 7,
    username: 'Alice',
    email: 'a@example.test',
    role: 'user',
    is_banned: false,
  };
  const requests = [];
  const fx = fixture(
    'UsersTab',
    {
      adminUpdateUser: (_, _account, changes) => {
        requests.push(changes);
        return new Promise(() => {});
      },
    },
    { 'admin-users': usersOf([user]), 'admin-user-detail': detailOf({ ...user, gender: '男' }) },
  );
  fx.render();
  fx.hooks.effects();
  await iconButton(actionCell(fx.render(), user), '编辑用户 Alice').props.onClick({
    currentTarget: {},
  });
  const editor = () => {
    const table = byType(fx.render(), 'DataTable');
    return expandTree(table.props.expandedRow(user), ['UserEditor']);
  };
  const gender = find(editor(), (node) => node.type === '@/components/Select:default' && node.props.label === '性别');
  assert.equal(gender.props.value, '男', 'the stored canonical gender opens unchanged');

  adminForm(editor()).props.onSubmit();
  assert.equal(requests.length, 0, 'an untouched form is not a request');
  assert.deepEqual(fx.toasts.at(-1), ['没有需要保存的修改', 'info']);

  await iconButton(actionCell(fx.render(), user), '编辑用户 Alice').props.onClick({
    currentTarget: {},
  });
  change(input(editor(), 'id', 'users-inline-7-email'), 'not-an-address');
  change(input(editor(), 'id', 'users-inline-7-password'), 'short');
  adminForm(editor()).props.onSubmit();
  assert.equal(requests.length, 0);
  assert.ok(input(editor(), 'id', 'users-inline-7-email').props.error, 'the address is refused on its own field');
  assert.ok(input(editor(), 'id', 'users-inline-7-password').props.error, 'so is the password');
  fx.hooks.dispose();
});

test("ban and delete confirm by name, are not offered on the viewer's own row, and spin only the pressed button", async () => {
  const self = {
    id: 1,
    username: 'Root',
    email: 'r@example.test',
    role: 'super_admin',
    is_banned: false,
  };
  const user = {
    id: 7,
    username: 'Alice',
    email: 'a@example.test',
    role: 'user',
    is_banned: false,
  };
  const requests = [];
  const fx = fixture(
    'UsersTab',
    {
      /* A ban reads the account's revision first (`GET /admin/users/7`), then patches `is_banned`. */
      adminSetBanned: (_, userId, banned) => {
        const result = deferred();
        requests.push({ payload: { userId, banned }, ...result });
        return result.promise;
      },
    },
    { 'admin-users': usersOf([self, user]) },
  );
  fx.render();
  fx.hooks.effects();
  const own = actionCell(fx.render(), self);
  assert.equal(iconButton(own, '封禁用户 Root'), undefined);
  assert.equal(iconButton(own, '抹除用户 Root'), undefined);
  assert.ok(iconButton(own, '编辑用户 Root'));

  iconButton(actionCell(fx.render(), user), '封禁用户 Alice').props.onClick();
  assert.deepEqual(fx.asked.at(-1), {
    title: '确认封禁',
    message: '确定要封禁用户「Alice」（#7）吗？封禁后该用户将在所有设备上退出登录。',
    tone: 'danger',
  });
  assert.deepEqual(plainOf(requests[0].payload), { userId: 7, banned: true });
  const row = actionCell(fx.render(), user);
  assert.equal(iconButton(row, '封禁用户 Alice').props.loading, true);
  assert.equal(
    iconButton(row, '抹除用户 Alice').props.loading,
    false,
    "a second action does not wear the first one's spinner",
  );
  assert.equal(iconButton(row, '抹除用户 Alice').props.disabled, true);
  requests[0].resolve({ applied_revision: 4 });
  await settle();
  assert.deepEqual(
    fx.data['admin-users'].rows.map((row) => row.is_banned),
    [false, true],
  );
  assert.deepEqual(fx.toasts.at(-1), ['已封禁「Alice」（#7）', 'success']);
  fx.hooks.dispose();
});

const uploadedMarkdown = '正文 ![](/api/v1/media/pony)';

// The editor reports busy through preview preparation. Its last onChange precedes the release.
function checkMarkdownUpload(render, label, verifyBlocked) {
  const editor = () => byType(render(), 'MarkdownEditor').props;
  const submit = () => adminForm(render()).props.onSubmit();
  editor().onUploadingChange(true);
  assert.equal(button(render(), label).props.loading, true);
  assert.ok(!editor().disabled, 'the editor must still be able to insert the image');
  submit();
  verifyBlocked();
  editor().onChange(uploadedMarkdown);
  submit();
  verifyBlocked();
  editor().onUploadingChange(false);
  assert.equal(button(render(), label).props.loading, false);
  submit();
}

test('notifications and announcements wait for the whole Markdown draft before asking to send', async () => {
  for (const notice of [false, true]) {
    const sent = [];
    const send = async (_, body) => {
      sent.push(body.content);
    };
    const fx = notice
      ? fixture(
          'siteTools/AnnouncementsTab',
          { saveAnnouncement: send },
          {},
          {
            modules: (deps) => ({
              './common': { protectedPanel: (component) => component },
              './BannerAnnouncementsTab': { bannerAnnouncementsQuery: { name: 'banners', invalidate() {} } },
              '@/lib/adminSiteTools/model': load('lib/adminSiteTools/model.ts', {
                '@/lib/api/errors': load('lib/api/errors.ts'),
              }),
              '@/lib/resources': { ...deps['@/lib/resources'], announcementHistory: { invalidate() {} } },
            }),
          },
        )
      : fixture('NotificationsTab', { adminSendNotification: send });
    fx.render();
    fx.hooks.effects();
    if (notice) change(input(fx.render(), 'label', '版本'), '1.0');
    else
      find(
        fx.render(),
        (node) => node.type === '@/components/Radio:default' && node.props.value === 'all',
      ).props.onChange();
    change(input(fx.render(), 'label', notice ? '标题' : '通知标题'), '标题');
    byType(fx.render(), 'MarkdownEditor').props.onChange('正文');
    checkMarkdownUpload(fx.render, notice ? '发布公告' : '发送通知', () => {
      assert.equal(fx.asked.length, 0);
      assert.deepEqual(sent, []);
    });
    await settle();
    assert.equal(fx.asked.length, 1);
    assert.deepEqual(sent, [uploadedMarkdown]);
    assert.equal(byType(fx.render(), 'MarkdownEditor').props.value, '');
    fx.hooks.dispose();
  }
});

test('new and edited tags wait for their own Markdown image and reject changes on exit', () => {
  for (const name of ['TagEditor', 'CreateTagDialog']) {
    const hooks = harness();
    const deps = { ...hooks.dependencies, './model': load('components/admin/glossary/model.ts', plainModules) };
    const { default: Form } = load(`components/admin/glossary/${name}.tsx`, {
      ...deps,
      './TagFields': load('components/admin/glossary/TagFields.tsx', deps),
    });
    const saved = [];
    let dirty = false;
    const props = {
      open: true,
      closing: false,
      saving: false,
      deleting: false,
      tag: glossaryTags[0],
      prefill: { name: 'pony' },
      onDirtyChange: (value) => {
        dirty = value;
      },
      onSave: ({ description }) => saved.push(description),
    };
    const render = () => hooks.render(() => expandTree(Form(props), ['TagFields']));
    checkMarkdownUpload(render, '保存', () => {
      hooks.effects();
      if (name === 'TagEditor') assert.equal(dirty, true, 'discarding an upload also needs confirmation');
      assert.deepEqual(saved, []);
    });
    assert.deepEqual(saved, [uploadedMarkdown]);
    byType(render(), 'MarkdownEditor').props.onUploadingChange(true);
    props.closing = true;
    props.open = false;
    assert.equal(byType(render(), 'MarkdownEditor').props.disabled, true, 'late previews cannot insert during exit');
    byType(render(), 'MarkdownEditor').props.onUploadingChange(false);
    adminForm(render()).props.onSubmit();
    assert.deepEqual(saved, [uploadedMarkdown]);
    hooks.dispose();
  }
});

test('notification failure retains the broadcast draft and HTTP errors cannot announce success', async () => {
  const requests = [];
  const fx = fixture(
    'NotificationsTab',
    {
      adminSendNotification: (_, payload) => {
        const result = deferred();
        requests.push({ payload, ...result });
        return result.promise;
      },
    },
    { 'admin-notifications': { rows: [], next: null } },
  );
  let tree = fx.render();
  fx.hooks.effects();
  const audience = (value) =>
    find(fx.render(), (node) => node.type === '@/components/Radio:default' && node.props.value === value);
  assert.equal(audience('all').props.checked, false, 'a broadcast is never the default audience');
  assert.equal(audience('user').props.checked, false);
  change(input(fx.render(), 'label', '通知标题'), ' 标题 ');
  byType(fx.render(), 'MarkdownEditor').props.onChange(' 正文 ');
  adminForm(fx.render()).props.onSubmit();
  assert.equal(requests.length, 0, 'no audience chosen, nothing sent');
  assert.ok(find(fx.render(), (node) => node.props?.id === 'notifications-audience-error'));

  audience('all').props.onChange();
  const submit = () => adminForm(fx.render()).props.onSubmit();
  submit();
  submit();
  assert.equal(requests.length, 1);
  assert.deepEqual(fx.asked.at(-1), {
    title: '确认全站广播',
    message: '确定要向全站所有用户发送此通知吗？',
    tone: 'danger',
  });
  assert.deepEqual(plainOf(requests[0].payload), {
    recipient_id: null,
    title: '标题',
    content: '正文',
    important: false,
  });
  requests[0].reject(new fx.errors.ApiError('http', { status: 503 }));
  await settle();
  tree = fx.render();
  assert.equal(input(tree, 'label', '通知标题').props.value, ' 标题 ');
  assert.equal(audience('all').props.checked, true);
  assert.equal(fx.toasts.at(-1)[1], 'error');
  assert.equal(fx.refreshes.length, 0);
  submit();
  fx.hooks.dispose();
  requests[1].resolve({ id: 9, recipients: 120 });
  await settle();
  assert.deepEqual(
    fx.refreshes,
    ['admin-notifications'],
    'leaving the tab does not lose committed notification invalidation',
  );
  assert.equal(fx.toasts.length, 1, 'the only toast belongs to the earlier visible failure');
});

test('a notification to one user names the recipient in its confirm and sends that id', async () => {
  const requests = [];
  const fx = fixture(
    'NotificationsTab',
    {
      adminSendNotification: (_, payload) => {
        requests.push(payload);
        return Promise.resolve({ id: 10 });
      },
    },
    { 'admin-notifications': { rows: [], next: null }, 'user-profile': { username: '小马' } },
  );
  fx.render();
  fx.hooks.effects();
  find(
    fx.render(),
    (node) => node.type === '@/components/Radio:default' && node.props.value === 'user',
  ).props.onChange();
  change(input(fx.render(), 'label', '接收用户 ID'), '42');
  /* The lookup keys on the id once typing pauses. */
  fx.render();
  fx.hooks.effects();
  await new Promise((resolve) => setTimeout(resolve, 450));
  const field = input(fx.render(), 'label', '接收用户 ID');
  assert.equal(field.props.helper, '将发送给「小马」');
  assert.equal(fx.reads.filter((read) => read.name === 'user-profile' && read.args !== SKIP).at(-1).args.id, '42');
  change(input(fx.render(), 'label', '通知标题'), '审核通过');
  byType(fx.render(), 'MarkdownEditor').props.onChange('您的稿件已通过');
  find(fx.render(), (node) => node.type === '@/components/ToggleSwitch:default').props.onChange(true);
  adminForm(fx.render()).props.onSubmit();
  assert.deepEqual(fx.asked.at(-1), {
    title: '确认发送通知',
    message: '确定要向用户「小马」（#42）发送此通知吗？\n通知还会以邮件发给该用户。',
    tone: 'filled',
  });
  assert.deepEqual(plainOf(requests), [
    { recipient_id: 42, title: '审核通过', content: '您的稿件已通过', important: true },
  ]);
  await settle();
  assert.deepEqual(fx.toasts.at(-1), ['已发送通知', 'success']);
  assert.equal(input(fx.render(), 'label', '通知标题').props.value, '', 'a sent form starts over');
  fx.hooks.dispose();
});

test('a badge grant sends the award body, and the link list is read only once its pane is opened', async () => {
  const grants = [];
  const links = [];
  const toggles = [];
  const fx = fixture(
    'BadgesTab',
    {
      adminGrantBadge: (_, payload) => {
        grants.push(payload);
        return Promise.resolve({ granted: 3, user_ids: [1, 2, 5] });
      },
      adminCreateBadgeLink: (_, payload) => {
        links.push(payload);
        return Promise.resolve({ id: 5, token: 'minted-once' });
      },
      adminToggleBadgeLink: (...args) => {
        toggles.push(args.slice(1));
        return Promise.resolve({});
      },
    },
    {
      /* `GET /admin/badges/campaigns`: the token is never listed (it is readable once, when minted). */
      'admin-badge-links': [
        {
          id: 4,
          name: '元老',
          color: '#f1c40f',
          active: true,
          badge_expires_at: '2026-12-31',
          link_expires_at: null,
          required_location: null,
          location_error_message: null,
          created_at: '2026-01-01T00:00:00Z',
        },
      ],
    },
    {
      expand: ['GrantPane', 'LinksPane'],
      modules: { '@/lib/utils': { copyText: async () => true } },
    },
  );
  fx.render();
  fx.hooks.effects();
  const linkReads = () => fx.reads.filter((read) => read.name === 'admin-badge-links');
  assert.ok(
    linkReads().every((read) => read.args === SKIP),
    'nothing reads the links while 授予徽章 is shown',
  );
  const header = () => find(fx.render(), (node) => node.type === './SectionHeader:default');
  assert.equal(header().props.onRefresh, undefined, 'no refresh that would refresh nothing');
  const linkTable = () => find(fx.render(), (node) => node.type === '@/components/DataTable:default');
  assert.equal(linkTable().props.loading, true, 'an unopened link list is its skeleton, never 暂无领取链接');

  const grant = () => adminForm(fx.render(), '授予徽章');
  change(input(grant(), 'label', '徽章名称'), ' 元老 ');
  change(input(grant(), 'label', '用户 ID'), '1, 2，5 x');
  grant().props.onSubmit();
  assert.equal(grants.length, 0);
  assert.equal(input(grant(), 'label', '用户 ID').props.error, '用户 ID 须为正整数，用逗号分隔');
  change(input(grant(), 'label', '用户 ID'), '1, 2，5 2');
  grant().props.onSubmit();
  assert.deepEqual(fx.asked.at(-1), {
    title: '确认授予徽章',
    message: '确定要向 3 位用户授予徽章「元老」吗？',
    tone: 'filled',
  });
  assert.deepEqual(
    plainOf(grants),
    [{ name: '元老', color: '#f1c40f', user_ids: [1, 2, 5] }],
    'permanent: no expires_on',
  );
  await settle();
  assert.deepEqual(fx.toasts.at(-1), ['已授予徽章「元老」', 'success']);

  find(
    fx.render(),
    (node) => node.type === '@/components/Radio:default' && node.props.value === 'dates',
  ).props.onChange();
  find(
    fx.render(),
    (node) => node.type === '@/components/Radio:default' && node.props.value === 'expiring',
  ).props.onChange();
  change(input(grant(), 'label', '徽章名称'), '周年');
  change(input(grant(), 'label', '注册起始日期'), '2025-01-01');
  change(input(grant(), 'label', '注册截止日期'), '2025-06-30');
  // Keep this grant valid across the Beijing date rollover, independent of the runner's time zone.
  const expiresOn = `${new Date().getUTCFullYear() + 1}-12-31`;
  change(input(grant(), 'label', '到期日期'), expiresOn);
  grant().props.onSubmit();
  assert.equal(fx.asked.at(-1).tone, 'danger', 'a grant to everyone registered in a window is a wide action');
  assert.deepEqual(plainOf(grants.at(-1)), {
    name: '周年',
    color: '#f1c40f',
    registered_from: '2025-01-01',
    registered_through: '2025-06-30',
    expires_on: expiresOn,
  });
  await settle();

  find(fx.render(), (node) => node.type === '@/components/Tabs:default').props.onChange('links');
  fx.render();
  assert.equal(linkReads().at(-1).args, 'account-A', 'opening 领取链接 starts its read');
  assert.equal(typeof header().props.onRefresh, 'function');
  const row = fx.data['admin-badge-links'][0];
  const expiry = linkTable()
    .props.columns.find((column) => column.key === 'expiry')
    .render(row);
  assert.equal(expiry.props.children, '链接：永久 · 徽章：2026/12/31', 'both expiries are spelled out');
  const state = linkTable()
    .props.columns.find((column) => column.key === 'state')
    .render(row);
  assert.equal(state.type, '@/components/Badge:default', 'state is a mark, not a control');

  button(actionCell(fx.render(), row), '停用').props.onClick();
  assert.equal(fx.asked.at(-1).title, '确认停用链接');
  assert.deepEqual(toggles, [[4, false]]);
  await settle();
  assert.equal(fx.data['admin-badge-links'][0].active, false);

  const refreshesBefore = fx.refreshes.length;
  const create = () => adminForm(fx.render(), '生成领取链接');
  change(input(create(), 'label', '徽章名称'), '活动');
  change(input(create(), 'label', '领取地区限制'), ' 江苏 ');
  create().props.onSubmit();
  assert.deepEqual(
    plainOf(links),
    [{ name: '活动', color: '#e74c3c', required_location: '江苏' }],
    'unset dates and messages are left out',
  );
  await settle();
  assert.deepEqual(fx.refreshes.slice(refreshesBefore), ['admin-badge-links'], 'a new link is read back into the list');
  fx.hooks.dispose();
});

test('message audit waits for an explicit query, isolates accounts and forwards cancellation', async () => {
  const calls = [];
  const fx = fixture('MessagesAuditTab', {
    adminGetAllMessages: async (...args) => {
      calls.push(args);
      return { messages: [], next: null };
    },
  });
  let tree = fx.render();
  assert.equal(fx.reads.at(-1).args, SKIP);
  assert.equal(
    find(tree, (node) => node.type === './SectionHeader:default').props.onRefresh,
    undefined,
    'before a query there is nothing to refresh — the header read the whole site once',
  );
  const searchForm = () => find(fx.render(), (node) => node.type === 'form' && node.props.role === 'search');
  const auditSearch = () => byType(fx.render(), 'SearchInput');
  assert.equal(auditSearch().props['aria-label'], '审计用户 ID');
  auditSearch().props.onChange('x');
  searchForm().props.onSubmit({ preventDefault() {} });
  assert.equal(fx.reads.at(-1).args, SKIP, 'a malformed id reads nothing');
  assert.equal(auditSearch().props.error, '请输入有效的用户 ID');
  auditSearch().props.onChange('8');
  searchForm().props.onSubmit({ preventDefault() {} });
  tree = fx.render();
  assert.equal(fx.reads.at(-1).args.userId, 8, 'Enter in the field is the search');
  const resource = fx.resources.get('admin-message-audit');
  const controller = new AbortController();
  await resource.fetch(fx.reads.at(-1).args, controller.signal);
  assert.deepEqual(plainOf(calls[0][1]), { userId: 8, limit: 50 }, 'the first page: no cursor');
  assert.equal(calls[0][2], controller.signal);
  searchForm().props.onSubmit({ preventDefault() {} });
  assert.equal(fx.refreshes.length, 1, 'repeating the submitted query refreshes it');
  button(fx.render(), '查看全站私信').props.onClick();
  fx.render();
  assert.equal(fx.reads.at(-1).args.userId, undefined);
  fx.session.token = 'account-B';
  fx.render();
  assert.equal(fx.reads.at(-1).args, SKIP);
  await assert.rejects(resource.fetch({ token: 'account-A', userId: 8 }, controller.signal), /登录状态/);
  assert.equal(calls.length, 1);
});

test('a failed page turn identifies the failed page and keeps the visible audit page number', () => {
  const snapshot = { data: { rows: [{ id: 4 }], next: 4 }, isPrevious: false, isLoading: false };
  const fx = fixture(
    'MessagesAuditTab',
    {},
    {},
    {
      modules: (deps) => ({ '@/lib/resource': { ...deps['@/lib/resource'], useResource: () => snapshot } }),
    },
  );
  button(fx.render(), '查看全站私信').props.onClick();
  find(fx.render(), (node) => node.type?.name === 'AdminPager').props.onPageChange(2);
  snapshot.isPrevious = true;
  snapshot.isLoading = true;
  assert.equal(byType(fx.render(), 'DataTable').props.paging, true);
  snapshot.isLoading = false;
  snapshot.error = new fx.errors.ApiError('http', { status: 503 });
  const tree = fx.render();
  assert.ok(find(tree, (node) => node.props?.children === '全站私信：第 1 页'));
  assert.equal(byType(tree, 'DataTable').props.error, '私信记录第 2 页加载失败');
  assert.equal(byType(tree, 'DataTable').props.paging, false);
  fx.hooks.dispose();
});

test('a retained purchase cannot be refunded during a page turn or after its failure', () => {
  const row = { id: 12, status: 'completed' };
  const snapshot = { data: { rows: [row], next: 12 }, isPrevious: false, isLoading: false };
  const fx = fixture(
    'catalogTools/PurchasesPane',
    {},
    {},
    {
      modules: (deps) => ({
        '@/lib/resource': { ...deps['@/lib/resource'], useResource: () => snapshot },
        './useCatalogMutation': { useCatalogMutation: () => ({ busy: false, uncertain: false }) },
      }),
    },
  );
  const refund = () => button(actionCell(fx.render(), row), '退款').props;
  assert.equal(refund().disabled, false);
  find(fx.render(), (node) => node.type?.name === 'AdminPager').props.onPageChange(2);
  snapshot.isPrevious = true;
  snapshot.isLoading = true;
  assert.equal(refund().disabled, true);
  snapshot.isLoading = false;
  snapshot.error = new fx.errors.ApiError('http', { status: 503 });
  assert.equal(refund().disabled, true);
  assert.equal(byType(fx.render(), 'DataTable').props.error, '消费记录第 2 页加载失败');
  fx.hooks.dispose();
});

test('badge description delete shows progress on just that row, without spinning the save action', async () => {
  const wait = deferred();
  const rows = [{ badge_name: '一' }, { badge_name: '二' }];
  const fx = fixture(
    'catalogTools/BadgeDictionaryPane',
    {},
    { 'admin-badge-dictionary': { dicts: rows, names: [] } },
    {
      modules: (deps) => {
        const catalog = { deleteBadgeDescription: () => wait.promise };
        return {
          '@/lib/api/adminCatalogTools': catalog,
          '@/lib/resources': { ...deps['@/lib/resources'], badgeDictionary: { expire() {} } },
          './useCatalogMutation': load('components/admin/catalogTools/useCatalogMutation.ts', {
            ...deps,
            '@/lib/api/adminCatalogTools': catalog,
            '@/lib/api/errors': load('lib/api/errors.ts'),
          }),
        };
      },
    },
  );
  const remove = (index) => button(actionCell(fx.render(), rows[index]), '删除').props;
  remove(0).onClick();
  assert.equal(remove(0).loading, true);
  assert.equal(remove(1).loading, false);
  assert.equal(remove(1).disabled, true);
  assert.equal(button(fx.render(), '保存简介').props.loading, false);
  wait.resolve({});
  await settle();
  assert.equal(remove(0).loading, false);
  assert.equal(remove(1).disabled, false);
  fx.hooks.dispose();
});

test('maintenance failure shows retry only, with translation moved to its own panel', () => {
  const fx = fixture(
    'OtherTab',
    {},
    {},
    {
      expand: ['RowSkeleton'],
      modules: (deps) => ({
        '@/lib/resource': {
          ...deps['@/lib/resource'],
          useResource: ({ name }) => (name === 'admin-site-status' ? { error: new Error('失败') } : { data: {} }),
        },
      }),
    },
  );
  const settings = find(fx.render(), (node) => node.props?.['aria-label'] === '站点开关');
  assert.equal(byType(settings, 'ErrorRetry').props.title, '站点状态加载失败');
  assert.ok(!byType(settings, 'ToggleSwitch'));
  const maintenance = byType(settings, 'Card');
  assert.ok(!byType(maintenance, 'Skeleton'));
  fx.hooks.dispose();
});

test('report locks survive filtering a pending row out and back in, while other rows remain independent', async () => {
  const reports = [1, 2].map((id) => ({
    id,
    status: 'pending',
    image_id: id,
    reason: 'test',
    revision: 1,
    created_at: '2026-10-01T00:00:00Z',
    updated_at: '2026-10-01T00:00:00Z',
    reporter: { id: 3, username: '测试' },
  }));
  const requests = [];
  const fx = fixture(
    'ReportsTab',
    {
      /* The write names the report's revision (`PATCH /admin/image-reports/{id}`). */
      adminHandleReport: (_, report, status) => {
        const result = deferred();
        requests.push({ id: report.id, revision: report.revision, status, ...result });
        return result.promise;
      },
    },
    { 'admin-reports': reports },
  );
  let tree = fx.render();
  fx.hooks.effects();
  const first = button(actionCell(tree, reports[0]), '处理').props.onClick();
  const search = () => find(fx.render(), (node) => node.type === '@/components/SearchInput:default');
  search().props.onChange('2');
  tree = fx.render();
  assert.equal(byType(tree, 'DataTable').props.rows.length, 1);
  search().props.onChange('');
  tree = fx.render();
  const restored = actionCell(tree, reports[0]);
  assert.equal(button(restored, '驳回').props.disabled, true);
  await button(restored, '驳回').props.onClick();
  const second = button(actionCell(tree, reports[1]), '驳回').props.onClick();
  assert.deepEqual(
    requests.map(({ id, revision, status }) => [id, revision, status]),
    [
      [1, 1, 'processed'],
      [2, 1, 'rejected'],
    ],
  );
  requests.forEach((request) => request.resolve({ applied_revision: 2 }));
  await Promise.all([first, second]);
  assert.deepEqual(
    fx.data['admin-reports'].map((report) => [report.status, report.revision]),
    [
      ['processed', 2],
      ['rejected', 2],
    ],
  );
  assert.equal(fx.refreshes.length, 2);
  fx.hooks.dispose();
});

test('team import fills the form from the account, and an obsolete answer cannot overwrite what was typed since', async () => {
  const profileReads = [];
  const fx = fixture(
    'TeamTab',
    {
      userProfileRead: (args) => {
        const result = deferred();
        profileReads.push({ args, ...result });
        return result.promise;
      },
    },
    { 'admin-team': { revision: 1, members: [] } },
    { expand: ['TeamMemberForm'] },
  );
  fx.render();
  fx.hooks.effects();
  const form = () => adminForm(fx.render(), '添加团队成员');
  change(input(form(), 'label', '关联站内用户 ID'), '5');
  button(form(), '导入资料').props.onClick();
  assert.equal(profileReads.length, 1);
  assert.equal(profileReads[0].args.id, '5');
  assert.equal(button(form(), '导入资料').props.loading, true);
  change(input(form(), 'label', '成员姓名'), '手动输入');
  assert.equal(button(form(), '导入资料').props.loading, false, 'typing over the import makes it obsolete');
  profileReads[0].resolve({ id: 5, username: '旧查询', avatar: 'old.png', role: 'admin' });
  await settle();
  assert.equal(input(form(), 'label', '成员姓名').props.value, '手动输入');
  assert.equal(fx.toasts.length, 0);

  button(form(), '导入资料').props.onClick();
  profileReads[1].resolve({ id: 5, username: '小明', avatar: '/api/v1/media/a', role: 'admin' });
  await settle();
  assert.equal(input(form(), 'label', '成员姓名').props.value, '小明');
  assert.equal(input(form(), 'label', '头衔').props.value, '管理员');
  assert.equal(
    find(form(), (node) => node.type === '@/components/Select:default' && node.props.label === '栏目').props.value,
    'manager',
  );
  assert.equal(
    input(form(), 'label', '备用头像链接').props.value,
    '',
    'a site-relative avatar is not an HTTPS address the column takes',
  );
  assert.deepEqual(fx.toasts.at(-1), ['已导入「小明」的资料', 'success']);
  button(form(), '导入资料').props.onClick();
  profileReads[2].resolve({
    id: 5,
    username: '小明',
    avatar: 'https://cdn.picpony.test/a.png',
    role: 'admin',
  });
  await settle();
  assert.equal(input(form(), 'label', '备用头像链接').props.value, 'https://cdn.picpony.test/a.png');
  profileReads.splice(2, 1);

  change(input(form(), 'label', '关联站内用户 ID'), '99');
  button(form(), '导入资料').props.onClick();
  profileReads[2].reject(new fx.errors.ApiError('http', { status: 404 }));
  await settle();
  assert.equal(
    input(form(), 'label', '关联站内用户 ID').props.error,
    '没有 ID 为 99 的用户',
    'an unknown account is said on its field',
  );

  button(form(), '导入资料').props.onClick();
  fx.hooks.dispose();
  profileReads[3].reject(new Error('late failure'));
  await settle();
  assert.equal(fx.toasts.length, 2, 'a form that has gone says nothing (the two toasts are the two imports)');
});

test('a team save refreshes the public roster after leaving its editor but cannot affect another account', async () => {
  for (const changeAccount of [false, true]) {
    const response = deferred();
    const payloads = [];
    const fx = fixture(
      'TeamTab',
      {
        addTeamMember: (_, revision, payload) => {
          payloads.push({ revision, payload });
          return response.promise;
        },
      },
      { 'admin-team': { revision: 4, members: [] } },
      { expand: ['TeamMemberForm'] },
    );
    fx.render();
    fx.hooks.effects();
    change(input(adminForm(fx.render(), '添加团队成员'), 'label', '成员姓名'), ' 新成员 ');
    adminForm(fx.render(), '添加团队成员').props.onSubmit();
    assert.deepEqual(
      plainOf(payloads),
      [
        {
          revision: 4,
          payload: {
            name: '新成员',
            role: '',
            category: 'developer',
            user_id: null,
            avatar_url: '',
            link_url: '',
            order_num: 0,
          },
        },
      ],
      'the roster revision read, no account as null and empty strings for what is not set',
    );
    fx.hooks.dispose();
    if (changeAccount) fx.session.token = 'account-B';
    response.resolve({ id: 11, applied_revision: 5 });
    await settle();
    assert.equal(fx.refreshes.includes('team-members'), !changeAccount);
    assert.equal(fx.refreshes.includes('admin-team'), !changeAccount);
    assert.equal(fx.toasts.length, 0);
  }
});

test('a member is edited under its row; binding an account links the card, an external link survives otherwise', async () => {
  const member = {
    id: 3,
    name: '老成员',
    role: '画师',
    category: 'special',
    user_id: null,
    avatar_url: '',
    link_url: 'https://example.test/me',
    order_num: 2,
    account_avatar: null,
  };
  const payloads = [];
  const ids = [];
  const fx = fixture(
    'TeamTab',
    {
      updateTeamMember: (_, _revision, id, payload) => {
        ids.push(id);
        payloads.push(payload);
        return Promise.resolve({ id });
      },
    },
    { 'admin-team': { revision: 2, members: [member] } },
  );
  fx.render();
  fx.hooks.effects();
  await iconButton(actionCell(fx.render(), member), '编辑成员 老成员').props.onClick({
    currentTarget: {},
  });
  const editor = () => expandTree(byType(fx.render(), 'DataTable').props.expandedRow(member), ['TeamMemberForm']);
  assert.equal(editor().props.id, 'team-inline-3-editor');
  change(input(editor(), 'label', '排序号'), '1.5');
  adminForm(editor()).props.onSubmit();
  assert.equal(payloads.length, 0);
  assert.equal(input(editor(), 'label', '排序号').props.error, '排序号须为 -2147483648～2147483647 的整数');
  change(input(editor(), 'label', '排序号'), '-1');
  adminForm(editor()).props.onSubmit();
  assert.equal(payloads.at(-1).link_url, 'https://example.test/me', 'no account bound: the stored link is kept');
  assert.equal(payloads.at(-1).order_num, -1);
  await settle();

  await iconButton(actionCell(fx.render(), member), '编辑成员 老成员').props.onClick({
    currentTarget: {},
  });
  change(input(editor(), 'label', '关联站内用户 ID'), '9');
  adminForm(editor()).props.onSubmit();
  assert.deepEqual(
    plainOf(payloads.at(-1)),
    {
      name: '老成员',
      role: '画师',
      category: 'special',
      user_id: 9,
      avatar_url: '',
      link_url: '',
      order_num: -1,
    },
    'a bound account links the card itself: the stored external link is dropped',
  );
  assert.deepEqual(ids, [3, 3], 'the member is the path id');
  await settle();
  assert.deepEqual(fx.toasts.at(-1), ['已保存成员「老成员」', 'success']);
  assert.ok(fx.refreshes.includes('team-members'), '/about reads the roster again');
  fx.hooks.dispose();
});

test('a shop item is refused on its own fields, saved with the item body, and edited under its row', async () => {
  const item = {
    id: 6,
    name: '改名卡',
    description: '',
    image_url: '/api/v1/media/shop-a',
    price: 30,
    stock: 4,
    active: true,
    revision: 3,
    created_at: '2026-10-01T00:00:00Z',
  };
  const payloads = [];
  const targets = [];
  const fx = fixture(
    'ShopTab',
    {
      adminSaveShopItem: (_, payload, target) => {
        payloads.push(payload);
        targets.push(target);
        return Promise.resolve({ id: target?.id ?? 7, revision: 1 });
      },
    },
    { 'admin-shop': [item] },
    { expand: ['ShopItemForm'] },
  );
  fx.render();
  fx.hooks.effects();
  const form = () => adminForm(fx.render(), '添加商品');
  change(input(form(), 'label', '价格（金币）'), '');
  change(input(form(), 'label', '库存'), '1.5');
  form().props.onSubmit();
  assert.equal(payloads.length, 0, 'a malformed number is no longer sent as 0');
  assert.equal(input(form(), 'label', '商品名称').props.error, '请填写商品名称');
  assert.equal(input(form(), 'label', '价格（金币）').props.error, '价格须为不小于 0 的整数');
  assert.equal(input(form(), 'label', '库存').props.error, '库存须为不小于 0 的整数');
  change(input(form(), 'label', '商品名称'), '头像框');
  change(input(form(), 'label', '价格（金币）'), '12');
  change(input(form(), 'label', '库存'), '0');
  form().props.onSubmit();
  assert.deepEqual(
    plainOf(payloads),
    [
      {
        name: '头像框',
        description: '',
        image_url: null,
        price: 12,
        stock: 0,
        active: true,
      },
    ],
    'no picture is null; a new item names no id',
  );
  assert.equal(targets[0], undefined);
  await settle();
  assert.deepEqual(fx.toasts.at(-1), ['已添加商品「头像框」', 'success']);
  assert.deepEqual(fx.refreshes, ['admin-shop', 'shop-items'], 'the shop page reads its list again too');

  const price = byType(fx.render(), 'DataTable')
    .props.columns.find((column) => column.key === 'price')
    .render(item);
  assert.ok(!JSON.stringify(price).includes('text-warning'), 'a price is not a severity');
  await iconButton(actionCell(fx.render(), item), '编辑商品 改名卡').props.onClick({
    currentTarget: {},
  });
  const editor = () => expandTree(byType(fx.render(), 'DataTable').props.expandedRow(item), ['ShopItemForm']);
  find(editor(), (node) => node.type === '@/components/Checkbox:default').props.onChange(false);
  adminForm(editor()).props.onSubmit();
  assert.deepEqual(plainOf(payloads.at(-1)), {
    name: '改名卡',
    description: '',
    image_url: '/api/v1/media/shop-a',
    price: 30,
    stock: 4,
    active: false,
  });
  assert.deepEqual(
    plainOf(targets.at(-1)),
    { id: 6, revision: 3 },
    'an edit names the item and the revision the list carried',
  );
  fx.hooks.dispose();
});

test('refreshing stock cannot silently rebase the open shop draft onto a new revision', () => {
  const item = {
    id: 6,
    name: '头像框',
    image_url: null,
    description: '',
    price: 5,
    stock: 4,
    active: true,
    revision: 3,
  };
  const fx = fixture(
    'ShopTab',
    { adminSaveShopItem: () => assert.fail('a stale form must not save') },
    { 'admin-shop': [item] },
  );
  iconButton(actionCell(fx.render(), item), '编辑商品 头像框').props.onClick({ currentTarget: {} });
  const editor = () => expandTree(byType(fx.render(), 'DataTable').props.expandedRow(item), ['ShopItemForm']);
  change(input(editor(), 'label', '商品名称'), '未保存');
  fx.data['admin-shop'] = [{ ...item, revision: 4, stock: 9 }];
  assert.equal(input(editor(), 'label', '商品名称').props.value, '未保存');
  assert.equal(button(editor(), '保存修改').props.disabled, true);
  adminForm(editor()).props.onSubmit();
  fx.hooks.dispose();
});

async function openGlossary(fx) {
  fx.render();
  fx.hooks.effects();
  await flush();
  return fx.render();
}
const glossaryTags = [1, 2].map((id) => ({
  id,
  en: `tag-${id}`,
  cn: id === 1 ? '标签' : '未翻译',
  category: 'general',
  search_count: 0,
  description: '',
  aliases: [],
  restricted: true,
  revision: 1,
}));
/* `GET /editor/dictionary/feedback` rows. */
const feedbackRow = (id, tag, content) => ({
  revision: 4,
  id,
  user_id: 3,
  username: '访客',
  tag,
  content,
  status: 'pending',
  handled_by: null,
  handler_username: null,
  handled_at: null,
  created_at: '2026-10-01T00:00:00Z',
});
const glossaryData = (tags = glossaryTags) => ({
  'admin-dictionary': {
    tags,
    total: tags.length,
    stats: { total: 10, translated: 4, leaderboard: [] },
  },
});
const dialog = (tree, name) => find(tree, (node) => node.type === `./${name}:default`);

test('a new tag is checked against the dictionary, and a confirmed save clears tag lookups once', async () => {
  const saves = [];
  let exists = true;
  const fx = fixture(
    'glossary/GlossaryTab',
    {
      checkTagExists: async () => exists,
      saveDictionaryTag: (_, payload) => {
        const result = deferred();
        saves.push({ payload, ...result });
        return result.promise;
      },
    },
    glossaryData(),
  );
  fx.dictionaryCache.set('missing-tag', null);
  let tree = await openGlossary(fx);
  button(tree, '添加新标签').props.onClick();
  assert.equal(dialog(fx.render(), 'CreateTagDialog').props.open, true);
  const form = {
    en: ' Missing-Tag ',
    translations: '缺失, 别名',
    category: 'general',
    search_count: 3,
    description: '',
  };
  dialog(fx.render(), 'CreateTagDialog').props.onSave(form);
  await settle();
  assert.equal(saves.length, 0, 'a tag the dictionary holds is not written again');
  assert.equal(dialog(fx.render(), 'CreateTagDialog').props.duplicate, 'missing-tag', 'and the field says so');

  exists = false;
  dialog(fx.render(), 'CreateTagDialog').props.onSave(form);
  await settle();
  assert.deepEqual(
    plainOf(saves[0].payload),
    {
      en: 'missing-tag',
      cn: '缺失',
      aliases: ['别名'],
      category: 'general',
      search_count: 3,
      description: '',
      restricted: false,
    },
    'a new tag names no id and no revision',
  );
  saves[0].reject(new fx.errors.ApiError('http', { status: 400, serverMessage: '保存被拒绝' }));
  await settle();
  assert.equal(fx.dictionaryCache.size, 1, 'a rejected save leaves the lookups alone');
  assert.equal(dialog(fx.render(), 'CreateTagDialog').props.open, true);
  dialog(fx.render(), 'CreateTagDialog').props.onSave(form);
  await settle();
  saves[1].resolve({ id: 3, revision: 1 });
  await settle();
  assert.equal(fx.dictionaryCache.size, 0, 'cached misses are stale once the tag exists');
  assert.equal(fx.refreshes.filter((name) => name === 'dictionary-tag').length, 1);
  assert.equal(dialog(fx.render(), 'CreateTagDialog').props.open, false);
  assert.deepEqual(fx.toasts.at(-1), ['已添加标签「missing-tag」', 'success']);
  fx.hooks.dispose();
});

test('an edit carries the row flags through, writes an untranslated name as empty, and reads the list again after closing', async () => {
  const saves = [];
  const fx = fixture(
    'glossary/GlossaryTab',
    {
      saveDictionaryTag: (_, payload) => {
        saves.push(payload);
        return Promise.resolve({ id: payload.id, revision: 2 });
      },
    },
    glossaryData(),
  );
  let tree = await openGlossary(fx);
  await iconButton(actionCell(tree, glossaryTags[0]), '编辑标签 tag-1').props.onClick({
    currentTarget: {},
  });
  const editor = () => byType(fx.render(), 'DataTable').props.expandedRow(glossaryTags[0]);
  assert.equal(editor().type.name, 'TagEditor');
  editor().props.onSave({
    id: 1,
    revision: 1,
    en: 'tag-1',
    cn: '未翻译',
    aliases: [],
    category: 'general',
    search_count: 0,
    description: '',
    restricted: true,
  });
  await settle();
  assert.equal(saves.length, 1);
  assert.equal(saves[0].revision, 1, 'an edit names the revision the row was read at');
  assert.equal(editor().props.closing, true);
  assert.equal(fx.data['admin-dictionary'].tags[0].cn, '未翻译', 'the row shows what was saved at once');
  assert.equal(fx.data['admin-dictionary'].tags[0].revision, 2, 'with the revision the save answered');
  const before = fx.refreshes.filter((name) => name === 'admin-dictionary').length;
  editor().props.onExitComplete();
  assert.equal(
    fx.refreshes.filter((name) => name === 'admin-dictionary').length,
    before + 1,
    'and is read again once the editor has gone',
  );
  fx.hooks.dispose();
});

test('the editor sends the tag body: the restricted mark kept, no translation is 未翻译', () => {
  const model = load('components/admin/glossary/model.ts', plainModules);
  const tag = {
    id: 7,
    en: 'pony',
    cn: '未翻译',
    aliases: [],
    category: 'species',
    search_count: 5,
    description: '',
    restricted: true,
    revision: 4,
  };
  const form = model.tagFormOf(tag);
  assert.equal(form.translations, '', '未翻译 is no translation, not a name');
  for (const cn of ['未翻译', '']) {
    const row = { ...tag, cn, aliases: ['晴日', '晴，天'] };
    const saved = model.tagSavePayload({ ...model.tagFormOf(row), description: '新简介' }, row);
    assert.deepEqual(plainOf(saved.aliases), row.aliases);
    assert.equal(saved.cn, '未翻译');
  }
  assert.deepEqual(plainOf(model.tagSavePayload({ ...form, translations: '小马，马 , 小马' }, tag)), {
    en: 'pony',
    cn: '小马',
    aliases: ['马'],
    category: 'species',
    search_count: 5,
    description: '',
    restricted: true,
    id: 7,
    revision: 4,
  });
  assert.equal(model.tagSavePayload(form, tag).cn, '未翻译', 'the backend refuses an empty cn');
  assert.equal(
    model.exportText([tag, { ...tag, en: 'zebra', cn: '斑马', aliases: ['马'] }]),
    '# pony =\nzebra = 斑马, 马',
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(model.parseImport(model.exportText([{ ...tag, cn: '小马', aliases: ['马'] }])).tasks)),
    [
      {
        en: 'pony',
        cn: '小马',
        aliases: ['马'],
        category: 'general',
        search_count: 0,
        description: '',
        sourceIndex: 1,
      },
    ],
    'an export imports again',
  );
  assert.equal(model.historyTime('2026-09-30T16:30:00Z'), '2026/10/01 00:30', 'history times are RFC 3339');
  for (const [en, cn, aliases] of [
    ['a=b', '甲', []],
    ['#pony', '井号', []],
    ['a', '甲，乙', ['丙,丁', '引号"']],
    ['line', '多\n行', []],
  ]) {
    const text = model.exportText([{ ...tag, en, cn, aliases }]);
    const result = model.parseImport(text).tasks[0];
    assert.deepEqual([result.en, result.cn, plainOf(result.aliases)], [en, cn, aliases]);
  }
  assert.equal(model.parseImport('#!picpony-v1 [bad').skipped, 1);
  assert.equal(model.pageSizeOf('150'), 150);
  assert.equal(model.pageSizeOf('15'), 100);
});

for (const operation of ['import', 'delete', 'sync']) {
  test(`glossary bulk ${operation} is one write and invalidates tag lookups once`, async () => {
    const writes = [];
    const answer =
      (body) =>
      (...args) => {
        writes.push(args.slice(1));
        return Promise.resolve(body);
      };
    const fx = fixture(
      'glossary/GlossaryTab',
      {
        batchImportDictionaryTags: answer({
          created: 2,
          skipped: 0,
          failed: 0,
          failedIndices: [],
          uncertainIndices: [],
        }),
      },
      glossaryData(),
    );
    fx.dictionaryCache.set('missing-tag', null);
    let tree = await openGlossary(fx);
    if (operation === 'import') {
      dialog(tree, 'BatchImportDialog').props.onImport([
        { en: 'tag-one', cn: '标签一', aliases: [], category: 'general', search_count: 0, description: '' },
        { en: 'tag-two', cn: '标签二', aliases: [], category: 'general', search_count: 0, description: '' },
      ]);
      assert.equal(fx.asked.at(-1).title, '确认批量导入');
      await settle();
      assert.deepEqual(fx.toasts.at(-1), ['已导入 2 个标签', 'success']);
    } else if (operation === 'delete') {
      iconButton(actionCell(tree, glossaryTags[0]), '编辑标签 tag-1').props.onClick({ currentTarget: {} });
      const editor = () => byType(fx.render(), 'DataTable').props.expandedRow(glossaryTags[0]);
      editor().props.onDirtyChange(true);
      find(tree, (node) => node.props?.label === '全选本页标签').props.onChange(true);
      const menu = find(fx.render(), (n) => n.props?.['aria-label'] === '更多批量操作' && n.props.onSelect);
      menu.props.onSelect('delete');
      assert.equal(fx.asked.at(-1).title, '确认放弃修改');
      assert.equal(editor(), null, 'an open draft cannot silently follow a batch');
      const props = dialog(fx.render(), 'BatchDialog').props;
      const batch = fixture('glossary/BatchDialog', {
        previewDictionaryBatch: async (_, plan) => {
          assert.deepEqual(plainOf(plan.items), [
            { id: 1, expected_revision: 1 },
            { id: 2, expected_revision: 1 },
          ]);
          return {
            batch_id: 'delete-preview',
            rows: props.rows.map((row) => ({ id: row.id, status: 'changed', before: row, after: null })),
            summary: { changed: 2, unchanged: 0, conflicts: 0, denied: 0 },
          };
        },
        commitDictionaryBatch: answer({ batch_id: 'delete-preview', changed: 2 }),
      });
      Object.assign(batch.viewer, props);
      const footer = () => byType(batch.render(), 'Modal').props.footer;
      button(footer(), '预览删除').props.onClick();
      await settle();
      assert.equal(writes.length, 0);
      assert.equal(button(footer(), '确认删除').props.disabled, true);
      byType(batch.render(), 'Checkbox').props.onChange(true);
      button(footer(), '确认删除').props.onClick();
      await settle();
      assert.deepEqual(writes, [['delete-preview']]);
      assert.equal(button(fx.render(), '批量编辑'), undefined, 'the selection is gone with the rows');
      batch.hooks.dispose();
      assert.equal(editor(), null, 'a deleted row no longer owns a draft or a discard prompt');
    } else {
      dialog(tree, 'SyncDialog').props.onFinished({
        created: 2,
        skipped: 3,
        failedTags: 0,
        failedPages: 0,
        stopped: false,
      });
      assert.deepEqual(fx.toasts.at(-1), ['已同步：新增 2 个，跳过 3 个', 'success']);
    }
    if (operation !== 'sync') assert.equal(writes.length, 1);
    assert.equal(fx.dictionaryCache.size, 0);
    assert.equal(fx.refreshes.filter((name) => name === 'dictionary-tag').length, 1);
    assert.ok(fx.refreshes.includes('admin-dictionary'), 'the list is read again');
    fx.hooks.dispose();
  });
}

test('P6-O7: batches keep selected names and original revisions across pages', async () => {
  const fx = fixture('glossary/GlossaryTab', {}, glossaryData());
  const page = fx.data['admin-dictionary'];
  page.total = 101;
  const first = await openGlossary(fx);
  const select = (tree, tag) =>
    byType(tree, 'DataTable')
      .props.columns.find((column) => column.key === 'select')
      .render(tag)
      .props.onChange(true);
  select(first, page.tags[0]);
  byType(fx.render(), 'Pagination').props.onPageChange(2);
  page.tags = [{ ...page.tags[0], id: 101, en: 'tag-101' }];
  select(fx.render(), page.tags[0]);
  button(fx.render(), '查看已选').props.onClick();
  const props = dialog(fx.render(), 'BatchDialog').props;
  assert.deepEqual(plainOf(props.rows.map((r) => [r.id, r.en, r.revision])), [
    [1, 'tag-1', 1],
    [101, 'tag-101', 1],
  ]);
  assert.equal(props.visible.has(1), false);
  assert.equal(props.visible.has(101), true);
  props.onRemove([1]);
  assert.deepEqual(plainOf(dialog(fx.render(), 'BatchDialog').props.rows.map((r) => r.id)), [101]);
  fx.hooks.dispose();
});

function exportFixture(api, snapshot, resume = 'job') {
  const closed = [];
  const fx = fixture(
    'glossary/DictionaryExportDialog',
    api,
    {},
    {
      modules(deps) {
        const errors = load('lib/api/errors.ts');
        const catalog = load('lib/api/adminCatalogTools.ts', { ...deps, './errors': errors });
        return {
          '@/lib/api/adminCatalogTools': catalog,
          '../catalogTools/useCatalogMutation': load('components/admin/catalogTools/useCatalogMutation.ts', {
            ...deps,
            '@/lib/api/errors': errors,
            '@/lib/api/adminCatalogTools': catalog,
          }),
          '@/lib/resource': {
            ...deps['@/lib/resource'],
            useResource: (_, args) => ({
              ...(args === SKIP ? {} : snapshot),
              refresh: () => {
                snapshot.refreshes = (snapshot.refreshes ?? 0) + 1;
              },
            }),
          },
        };
      },
    },
  );
  Object.assign(fx.viewer, { open: true, filters: {}, mode: 'filtered', resume, onClose: (id) => closed.push(id) });
  const footer = () => byType(fx.render(), 'Modal').props.footer;
  return { fx, footer, closed };
}

test('glossary export keeps a retrievable job on read failure, without replaying POST', async () => {
  const snapshot = { error: new Error() };
  const { fx, footer, closed } = exportFixture({}, snapshot);
  assert.equal(button(footer(), '关闭').props.disabled, false);
  assert.equal(button(footer(), '创建后台导出'), undefined);
  byType(fx.render(), 'ErrorRetry').props.onRetry();
  assert.equal(snapshot.refreshes, 1);
  button(footer(), '关闭').props.onClick();
  assert.deepEqual(closed, ['job']);
  fx.hooks.dispose();
});

test('glossary export cancellation uses one refresh and disables repeated cancellation', async () => {
  const snapshot = { data: { id: 'job', state: 'running', processed: 0, total: null } };
  let calls = 0;
  const { fx, footer } = exportFixture(
    {
      cancelDictionaryExport: async () => {
        calls++;
        return { state: 'running', cancel_requested: true };
      },
    },
    snapshot,
  );
  const cancel = button(footer(), '安全取消').props;
  fx.hooks.effects();
  cancel.onClick();
  cancel.onClick();
  await settle();
  assert.equal(calls, 1);
  assert.equal(snapshot.refreshes, 1);
  assert.equal(button(footer(), '安全取消').props.disabled, true);
  fx.hooks.dispose();
});

test('glossary export guards empty jobs and aborts downloads when the owner leaves', async () => {
  const wait = deferred();
  let args;
  const snapshot = { data: { id: 'job', state: 'completed', total: 0, size_bytes: 0 } };
  const { fx, footer } = exportFixture(
    {
      downloadDictionaryExport: (...call) => {
        args = call;
        return wait.promise;
      },
    },
    snapshot,
  );
  assert.equal(button(footer(), '下载 JSONL'), undefined);
  assert.equal(byType(fx.render(), 'EmptyState').props.title, '没有符合筛选条件的词条');
  fx.hooks.effects();
  Object.assign(snapshot.data, { total: 1, size_bytes: 31 });
  button(footer(), '下载 JSONL').props.onClick();
  assert.equal(args[4], 31);
  assert.equal(args[3].aborted, false);
  fx.hooks.dispose();
  assert.equal(args[3].aborted, true);
  wait.resolve(31);
  await settle();
  assert.deepEqual(fx.toasts, []);
});

test('glossary export holds an unknown creation receipt instead of offering a blind retry', async () => {
  let attempts = 0;
  const { fx, footer } = exportFixture(
    {
      createDictionaryExport: async () => {
        attempts++;
        return {};
      },
    },
    {},
    null,
  );
  const create = () => button(footer(), '创建后台导出').props;
  create().onClick();
  await settle();
  assert.equal(create().disabled, true);
  create().onClick();
  await settle();
  assert.equal(attempts, 1);
  fx.hooks.dispose();
});

test('glossary source publication locks stale decisions and observes its own completed job after close', async () => {
  const job = { id: 'publish', state: 'preview', mine: true, kind: 'tags', size: 42 };
  let refreshes = 0;
  const decided = [];
  const fx = fixture(
    'glossary/SourceDialog',
    {
      sourceDecision: async (_, id, action) => {
        decided.push(action);
        return { id };
      },
    },
    { 'admin-dictionary-source-jobs': { jobs: [job] } },
  );
  Object.assign(fx.viewer, {
    open: true,
    publication: null,
    onWatch: (id) => {
      fx.viewer.publication = id;
    },
    onPublished: () => {
      refreshes++;
    },
  });
  const publish = () => button(byType(fx.render(), 'Modal').props.footer, '确认发布').props;
  publish().onClick();
  await settle();
  assert.deepEqual(decided, ['publish']);
  assert.equal(publish().disabled, true);
  fx.viewer.open = false;
  fx.data['admin-dictionary-source-jobs'] = {
    jobs: [
      { ...job, id: 'next', state: 'cancelled' },
      { ...job, state: 'completed' },
    ],
  };
  fx.render();
  fx.hooks.effects();
  assert.equal(refreshes, 1);
  assert.equal(fx.viewer.publication, null);
  fx.hooks.dispose();
});

test('glossary delete refreshes stale revisions without repeating the deletion', async () => {
  const sent = [];
  const fx = fixture(
    'glossary/GlossaryTab',
    {
      deleteDictionaryTag: async (_, id, revision) => {
        sent.push([id, revision]);
        throw new fx.errors.ApiError('http', { status: 409, serverMessage: '标签已更新' });
      },
    },
    glossaryData(),
  );
  const tree = await openGlossary(fx);
  iconButton(actionCell(tree, glossaryTags[0]), '删除标签 tag-1').props.onClick();
  await settle();
  assert.deepEqual(sent, [[1, 1]]);
  assert.ok(fx.refreshes.includes('admin-dictionary'));
  assert.ok(fx.refreshes.includes('admin-dictionary-duplicates'));
  assert.equal(fx.toasts.at(-1)[1], 'error');
  fx.hooks.dispose();
});

test('glossary import stops new requests when the dialog owner leaves', async () => {
  const wait = deferred();
  let stillCurrent;
  const fx = fixture(
    'glossary/GlossaryTab',
    {
      batchImportDictionaryTags: (_, tasks, current) => {
        stillCurrent = current;
        return wait.promise;
      },
    },
    glossaryData(),
  );
  const tree = await openGlossary(fx);
  dialog(tree, 'BatchImportDialog').props.onImport([{ en: 'a' }, { en: 'b' }]);
  await flush();
  assert.equal(stillCurrent(), true);
  fx.hooks.dispose();
  assert.equal(stillCurrent(), false);
  wait.resolve({ created: 1, skipped: 0, failed: 0, remaining: 1, stopped: true, uncertainIndices: [] });
  await settle();
  assert.ok(fx.refreshes.includes('admin-dictionary'));
  assert.deepEqual(fx.toasts, []);
});

test('a bulk write confirmed after leaving the glossary still invalidates lookup caches', async () => {
  const response = deferred();
  const fx = fixture('glossary/GlossaryTab', { batchImportDictionaryTags: () => response.promise }, glossaryData());
  const tree = await openGlossary(fx);
  dialog(tree, 'BatchImportDialog').props.onImport([
    { en: 'new-tag', cn: '新词', aliases: [], category: 'general', search_count: 0, description: '' },
  ]);
  await flush();
  fx.hooks.dispose();
  fx.dictionaryCache.set('new-tag', null);
  response.resolve({ created: 1, skipped: 0, failed: 0 });
  await settle();
  assert.equal(fx.dictionaryCache.has('new-tag'), false);
  assert.equal(fx.toasts.length, 0, 'an unmounted editor does not show a completion toast');
});

test('handling a feedback opens its tag under its row, and saving the tag closes the feedback', async () => {
  const handled = [];
  const fx = fixture(
    'glossary/GlossaryTab',
    {
      saveDictionaryTag: (_, payload) => {
        handled.push(payload.feedback);
        return Promise.resolve({ id: payload.id, revision: 2 });
      },
      handleTagFeedback: (...args) => {
        handled.push(args.slice(1));
        return Promise.resolve({ id: args[1], status: args[2] });
      },
    },
    glossaryData(),
  );
  await openGlossary(fx);
  const feedback = feedbackRow(31, 'TAG-2', '缺少翻译\n建议的正确翻译：标签二');
  dialog(fx.render(), 'FeedbackDialog').props.onHandle(feedback);
  assert.equal(find(fx.render(), (node) => node.type === '@/components/SearchInput:default').props.value, 'TAG-2');
  fx.hooks.effects();
  await new Promise((resolve) => setTimeout(resolve, 450));
  fx.viewer.active = false;
  const expanded = () => byType(fx.render(), 'DataTable').props.expandedRow(glossaryTags[1]);
  assert.equal(expanded(), null, 'a late read cannot open an editor on another section');
  fx.viewer.active = true;
  const editor = expanded();
  assert.equal(editor?.type.name, 'TagEditor', 'the filtered list opens the tag the feedback names');
  assert.equal(editor.props.workOrder.id, 31);
  editor.props.onSave({
    id: 2,
    revision: 1,
    en: 'tag-2',
    cn: '标签二',
    aliases: [],
    category: 'general',
    search_count: 0,
    description: '',
    restricted: true,
  });
  await settle();
  assert.deepEqual(
    plainOf(handled),
    [{ id: 31, expected_revision: 4, note: '' }],
    'one linked write, no second review request',
  );
  assert.ok(fx.refreshes.includes('admin-tag-feedback'), 'the queue reads again');
  fx.hooks.dispose();
});

test('a malformed admin list fails its own tab with a named message, never the whole console', () => {
  const fx = fixture();
  const { ApiError } = fx.errors;
  /* One shared read, two panels' views of it: a view that cannot read its field fails that panel alone. */
  const resource = fx.queries.defineAdminQuery('users', async () => ({ rows: [] }));
  fx.data['admin-users'] = { rows: [{ id: 1, username: 'a' }], stats: 'broken' };
  const strict = (source) => {
    if (!Array.isArray(source.stats)) throw new ApiError('invalid', { message: '统计加载失败' });
    return source.stats;
  };
  const names = fx.queries.derived((source) => source.rows.map((row) => row.username));
  const broken = fx.hooks.render(() => fx.queries.useAdminSelect(resource, fx.session.token, strict));
  assert.equal(broken.data, undefined);
  assert.equal(broken.error, '统计加载失败');
  assert.equal(broken.loading, false, 'a failed view is not a skeleton forever');
  const fine = fx.hooks.render(() => fx.queries.useAdminSelect(resource, fx.session.token, names));
  assert.deepEqual(plainOf(fine.data), ['a']);
  assert.equal(fine.error, undefined, 'the other panel on the same read is unaffected');
  /* Signed out: nothing is read and nothing is loading. */
  const out = fx.hooks.render(() => fx.queries.useAdminSelect(resource, '', names));
  assert.equal(out.data, undefined);
  assert.equal(out.loading, false);
});

test('leaving during a new tag existence read never sends the following save', async () => {
  const checked = deferred();
  let writes = 0;
  const fx = fixture(
    'glossary/GlossaryTab',
    {
      checkTagExists: () => checked.promise,
      saveDictionaryTag: async () => {
        writes++;
        return { id: 9, revision: 1 };
      },
    },
    glossaryData(),
  );
  await openGlossary(fx);
  dialog(fx.render(), 'CreateTagDialog').props.onSave({
    en: 'pony',
    translations: '',
    category: 'general',
    search_count: 0,
    description: '',
  });
  fx.hooks.dispose();
  checked.resolve(false);
  await settle();
  assert.equal(writes, 0);
  assert.equal(fx.toasts.length, 0);
});

test('role choices preserve current values and restrict self, administrator and founder changes', () => {
  const rules = load('components/admin/users/rules.ts', plainModules);
  const founder = { id: 2, role: 'super_admin' };
  assert.ok(rules.roleChoice(founder, founder).locked);
  assert.ok(rules.roleChoice(founder, { id: 3, role: 'super_admin' }).locked);
  assert.ok(rules.roleChoice({ id: 4, role: 'admin' }, { id: 5, role: 'admin' }).locked);
  assert.equal(rules.roleChoice({ id: 1, role: 'super_admin' }, founder).locked, null);
  const ordinary = rules.roleChoice({ id: 4, role: 'admin' }, { id: 5, role: 'user' });
  assert.equal(
    ordinary.options.some((option) => option.value === 'admin'),
    false,
  );
  const initial = rules.initialUserForm({ id: 5, username: 'Name', role: 'user', gender: '男' });
  assert.equal(initial.gender, '男');
  assert.equal(rules.userUpdatePayload({ id: 5, username: 'Name', role: 'user', gender: '男' }, initial, true), null);
});

test('a long unpaged response renders one page and resets pagination when its filter changes', () => {
  const fx = fixture(
    'WealthTab',
    {},
    {
      'admin-users': usersOf(
        Array.from({ length: 120 }, (_, i) => ({
          id: i + 1,
          username: `user-${i}`,
          experience: 0,
          coins: 0,
        })),
      ),
    },
  );
  let tree = fx.render();
  assert.equal(byType(tree, 'DataTable').props.rows.length, 50);
  const pager = find(tree, (node) => node.type?.name === 'AdminPager');
  pager.props.onPageChange(3);
  tree = fx.render();
  assert.equal(byType(tree, 'DataTable').props.rows[0].id, 101);
  byType(tree, 'SearchInput').props.onChange('user-1');
  tree = fx.render();
  assert.equal(find(tree, (node) => node.type?.name === 'AdminPager').props.page, 1);
  fx.hooks.dispose();
});

test('glossary bulk toasts say each count that is not zero, and a partial import keeps its dialog', async () => {
  const imports = [];
  const fx = fixture(
    'glossary/GlossaryTab',
    {
      batchImportDictionaryTags: async () => {
        imports.push(1);
        return imports.length === 1
          ? { created: 2, skipped: 1, failed: 1, failedIndices: [3], uncertainIndices: [] }
          : { created: 1, skipped: 0, failed: 0, failedIndices: [], uncertainIndices: [] };
      },
    },
    glossaryData(),
  );
  const tree = await openGlossary(fx);
  const task = {
    en: 'new-tag',
    cn: '新词',
    aliases: [],
    category: 'general',
    search_count: 0,
    description: '',
  };
  find(
    tree,
    (node) => node.type === '@/components/Menu:default' && node.props['aria-label'] === '词库工具',
  ).props.onSelect('import');
  assert.equal(dialog(fx.render(), 'BatchImportDialog').props.open, true);
  dialog(fx.render(), 'BatchImportDialog').props.onImport([task]);
  await settle();
  assert.deepEqual(fx.toasts.at(-1), ['已导入 2 个标签，跳过 1 个已有的标签，1 个导入失败', 'warning']);
  assert.equal(
    dialog(fx.render(), 'BatchImportDialog').props.open,
    true,
    'what failed is still in the dialog to retry',
  );
  dialog(fx.render(), 'BatchImportDialog').props.onImport([task]);
  await settle();
  assert.deepEqual(fx.toasts.at(-1), ['已导入 1 个标签', 'success']);
  assert.equal(dialog(fx.render(), 'BatchImportDialog').props.open, false);
  fx.hooks.dispose();
});

// ---------------------------------------------------------------------------------------------
// Review part 6 (`part6-review.md`): regressions that need this file's panel harness. The pure and
// route-level cases are in `adminConsole.test.mjs`.
// ---------------------------------------------------------------------------------------------

test('review P6-F2: a feedback closes only when its own tag is saved, never on a neighbour or an unrelated add', async () => {
  const handled = [];
  const fx = fixture(
    'glossary/GlossaryTab',
    {
      saveDictionaryTag: (_, payload) => {
        if (payload.feedback) handled.push(payload.feedback);
        return Promise.resolve({ id: payload.id ?? 9, revision: 2 });
      },
      checkTagExists: async () => false,
      handleTagFeedback: (...args) => {
        handled.push(args.slice(1));
        return Promise.resolve({ id: args[1], status: args[2] });
      },
    },
    glossaryData(),
  );
  await openGlossary(fx);
  const feedback = feedbackRow(31, 'TAG-2', '建议的正确翻译：标签二');
  dialog(fx.render(), 'FeedbackDialog').props.onHandle(feedback);
  fx.hooks.effects();
  await new Promise((resolve) => setTimeout(resolve, 450));
  /* The search the feedback opened (a substring match) also lists tag-1; the operator saves that one. */
  await iconButton(actionCell(fx.render(), glossaryTags[0]), '编辑标签 tag-1').props.onClick({
    currentTarget: {},
  });
  const neighbour = byType(fx.render(), 'DataTable').props.expandedRow(glossaryTags[0]);
  assert.equal(neighbour.props.workOrder, null, 'the neighbour does not offer the feedback');
  neighbour.props.onSave({
    id: 1,
    revision: 1,
    en: 'tag-1',
    cn: '标签',
    aliases: [],
    category: 'general',
    search_count: 0,
    description: '改了简介',
    restricted: true,
  });
  await settle();
  assert.deepEqual(handled, [], 'saving another tag leaves the feedback pending');

  neighbour.props.onExitComplete();
  /* Nor does adding an unrelated tag through 添加新标签. */
  button(fx.render(), '添加新标签').props.onClick();
  assert.equal(dialog(fx.render(), 'CreateTagDialog').props.workOrder, null, 'an unprefilled add is not the feedback');
  dialog(fx.render(), 'CreateTagDialog').props.onSave({
    en: 'other-tag',
    translations: '别的',
    category: 'general',
    search_count: 0,
    description: '',
  });
  await settle();
  assert.deepEqual(handled, [], 'adding another tag leaves the feedback pending');

  /* Opening that spelling again must not revive a detached order. */
  const own =
    byType(fx.render(), 'DataTable').props.expandedRow(glossaryTags[1]) ??
    (await iconButton(actionCell(fx.render(), glossaryTags[1]), '编辑标签 tag-2').props.onClick({
      currentTarget: {},
    }),
    byType(fx.render(), 'DataTable').props.expandedRow(glossaryTags[1]));
  own.props.onSave({
    id: 2,
    revision: 1,
    en: 'tag-2',
    cn: '标签二',
    aliases: [],
    category: 'general',
    search_count: 0,
    description: '',
    restricted: true,
  });
  await settle();
  assert.deepEqual(plainOf(handled), []);
  fx.hooks.dispose();
});

test('review P6-F4: the user editor holds a changed API key to the shared 20-character rule, and lets an unbind through', async () => {
  /* The stored key is never readable: the account says only that one is bound, and its hint. */
  const user = {
    id: 7,
    username: 'Alice',
    email: 'a@example.test',
    role: 'user',
    is_banned: false,
  };
  const detail = detailOf({
    ...user,
    upstream_credential: { revision: 2, has_key: true, key_hint: 'legacy…', state: 'verified' },
  });
  const requests = [];
  const fx = fixture(
    'UsersTab',
    {
      adminUpdateUser: (_, _account, changes) => {
        requests.push(changes);
        return new Promise(() => {});
      },
    },
    { 'admin-users': usersOf([user]), 'admin-user-detail': detail },
  );
  fx.render();
  fx.hooks.effects();
  await iconButton(actionCell(fx.render(), user), '编辑用户 Alice').props.onClick({
    currentTarget: {},
  });
  const editor = () => {
    const table = byType(fx.render(), 'DataTable');
    return expandTree(table.props.expandedRow(user), ['UserEditor']);
  };
  /* An untouched legacy key is not re-validated: the account stays editable. */
  change(input(editor(), 'id', 'users-inline-7-username'), 'Alicia');
  adminForm(editor()).props.onSubmit();
  assert.deepEqual(plainOf(requests.at(-1)), { username: 'Alicia' });
  requests.length = 0;
  fx.hooks.dispose();

  const fx2 = fixture(
    'UsersTab',
    {
      adminUpdateUser: (_, _account, changes) => {
        requests.push(changes);
        return new Promise(() => {});
      },
    },
    { 'admin-users': usersOf([user]), 'admin-user-detail': detail },
  );
  fx2.render();
  fx2.hooks.effects();
  await iconButton(actionCell(fx2.render(), user), '编辑用户 Alice').props.onClick({
    currentTarget: {},
  });
  const editor2 = () => expandTree(byType(fx2.render(), 'DataTable').props.expandedRow(user), ['UserEditor']);
  for (const bad of ['abcdefghij+lmnopqrst', 'abcdefghij.lmnopqrst', 'short', 'abcdefghijklmnopqrstu']) {
    change(input(editor2(), 'id', 'users-inline-7-api-key'), bad);
    adminForm(editor2()).props.onSubmit();
    assert.equal(requests.length, 0, `${bad} is refused before sending`);
    assert.match(input(editor2(), 'id', 'users-inline-7-api-key').props.error, /20 位/);
  }
  change(input(editor2(), 'id', 'users-inline-7-api-key'), 'aB3_-aB3_-aB3_-aB3_-');
  adminForm(editor2()).props.onSubmit();
  assert.deepEqual(plainOf(requests.at(-1)), { apiKey: 'aB3_-aB3_-aB3_-aB3_-' });
  fx2.hooks.dispose();

  /* Unbinding sends `apiKey: null` (`DELETE …/upstream-credential`), whatever the field held. */
  requests.length = 0;
  const fx3 = fixture(
    'UsersTab',
    {
      adminUpdateUser: (_, _account, changes) => {
        requests.push(changes);
        return new Promise(() => {});
      },
    },
    { 'admin-users': usersOf([user]), 'admin-user-detail': detail },
  );
  fx3.render();
  fx3.hooks.effects();
  await iconButton(actionCell(fx3.render(), user), '编辑用户 Alice').props.onClick({
    currentTarget: {},
  });
  const editor3 = () => expandTree(byType(fx3.render(), 'DataTable').props.expandedRow(user), ['UserEditor']);
  find(
    editor3(),
    (node) => node.type === '@/components/Checkbox:default' && node.props.label === '解除该用户的 API Key 绑定',
  ).props.onChange(true);
  adminForm(editor3()).props.onSubmit();
  assert.deepEqual(plainOf(requests), [{ apiKey: null }]);
  fx3.hooks.dispose();
});

test('review P6-F5: a server-paged list moves off a page it no longer has', async () => {
  /* Cursor lists: page 1 says where page 2 starts (`next_cursor`), and page 2 is read `before` it. */
  const fx = fixture(
    'NotificationsTab',
    {},
    {
      'admin-notifications': {
        rows: [
          {
            id: 21,
            recipient_id: null,
            username: null,
            kind: 'system',
            title: 't',
            content: 'c',
            important: false,
            created_at: '2026-10-01T00:00:00Z',
          },
        ],
        next: 21,
      },
    },
  );
  const reads = () => fx.reads.filter((read) => read.name === 'admin-notifications' && read.args !== SKIP);
  fx.render();
  fx.hooks.effects();
  const pager = () => find(fx.render(), (node) => node.type?.name === 'AdminPager');
  assert.equal(pager().props.totalPages, 2, 'a next cursor offers the next page');
  pager().props.onPageChange(2);
  fx.render();
  assert.equal(reads().at(-1).args.before, 21);
  /* The last notice on page 2 is deleted: the re-read answers an empty page. */
  fx.data['admin-notifications'] = { rows: [], next: null };
  fx.render();
  assert.equal(reads().at(-1).args.before, undefined);
  assert.equal(pager().props.page, 1);
  fx.hooks.dispose();

  const row = {
    id: 9,
    user_id: 3,
    username: 'u',
    tag: 'a',
    content: 'x',
    status: 'pending',
    handled_by: null,
    handler_username: null,
    handled_at: null,
    created_at: '2026-10-01T00:00:00Z',
  };
  const feedback = fixture(
    'glossary/FeedbackDialog',
    {},
    {
      'admin-tag-feedback': { rows: [row], next: 9 },
    },
    { expose: 'FeedbackDialog' },
  );
  const feedbackReads = () => feedback.reads.filter((read) => read.name === 'admin-tag-feedback' && read.args !== SKIP);
  const render = () =>
    feedback.hooks.render(() =>
      feedback.subject({ open: true, token: feedback.session.token, onClose() {}, onHandle() {} }),
    );
  render();
  feedback.hooks.effects();
  find(render(), (node) => node.type === '@/components/Pagination:default').props.onPageChange(2);
  render();
  assert.equal(feedbackReads().at(-1).args.before, 9);
  /* The page's last feedback is handled: the dialog must not sit on an empty page 2 with its pager gone. */
  feedback.data['admin-tag-feedback'] = { rows: [], next: null };
  render();
  assert.equal(feedbackReads().at(-1).args.before, undefined);
  feedback.hooks.dispose();
});

test("review P6-F7: 屏蔽标签 refuses a comma, which every visitor's search would read as AND", async () => {
  const adds = [];
  const fx = fixture(
    'BlockTagsTab',
    {
      getBlockTags: async () => ({ tags: [], filters: {} }),
      adminAddBlockTag: (_, payload) => {
        adds.push(payload);
        return Promise.resolve({ id: 1 });
      },
    },
    { 'admin-block-tags': { safe: [] } },
    {
      modules: {
        '@/lib/blockFilters': {
          BLOCK_FILTER_KEYS: ['safe', 'spoilers', 'banAnthro', 'banDiscomfort', 'onlyPony'],
          installBlockFilters() {},
          parseBlockFilters: () => ({}),
        },
      },
    },
  );
  fx.render();
  fx.hooks.effects();
  const opener = find(fx.render(), (node) => node.props?.['aria-controls'] === 'block-tag-add-spoilers');
  opener.props.onClick();
  const targetForm = () => find(fx.render(), (node) => node.props?.['aria-label'] === '向「中等限制」添加标签');
  assert.ok(targetForm());
  const field = () => find(fx.render(), (node) => node.type === '@/components/Input:Input');
  assert.ok(field(), 'the add field is open');
  for (const typed of ['explicit, grimdark', 'explicit，grimdark']) {
    change(field(), typed);
    const form = find(fx.render(), (node) => typeof node.props?.onSubmit === 'function');
    form.props.onSubmit({ preventDefault() {} });
    assert.equal(adds.length, 0, `${typed} is not sent`);
    assert.match(field().props.error, /逗号/);
  }
  change(field(), 'sample');
  targetForm().props.onSubmit({ preventDefault() {} });
  await settle();
  assert.deepEqual(plainOf(adds), [{ filter: 'spoilers', tag: 'sample' }]);
  fx.hooks.dispose();
});

test('review P6-F8: adding or deducting zero coins is refused; setting zero is a change', () => {
  const user = { id: 5, username: '测试用户', experience: 50, coins: 20 };
  const requests = [];
  const fx = fixture(
    'WealthTab',
    {
      adminUpdateWealth: (_, _userId, payload) => {
        requests.push(payload);
        return new Promise(() => {});
      },
    },
    { 'admin-users': usersOf([user]) },
    { expand: ['WealthDialog'] },
  );
  fx.render();
  fx.hooks.effects();
  button(actionCell(fx.render(), user), '修改资产').props.onClick();
  const dialog = () => modal(fx.render(), '修改资产 · 测试用户');
  const op = () => find(dialog(), (node) => node.type === '@/components/Select:default' && node.props.label === '操作');
  for (const [value, label] of [
    ['add', '增加金币的原因'],
    ['sub', '扣除金币的原因'],
  ]) {
    op().props.onChange(value);
    change(input(dialog(), 'label', '数值'), '0');
    change(input(dialog(), 'label', label), '调整');
    adminForm(dialog()).props.onSubmit();
    assert.equal(requests.length, 0, `${value} 0 is not sent`);
    assert.match(input(dialog(), 'label', '数值').props.error, /须大于 0/);
  }
  op().props.onChange('set');
  change(input(dialog(), 'label', '数值'), '0');
  change(input(dialog(), 'label', '金币变动的原因'), '清零');
  adminForm(dialog()).props.onSubmit();
  assert.deepEqual(JSON.parse(JSON.stringify(requests)), [
    {
      expected_coins: 20,
      expected_experience: 50,
      coins: { operation: 'set', amount: 0 },
      coins_reason: '清零',
    },
  ]);
  fx.hooks.dispose();
});

test('review P6-F6: renaming a 角色 corrects the read, never mints an unsaved draft of the whole roster', async () => {
  const ponies = [
    { name: 'Twilight', path: 'twilight', preview: '', enabled: true },
    { name: 'Rarity', path: 'rarity', preview: '', enabled: false },
  ];
  const fx = fixture(
    'catalogTools/PoniesTab',
    {},
    { 'admin-catalog-ponies': { enabled: true, ponies, skipped: 0 } },
    {
      modules: (deps) => {
        const errors = load('lib/api/errors.ts');
        const catalog = {
          CatalogOutcomeUnknown: class extends errors.ApiError {},
          savePonyName: async () => ({
            path: 'twilight',
            new_name: 'Twilight Sparkle',
            applied_revision: 2,
          }),
        };
        return {
          '@/lib/api/adminCatalogTools': catalog,
          '@/lib/desktopPonies/queries': {
            ponyCatalog: { expire() {} },
            myPonies: { expire() {} },
            ponyConfigs: { expire() {} },
          },
          './useCatalogMutation': load('components/admin/catalogTools/useCatalogMutation.ts', {
            ...deps,
            '@/lib/api/errors': errors,
            '@/lib/api/adminCatalogTools': catalog,
          }),
        };
      },
    },
  );
  fx.render();
  fx.hooks.effects();
  const tree = fx.render();
  button(actionCell(tree, ponies[0]), '名称与台词').props.onClick();
  const editor = find(fx.render(), (node) => node.type?.name === 'PonyEditor');
  editor.props.onRenamed('Twilight Sparkle');
  const after = fx.render();
  assert.deepEqual(
    fx.data['admin-catalog-ponies'].ponies.map((row) => row.name),
    ['Twilight Sparkle', 'Rarity'],
    'the read shows the saved name',
  );
  assert.ok(fx.refreshes.includes('admin-catalog-ponies'), 'and is read again underneath');
  /* No draft: 刷新 re-reads without asking to discard settings nobody changed. */
  const header = find(after, (node) => node.type === '../SectionHeader:default');
  header.props.onRefresh();
  assert.equal(fx.asked.length, 0, 'refresh asks nothing — there is nothing unsaved');
  fx.hooks.dispose();
});

test('P6-O4: saved assistant provider and model configs replace the unified snapshot at once', () => {
  /* `POST`/`PUT /admin/assistant/providers` and `/admin/assistant/models` answer the unified snapshot again. */
  const source = readRepoFile('components/admin/siteTools/AssistantTab.tsx');
  const writes = source.match(/assistantQuery\.write\(token, d\.config\)/g) ?? [];
  assert.equal(writes.length, 2, 'both ProviderEditor and ModelEditor commit d.config straight into assistantQuery');
});

test('P6-O14: removing a user reads the editor as it is', () => {
  assert.match(
    readRepoFile('components/admin/UsersTab.tsx'),
    /setEditing\(\(current\) => \(current\?\.id === user\.id \? null : current\)\)/,
  );
});

test('P6-O11: maintenance text counts Unicode characters', () => {
  assert.match(readRepoFile('components/admin/OtherTab.tsx'), /Array\.from\(text\)\.length/);
});
