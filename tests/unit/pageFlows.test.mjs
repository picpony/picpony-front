/** Deterministic page-flow regressions. No server, browser, credentials or network. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deferred, flush } from '../helpers/env.mjs';
import { createReactHarness, createTsLoader, findAllElements, findElement } from '../helpers/vmLoader.mjs';

const load = createTsLoader({ jsx: true, fallbackProxy: true });
const harness = () =>
  createReactHarness({
    extraDependencies: {
      // These fixtures exercise page state; actual popup geometry has browser coverage.
      '@/components/Popover': {
        default: '@/components/Popover:default',
        estimateMenuHeight: () => 0,
        suggestionRow: () => ({ className: 'row', height: undefined }),
      },
    },
  });
const find = findElement;
const byType = (tree, name) => find(tree, (node) => node.type === name);

test('search distinguishes empty, offline and unknown states without changing syntax feedback or retry', () => {
  const ui = harness();
  const errors = load('lib/api/errors.ts');
  const { default: SearchResults } = load('app/search/SearchResults.tsx', {
    ...ui.dependencies,
    '@/lib/api/errors': errors,
  });
  const refresh = () => {};
  const render = (props) => ui.render(() => SearchResults({ refresh, empty: { title: 'empty' }, ...props }));
  const failure = (error) => byType(render({ error }), '@/components/ErrorRetry:default').props;
  const empty = byType(render({ data: { images: [] } }), '@/components/EmptyState:default');
  assert.equal(empty.props.icon.props.artwork, 'search-empty');
  const offline = failure(new errors.ApiError('network'));
  assert.equal(offline.icon.props.artwork, 'offline');
  assert.equal(offline.onRetry, refresh);
  assert.equal(failure(new Error()).icon.props.artwork, 'page-error');
  assert.equal(failure(new errors.ApiError('http', { status: 503 })).icon.props.artwork, 'page-error');
  const syntax = failure(new errors.ApiError('syntax'));
  assert.equal(syntax.icon, undefined);
  assert.equal(syntax.onRetry, undefined);
  ui.dispose();
});

test('reversing a swap keeps the painted poses of both keys without a second handoff', async () => {
  const ui = harness();
  const runs = [];
  const node = {
    animate(frames, timing) {
      const run = {
        frames,
        timing,
        progress: 0,
        finished: new Promise(() => {}),
        cancel() {
          this.cancelled = true;
        },
      };
      run.effect = { getComputedTiming: () => ({ progress: run.progress }) };
      runs.push(run);
      return run;
    },
  };
  const { default: SwapContent } = load('components/SwapContent.tsx', {
    ...ui.dependencies,
    '@/lib/appearance': { useMotionTier: () => 'standard', useMotionScale: () => 1, scaledMs: (ms) => ms },
    '@/lib/motionTokens': { HANDOFF_MS: 69, TRAVEL_PX: { small: 8 } },
    '@/lib/springTiming': { surfaceArrival: () => ({}), springTiming: () => ({}) },
    '@/lib/utils': { cn: () => '' },
  });
  const render = async (contentKey) => {
    const draw = () => SwapContent({ contentKey, children: contentKey });
    ui.render(draw);
    const tree = ui.render(draw);
    for (const child of tree.props.children.filter(Boolean)) child.props.ref.current = node;
    await ui.effects();
  };
  await render('a');
  await render('b');
  assert.equal(runs[0].timing.delay, 69);
  runs[0].progress = 0.25; // incoming opacity
  runs[1].progress = 0.125; // incoming travel
  runs[2].progress = 0.75; // outgoing fade and travel
  await render('a');
  assert.ok(runs.slice(0, 3).every((run) => run.cancelled));
  assert.equal(runs[3].timing.delay, 0);
  assert.equal(runs[3].frames[0].opacity, 0.25);
  assert.equal(runs[4].frames[0].transform, 'translateY(-6px)');
  assert.equal(runs[5].frames[0].opacity, 0.25);
  assert.equal(runs[5].frames[0].transform, 'translateY(7px)');
  ui.dispose();
});

test('selection and cart bars isolate their motion and reserve a 48px touch pitch before overflowing', async () => {
  const ui = harness();
  let finePointer = false;
  const imports = {
    ...ui.dependencies,
    '@/lib/hooks': { useMediaQuery: () => finePointer },
    '@/lib/constants': { MEDIA: {} },
    '@/lib/bottomChrome': { clearBottomChrome() {} },
    '@/lib/utils': { cn: (...names) => names.filter(Boolean).join(' ') },
    '@/lib/icons': { ICON: {} },
  };
  const { default: SelectionBar } = load('components/favorites/SelectionBar.tsx', imports, {
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
  });
  const commands = ['移动到', '复制到', '移出'].map((label) => ({ value: label, label }));
  const draw = () => SelectionBar({ active: false, count: 0, unit: '张', commands });
  const bar = ui.render(draw);
  find(bar, (node) => node.props?.className?.includes('sticky')).props.ref.current = {
    getBoundingClientRect: () => ({ width: 358 }),
  };
  await ui.effects();
  const controls = (tree) => find(tree, (node) => node.props?.['data-selection-travel'] === '').props;
  const touch = ui.render(draw);
  assert.equal(controls(touch)['data-motion-spring'], 'list');
  assert.match(controls(touch).className, /\bgap-2\b/);
  assert.equal(byType(touch, '@/components/Menu:default').props.items.length, 2);
  finePointer = true;
  const fine = ui.render(draw);
  assert.match(controls(fine).className, /\bgap-1\b/);
  assert.equal(byType(fine, '@/components/Menu:default'), undefined);
  ui.dispose();
  const { default: CartBar } = load('components/shop/CartBar.tsx', imports);
  const cart = ui.render(() => CartBar({ active: false }));
  assert.equal(controls(cart)['data-motion-spring'], 'list');
  for (const tree of [cart, touch]) {
    const fade = find(tree, (node) => node.props?.className?.includes('transition-opacity'));
    assert.equal(fade.props['data-motion-spring'], 'list');
  }
  ui.dispose();
});

const blockFilters = load('lib/blockFilters.ts');
const searchQuery = load('lib/searchQuery.ts', { '@/lib/blockFilters': blockFilters });
const searchState = load('lib/searchState.ts', { './searchQuery': searchQuery });

test('searchState validates page numbers, sort fields, ranking queries, and search URLs', () => {
  for (const value of [null, '', '0', '-1', '3tail', '2.5', 'Infinity', '9007199254740992']) {
    assert.equal(searchState.searchPage(value), 1);
  }
  assert.equal(searchState.searchPage('42'), 42);
  for (const sort of ['_score', 'width', 'height', 'size', 'random', 'updated_at'])
    assert.equal(searchState.searchSort(sort), sort);
  assert.equal(searchState.searchSort('score&filter_id=0'), 'created_at');
  assert.equal(searchState.searchSort('relevance'), 'created_at');
  assert.equal(searchState.searchSort('hotness'), 'created_at');
  assert.equal(searchState.defaultSearchSort('_score'), 'created_at', 'a default cannot rank a query it has not seen');
  /* 相关性 only where the query gives something to rank by. */
  assert.equal(searchState.queryHasRanking('fluttershy, safe'), false);
  assert.equal(searchState.queryHasRanking('orange, colored'), false, 'lower-case or inside a tag is not an operator');
  for (const ranked of [
    'fluttershy OR rarity',
    'pony || zebra',
    'fluttershy^2, rarity',
    'pony~',
    'description:rainbow',
  ]) {
    assert.equal(searchState.queryHasRanking(ranked), true, ranked);
  }
  assert.equal(searchState.effectiveSearchSort('_score', 'created_at', 'fluttershy'), 'created_at');
  assert.equal(searchState.effectiveSearchSort('_score', 'created_at', 'fluttershy OR rarity'), '_score');
  assert.equal(searchState.effectiveSearchSort('', '_score', 'fluttershy OR rarity'), 'created_at');
  const encoded = new URL(searchState.searchHref('小马, safe & pony', 'random', 'asc', 3), 'https://example.test');
  assert.equal(encoded.searchParams.get('q'), '小马, safe & pony');
  assert.equal(encoded.searchParams.get('sort'), 'random');
  assert.equal(encoded.searchParams.get('page'), '3');
});

test('paging distinguishes a passing pointer, focus, a cancelled touch and a deliberate press', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const ui = harness();
  const warmed = [];
  let scrolling = false;
  const intent = load(
    'lib/useIntentPrefetch.ts',
    { ...ui.dependencies, '@/lib/hero/input': { isScrollLikelyActive: () => scrolling } },
    { window: { setTimeout, clearTimeout } },
  );
  const { default: Pagination } = load('components/Pagination.tsx', {
    ...ui.dependencies,
    '@/lib/useIntentPrefetch': intent,
    '@/lib/utils': { clamp: (n, min, max) => Math.min(max, Math.max(min, n)), cn: () => '' },
    '@/lib/icons': { ICON: {} },
  });
  const tree = ui.render(() => Pagination({ currentPage: 2, totalPages: 4, onPrefetchPage: (n) => warmed.push(n) }));
  const button = (page) => find(tree, (node) => node.props?.['aria-label'] === `第 ${page} 页`).props;
  const event = (page, pointerType = 'mouse') => ({
    pointerType,
    currentTarget: { value: String(button(page).value) },
  });
  button(1).onPointerEnter(event(1));
  t.mock.timers.tick(199);
  button(1).onPointerLeave();
  button(3).onPointerDown(event(3, 'touch'));
  t.mock.timers.tick(99);
  button(3).onPointerCancel();
  button(4).onFocus(event(4));
  t.mock.timers.tick(249);
  button(4).onBlur();
  button(2).onPointerEnter(event(2));
  t.mock.timers.tick(250);
  button(3).onPointerEnter(event(3));
  scrolling = true;
  t.mock.timers.tick(250);
  assert.deepEqual(warmed, []);
  scrolling = false;
  button(3).onPointerEnter(event(3));
  t.mock.timers.tick(200);
  button(3).onPointerLeave();
  button(1).onFocus(event(1));
  t.mock.timers.tick(250);
  button(1).onBlur();
  button(4).onPointerDown(event(4));
  assert.deepEqual(warmed, [3, 1, 4]);
  ui.dispose();
});

test('queueSettingsUpdate serializes writes per account and recovers after failure', async () => {
  const { queueSettingsUpdate } = load('lib/settingsUpdates.ts');
  const first = deferred();
  const order = [];
  const one = queueSettingsUpdate('A', async () => {
    order.push('A:on');
    await first.promise;
  });
  const two = queueSettingsUpdate('A', async () => {
    order.push('A:off');
  });
  await queueSettingsUpdate('B', async () => {
    order.push('B:independent');
  });
  assert.deepEqual(order, ['A:on', 'B:independent']);
  first.resolve();
  await Promise.all([one, two]);
  assert.deepEqual(order, ['A:on', 'B:independent', 'A:off']);
  await assert.rejects(
    queueSettingsUpdate('A', async () => {
      throw new Error('offline');
    }),
  );
  await queueSettingsUpdate('A', async () => {
    order.push('A:recovered');
  });
  assert.equal(order.at(-1), 'A:recovered', 'one failed save cannot poison later saves');
});

const apiErrors = load('lib/api/errors.ts');

function createWindowFixture(initialUrl = 'https://example.test/search?q=pony&sort=random&dir=asc&page=2') {
  const state = { url: new URL(initialUrl) };
  const historyWrites = [];
  const windowListeners = new Map();
  const windowMock = {
    addEventListener: (name, listener) => {
      if (!windowListeners.has(name)) windowListeners.set(name, new Set());
      windowListeners.get(name).add(listener);
    },
    removeEventListener: (name, listener) => windowListeners.get(name)?.delete(listener),
    dispatchEvent: (event) => {
      for (const listener of windowListeners.get(event.type) ?? []) listener(event);
    },
    get location() {
      return state.url;
    },
    history: {
      pushState: (_, __, href) => {
        historyWrites.push(['push', href]);
        state.url = new URL(href, state.url);
      },
      replaceState: (_, __, href) => {
        historyWrites.push(['replace', href]);
        state.url = new URL(href, state.url);
      },
    },
    matchMedia: () => ({ matches: false }),
    setTimeout: (...args) => setTimeout(...args),
    clearTimeout: (...args) => clearTimeout(...args),
  };
  const lastWrite = () => {
    const [mode, href] = historyWrites.at(-1) ?? [];
    return { mode, params: new URL(href ?? '/', 'https://example.test').searchParams };
  };
  return {
    state,
    windowMock,
    historyWrites,
    lastWrite,
    getUrl: () => state.url,
    setUrl: (next) => {
      state.url = next;
    },
  };
}
const later = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

test('SearchScreen URL state, denied storage, autocomplete, Collapse, and SearchToolbar flows', async () => {
  const fixture = createWindowFixture();
  const { windowMock, historyWrites, lastWrite } = fixture;
  let url = fixture.getUrl();
  Object.defineProperty(fixture.state, 'url', {
    get: () => url,
    set: (next) => {
      url = next;
    },
  });
  /* /search: the screen's state is its URL; the rules it applies are tested in search.test.mjs. */
  const searchHooks = harness();
  const reads = {};
  let semanticAnswer = { data: undefined, error: undefined };
  let semanticSearchSetting = true;
  let storageReads = 0;
  let browsingFp = 'safe|-|d|-|';
  const remembered = [];
  const resourceStub = (name) => ({
    name,
    prefetch: () => {},
    read: async () => ({ images: [], total: 0 }),
  });
  const { default: SearchScreen } = load(
    'app/search/SearchScreen.tsx',
    {
      ...searchHooks.dependencies,
      // This suite isolates URL and request handlers; saved-status propagation has its own suite.
      '@/lib/useSiteStatus': { useSemanticConfig: (initial) => initial },
      '@/lib/settingsSync': {
        useSyncedSetting: (id) => (id === 'semanticSearch' ? semanticSearchSetting : undefined),
      },
      '@/lib/searchState': searchState,
      '@/lib/searchQuery': searchQuery,
      '@/lib/blockFilters': blockFilters,
      '@/lib/api/errors': apiErrors,
      '@/lib/constants': {
        LS_KEYS: { searchSort: 'searchSort' },
        MEDIA: { pointerCoarse: '(pointer: coarse)' },
      },
      '@/lib/hooks': { useEscapeBack: () => {} },
      '@/lib/backNavigation': { canGoBackInApp: () => false, useBackOrParent: () => () => {} },
      '@/lib/appScroller': { getAppScroller: () => null },
      '@/lib/pageHistory': {
        pageEntryKey: () => undefined,
        pushListEntry: (href) => windowMock.history.pushState(null, '', href),
        pushPageEntry: (href) => windowMock.history.pushState(null, '', href),
        replaceListUrl: (href) => windowMock.history.replaceState(null, '', href),
      },
      '@/lib/scrollTo': { scrollAppToElement: () => {} },
      '@/lib/hero/runtime': {
        isImageHeroTransitionRunning: () => false,
        waitForImageHeroTransition: () => Promise.resolve(),
      },
      '@/lib/imageSequence': { createPagedSequence: (options) => ({ key: options.key, options }) },
      '@/components/Toast': { showToast: () => {} },
      '@/components/BackgroundLocation': { useBackgroundSearchParams: () => url.searchParams },
      'next/navigation': {
        useRouter: () => ({
          push: (href) => {
            url = new URL(href, url);
          },
        }),
        usePathname: () => url.pathname,
      },
      '@/lib/resource': {
        SKIP: 'SKIP',
        useResource: (resource, args) => {
          reads[resource.name] = args;
          if (resource.name === 'semantic') return { ...semanticAnswer, isPrevious: false, refresh: () => {} };
          if (resource.name === 'tagEntry') return { data: undefined, error: undefined, refresh: () => {} };
          return {
            data: args === 'SKIP' ? undefined : { images: [{ id: 1 }], total: 1 },
            error: undefined,
            isPrevious: false,
            refresh: () => {},
          };
        },
      },
      '@/lib/resources': {
        searchFeed: resourceStub('feed'),
        semanticQuery: resourceStub('semantic'),
        tagEntry: resourceStub('tagEntry'),
        syncBrowsingCookie: () => {},
        useBrowsingFingerprint: () => browsingFp,
      },
      './searchHistory': { rememberSearch: (query) => remembered.push(query) },
      './imageSearchStore': { readImageSearch: () => undefined, saveImageSearch: () => 'abcd1234' },
    },
    {
      window: windowMock,
      document: { title: '' },
      requestAnimationFrame: (callback) => setTimeout(callback, 0),
      localStorage: {
        getItem: () => {
          storageReads++;
          throw new Error('Storage denied');
        },
      },
    },
  );
  const semanticOn = { availability: 'on', estimateMs: 900, timeoutMs: 10_000 };
  const Search = () => SearchScreen({ semantic: semanticOn });
  const renderSearch = () => {
    searchHooks.render(Search);
    return searchHooks.render(Search);
  };
  const toolbarFor = (tree) => byType(tree, './SearchField:default').props.renderToolbar(null);
  let tree = searchHooks.render(Search);
  assert.equal(storageReads, 0, 'SSR/hydration render does not read device-only storage');
  await searchHooks.effects();
  tree = renderSearch();
  assert.equal(reads.feed.sortField, 'random', 'random reaches the request explicitly');
  assert.equal(byType(tree, './SearchField:default').props.resultKey, `q:${reads.feed.query}`);
  assert.equal(reads.feed.page, 2);
  assert.equal(reads.feed.sortDir, 'asc');
  url = new URL('https://example.test/search?q=fluttershy&sort=width&dir=desc&page=4');
  renderSearch();
  assert.equal(reads.feed.query, 'fluttershy');
  assert.equal(reads.feed.sortField, 'width');
  assert.equal(reads.feed.page, 4, 'Back/Forward reads the current URL, not mount-time state');
  await searchHooks.effects();
  browsingFp = 'safe|a|d|-|';
  renderSearch();
  await searchHooks.effects();
  renderSearch();
  assert.equal(reads.feed.page, 1, 'changed browsing rules reset an open search to its first page');
  assert.equal(lastWrite().mode, 'replace', 'the reset refines the entry, never adds one');
  url = new URL('https://example.test/pic/123');
  browsingFp = 'safe|-|-|-|';
  renderSearch();
  await searchHooks.effects();
  assert.equal(url.pathname, '/pic/123', 'background updates do not overwrite an image overlay route');

  url = new URL('https://example.test/search?q=fluttershy&sort=width&dir=desc&page=2');
  tree = renderSearch();
  byType(tree, './SearchField:default').props.onSubmit('  rarity，  ');
  assert.equal(lastWrite().mode, 'push', 'a new query is a new history entry (C1)');
  assert.equal(lastWrite().params.get('q'), 'rarity');
  assert.equal(lastWrite().params.get('page'), null, 'a new query starts on its first page');
  assert.deepEqual(remembered, ['rarity'], 'the query joins the recent searches');
  const writes = historyWrites.length;
  byType(renderSearch(), './SearchField:default').props.onSubmit('');
  byType(renderSearch(), './SearchField:default').props.onSubmit('rarity');
  assert.equal(historyWrites.length, writes, 'an empty submit and the same query again write nothing');
  toolbarFor(renderSearch()).props.onSort('score');
  assert.equal(lastWrite().mode, 'replace', 'a sort refines the search on screen (C1)');
  assert.equal(lastWrite().params.get('sort'), 'score');
  byType(renderSearch(), './SearchResults:default').props.onPageChange(3);
  assert.equal(lastWrite().mode, 'push', 'a page turn leaves the previous results in history');
  assert.equal(lastWrite().params.get('q'), 'rarity');
  assert.equal(lastWrite().params.get('sort'), 'score');
  assert.equal(lastWrite().params.get('page'), '3');
  const turns = historyWrites.length;
  byType(renderSearch(), './SearchResults:default').props.onPageChange(3);
  assert.equal(historyWrites.length, turns, 'the current page is not another entry');
  byType(renderSearch(), './SearchResults:default').props.onPageChange(1);
  assert.equal(lastWrite().mode, 'push');
  assert.equal(lastWrite().params.has('page'), false);

  url = new URL(
    'https://example.test/search?q=pony%2C%20upvotes.gte%3A100%2C%20animated%3Atrue&sort=created_at&dir=desc',
  );
  tree = renderSearch();
  const toolbar = toolbarFor(tree);
  assert.equal(
    JSON.stringify(toolbar.props.filters.upvotes),
    JSON.stringify({ op: 'gte', value: 100 }),
    'the panel reflects the committed query',
  );
  toolbar.props.onApplyFilters({ ...toolbar.props.filters, upvotes: null }, 'chip');
  assert.equal(lastWrite().params.get('q'), 'pony, animated:true', 'a removed condition leaves the query');
  toolbarFor(renderSearch()).props.onApplyFilters(searchQuery.NO_SEARCH_FILTERS, 'chip');
  assert.equal(lastWrite().params.get('q'), 'pony', 'clearing the conditions removes every one');

  url = new URL(`https://example.test/search?q=${encodeURIComponent('在下雨天撑伞的小蝶')}&sort=created_at&dir=desc`);
  semanticAnswer = { data: undefined, error: undefined };
  tree = renderSearch();
  assert.equal(reads.semantic.text, '在下雨天撑伞的小蝶', 'Chinese words go to the semantic parse');
  assert.equal(reads.feed, 'SKIP', 'the search waits for the parse');
  assert.equal(byType(tree, './SearchResults:default').props.waiting, true);
  assert.equal(byType(tree, './SemanticLine:default').props.state.kind, 'pending');
  semanticAnswer = {
    data: {
      enabled: true,
      tags: ['fluttershy', 'umbrella'],
      modelUsed: true,
      engines: [],
      mode: 'qwen',
    },
    error: undefined,
  };
  tree = renderSearch();
  assert.equal(reads.feed.query, 'fluttershy, umbrella', 'the tags the words became are what runs');
  assert.ok(
    find(tree, (node) => node.type === './SemanticFeedback:default'),
    'a model-made conversion offers feedback',
  );
  await searchHooks.effects();
  await later(10);
  assert.equal(lastWrite().params.get('tags'), 'fluttershy,umbrella', 'the conversion is pinned into the URL');
  assert.equal(lastWrite().params.get('q'), '在下雨天撑伞的小蝶', 'the original words survive in it');
  assert.equal(lastWrite().mode, 'replace');
  tree = renderSearch();
  byType(tree, './SemanticLine:default').props.onToggleTag('umbrella');
  assert.equal(lastWrite().params.get('tags'), 'fluttershy', 'a tag can be left out of the search');
  byType(renderSearch(), './SemanticLine:default').props.onSearchOriginal();
  assert.equal(lastWrite().params.get('raw'), '1');
  renderSearch();
  assert.equal(reads.semantic, 'SKIP', 'searching the words as typed asks no model');
  assert.equal(reads.feed.query, '在下雨天撑伞的小蝶');

  // The URL limit counts expressions, not commas inside one expression.
  const group = Array.from({ length: 25 }, (_, i) => `tag ${i}`).join(', ');
  const expression = `(${group}) || (night, rain)`;
  url = new URL('https://example.test/search?q=天气,score.gte:100&sort=_score');
  semanticAnswer = { data: { enabled: true, tags: [expression], modelUsed: true, engines: ['cloud'] } };
  tree = renderSearch();
  assert.equal(reads.semantic.text, '天气');
  assert.equal(reads.feed.query, `(${expression}), score.gte:100`);
  assert.equal(reads.feed.sortField, '_score');
  const shareHref = byType(tree, './SearchResults:default').props.captionAction.props.href;
  assert.equal(new URL(shareHref, url).searchParams.get('tags'), expression);
  await searchHooks.effects();
  await later(10);
  assert.equal(lastWrite().params.get('tags'), expression);
  tree = renderSearch();
  assert.deepEqual([...byType(tree, './SemanticLine:default').props.state.included], [expression]);
  assert.equal(reads.feed.query, `(${expression}), score.gte:100`);

  url = new URL(`https://example.test/search?q=${encodeURIComponent('雨天')}&sort=created_at&dir=desc`);
  semanticAnswer = { data: undefined, error: new apiErrors.ApiError('timeout') };
  tree = renderSearch();
  assert.equal(reads.feed.query, '雨天', 'a failed parse searches the words as typed');
  assert.equal(
    JSON.stringify(byType(tree, './SemanticLine:default').props.state),
    JSON.stringify({ kind: 'failed', text: '雨天', timedOut: true, retryable: true }),
  );
  /* Prefix passthroughs that do not alter the query stay in `unchanged`, never `converted`, and pin no `tags=`. */
  url = new URL(`https://example.test/search?q=${encodeURIComponent('oc:黄昏夜雨')}&sort=created_at&dir=desc`);
  semanticAnswer = {
    data: {
      enabled: true,
      tags: ['oc:黄昏夜雨'],
      modelUsed: false,
      engines: [],
      mode: 'qwen',
    },
    error: undefined,
  };
  const writesBeforePassthrough = historyWrites.length;
  tree = renderSearch();
  assert.equal(reads.feed.query, 'oc:黄昏夜雨', 'passthrough runs the typed query verbatim');
  assert.equal(
    JSON.stringify(byType(tree, './SemanticLine:default').props.state),
    JSON.stringify({ kind: 'unchanged', text: 'oc:黄昏夜雨' }),
  );
  assert.equal(byType(tree, './SearchResults:default').props.empty.action, undefined);
  assert.equal(
    new URL(
      byType(tree, './SearchResults:default').props.captionAction.props.href,
      'https://example.test',
    ).searchParams.get('tags'),
    null,
    'sharing an unchanged passthrough omits redundant tags=',
  );
  await searchHooks.effects();
  await later(10);
  assert.equal(historyWrites.length, writesBeforePassthrough, 'unchanged passthrough does not pin tags= into the URL');
  /* Reordered passthrough + English tag is still unchanged; exact dictionary namespace translation still converts. */
  url = new URL(
    `https://example.test/search?q=${encodeURIComponent('safe, artist:中文画师')}&sort=created_at&dir=desc`,
  );
  semanticAnswer = {
    data: {
      enabled: true,
      tags: ['artist:中文画师', 'safe'],
      modelUsed: false,
      engines: [],
      mode: 'qwen',
    },
    error: undefined,
  };
  tree = renderSearch();
  assert.equal(reads.feed.query, 'safe, artist:中文画师');
  assert.equal(byType(tree, './SemanticLine:default').props.state.kind, 'unchanged');
  url = new URL(`https://example.test/search?q=${encodeURIComponent('oc:妮克丝')}&sort=created_at&dir=desc`);
  semanticAnswer = {
    data: {
      enabled: true,
      tags: ['oc:nyx'],
      modelUsed: false,
      engines: [],
      mode: 'qwen',
    },
    error: undefined,
  };
  tree = renderSearch();
  assert.equal(reads.feed.query, 'oc:nyx');
  assert.equal(byType(tree, './SemanticLine:default').props.state.kind, 'converted');
  await searchHooks.effects();
  await later(10);
  assert.equal(lastWrite().params.get('tags'), 'oc:nyx', 'real namespace conversions still pin tags=');
  /* Legacy URLs with redundant ?tags= matching the input do not display `converted` either. */
  url = new URL(
    `https://example.test/search?q=${encodeURIComponent('oc:黄昏夜雨')}&tags=${encodeURIComponent('oc:黄昏夜雨')}`,
  );
  semanticAnswer = {
    data: {
      enabled: true,
      tags: ['oc:黄昏夜雨'],
      modelUsed: false,
      engines: [],
      mode: 'qwen',
    },
    error: undefined,
  };
  tree = renderSearch();
  assert.equal(byType(tree, './SemanticLine:default').props.state.kind, 'unchanged');
  assert.equal(
    new URL(
      byType(tree, './SearchResults:default').props.captionAction.props.href,
      'https://example.test',
    ).searchParams.get('tags'),
    null,
  );
  semanticSearchSetting = false;
  tree = renderSearch();
  assert.equal(
    byType(tree, './SemanticLine:default'),
    undefined,
    'unchanged ?tags= is ignored when semantic search is off',
  );
  url = new URL(`https://example.test/search?q=${encodeURIComponent('在下雨天撑伞的小蝶')}&sort=created_at&dir=desc`);
  tree = renderSearch();
  assert.equal(reads.semantic, 'SKIP', 'turning off semanticSearch skips the semantic parse');
  assert.equal(reads.feed.query, '在下雨天撑伞的小蝶', 'queries run directly without semantic parsing when disabled');
  assert.equal(byType(tree, './SearchField:default').props.placeholder, '搜索图片…');
  url = new URL(
    `https://example.test/search?q=${encodeURIComponent('在下雨天撑伞的小蝶')}&tags=${encodeURIComponent('rain,umbrella')}&from=Alice`,
  );
  tree = renderSearch();
  assert.equal(
    reads.semantic,
    'SKIP',
    'shared ?tags links honour explicit tags without calling semanticQuery when off',
  );
  assert.equal(reads.feed.query, 'rain, umbrella');
  assert.equal(byType(tree, './SearchField:default').props.resultKey, 'q:在下雨天撑伞的小蝶');
  const textToolbar = byType(tree, './SearchField:default').props.renderToolbar;
  url = new URL('https://example.test/search?image=abcd1234');
  const imageField = byType(renderSearch(), './SearchField:default').props;
  assert.equal(imageField.resultKey, 'image:abcd1234');
  assert.equal(imageField.renderToolbar, undefined);
  url = new URL('https://example.test/search');
  tree = renderSearch();
  assert.equal(byType(tree, './SearchField:default').props.resultKey, undefined, 'Back to the start screen');
  assert.equal(byType(tree, '@/components/EmptyState:default').props.description, '支持中英文标签');
  semanticSearchSetting = true;
  tree = renderSearch();
  assert.equal(byType(tree, '@/components/EmptyState:default').props.description, '支持中英文标签或自然语言');
  assert.equal(byType(tree, './SearchField:default').props.placeholder, '搜索图片…');
  searchHooks.dispose();

  /* SemanticLine: `unchanged` keeps the single-row note without showing 已转换为 or an action button. */
  const lineHooks = harness();
  let requestedLabels;
  const { default: SemanticLine } = load('app/search/SemanticLine.tsx', {
    ...lineHooks.dependencies,
    '@/lib/searchQuery': searchQuery,
    '@/lib/tagCategories': load('lib/tagCategories.ts'),
    '@/lib/icons': { ICON: { control: 18 } },
    '@/lib/overlay': { useMounted: () => true },
    '@/lib/useScrollFade': { useScrollFade: () => {} },
    '@/components/subscriptions/useTagNames': {
      useTagLabels: (tags) => {
        requestedLabels = [...tags];
        return { nameOf: () => '小马', categoryOf: () => 'species' };
      },
    },
  });
  const unchangedTree = lineHooks.render(() =>
    SemanticLine({
      state: { kind: 'unchanged', text: 'oc:黄昏夜雨' },
      onSearchOriginal: () => {},
      onUseTags: () => {},
      onToggleTag: () => {},
      onRetry: () => {},
    }),
  );
  assert.equal(
    byType(unchangedTree, '@/components/Button:default'),
    undefined,
    'unchanged renders no redundant button',
  );
  assert.equal(byType(unchangedTree, '@/components/SwapContent:default').props.contentKey, 'unchanged:oc:黄昏夜雨');
  assert.equal(
    find(unchangedTree, (node) => node.type === 'span' && node.props.role === 'status').props.children,
    '无需转换，已按原文搜索',
  );
  const terms = ['pony', 'rain OR sun', 'score.gte:100', 'file_name:rain.png', 'oc_tag_count:1'];
  const line = SemanticLine({ state: { kind: 'converted', text: '小马', tags: terms, included: terms } });
  const row = find(line, (node) => typeof node.type === 'function');
  const chips = lineHooks.render(() => row.type(row.props));
  assert.deepEqual(requestedLabels, ['pony']);
  const labels = findAllElements(chips, (node) => node.type === '@/components/subscriptions/NameFade:default');
  assert.deepEqual(
    labels.map((node) => node.props.children),
    ['小马', ...terms.slice(1)],
  );
  lineHooks.dispose();

  /* The field: lookups wait for a word, never run on pinyin, and never reopen a cleared list. */
  const fieldHooks = harness();
  const fieldReads = [];
  const useCombobox = load('lib/useCombobox.ts', fieldHooks.dependencies);
  const shortcutModel = createTsLoader({ overrides: { './searchQuery': searchQuery, './http': {} } });
  const { default: SearchField } = load(
    'app/search/SearchField.tsx',
    {
      ...fieldHooks.dependencies,
      '@/lib/hooks': { useSession: () => ({ ready: true, token: null }) },
      '@/lib/settingsSync': { useAccountSettingsReady: () => true },
      './useQuickTags': { useQuickTags: () => ({ tags: ['sky'], folders: [], placement: 'below' }) },
      './shortcutMotion': { useShortcutPlacement: () => null },
      '@/lib/shortcutSelection': shortcutModel('lib/shortcutSelection.ts'),
      '@/lib/useCombobox': useCombobox,
      '@/lib/searchQuery': searchQuery,
      '@/lib/resource': {
        SKIP: 'SKIP',
        useResource: (_, args) => {
          fieldReads.push(args);
          return {
            data:
              args === 'SKIP'
                ? undefined
                : [
                    {
                      id: 1,
                      en: 'pony',
                      cn: '小马',
                      category: '',
                      count: 3,
                      aliases: [],
                      description: '',
                      restricted: false,
                      sensitive: false,
                    },
                  ],
          };
        },
      },
      '@/lib/resources': { tagSuggestions: {} },
      '@/lib/utils': {
        cn: (...parts) => parts.filter((part) => typeof part === 'string' && part).join(' '),
      },
      './searchHistory': { readSearchHistory: () => [], clearSearchHistory: () => {} },
    },
    { window: windowMock, requestAnimationFrame: (callback) => setTimeout(callback, 0) },
  );
  let fieldValue = '';
  let resultKey;
  let renderToolbar;
  const submitted = [];
  const Field = () =>
    SearchField({
      value: fieldValue,
      onValueChange: (next) => {
        fieldValue = next;
      },
      onSubmit: (text) => submitted.push(text),
      onRecentPick: () => {},
      onImageSearch: () => {},
      resultKey,
      renderToolbar,
      safeMode: true,
      placeholder: '搜索图片…',
    });
  const input = () => byType(fieldHooks.render(Field), '@/components/SearchInput:default');
  const keyword = () => fieldReads.at(-1);
  input().props.onChange('twilight');
  input().props.onChange('');
  await later(330);
  fieldHooks.render(Field);
  assert.equal(keyword(), 'SKIP', 'clearing before the debounce cancels the lookup');
  input().props.onChange('pony');
  await later(330);
  fieldHooks.render(Field);
  assert.equal(JSON.stringify(keyword()), JSON.stringify({ keyword: 'pony' }));
  const popover = () => byType(fieldHooks.render(Field), '@/components/Popover:default');
  assert.equal(popover().props.open, true, 'the list opens on the answer');
  input().props.onChange('pony, blue');
  input().props.onCompositionStart();
  input().props.onChange('pony, b');
  input().props.onChange('pony, bi');
  await later(330);
  fieldHooks.render(Field);
  assert.equal(JSON.stringify(keyword()), JSON.stringify({ keyword: 'pony' }), 'pinyin fragments are never looked up');
  assert.equal(popover().props.open, true, 'and the list is kept while the IME composes');
  /* Chrome delivers the committed text as the last input event of the composition, then compositionend. */
  input().props.onChange('pony, 碧琪');
  input().props.onCompositionEnd({ currentTarget: { value: 'pony, 碧琪', selectionStart: 8 } });
  await later(330);
  fieldHooks.render(Field);
  assert.equal(JSON.stringify(keyword()), JSON.stringify({ keyword: '碧琪' }), 'the committed text is looked up');
  byType(fieldHooks.render(Field), 'form').props.onSubmit({ preventDefault: () => {} });
  assert.deepEqual(submitted, ['pony, 碧琪'], 'Enter with no active row searches what was typed');
  input().props.onChange('');
  fieldHooks.render(Field);
  assert.equal(popover().props.open, false, 'late results cannot reopen a cleared combobox');
  const shortcuts = () => byType(fieldHooks.render(Field), './SearchShortcuts:default').props;
  shortcuts().onToggle('tag:sky', ['sky'], true);
  assert.equal(input().props.value, 'sky');
  assert.equal(shortcuts().selection.has(['sky']), true);
  shortcuts().onToggle('tag:sky', ['sky'], true);
  assert.equal(input().props.value, '');
  assert.equal(keyword(), 'SKIP');
  assert.deepEqual(submitted, ['pony, 碧琪'], 'shortcut picks do not submit a new search');

  resultKey = 'q:night';
  renderToolbar = textToolbar;
  fieldValue = 'night';
  const inField = () => find(input().props.trailing, (node) => node.props?.children === '快捷标签');
  const toolbarShortcut = () => byType(fieldHooks.render(Field), './SearchToolbar:default').props.shortcutButton;
  const shortcutButton = toolbarShortcut();
  const togglePanel = () => toolbarShortcut().props;
  assert.equal(inField(), undefined, 'the toolbar replaces the in-field shortcut on text results');
  assert.equal(togglePanel()['aria-expanded'], false);
  assert.equal(byType(fieldHooks.render(Field), './SearchShortcuts:default'), undefined, 'defer shortcut reads');
  togglePanel().onClick();
  assert.equal(shortcuts().selection.has(['night']), true);
  shortcuts().onToggle('group:7', ['night', 'sky'], true);
  togglePanel().onClick();
  assert.equal(togglePanel()['aria-expanded'], false);
  togglePanel().onClick();
  shortcuts().onToggle('group:7', ['night', 'sky'], true);
  assert.equal(input().props.value, 'night', 'a folded group still owns only what it inserted');
  resultKey = imageField.resultKey;
  renderToolbar = imageField.renderToolbar;
  fieldHooks.render(Field);
  assert.equal(inField().props['aria-expanded'], false, 'image results start folded with the button in the field');
  fieldHooks.dispose();

  /* A closed `Collapse` is inert, and the accessibility tree drops it with the tab order. */
  {
    const jsx = (type, props) => ({ type, props });
    const { default: Collapse } = load('components/Collapse.tsx', {
      'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
      '@/lib/utils': { cn: (...values) => values.filter(Boolean).join(' ') },
    });
    const closed = Collapse({ open: false, children: null });
    assert.equal(closed.props.inert, true, 'Collapse is inert while closed');
    assert.equal(closed.props['aria-hidden'], true);
    const openPanel = Collapse({ open: true, children: null });
    assert.equal(openPanel.props.inert, false, 'an open Collapse is reachable');
    assert.equal(openPanel.props['aria-hidden'], undefined);
  }

  /* The toolbar: the collapsed panel is closed, and its fields open on the query's conditions. */
  const toolbarHooks = harness();
  const { default: SearchToolbar } = load('app/search/SearchToolbar.tsx', {
    ...toolbarHooks.dependencies,
    '@/lib/searchQuery': searchQuery,
    '@/lib/useChipRemovalFocus': load('lib/useChipRemovalFocus.ts', toolbarHooks.dependencies),
    '@/lib/useScrollFade': { useScrollFade: () => {} },
  });
  const toolbarTree = toolbarHooks.render(() =>
    SearchToolbar({
      shortcutButton,
      sortBy: 'created_at',
      sortDir: 'desc',
      defaultSort: 'created_at',
      canRank: false,
      onSort: () => {},
      onDirection: () => {},
      onResetSort: () => {},
      filters: { ...searchQuery.NO_SEARCH_FILTERS, upvotes: { op: 'gte', value: 100 } },
      onApplyFilters: () => {},
    }),
  );
  const buttons = findAllElements(toolbarTree, (node) => node.type === '@/components/Button:default');
  const advanced = buttons.findIndex((button) => button.props.children === '高级筛选');
  assert.ok(advanced >= 0);
  assert.equal(buttons[advanced + 1], shortcutButton, 'shortcuts immediately follow advanced filters');
  /* The panel is `Collapse`'s (`components/Collapse.tsx`): the toolbar hands it `open`, and the
   primitive owns the closed state. Its own contract is checked just above. */
  const collapsedPanel = find(
    toolbarTree,
    (node) => node.type === '@/components/Collapse:default' && node.props?.['aria-label'] === '高级筛选条件',
  );
  assert.equal(collapsedPanel?.props.open, false, 'collapsed advanced controls are closed');
  assert.ok(
    find(
      toolbarTree,
      (node) => node.props?.label === '点赞数' && node.props?.value === '100' && node.props?.op === 'gte',
    ),
    'the panel opens on the query conditions',
  );
  assert.equal(
    find(
      toolbarTree,
      (node) => node.type === '@/components/Select:default' && node.props?.['aria-label'] === '排序方式',
    ).props.options.some((option) => option.value === '_score'),
    false,
    'relevance only where the query can be ranked',
  );
  toolbarHooks.dispose();
});

test('only the first feed page seeds and reserves the featured image', async () => {
  const hooks = harness();
  const reads = [];
  const { testComponent: SeededHome } = load(
    'app/page.tsx',
    {
      ...hooks.dependencies,
      'next/headers': { cookies: async () => new Map() },
      '@/lib/constants': { COOKIE_KEYS: {} },
      '@/lib/searchState': load('lib/searchState.ts'),
      '@/lib/searchQuery': { parseFingerprintCookie: () => 'safe', parseSortField: () => 'created_at' },
      '@/lib/feed.server': {
        readHomeFeed: (_fp, _sort, page) => reads.push(`feed:${page}`),
        readFeatured: () => reads.push('featured'),
      },
    },
    {},
    'SeededHome',
  );
  let params;
  const { HomeGallerySkeleton } = load('app/HomeContent.tsx', {
    ...hooks.dependencies,
    react: { ...hooks.react, Component: class Component {} },
    '@/lib/searchState': load('lib/searchState.ts'),
    '@/components/BackgroundLocation': { useBackgroundSearchParams: () => params },
  });
  for (const [query, expected] of [
    ['', ['feed:1', 'featured']],
    ['page=2', ['feed:2']],
    ['view=discussed', []],
    ['view=discussed&page=2', []],
  ]) {
    params = new URLSearchParams(query);
    reads.length = 0;
    await SeededHome({ searchParams: Promise.resolve(Object.fromEntries(params)) });
    assert.deepEqual(reads, expected, query);
    const banner = byType(HomeGallerySkeleton(), '@/components/FeaturedBanner:FeaturedBannerSkeleton');
    assert.equal(Boolean(banner), expected.includes('featured'), query);
  }
  hooks.dispose();
});

test('HomeContent FeedList waits for fingerprint, resets page on filter change, and pauses behind forum', async () => {
  const { windowMock } = createWindowFixture('https://example.test/');
  let browsingFp = 'safe|-|d|-|';
  const homeHooks = harness();
  const homeArgs = [];
  let homePage = 3;
  const homePageChanges = [];
  const { testComponent: FeedList } = load(
    'app/HomeContent.tsx',
    {
      ...homeHooks.dependencies,
      /* `Component` for the failed page turn's pre-commit measurement (a class, because only a class
     sees the DOM before React mutates it); the page flow under test never mounts it. */
      react: {
        ...homeHooks.dependencies.react,
        useDeferredValue: (value) => value,
        useTransition: () => [false, (run) => run()],
        Component: class Component {},
      },
      'next/navigation': { useRouter: () => ({ push() {} }), usePathname: () => '/' },
      '@/lib/api/client': { getBrowsingSettings: () => ({ homeSort: 'created_at' }) },
      '@/lib/hooks': { useDeferredLoading: () => false },
      '@/lib/overlay': { useMounted: () => true },
      '@/lib/resources': {
        homeFeed: { read: async () => ({ images: [], total: 0 }), prefetch() {} },
        browsingFingerprint: () => browsingFp,
        syncBrowsingCookie: () => {},
      },
      '@/lib/resource': {
        SKIP: 'SKIP',
        useResource: (_, args) => {
          homeArgs.push(args);
          return {
            data: args === 'SKIP' ? undefined : { images: [{ id: 1 }], total: 1 },
            refresh: () => {},
            isLoading: false,
          };
        },
      },
    },
    { window: windowMock },
    'FeedList',
  );
  const onHomePageChange = (page) => {
    homePageChanges.push(page);
    homePage = page;
  };
  const renderHome = () =>
    FeedList({
      seed: null,
      page: homePage,
      setPage: onHomePageChange,
      turnPage: assert.fail,
      enabled: true,
      reloadBanner() {},
    });
  homeHooks.render(renderHome);
  assert.equal(homeArgs.at(-1), 'SKIP', 'missing SSR seed must wait for the device fingerprint');
  await homeHooks.effects();
  homeHooks.render(renderHome);
  assert.equal(
    homeArgs.filter((args) => args !== 'SKIP').length,
    1,
    'cold no-seed initialization requests exactly one resolved fingerprint',
  );
  assert.equal(homeArgs.at(-1).page, 3, 'the page in the address is the page read');
  browsingFp = 'safe:four';
  windowMock.dispatchEvent({ type: 'settings_updated' });
  homeHooks.render(renderHome);
  assert.equal(homeArgs.at(-1).fp, 'safe:four');
  assert.deepEqual(homePageChanges, [1], 'a live filter change turns the list back to its first page');
  assert.equal(homeArgs.at(-1).page, 1);
  homeHooks.render(() =>
    FeedList({
      seed: null,
      page: 1,
      setPage: onHomePageChange,
      turnPage: assert.fail,
      enabled: false,
      reloadBanner() {},
    }),
  );
  assert.equal(homeArgs.at(-1), 'SKIP', 'a gallery waiting behind the forum reads nothing (R12-006)');
  homeHooks.dispose();
});

test('home retries respect the current request, rate limits and the active tab', async () => {
  const { windowMock } = createWindowFixture('https://example.test/?page=2');
  const ui = harness();
  const requests = [];
  let pending = false;
  const read = {
    isPrevious: true,
    error: new apiErrors.ApiError('http', { status: 429 }),
    refresh: () => requests.push('browser'),
  };
  let current = read;
  const { testComponent: useFeedPage } = load(
    'app/HomeContent.tsx',
    {
      ...ui.dependencies,
      react: { ...ui.react, Component: class {}, useTransition: () => [pending, (run) => run()] },
      'next/navigation': { useRouter: () => ({ refresh: () => requests.push('route') }) },
      '@/lib/api/errors': apiErrors,
      '@/lib/api/galleryScheduler': { galleryBlock: () => ({ until: 0 }) },
      '@/lib/feedKeys': load('lib/feedKeys.ts'),
      '@/lib/searchState': searchState,
      '@/lib/tabIntent': load('lib/tabIntent.ts', {}, { window: windowMock }),
      '@/lib/resource': { useResource: () => read },
      '@/lib/resources': { homeFeed: { peek: () => current } },
    },
    { window: windowMock, navigator: { onLine: true } },
    'useFeedPage',
  );
  const render = async () => {
    const result = ui.render(() => useFeedPage({ page: 2, sort: 'score', fp: 'fp' }, true, null, assert.fail));
    await ui.effects();
    return result;
  };

  assert.equal((await render()).error.status, 429, 'a rate limit must not cause a route refresh');
  read.error = new apiErrors.ApiError('network');
  current = { isLoading: true };
  await render();
  assert.deepEqual(requests, [], 'a failed prefetch has already been superseded');

  current = read;
  read.error = new apiErrors.ApiError('timeout');
  assert.equal((await render()).isLoading, true);
  assert.deepEqual(requests, ['route']);
  const failed = await render();
  assert.equal(failed.error, read.error);
  failed.refresh();
  pending = true;
  await render();
  windowMock.history.pushState(null, '', '/?tab=forum');
  pending = false;
  await render();
  assert.deepEqual(requests, ['route', 'route'], 'a late manual retry must not refetch a hidden feed');
  ui.dispose();
});

test('AdminConsole tab switches replace address and never overwrite a later route', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { windowMock, historyWrites, getUrl, setUrl } = createWindowFixture('https://example.test/admin');
  const adminHooks = harness();
  const adminRegistry = load('components/admin/registry.tsx', {
    ...adminHooks.dependencies,
    './sections': load('components/admin/sections.ts'),
  });
  const adminAddress = load(
    'app/admin/address.ts',
    {
      '@/lib/historyLayers': { isHistoryLayerState: () => false },
      '@/lib/overlay': { hasModalLayer: () => false, subscribeScreenQuiet: () => () => {} },
      '@/components/admin/registry': adminRegistry,
    },
    { window: windowMock },
  );
  const { testComponent: Admin } = load(
    'app/admin/page.tsx',
    {
      ...adminHooks.dependencies,
      '@/components/BackgroundLocation': { useBackgroundSearchParams: () => getUrl().searchParams },
      '@/components/admin/registry': adminRegistry,
      './address': adminAddress,
    },
    { window: windowMock },
    '() => AdminConsole({ token: "A", role: "super_admin", viewerId: 1 })',
  );
  const adminWrites = historyWrites.length;
  byType(adminHooks.render(Admin), '@/components/Tabs:default').props.onChange('users');
  assert.equal(historyWrites.length, adminWrites + 1, 'one address write per tab change');
  assert.equal(
    historyWrites.at(-1)[0],
    'replace',
    'a tab change replaces the address: Back leaves the console (decision 18)',
  );
  assert.equal(getUrl().searchParams.get('tab'), 'users', 'the address changes in the event handler');
  byType(adminHooks.render(Admin), '@/components/Tabs:default').props.onChange('welcome');
  assert.equal(historyWrites.at(-1)[0], 'replace');
  assert.equal(getUrl().search, '', 'the overview is the bare /admin');
  setUrl(new URL('https://example.test/search'));
  t.mock.timers.tick(600);
  assert.equal(getUrl().pathname, '/search', 'no delayed tab navigation can overwrite a later route');
  adminHooks.dispose();
});

/* Publishing a forum post — fields checked at the field, a cover that is still uploading holding
   the post, one send per press, the draft kept until the post is out — is exercised against the
   form itself in `tests/unit/forum.test.mjs`; /forum/create is a shell around it now. */

test('glossary SyncDialog validates ranges, counts rejected pages, and stops cleanly mid-flight', async () => {
  const account = 'A';
  /* One realm's Error for the dialog and both modules, so a backend sentence is recognised as one. */
  const adminSuccess = load('lib/adminMutations.ts', {}, { Error, Response });
  const syncErrors = load('lib/api/errors.ts', {}, { Error });
  const glossaryModel = load('components/admin/glossary/model.ts', {
    '@/lib/format': load('lib/format.ts'),
  });
  let tree;
  function syncFixture({ importTags } = {}) {
    const hooks = harness();
    const toasts = [];
    const derpiReads = [];
    const imports = [];
    const finished = [];
    const running = [];
    const syncModule = load(
      'components/admin/glossary/SyncDialog.tsx',
      {
        ...hooks.dependencies,
        '@/components/Toast': { showToast: (message, tone) => toasts.push({ message, tone }) },
        '@/lib/hooks': { readToken: () => account },
        '@/lib/adminMutations': adminSuccess,
        '@/lib/api/errors': syncErrors,
        '@/lib/api/derpi': {
          getDerpiPopularTags: async (page, signal) => {
            derpiReads.push({ page, signal });
            return {
              tags: [
                { name: 'Pony', category: 'species', images: 9 },
                { name: 'safe', category: 'rating', images: 8 },
              ],
            };
          },
        },
        '@/lib/api/admin': {
          batchImportDictionaryTags: (token, tasks) => {
            imports.push(tasks);
            return importTags ? importTags(tasks) : Promise.resolve({ created: tasks.length, skipped: 0, failed: 0 });
          },
        },
        './model': glossaryModel,
      },
      { setTimeout: (fn) => setTimeout(fn, 0), Response, AbortController, Error },
    );
    const props = {
      open: true,
      token: account,
      onClose() {},
      onRunningChange: (value) => running.push(value),
      onFinished: (result) => finished.push(result),
    };
    return {
      hooks,
      toasts,
      derpiReads,
      imports,
      finished,
      running,
      render: () => hooks.render(() => syncModule.default(props)),
    };
  }
  const syncForm = (view) => find(view, (node) => node.type === '../AdminForm:AdminForm');
  const syncField = (view, label) =>
    find(view, (node) => node.type === '@/components/Input:Input' && node.props.label === label);

  const invalidSync = syncFixture();
  tree = invalidSync.render();
  syncField(tree, '起始页').props.onChange({ target: { value: '-2' } });
  tree = invalidSync.render();
  syncForm(tree).props.onSubmit();
  await flush();
  tree = invalidSync.render();
  assert.equal(invalidSync.derpiReads.length + invalidSync.imports.length, 0, 'a bad range sends nothing');
  assert.equal(syncField(tree, '起始页').props.error, '起始页须为正整数', 'and is said on its own field');

  /* The adapter answers counts, or throws the backend's refusal (`403 {error:{code,message}}`). */
  const rejectedSync = syncFixture({
    importTags: async () => {
      throw new syncErrors.ApiError('http', {
        status: 403,
        code: 'FORBIDDEN',
        serverMessage: '权限不足',
      });
    },
  });
  tree = rejectedSync.render();
  await rejectedSync.hooks.effects();
  syncField(tree, '结束页').props.onChange({ target: { value: '1' } });
  tree = rejectedSync.render();
  syncForm(tree).props.onSubmit();
  for (let i = 0; i < 10; i++) await flush();
  assert.equal(rejectedSync.imports.length, 1, 'one batch write per page');
  assert.deepEqual(
    rejectedSync.imports[0].map((task) => [task.en, task.cn, task.category, task.search_count]),
    [
      ['pony', '未翻译', 'species', 9],
      ['safe', '未翻译', 'rating', 8],
    ],
  );
  assert.equal(rejectedSync.finished.length, 1);
  assert.equal(rejectedSync.finished[0].created, 0, 'a rejected page never counts as imported');
  assert.equal(rejectedSync.finished[0].failedPages, 1);
  assert.deepEqual(rejectedSync.toasts.at(-1), { message: '权限不足', tone: 'error' });
  assert.deepEqual(rejectedSync.running, [true, false]);

  const writing = deferred();
  const stoppedSync = syncFixture({ importTags: () => writing.promise });
  tree = stoppedSync.render();
  await stoppedSync.hooks.effects();
  syncField(tree, '结束页').props.onChange({ target: { value: '3' } });
  tree = stoppedSync.render();
  syncForm(tree).props.onSubmit();
  for (let i = 0; i < 4; i++) await flush();
  assert.equal(stoppedSync.imports.length, 1);
  tree = stoppedSync.render();
  find(
    tree,
    (node) => node.type === '@/components/Button:default' && node.props.children === '停止同步',
  ).props.onClick();
  writing.resolve({ created: 2, skipped: 0, failed: 0 });
  for (let i = 0; i < 10; i++) await flush();
  assert.equal(stoppedSync.imports.length, 1, 'Stop lets the write in flight settle and sends no next page');
  assert.equal(stoppedSync.derpiReads.length, 1);
  assert.equal(stoppedSync.finished[0].stopped, true);
  assert.equal(
    stoppedSync.finished[0].created,
    2,
    'an acknowledged write that was in flight when stopped still counts',
  );
  stoppedSync.hooks.dispose();
});
