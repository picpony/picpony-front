/**
 * The route fallback is the page column's, never the picture slot's.
 *
 * Pinned here: the fallback renders in the page column and renders nothing inside
 * `ImageDetailSlot`; the shell wraps the picture slot — and only the picture slot — in it. Both
 * components are compiled the way the app compiles them (React Compiler, then JSX).
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import ts from 'typescript';
import { readRepoFile } from '../helpers/env.mjs';
import { createTsLoader, loadWithReactCompiler } from '../helpers/vmLoader.mjs';

const require = createRequire(import.meta.url);
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const slot = loadWithReactCompiler('components/ImageDetailSlot.tsx', {});
/* The loading indicator stands in as a plain marked status box: what is under test is where the
   fallback renders, not what the morphing shape looks like. */
const loadingIndicator = {
  __esModule: true,
  PageLoadingIndicator: ({ label = '加载中…', holdFooter = false, ...rest }) =>
    React.createElement(
      'div',
      {
        role: 'status',
        'aria-live': 'polite',
        'data-page-loading': holdFooter ? '' : undefined,
        ...rest,
      },
      React.createElement('span', { className: 'sr-only' }, label),
      React.createElement('span', { className: 'm3e-loading-indicator', 'aria-hidden': 'true' }),
    ),
};
const loading = loadWithReactCompiler('app/loading.tsx', {
  '@/components/LoadingIndicator': loadingIndicator,
  '@/components/ImageDetailSlot': slot,
});
const Loading = loading.default;

test('in the page column the route fallback is the M3E loading indicator, announced once', () => {
  const html = renderToStaticMarkup(React.createElement(Loading));
  assert.match(html, /role="status"/);
  assert.match(html, /data-page-loading/);
  assert.match(html, /data-route-fallback/);
  assert.match(html, /加载中…/);
  assert.match(html, /m3e-loading-indicator/);
});

test('inside the picture slot the route fallback renders nothing at all', () => {
  const html = renderToStaticMarkup(React.createElement(slot.ImageDetailSlot, null, React.createElement(Loading)));
  assert.equal(html, '', 'no silhouette, no status, no pending page marker');
});

test('the slot boundary adds no element of its own and passes its content through', () => {
  const html = renderToStaticMarkup(
    React.createElement(slot.ImageDetailSlot, null, React.createElement('section', { id: 'detail' }, 'picture')),
  );
  assert.equal(html, '<section id="detail">picture</section>');
});

test('the boundary reaches the fallback however deep Next nests it', () => {
  /* Next renders the fallback several components below the slot element (the layout router, its
     error and loading boundaries); context crosses all of them. */
  const Wrapper = ({ children }) => React.createElement(React.Fragment, null, React.createElement('i', null, children));
  const html = renderToStaticMarkup(
    React.createElement(
      slot.ImageDetailSlot,
      null,
      React.createElement(Wrapper, null, React.createElement(Wrapper, null, React.createElement(Loading))),
    ),
  );
  assert.equal(html, '<i><i></i></i>');
});

/* The shell's wiring, read from its syntax tree: the `@imageDetail` slot (the `overlay` prop) is
   rendered inside `ImageDetailSlot`, and the page (`children`) is not. */
const shellSource = readRepoFile('components/AppLayout.tsx');
const shell = ts.createSourceFile('AppLayout.tsx', shellSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

function jsxExpressions(name) {
  const found = [];
  const visit = (node) => {
    if (
      ts.isJsxExpression(node) &&
      node.expression &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === name
    ) {
      found.push(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(shell);
  return found;
}

function enclosingElements(node) {
  const names = [];
  for (let current = node.parent; current; current = current.parent) {
    if (ts.isJsxElement(current)) names.push(current.openingElement.tagName.getText(shell));
  }
  return names;
}

test('the shell renders the picture slot inside ImageDetailSlot', () => {
  const overlay = jsxExpressions('overlay');
  assert.equal(overlay.length, 1, 'the slot is rendered once');
  assert.ok(enclosingElements(overlay[0]).includes('ImageDetailSlot'));
});

test('the page column is outside ImageDetailSlot, so its own fallback still shows', () => {
  const children = jsxExpressions('children').filter((node) =>
    enclosingElements(node).includes('BackgroundLocationProvider'),
  );
  assert.ok(children.length >= 1, 'the page is rendered in the shell');
  for (const node of children) assert.ok(!enclosingElements(node).includes('ImageDetailSlot'));
});

test('a pathname change stops a pending page glide, not a query update or a nested scroller', () => {
  const frames = new Map();
  let id = 0;
  const scroller = () =>
    Object.assign(new EventTarget(), {
      style: { overflowAnchor: 'auto' },
      isConnected: true,
      scrollTop: 1200,
      scrollHeight: 2400,
      clientHeight: 600,
      getBoundingClientRect: () => ({ top: 0 }),
    });
  const main = scroller();
  const nested = scroller();
  const load = createTsLoader({
    fallbackProxy: true,
    globals: {
      document: new EventTarget(),
      window: new EventTarget(),
      requestAnimationFrame: (callback) => {
        frames.set(++id, callback);
        return id;
      },
      cancelAnimationFrame: (key) => frames.delete(key),
    },
    overrides: {
      '@/lib/appScroller': { getAppScroller: () => main },
      '@/lib/appearance': { motionTier: () => 'standard', scaledMs: (ms) => ms },
      '@/lib/utils': { clamp: (v, lo, hi) => Math.min(hi, Math.max(lo, v)) },
      '@/lib/tabStrip': { stripProgress: () => (t) => t },
    },
  });
  const scroll = load('lib/scrollTo.ts');
  const memory = load('lib/scrollMemory.ts', { '@/lib/scrollTo': scroll });
  const { default: RouteCrossFade } = load('components/RouteCrossFade.tsx', {
    react: React,
    '@/lib/scrollMemory': memory,
  });
  scroll.scrollAppToTop();
  scroll.scrollAppToElement({ getBoundingClientRect: () => ({ top: -600 }) }, { scroller: nested, offset: 0 });
  const before = { pathname: '/', enabled: false };
  new RouteCrossFade(before).getSnapshotBeforeUpdate(before);
  assert.equal(frames.size, 2);
  new RouteCrossFade({ pathname: '/settings', enabled: false }).getSnapshotBeforeUpdate(before);
  assert.equal(main.style.overflowAnchor, 'auto');
  assert.equal(nested.style.overflowAnchor, 'none');
  assert.equal(frames.size, 1);
  main.scrollTop = 0;
  for (const step of frames.values()) step(performance.now() + 2000);
  assert.equal(main.scrollTop, 0);
  assert.equal(nested.scrollTop, 600);
});
