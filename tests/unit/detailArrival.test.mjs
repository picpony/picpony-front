/** Detail arrival skeletons, 1-frame pending bootstrap, FollowHeight and playDetailArrival contracts. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
import { REPO_ROOT, plain, readRepoFile } from '../helpers/env.mjs';
import { createReactHarness, findAllElements, findElement, loadTsModule } from '../helpers/vmLoader.mjs';

requireTypeStripping('detailArrival');

const hostRequire = createRequire(import.meta.url);
const load = (file, overrides = {}, globals = {}) => loadTsModule(file, { overrides, globals, resolveImports: false });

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
      'react/jsx-runtime': jsxRuntime,
      '@/components/Button': { default: 'Button' },
      '@/components/Chip': { default: 'Chip' },
      '@/components/EmptyState': { default: 'EmptyState' },
      '@/components/FollowHeight': { default: 'FollowHeight' },
      '@/components/detail/DetailTagSections': tagSections,
      '@/components/Tooltip': { useTooltip: () => ({ anchorRef: { current: null }, anchorProps: {}, tooltip: null }) },
      '@/lib/format': { formatCount: (n) => String(n) },
      '@/lib/hero/runtime': { getImageHeroNavigation: () => null },
      '@/lib/tagCategories': {
        ratingTagChip: () => undefined,
        ratingTagRank: () => -1,
        tagCategoryChip: () => 'cat',
      },
      '@/lib/tagTranslations': { tagTranslationKey: (t) => t },
    },
    { window: { setTimeout: () => 1, clearTimeout() {} } },
  );
  return { ...mod, hooks };
}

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

test('DetailBodyTail + TagList bootstrap overlay tags in 1 rAF, chain info in 2 rAFs, remove followQuiet, and fade arriving tags & info', async () => {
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
      '@/lib/tagTranslations': { loadTagTranslations: () => Promise.resolve(), peekTagTranslations: () => ({}) },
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
    seedTranslations: null,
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

  // Frame 0 (overlay mount): TagList mounts in pending=true with tags=undefined, FollowHeight has no quiet suppression.
  stepAnimating = true;
  let { rawTree, expanded } = renderOnce();
  await hooks.effects();

  assert.equal(
    findElement(expanded, (el) => el.props?.['data-follow-height-quiet'] !== undefined),
    undefined,
    'DetailBodyTail must not emit data-follow-height-quiet',
  );
  const follow0 = findElement(expanded, (el) => el.type === 'FollowHeight');
  assert.equal(follow0.props.watch, 'pending');
  assert.equal(follow0.props.quiet, undefined, 'FollowHeight must not receive quiet prop');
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
      '@/lib/tagTranslations': { loadTagTranslations: () => Promise.resolve(), peekTagTranslations: () => ({}) },
    },
    {
      requestAnimationFrame: frames.requestAnimationFrame,
      cancelAnimationFrame: frames.cancelAnimationFrame,
    },
  );

  const image = { id: 7, tags: ['artist:Direct', 'safe'], description: 'Direct SSR page.', source_urls: [] };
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
      seedTranslations: null,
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
  assert.deepEqual(tagList.props.tags, ['artist:Direct', 'safe']);
  assert.ok(findElement(expanded, (el) => el.type === 'DetailDescription'));
  assert.equal(frames.pendingCount(), 0);
  assert.equal(arrivalCalls.length, 0, 'direct SSR/page paint must not play detail arrival fade');
  tagListMod.hooks.dispose();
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
