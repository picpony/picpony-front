/** Detail arrival skeletons, 1-frame pending bootstrap, FollowHeight and playDetailArrival contracts. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
import { REPO_ROOT, deferred, flush, plain, readRepoFile } from '../helpers/env.mjs';
import { createReactHarness, findAllElements, findElement, loadTsModule } from '../helpers/vmLoader.mjs';

requireTypeStripping('detailArrival');

const tagCategories = await import('@/lib/tagCategories.ts');
const hostRequire = createRequire(import.meta.url);
const load = (file, overrides = {}, globals = {}) =>
  loadTsModule(file, {
    overrides: { '@/lib/useGlossaryEpoch': { useGlossaryEpoch: () => 0 }, ...overrides },
    globals,
    resolveImports: false,
  });

function expandTree(node) {
  if (Array.isArray(node)) return node.map(expandTree);
  if (!node || typeof node !== 'object') return node;
  if (typeof node.type === 'function') return expandTree(node.type(node.props));
  if (node.props?.children !== undefined) {
    return { ...node, props: { ...node.props, children: expandTree(node.props.children) } };
  }
  return node;
}

/** Populate React ref objects found in a rendered JSX tree with queryable nodes, clearing stale refs. */
function attachRefs(tree, seenRefs = new Set()) {
  const present = new Set();
  const makeNode = (element) => ({
    ...element,
    querySelectorAll(selector) {
      if (selector === '[data-image-detail-tag-arrival]') {
        return findAllElements(element, (el) => el.props?.['data-image-detail-tag-arrival'] !== undefined);
      }
      return [];
    },
  });
  const visit = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    const ref = node.props?.ref;
    if (ref && typeof ref === 'object' && 'current' in ref) {
      seenRefs.add(ref);
      present.add(ref);
      ref.current = makeNode(node);
    }
    for (const [key, value] of Object.entries(node.props ?? {})) {
      if (key === 'ref') continue;
      visit(value);
    }
  };
  visit(tree);
  for (const ref of seenRefs) {
    if (!present.has(ref)) ref.current = null;
  }
  return seenRefs;
}

function createFrameQueue() {
  let nextId = 1;
  const callbacks = new Map();
  return {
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
    flushOne() {
      const entries = [...callbacks.entries()];
      callbacks.clear();
      for (const [, fn] of entries) fn(16);
      return entries.length;
    },
  };
}

function loadTagListWithHarness(jsxRuntime, hooks = createReactHarness()) {
  const tagSections = load('components/detail/DetailTagSections.tsx', {
    'react/jsx-runtime': jsxRuntime,
    '@/components/Skeleton': { default: 'Skeleton' },
  });
  const mod = load(
    'components/TagList.tsx',
    {
      react: hooks.react,
      'react-icons/md': { MdInfoOutline: 'Info' },
      '@/components/IconButton': { default: 'IconButton' },
      'react/jsx-runtime': jsxRuntime,
      '@/components/Button': { default: 'Button' },
      '@/components/Chip': { default: 'Chip' },
      '@/components/EmptyState': { default: 'EmptyState' },
      '@/components/FollowHeight': { default: 'FollowHeight' },
      '@/components/detail/DetailTagSections': tagSections,
      '@/components/Tooltip': { useTooltip: () => ({ anchorRef: { current: null }, anchorProps: {}, tooltip: null }) },
      '@/lib/format': { formatCount: (n) => String(n) },
      '@/lib/hero/runtime': { getImageHeroNavigation: () => null },
      '@/lib/tagCategories': tagCategories,
      '@/lib/tagTranslations': { tagTranslationKey: (t) => t },
    },
    { window: { setTimeout: () => 1, clearTimeout() {} } },
  );
  return { ...mod, hooks };
}

test('tag order uses the entire picture, with stable groups and explicit namespaces before glossary matches', () => {
  const { groupTags, visibleTagsOf } = loadTagListWithHarness(createReactHarness().jsxRuntime);
  const general = Array.from({ length: 30 }, (_, i) => `ordinary ${i}`);
  const tags = [
    ...general,
    'artist:rainbow',
    'oc:safe',
    'suggestion:skip',
    'spoiler:skip',
    'grimdark',
    'content_fanmade:story',
    'official',
    'origin:show',
    'pony',
    'species:griffon',
    'fluttershy',
    'safe',
    'character:rainbow',
    'unknown',
  ];
  const groups = groupTags(Object.freeze(tags), {
    rainbow: 'species',
    pony: 'species',
    fluttershy: 'character',
    official: 'content_official',
    unknown: 'undefined-category',
  });
  const first = ['safe', 'grimdark', 'fluttershy', 'character:rainbow', 'pony', 'species:griffon'];
  assert.deepEqual(plain(groups), {
    artists: ['rainbow'],
    ocs: ['safe'],
    regularTags: [...first, 'origin:show', 'official', 'content_fanmade:story', ...general, 'unknown'],
  });
  const limits = { imageId: 1, artists: 1, ocs: 1, regular: 24 };
  const visible = visibleTagsOf(groups, limits);
  assert.deepEqual(plain(visible.slice(0, 8)), ['artist:rainbow', 'oc:safe', ...first]);
  assert.deepEqual(plain(visibleTagsOf(groups, { ...limits, regular: 104 }).slice(0, visible.length)), plain(visible));
});

test('counts wait for glossary ranking only when it can change the visible slice', async () => {
  const tags = loadTagListWithHarness(createReactHarness().jsxRuntime);
  const hooks = createReactHarness();
  const counts = [];
  const lookups = [];
  const glossary = deferred();
  const { default: DetailBodyTail } = loadTsModule('components/detail/DetailBodyTail.tsx', {
    fallbackProxy: true,
    overrides: {
      '@/lib/useGlossaryEpoch': { useGlossaryEpoch: () => 0 },
      ...hooks.dependencies,
      '@/components/TagList': { ...tags, default: 'TagList' },
      '@/lib/constants': { LS_KEYS: {} },
      '@/lib/hooks': { useStoredBoolean: () => true },
      '@/lib/imageSources': { sourceLinksOf: () => [] },
      '@/lib/hero/publish': { publishWhenHeroSettled: () => () => {} },
      '@/lib/tagCounts': { loadTagCounts: async (names) => counts.push([...names]) },
      '@/lib/tagTranslations': {
        rememberTagGlossary() {},
        tagTranslationKey: (tag) => tag.split(':').at(-1),
        loadTagTranslations: async (names, collect) => {
          lookups.push([...names]);
          await glossary.promise;
          collect({ pony: null }, { pony: 'species' });
        },
      },
    },
  });
  const render = async (names, seedGlossary = null) => {
    const tree = hooks.render(() =>
      DetailBodyTail({
        imageId: 1,
        image: { id: 1, tags: names },
        record: null,
        bodyError: null,
        offline: true,
        deferredBodyReady: true,
        presentation: 'page',
        seedGlossary,
        cancelReplyRef: { current: null },
      }),
    );
    await hooks.effects();
    return findElement(tree, (el) => el.type === 'TagList').props;
  };
  await render(['artist:one', 'safe', 'pony']);
  assert.deepEqual(counts, [['safe', 'pony']], 'even cached counts would miss the layout window if serialized');
  hooks.dispose();

  const ordinary = Array.from({ length: 24 }, (_, i) => `tag ${i}`);
  const long = [...ordinary, 'pony'];
  await render(long);
  assert.equal(counts.length, 1, 'no request for a provisional top 24');
  glossary.resolve();
  await flush();
  assert.deepEqual(counts[1], ['pony', ...ordinary.slice(0, 23)]);
  hooks.dispose();

  const seeded = await render(long, {
    translations: Object.fromEntries(long.map((tag) => [tag, null])),
    categories: { pony: 'species' },
  });
  seeded.onShowMore('regular');
  assert.deepEqual(counts.slice(2), [counts[1], ['tag 23']]);
  assert.equal(lookups.length, 3, 'a negative server seed is rechecked; expanding still does not duplicate the read');
  await flush();
  hooks.dispose();
});

test('tag colours use the same hue for chip pairs and suggestion dots', () => {
  const { tagCategory, tagCategoryDot, tagChipColors } = tagCategories;
  for (const [tag, category, hue] of [
    ['artist:safe', 'rating', 'blue'],
    ['oc:rainbow', 'character', 'iris'],
    ['rainbow dash', 'character', 'slate'],
    ['SPECIES:pony', 'general', 'lime'],
    ['g4', 'origin', 'jade'],
    ['show', 'content_official', 'glacier'],
    ['story', 'content-fanmade', 'honey'],
    ['bad tag', 'error', 'copper'],
    ['safe', 'rating', 'green'],
    ['suggestive', 'rating', 'yellow'],
    ['questionable', 'rating', 'orange'],
    ['explicit', 'rating', 'red'],
    ['semi-grimdark', 'rating', 'indigo'],
    ['grimdark', 'rating', 'purple'],
    ['grotesque', 'rating', 'red'],
  ]) {
    assert.equal(tagChipColors(tag, category), `bg-accent-${hue} text-on-accent-${hue}`);
    assert.equal(tagCategoryDot(category, tag), `bg-on-accent-${hue}`);
  }
  for (const name of ['general', 'unknown', 'constructor', '__proto__']) {
    assert.equal(tagChipColors(name, name), undefined);
    assert.equal(tagCategoryDot(name, name), 'bg-outline');
    assert.equal(tagCategory(name, name).order, tagCategory('general').order);
  }
});

test('playDetailArrival animates opacity on defaultEffects, respects motion/hero gates, and cancels cleanly', () => {
  class FakeHTMLElement {
    constructor(name) {
      this.name = name;
      this.calls = [];
    }
    animate(keyframes, options) {
      const animation = {
        keyframes,
        options,
        cancelled: false,
        cancel() {
          this.cancelled = true;
        },
      };
      this.calls.push(animation);
      return animation;
    }
  }

  let allowEntrance = true;
  let tier = 'standard';
  const document = { documentElement: { dataset: { imageHeroState: 'detail-idle' } } };
  const timingCalls = [];
  const { playDetailArrival } = load(
    'components/detail/detailArrival.ts',
    {
      '@/lib/appearance': {
        entranceMotion: () => allowEntrance,
        motionTier: (category) => (category === 'entrance' ? tier : 'standard'),
      },
      '@/lib/springTiming': {
        springTiming: (spring, category) => {
          timingCalls.push({ spring, category });
          return { duration: 200, easing: 'linear(0, 1)' };
        },
      },
    },
    { document, HTMLElement: FakeHTMLElement },
  );

  // 1. Plays opacity 0 -> 1 with defaultEffects/entrance & fill: backwards at detail-idle.
  const block = new FakeHTMLElement('info');
  const cancel = playDetailArrival([block]);
  assert.deepEqual(timingCalls, [{ spring: 'defaultEffects', category: 'entrance' }]);
  assert.equal(block.calls.length, 1);
  assert.deepEqual(plain(block.calls[0].keyframes), [{ opacity: 0 }, { opacity: 1 }]);
  assert.deepEqual(plain(block.calls[0].options), { duration: 200, easing: 'linear(0, 1)', fill: 'backwards' });
  cancel();
  assert.equal(block.calls[0].cancelled, true);

  // 2. Skips during active Hero flight.
  document.documentElement.dataset.imageHeroState = 'opening.flight';
  playDetailArrival([block]);
  assert.equal(block.calls.length, 1);

  // 3. Skips when entrance motion is off or tier is off.
  document.documentElement.dataset.imageHeroState = 'detail-idle';
  allowEntrance = false;
  playDetailArrival([block]);
  assert.equal(block.calls.length, 1);

  allowEntrance = true;
  tier = 'off';
  playDetailArrival([block]);
  assert.equal(block.calls.length, 1);
});

test('PicDetail uses shimmer DetailTagSkeleton instead of static placeholders while preserving closingPruned & actionsMounted', () => {
  const source = readRepoFile('components/PicDetail.tsx');
  assert.equal(source.includes('StaticRegularTagPlaceholder'), false, 'StaticRegularTagPlaceholder must be removed');
  assert.ok(source.includes('<DetailTagSkeleton />'), 'PicDetail must render shimmer DetailTagSkeleton');
  assert.ok(source.includes('closingPruned'), 'PicDetail must preserve closingPruned');
  assert.ok(source.includes('actionsMounted'), 'PicDetail must preserve actionsMounted');

  // Verify DetailTagSkeleton renders zero-hook shimmer pills with the exact tag box geometry.
  const { jsxRuntime } = createReactHarness();
  const skeleton = load('components/Skeleton.tsx', {
    'react/jsx-runtime': jsxRuntime,
    '@/lib/utils': { cn: (...parts) => parts.filter(Boolean).join(' ') },
  });
  const { default: DetailTagSkeleton } = load('components/detail/DetailTagSections.tsx', {
    'react/jsx-runtime': jsxRuntime,
    '@/components/Skeleton': skeleton,
  });
  const tree = expandTree(DetailTagSkeleton());
  const shimmers = findAllElements(tree, (el) => /\bskeleton\b/.test(String(el.props?.className ?? '')));
  assert.equal(shimmers.length, 2, 'DetailTagSkeleton renders two shimmer skeleton pills');
  assert.ok(shimmers[0].props.className.includes('h-8 w-16 pointer-coarse:my-1'));
  assert.ok(shimmers[1].props.className.includes('h-8 w-24 pointer-coarse:my-1'));
});

test('DetailBodyTail + TagList bootstrap overlay tags in 1 rAF, chain info in 2 rAFs, and fade arriving tags & info', async () => {
  const frames = createFrameQueue();
  const hooks = createReactHarness();
  const react = { ...hooks.react, startTransition: (fn) => fn() };
  const tagListMod = loadTagListWithHarness(hooks.jsxRuntime);
  const TagListAdapter = (props) => tagListMod.hooks.render(() => tagListMod.default(props));
  let stepAnimating = false;
  const runtimeListeners = new Set();
  const arrivalCalls = [];

  const { default: DetailBodyTail } = load(
    'components/detail/DetailBodyTail.tsx',
    {
      react,
      'react/jsx-runtime': hooks.jsxRuntime,
      'next/dynamic': { default: () => 'TagInfoModal' },
      '@/components/ErrorRetry': { default: 'ErrorRetry' },
      '@/components/FollowHeight': { default: 'FollowHeight' },
      '@/components/TagList': {
        default: TagListAdapter,
        BATCH_SIZES: tagListMod.BATCH_SIZES,
        groupTags: tagListMod.groupTags,
        visibleTagsOf: tagListMod.visibleTagsOf,
      },
      '@/components/detail/DetailDescription': { default: 'DetailDescription' },
      '@/components/detail/DetailSources': { default: 'DetailSources' },
      '@/components/detail/DetailTagSections': { default: 'DetailTagSkeleton' },
      '@/components/detail/detailArrival': {
        playDetailArrival: (blocks) => {
          arrivalCalls.push([...blocks]);
          return () => {};
        },
      },
      '@/lib/api/errors': { apiErrorMessage: () => 'err', isNotFound: () => false, isRetryable: () => false },
      '@/lib/constants': { LS_KEYS: { showTagCounts: 'c', showChineseTags: 'cn' } },
      '@/lib/hero/publish': { publishWhenHeroSettled: () => () => {} },
      '@/lib/hero/runtime': {
        isImageHeroDetailDataPublishable: () => true,
        isImageHeroStepAnimating: () => stepAnimating,
        subscribeImageHeroRuntime: (fn) => {
          runtimeListeners.add(fn);
          return () => runtimeListeners.delete(fn);
        },
      },
      '@/lib/hooks': { useStoredBoolean: () => false },
      '@/lib/imageComments': { prefetchImageComments() {} },
      '@/lib/imageSources': { sourceLinksOf: (img) => img.source_urls ?? [] },
      '@/lib/scrollTo': { scrollAppToElement() {} },
      '@/lib/tagCounts': { loadTagCounts: () => Promise.resolve() },
      '@/lib/tagTranslations': {
        rememberTagGlossary() {},
        tagTranslationKey: (tag) => tag.toLowerCase(),
        loadTagTranslations: async () => ({}),
        peekTagGlossary: () => ({ translations: {}, categories: {} }),
      },
    },
    {
      requestAnimationFrame: frames.requestAnimationFrame,
      cancelAnimationFrame: frames.cancelAnimationFrame,
    },
  );

  const image = {
    id: 42,
    tags: ['artist:PonyArtist', 'oc:PonyOC', 'safe', 'pony'],
    description: 'A lovely pony drawing.',
    source_urls: ['https://example.test/art/42'],
  };
  let stepping = false;
  const baseProps = {
    imageId: 42,
    image,
    record: image,
    recordPending: false,
    bodyError: null,
    offline: false,
    deferredBodyReady: true,
    presentation: 'overlay',
    seedGlossary: null,
    scrollerRef: null,
    targetCommentId: null,
    isStepping: () => stepping,
    onRetryRecord() {},
    onLayeredChange() {},
    onReplyActiveChange() {},
    cancelReplyRef: { current: null },
  };

  const refs = new Set();
  const renderOnce = (props = baseProps) => {
    const rawTree = hooks.render(() => DetailBodyTail(props));
    const expanded = expandTree(rawTree);
    attachRefs(expanded, refs);
    return { rawTree, expanded };
  };

  // Frame 0 (overlay mount): TagList mounts in pending=true with tags=undefined.
  stepAnimating = true;
  let { rawTree, expanded } = renderOnce();
  await hooks.effects();

  const follow0 = findElement(expanded, (el) => el.type === 'FollowHeight');
  assert.equal(follow0.props.watch, 'pending');
  assert.equal(
    findElement(expanded, (el) => el.type === 'DetailDescription'),
    undefined,
  );

  const tagList0 = findElement(rawTree, (el) => el.type === TagListAdapter);
  assert.equal(tagList0.props.pending, true);
  assert.equal(tagList0.props.tags, undefined);
  assert.equal(
    findAllElements(expanded, (el) => el.props?.['data-image-detail-tag-arrival'] !== undefined).length,
    0,
    'pending TagList marks zero arrival blocks',
  );
  assert.equal(frames.pendingCount(), 0, 'rAF must wait while step animation is active');
  assert.equal(arrivalCalls.length, 0);

  // Step finishes -> runtime notifies -> schedules 1 rAF for tagsPublished.
  stepAnimating = false;
  for (const fn of [...runtimeListeners]) fn();
  assert.equal(frames.pendingCount(), 1);
  frames.flushOne();

  ({ rawTree, expanded } = renderOnce());
  await hooks.effects();
  const tagList1 = findElement(rawTree, (el) => el.type === TagListAdapter);
  assert.equal(tagList1.props.pending, false, 'tagsPublished flips TagList in place after 1 rAF');
  assert.deepEqual(tagList1.props.tags, image.tags);
  assert.equal(
    findElement(expanded, (el) => el.type === 'DetailDescription'),
    undefined,
    'info/bodyTail must wait 2 rAFs after tagsPublished',
  );
  assert.equal(arrivalCalls.length, 1, 'pending true->false fades arriving tag blocks via playDetailArrival');
  const tagTargets = arrivalCalls[0];
  assert.equal(tagTargets.length, 3, 'fades artists section, ocs section, and regular chip wrapper');
  assert.ok(findElement(tagTargets[0], (el) => el.props?.['data-image-detail-tag-section'] === 'artists'));
  assert.ok(findElement(tagTargets[1], (el) => el.props?.['data-image-detail-tag-section'] === 'ocs'));
  assert.equal(
    findElement(tagTargets[2], (el) => el.type === 'h2'),
    undefined,
    'regular arrival target must exclude persistent <h2>标签</h2>',
  );
  assert.ok(
    findElement(tagTargets[2], (el) => el.type === 'Chip'),
    'regular arrival target wraps tag chips',
  );

  // 1st rAF after tagsPublished: still waiting for the 2nd rAF.
  assert.equal(frames.flushOne(), 1);
  ({ expanded } = renderOnce());
  await hooks.effects();
  assert.equal(
    findElement(expanded, (el) => el.type === 'DetailDescription'),
    undefined,
  );
  assert.equal(arrivalCalls.length, 1);

  // 2nd rAF after tagsPublished: bodyTailReady flips true, info mounts and fades via playDetailArrival.
  assert.equal(frames.flushOne(), 1);
  ({ expanded } = renderOnce());
  await hooks.effects();
  const follow2 = findElement(expanded, (el) => el.type === 'FollowHeight');
  assert.notEqual(follow2.props.watch, 'pending');
  assert.ok(findElement(expanded, (el) => el.type === 'DetailDescription'));
  assert.equal(arrivalCalls.length, 2, 'arriving description/sources trigger playDetailArrival once');
  assert.equal(arrivalCalls[1][0].props.className, 'space-y-5 pb-5');

  // Subsequent re-render with tags & info already visible must not replay playDetailArrival.
  renderOnce();
  await hooks.effects();
  assert.equal(arrivalCalls.length, 2);

  // While isStepping() is true, newly arriving tags and info skip playDetailArrival.
  const image2 = { ...image, id: 43 };
  const props2 = { ...baseProps, imageId: 43, image: image2, record: image2 };
  renderOnce(props2);
  await hooks.effects();
  stepping = true;
  assert.equal(frames.flushOne(), 1);
  renderOnce(props2);
  await hooks.effects();
  assert.equal(frames.flushOne(), 1);
  renderOnce(props2);
  await hooks.effects();
  assert.equal(frames.flushOne(), 1);
  ({ expanded } = renderOnce(props2));
  await hooks.effects();
  assert.ok(findElement(expanded, (el) => el.type === 'DetailDescription'));
  assert.equal(arrivalCalls.length, 2, 'tag & info arrival fades must be skipped while isStepping() is true');
  stepping = false;

  // When deferredBodyReady is false, DetailBodyTail renders shimmer DetailTagSkeleton.
  ({ expanded } = renderOnce({ ...baseProps, deferredBodyReady: false }));
  await hooks.effects();
  assert.ok(findElement(expanded, (el) => el.type === 'DetailTagSkeleton'));

  tagListMod.hooks.dispose();
  hooks.dispose();
});

test('DetailBodyTail page presentation renders tags and info immediately without initial playDetailArrival', async () => {
  const frames = createFrameQueue();
  const hooks = createReactHarness();
  const react = { ...hooks.react, startTransition: (fn) => fn() };
  const tagListMod = loadTagListWithHarness(hooks.jsxRuntime);
  const TagListAdapter = (props) => tagListMod.hooks.render(() => tagListMod.default(props));
  const arrivalCalls = [];

  const { default: DetailBodyTail } = load(
    'components/detail/DetailBodyTail.tsx',
    {
      react,
      'react/jsx-runtime': hooks.jsxRuntime,
      'next/dynamic': { default: () => 'TagInfoModal' },
      '@/components/ErrorRetry': { default: 'ErrorRetry' },
      '@/components/FollowHeight': { default: 'FollowHeight' },
      '@/components/TagList': {
        default: TagListAdapter,
        BATCH_SIZES: tagListMod.BATCH_SIZES,
        groupTags: tagListMod.groupTags,
        visibleTagsOf: tagListMod.visibleTagsOf,
      },
      '@/components/detail/DetailDescription': { default: 'DetailDescription' },
      '@/components/detail/DetailSources': { default: 'DetailSources' },
      '@/components/detail/DetailTagSections': { default: 'DetailTagSkeleton' },
      '@/components/detail/detailArrival': {
        playDetailArrival: (blocks) => {
          arrivalCalls.push([...blocks]);
          return () => {};
        },
      },
      '@/lib/api/errors': { apiErrorMessage: () => 'err', isNotFound: () => false, isRetryable: () => false },
      '@/lib/constants': { LS_KEYS: { showTagCounts: 'c', showChineseTags: 'cn' } },
      '@/lib/hero/publish': { publishWhenHeroSettled: () => () => {} },
      '@/lib/hero/runtime': {
        isImageHeroDetailDataPublishable: () => true,
        isImageHeroStepAnimating: () => false,
        subscribeImageHeroRuntime: () => () => {},
      },
      '@/lib/hooks': { useStoredBoolean: () => false },
      '@/lib/imageComments': { prefetchImageComments() {} },
      '@/lib/imageSources': { sourceLinksOf: (img) => img.source_urls ?? [] },
      '@/lib/scrollTo': { scrollAppToElement() {} },
      '@/lib/tagCounts': { loadTagCounts: () => Promise.resolve() },
      '@/lib/tagTranslations': {
        rememberTagGlossary() {},
        tagTranslationKey: (tag) => tag.toLowerCase(),
        loadTagTranslations: async () => ({}),
        peekTagGlossary: () => ({ translations: {}, categories: {} }),
      },
    },
    {
      requestAnimationFrame: frames.requestAnimationFrame,
      cancelAnimationFrame: frames.cancelAnimationFrame,
    },
  );

  const image = {
    id: 7,
    tags: ['artist:Direct', 'solo', 'pony', 'safe'],
    description: 'Direct SSR page.',
    source_urls: [],
  };
  const rawTree = hooks.render(() =>
    DetailBodyTail({
      imageId: 7,
      image,
      record: image,
      recordPending: false,
      bodyError: null,
      offline: false,
      deferredBodyReady: true,
      presentation: 'page',
      seedGlossary: {
        translations: { solo: null, pony: '小马', safe: null, direct: null },
        categories: { pony: 'species' },
      },
      scrollerRef: null,
      targetCommentId: null,
      isStepping: () => false,
      onRetryRecord() {},
      onLayeredChange() {},
      onReplyActiveChange() {},
      cancelReplyRef: { current: null },
    }),
  );
  const expanded = expandTree(rawTree);
  attachRefs(expanded);
  await hooks.effects();

  const tagList = findElement(rawTree, (el) => el.type === TagListAdapter);
  assert.equal(tagList.props.pending, false);
  assert.deepEqual(tagList.props.tags, image.tags);
  assert.equal(tagList.props.translations, undefined, 'English names do not disable category metadata');
  const chips = findAllElements(expanded, (el) => el.type === 'Chip');
  assert.deepEqual(
    chips.map((chip) => chip.props.children.props.children[0].props.children),
    ['Direct', 'safe', 'pony', 'solo'],
  );
  assert.equal(chips[1].props.colors, 'bg-accent-green text-on-accent-green');
  assert.equal(chips[2].props.colors, 'bg-accent-lime text-on-accent-lime');
  assert.equal(chips[3].props.colors, undefined);
  assert.ok(findElement(expanded, (el) => el.type === 'DetailDescription'));
  assert.equal(frames.pendingCount(), 0);
  assert.equal(arrivalCalls.length, 0, 'direct SSR/page paint must not play detail arrival fade');
  tagListMod.hooks.dispose();
  hooks.dispose();
});

test('TagChip keeps one stable Chip tree across async translations and navigateToTagSearch falls back when Hero router is unset', () => {
  const hooks = createReactHarness();
  const tooltipLabels = [];
  const assigned = [];
  const tagSections = load('components/detail/DetailTagSections.tsx', {
    'react/jsx-runtime': hooks.jsxRuntime,
    '@/components/Skeleton': { default: 'Skeleton' },
  });
  const { default: TagList } = load(
    'components/TagList.tsx',
    {
      react: hooks.react,
      'react-icons/md': { MdInfoOutline: 'Info' },
      '@/components/IconButton': { default: 'IconButton' },
      'react/jsx-runtime': hooks.jsxRuntime,
      '@/components/Button': { default: 'Button' },
      '@/components/Chip': { default: 'Chip' },
      '@/components/EmptyState': { default: 'EmptyState' },
      '@/components/FollowHeight': { default: 'FollowHeight' },
      '@/components/detail/DetailTagSections': tagSections,
      '@/components/Tooltip': {
        useTooltip: (label) => {
          tooltipLabels.push(label);
          return {
            anchorRef: { current: null },
            anchorProps: label ? { 'data-tooltip-anchor': '' } : {},
            tooltip: label ? { type: 'TooltipBubble', props: { label } } : null,
          };
        },
      },
      '@/lib/format': { formatCount: (n) => String(n) },
      '@/lib/hero/runtime': { getImageHeroNavigation: () => undefined },
      '@/lib/tagCategories': tagCategories,
      '@/lib/tagTranslations': { tagTranslationKey: (t) => t },
    },
    {
      window: {
        setTimeout: () => 1,
        clearTimeout() {},
        location: { assign: (href) => assigned.push(href) },
      },
    },
  );

  const limits = { imageId: 1, artists: 16, ocs: 16, regular: 24 };
  const renderWith = (translations) => {
    const raw = hooks.render(() =>
      TagList({
        tags: ['artist:Twilight', 'pony'],
        visibleTagLimits: limits,
        translations,
        onTagClick() {},
        onShowMore() {},
      }),
    );
    const chipNodes = findAllElements(raw, (el) => typeof el.type === 'function' && el.type.name === 'TagChip');
    return chipNodes.map((node) => ({
      tag: node.props.tag,
      label: node.props.label,
      rendered: node.type(node.props),
    }));
  };

  // Untranslated pass: TagChip renders Fragment -> [Chip, null] without switching wrapper type.
  const before = renderWith({});
  const ponyBefore = before.find((entry) => entry.tag === 'pony');
  assert.ok(ponyBefore);
  assert.equal(ponyBefore.rendered.type, hooks.jsxRuntime.Fragment);
  assert.equal(ponyBefore.rendered.props.children[0].type, 'Chip');
  assert.equal(ponyBefore.rendered.props.children[1], null);

  // Translated pass: TagList updates `applied` during render, so render twice like React's derived-state pass.
  tooltipLabels.length = 0;
  renderWith({ pony: '小马' });
  const after = renderWith({ pony: '小马' });
  const ponyAfter = after.find((entry) => entry.tag === 'pony');
  assert.ok(ponyAfter);
  assert.equal(ponyAfter.rendered.type, hooks.jsxRuntime.Fragment);
  assert.equal(ponyAfter.rendered.props.children[0].type, 'Chip');
  assert.equal(ponyAfter.rendered.props.children[1].type, 'TooltipBubble');
  assert.ok(tooltipLabels.includes('pony'), 'translated chip passes original tag to useTooltip');

  // Artist chip click falls back to window.location.assign when Hero navigation is not bound.
  const artist = after.find((entry) => entry.tag === 'Twilight');
  assert.ok(artist);
  artist.rendered.props.children[0].props.onClick();
  assert.deepEqual(assigned, ['/search?q=artist%3ATwilight']);
  hooks.dispose();
});

test('PicDetail clears stepPrunedId when step settled before subscribe, scales closingPruned delay, and skips pull-to-dismiss', async () => {
  const hooks = createReactHarness();
  const react = {
    ...hooks.react,
    startTransition: (fn) => fn(),
    useId: () => ':r1:',
    useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
  };
  const runtimeListeners = new Set();
  const runtime = { phase: 'detail-idle', direction: null, sessionId: null, imageId: 42, galleryExposed: false };
  let stepAnimating = false;
  let motionMultiplier = 1;
  let capturedPrepareSwap = null;
  const docAttrs = new Set();
  const timers = new Map();
  let nextTimerId = 1;

  const notifyRuntime = () => {
    for (const fn of [...runtimeListeners]) fn();
  };

  const image = {
    id: 42,
    width: 800,
    height: 600,
    tags: ['safe', 'pony'],
    view_url: 'https://derpicdn.net/img/view/42.png',
  };

  const { default: PicDetail } = load(
    'components/PicDetail.tsx',
    {
      react,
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
      '@/lib/appearance': { scaledMs: (ms) => ms * motionMultiplier },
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
        useDetailStep: (opts) => {
          capturedPrepareSwap = opts.onPrepareSwap;
          return {
            imageId: 42,
            neighbours: { inSequence: true, previous: 41, next: 43, canLoadPrevious: false, canLoadNext: false },
            loading: null,
            step() {},
            bindSwipe() {},
            isStepping: () => false,
          };
        },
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
        getImageHeroRuntime: () => runtime,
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
        subscribeImageHeroRuntime: (fn) => {
          runtimeListeners.add(fn);
          return () => runtimeListeners.delete(fn);
        },
        updateImageHeroRouteTarget() {},
      },
      '@/lib/hero/probe': { heroProbeMark() {} },
      '@/lib/hero/runtime': { isImageHeroStepAnimating: () => stepAnimating },
      '@/lib/hooks': {
        useEscapeBack() {},
        useHashEntityId: () => null,
        useSession: () => ({ token: null, ready: true }),
      },
      '@/lib/ime': { isImeEvent: () => false },
      '@/lib/overlay': { useMounted: () => true, useOverlayLayer() {} },
      '@/lib/resources': { translateSwitch: { peek: () => true, subscribe: () => () => {} } },
      '@/lib/settingsSync': { useSyncedSetting: () => true },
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
        documentElement: { hasAttribute: (name) => docAttrs.has(name) },
      },
      window: {
        setTimeout: (fn, delay) => {
          const id = nextTimerId++;
          timers.set(id, { fn, delay });
          return id;
        },
        clearTimeout: (id) => {
          timers.delete(id);
        },
        addEventListener() {},
        removeEventListener() {},
      },
      queueMicrotask,
    },
  );

  const renderDetail = () => hooks.render(() => PicDetail({ presentation: 'overlay' }));

  // 1. Bug #1: step prunes DetailBodyTail, then reverts and settles BEFORE stepPrunedId effect subscribes.
  let tree = renderDetail();
  await hooks.effects();
  assert.ok(findElement(tree, (el) => el.type === 'DetailBodyTail'));

  stepAnimating = true;
  capturedPrepareSwap();
  // Step reverts and finishes before React commits and subscribes the stepPrunedId effect.
  stepAnimating = false;
  tree = renderDetail();
  assert.equal(
    findElement(tree, (el) => el.type === 'DetailBodyTail'),
    undefined,
  );
  assert.ok(findElement(tree, (el) => el.type === 'DetailTagSkeleton'));
  await hooks.effects();
  await Promise.resolve();
  tree = renderDetail();
  assert.ok(
    findElement(tree, (el) => el.type === 'DetailBodyTail'),
    'stepPrunedId clears via immediate quiet check instead of stranding DetailTagSkeleton',
  );

  // 2. Bug #2a: container close scales prune delay with image motion speed (1.4x slow -> 194ms).
  motionMultiplier = 1.4;
  runtime.phase = 'closing.flight';
  runtime.direction = 'back';
  notifyRuntime();
  assert.equal(timers.size, 1);
  const [entry] = [...timers.values()];
  assert.equal(entry.delay, Math.ceil(138 * 1.4), 'prune delay scales with image motion speed');
  timers.clear();
  entry.fn();
  tree = renderDetail();
  assert.equal(
    findElement(tree, (el) => el.type === 'DetailBodyTail'),
    undefined,
    'container close prunes lower body',
  );
  const crossfade = findElement(tree, (el) => el.props?.['data-image-detail-crossfade'] !== undefined);
  assert.equal(crossfade.props.style?.visibility, 'hidden');

  // Reversal restores lower body.
  runtime.phase = 'reversing';
  runtime.direction = 'forward';
  notifyRuntime();
  tree = renderDetail();
  assert.ok(
    findElement(tree, (el) => el.type === 'DetailBodyTail'),
    'reversal restores lower body',
  );

  // 3. Bug #2b: pull-to-dismiss skips mid-flight pruning even after dismiss-gesture clears on galleryExposed.
  runtime.phase = 'detail-idle';
  runtime.direction = null;
  notifyRuntime();
  docAttrs.add('data-image-hero-dismiss-gesture');
  runtime.phase = 'closing.flight';
  runtime.direction = 'back';
  notifyRuntime();
  assert.equal(timers.size, 0, 'pull-to-dismiss never schedules mid-flight prune');
  docAttrs.delete('data-image-hero-dismiss-gesture');
  runtime.galleryExposed = true;
  notifyRuntime();
  assert.equal(timers.size, 0, 'subsequent galleryExposed during same pull-to-dismiss keeps prune skipped');

  hooks.dispose();
});

test('React Compiler compiles PicDetail, DetailBodyTail, and TagList with zero CompileErrors', () => {
  const { transformSync } = hostRequire('@babel/core');
  const rawCompiler = hostRequire('babel-plugin-react-compiler');
  const compiler = rawCompiler.default ?? rawCompiler;

  for (const file of ['components/PicDetail.tsx', 'components/detail/DetailBodyTail.tsx', 'components/TagList.tsx']) {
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
