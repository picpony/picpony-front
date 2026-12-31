import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadTsModule } from '../helpers/vmLoader.mjs';

const { contentBox, contains, fit, edgeScroll } = loadTsModule('components/groups/groupDrag.ts', {
  fallbackProxy: true,
  overrides: { '@/lib/utils': loadTsModule('lib/utils.ts') },
  globals: { getComputedStyle: (element) => element.css },
  expose: '{ contentBox, contains, fit, edgeScroll }',
}).testComponent;

test('a grip on a wide page stays inside the live list content, including the trailing edge of a long tag', () => {
  const rect = { left: 709, top: 381, right: 1379, bottom: 755 };
  const list = {
    getBoundingClientRect: () => rect,
    clientLeft: 3,
    clientTop: 3,
    css: {
      borderRightWidth: '3px',
      borderBottomWidth: '3px',
      paddingLeft: '12px',
      paddingRight: '12px',
      paddingTop: '8px',
      paddingBottom: '8px',
    },
  };
  const area = contentBox(list);
  assert.deepEqual({ ...area }, { left: 724, top: 392, right: 1364, bottom: 744 });
  const x = (start, width) => fit(start, width, area.left, area.right, 300, 1788);
  assert.equal(x(-900, 100), 724);
  assert.equal(x(1788, 100.5), 1263.5);
  assert.equal(x(1700, 640), 724);
  assert.equal(contains(area, 1700, 400), false);
  rect.left -= 100;
  rect.right -= 100;
  assert.equal(contains(contentBox(list), 1300, 400), false);
});

test('a held row respects both scroll edges, even when less than one row remains visible', () => {
  assert.equal(fit(-200, 32, -800, 1100, 106, 832), 106);
  assert.equal(fit(900, 110, -800, 1100, 106, 832), 722);
  assert.equal(fit(900, 110, -800, 160, 106, 832), 50);
});

test('auto-scroll stops at the list, not the end of the document, and scales with frame time', () => {
  const view = { top: 100, bottom: 800 };
  const list = { top: -500, bottom: 2000 };
  assert.equal(edgeScroll(400, list, view, 16), 0);
  assert.equal(edgeScroll(800, list, view, 1000 / 60), 2 * edgeScroll(800, list, view, 1000 / 120));
  assert.equal(edgeScroll(800, { ...list, bottom: 802 }, view, 16), 2);
  assert.equal(edgeScroll(100, { ...list, top: 96 }, view, 16), -4);
  assert.equal(edgeScroll(800, { ...list, bottom: 780 }, view, 16), 0);
});

test('cancelling a folder preview restores the strip even when the source tab is offscreen', () => {
  let now = 0;
  const target = { dataset: { tab: '天气' } };
  const { trackFolderDrop, testComponent: revealSelection } = loadTsModule('app/search/FolderFilter.tsx', {
    fallbackProxy: true,
    overrides: { '@/lib/appearance': { motionTier: () => 'off' }, '@/lib/quickTagFolders': { ALL: '全部' } },
    globals: { performance: { now: () => now }, document: { elementFromPoint: () => ({ closest: () => target }) } },
    expose: 'revealSelection',
  });
  const bounds = { left: 0, top: 0, right: 200, bottom: 48 };
  const strip = {
    dataset: {},
    scrollLeft: 360,
    clientWidth: 200,
    getBoundingClientRect: () => bounds,
    contains: (node) => node === target,
    querySelector: () => ({ offsetLeft: 32, offsetWidth: 48 }),
    scrollTo: ({ left }) => (strip.scrollLeft = left),
  };
  const frame = { dataset: {}, querySelector: () => strip };
  const drop = trackFolderDrop(frame, '全部', '未分组', () => {}, assert.fail);
  strip.scrollLeft = 500;
  drop.update(100, 20, 0, bounds);
  now += 450;
  assert.equal(drop.update(100, 20, 0, bounds), '天气');
  assert.equal(drop.end(false), false);
  revealSelection(strip);
  assert.equal(strip.scrollLeft, 360);
  revealSelection(strip);
  assert.equal(strip.scrollLeft, 0, 'ordinary selection reveals the active tab again');
});
