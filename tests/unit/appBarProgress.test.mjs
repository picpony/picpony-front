import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createReactHarness, createTsLoader } from '../helpers/vmLoader.mjs';

test('only a real change from the rendered route starts the navigation wait, including Back', () => {
  const location = new URL('https://example.test/search?q=hello%20pony');
  const load = createTsLoader({ globals: { window: { location } } });
  const { onRouterTransitionStart } = load('instrumentation-client.ts');
  const { observePageNavigation } = load('lib/appBarProgress.ts');
  const values = [];
  const stop = observePageNavigation('/search', 'q=hello+pony', (value) => values.push(value));
  onRouterTransitionStart('#results');
  onRouterTransitionStart('https://elsewhere.test/page');
  onRouterTransitionStart('?q=another');
  onRouterTransitionStart('/search?q=hello+pony');
  location.pathname = '/history'; // On traversal, location changes before React commits.
  onRouterTransitionStart(location.href);
  stop();
  onRouterTransitionStart('/ignored');
  assert.deepEqual(values, [false, false, true, false, true]);
});

test('the footer observer distinguishes the foreground page from a hidden route handoff', () => {
  let update;
  const markers = [];
  const page = {
    contains: (node) => !!node,
    querySelectorAll(selector) {
      assert.ok(selector.includes('[data-page-loading]') && selector.includes('[data-route-fallback]'));
      assert.ok(selector.includes('[data-tab-pane-entering]') && selector.includes(':empty'));
      return markers;
    },
  };
  const scroller = { querySelector: () => ({ firstElementChild: page }) };
  const load = createTsLoader({
    overrides: { '@/lib/pageEndMotion': { trackPageEnd: () => ({ height: 0, commit() {}, disconnect() {} }) } },
    globals: {
      window: new EventTarget(),
      MutationObserver: class {
        constructor(callback) {
          update = callback;
        }
        observe() {}
        disconnect() {}
      },
    },
  });
  const { bindPageEnd, hasPendingContent, isPageLoading, subscribePageLoading } = load('lib/pageLoadingHold.ts');
  const changes = [];
  const unsubscribe = subscribePageLoading(() => changes.push(isPageLoading()));
  const release = bindPageEnd({ parentElement: { closest: () => scroller } });
  const inside = (flag) => ({ closest: (selector) => (selector.includes(flag) ? page : null) });
  markers.push(inside('[data-tab-pane-done]'), inside('[data-tab-primed]'));
  update();
  assert.equal(hasPendingContent(page), false);
  markers.push(inside('[hidden]'), inside('[inert]'), inside('[data-sidebar-banner]'));
  update();
  assert.equal(hasPendingContent(page), true);
  assert.equal(isPageLoading(), false);
  markers.push({ closest: () => null });
  update();
  update();
  assert.equal(isPageLoading(), true);
  release();
  unsubscribe();
  assert.deepEqual(changes, [true, false]);
});

test('fast waits are invisible, one slow wait spans navigation and data, and a covered page lets go', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const harness = createReactHarness();
  let navigating = false;
  let loading = false;
  let tier = 'off';
  let bar;
  const setNavigating = (value) => {
    navigating = value;
  };
  harness.react.useOptimistic = () => [navigating, setNavigating];
  harness.react.useSyncExternalStore = (_, read) => read();
  const load = createTsLoader({
    globals: {
      window: { location: new URL('https://example.test/'), setTimeout },
      clearTimeout,
      performance: { now: () => Date.now() },
      requestAnimationFrame: (callback) => setTimeout(callback, 16),
      cancelAnimationFrame: clearTimeout,
    },
    overrides: {
      ...harness.dependencies,
      '@/lib/appearance': { motionTier: () => tier },
      '@/lib/pageLoadingHold': { isPageLoading: () => loading },
    },
  });
  const { default: AppBarProgress } = load('components/AppBarProgress.tsx');
  const { onRouterTransitionStart } = load('instrumentation-client.ts');
  async function phase(ms = 0, covered = false) {
    t.mock.timers.tick(ms);
    bar = harness.render(() => AppBarProgress({ pathname: '/', search: '', covered }));
    await harness.effects();
    return bar.props['data-phase'];
  }
  await phase();
  onRouterTransitionStart('/search');
  await phase();
  assert.equal(await phase(299), undefined);
  navigating = false;
  await phase();
  assert.equal(await phase(1), undefined, 'cancelling just before the deadline must not flash');
  assert.equal(await phase(15), undefined);

  // The router commits first, then the page observer publishes the placeholder in the same frame.
  onRouterTransitionStart('/history');
  await phase();
  assert.equal(await phase(220), undefined, 'a separate navigation gets its own grace period');
  navigating = false;
  await phase();
  loading = true;
  await phase();
  assert.equal(await phase(79), undefined);
  assert.equal(await phase(1), 'pending', 'the handoff must not restart the original 300ms wait');
  loading = false;
  await phase();
  assert.equal(await phase(16), 'finishing');
  assert.equal(await phase(500), undefined);

  onRouterTransitionStart('/messages');
  await phase();
  assert.equal(await phase(300), 'pending');
  navigating = false;
  await phase();
  loading = true;
  await phase();
  assert.equal(await phase(5_000), 'pending');
  await phase(0, true);
  assert.equal(await phase(16, true), 'finishing');
  assert.equal(await phase(500, true), undefined, 'motion off sends no transitionend');

  tier = 'standard';
  await phase();
  assert.equal(await phase(300), 'pending');
  loading = false;
  await phase();
  assert.equal(await phase(16), 'finishing');
  const previous = bar.props.children[0];
  loading = true;
  await phase();
  assert.equal(await phase(300), 'pending');
  assert.deepEqual(
    Array.from(bar.props.children, (el) => el.props['data-phase']),
    ['finishing', 'pending'],
  );
  previous.props.onTransitionEnd({ propertyName: 'opacity' });
  assert.equal(await phase(), 'pending', 'the older colour must not dismiss the new wave');
  assert.equal(bar.props.children.length, 1);
  harness.dispose();
});
