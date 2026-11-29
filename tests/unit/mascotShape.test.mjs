/** The mascot's silhouette: the runs read off its artwork, the hit region drawn from them, where its
    bubble points, and backend precomputed shape validation — with the upstream stubbed. */
import assert from 'node:assert/strict';
import { after, afterEach, test } from 'node:test';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';

requireTypeStripping('mascotShape');

const { shapeRows, parseMascotShape, shapePath, shapeHead, shapeLift, MASCOT_SHAPE_ALPHA } =
  await import('@/lib/mascot/shapeModel.ts');
const { getMascotConfig } = await import('@/lib/api/mascot.ts');

const originalFetchDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
const originalFetch = globalThis.fetch;

let mascotConfig = null;
let imageFetch = originalFetch;
Object.defineProperty(globalThis, 'fetch', {
  configurable: true,
  get: () => async (url, init) => {
    const address = new URL(String(url), 'https://app.invalid');
    if (address.pathname === '/api/v1/mascots') {
      return mascotConfig ? Response.json(mascotConfig) : new Response('down', { status: 503 });
    }
    return imageFetch(url, init);
  },
  set: (fn) => {
    imageFetch = fn;
  },
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  mascotConfig = null;
});

after(() => {
  if (originalFetchDescriptor) Object.defineProperty(globalThis, 'fetch', originalFetchDescriptor);
  else delete globalThis.fetch;
});

/** A shape from rows of `#` (character) and `.` (empty). */
function drawn(lines) {
  const h = lines.length;
  const w = lines[0].length;
  const alpha = lines.flatMap((line) => [...line].map((c) => (c === '#' ? 255 : 0)));
  return { w, h, rows: shapeRows(alpha, w, h) };
}

/** The path's rectangles, as `clip-path: path()` would fill them. */
function rects(path) {
  const out = [];
  for (const m of path.matchAll(/M(\d+) (\d+)H(\d+)V(\d+)H(\d+)Z/g)) {
    const [x0, top, x1, bottom, back] = m.slice(1).map(Number);
    assert.equal(back, x0, 'every rectangle closes where it opened');
    assert.ok(x1 > x0 && bottom > top, 'no empty rectangle');
    out.push([x0, top, x1, bottom]);
  }
  assert.equal(path.replace(/M\d+ \d+H\d+V\d+H\d+Z/g, ''), '', 'nothing but rectangles');
  return out;
}

const inside = (boxes, x, y) => boxes.some(([x0, top, x1, bottom]) => x >= x0 && x < x1 && y >= top && y < bottom);

/** Distance from a point to the nearest character cell, in the figure's pixels. */
function distance(shape, cw, ch, x, y) {
  let best = Infinity;
  shape.rows.forEach((runs, row) => {
    for (let i = 0; i < runs.length; i += 2) {
      const dx = Math.max(runs[i] * cw - x, 0, x - runs[i + 1] * cw);
      const dy = Math.max(row * ch - y, 0, y - (row + 1) * ch);
      best = Math.min(best, Math.hypot(dx, dy));
    }
  });
  return best;
}

/* A pony-ish figure: a body, a slanting neck, a thin leg a cell wide, a gap between legs. */
const FIGURE = drawn([
  '........................',
  '.................##.....',
  '................####....',
  '...............#####....',
  '..............####......',
  '.............####.......',
  '....##########.###......',
  '...############.........',
  '..#############.........',
  '..############..........',
  '...##########...........',
  '...#..#....#..#.........',
  '...#..#....#..#.........',
  '...#..#....#..#.........',
  '...#..#....#..#.........',
  '........................',
]);

test('runs follow the alpha threshold and close at the grid edge', () => {
  const w = 5;
  const alpha = [0, MASCOT_SHAPE_ALPHA - 1, MASCOT_SHAPE_ALPHA, 255, 0, /* row 2 */ 255, 0, 0, 255, 255];
  assert.deepEqual(shapeRows(alpha, w, 2), [
    [2, 4],
    [0, 1, 3, 5],
  ]);
  assert.deepEqual(shapeRows(new Uint8Array(6), 3, 2), [[], []]);
});

test('a shape from the wire is taken only whole, ascending and inside its grid', () => {
  const good = {
    w: 4,
    h: 2,
    rows: [
      [0, 2],
      [1, 3],
    ],
  };
  assert.deepEqual(parseMascotShape(good), good);
  assert.deepEqual(parseMascotShape({ w: 3, h: 1, rows: [[0, 1, 2, 3]] }), {
    w: 3,
    h: 1,
    rows: [[0, 1, 2, 3]],
  });
  for (const bad of [
    null,
    'shape',
    [],
    { w: 4, h: 2 },
    { w: 0, h: 1, rows: [[]] },
    { w: 257, h: 1, rows: [[]] },
    { w: 4.5, h: 1, rows: [[]] },
    { w: 4, h: 2, rows: [[0, 2]] },
    { w: 4, h: 1, rows: [[0]] },
    { w: 4, h: 1, rows: [[2, 1]] },
    { w: 4, h: 1, rows: [[1, 1]] },
    { w: 4, h: 1, rows: [[0, 5]] },
    { w: 4, h: 1, rows: [[-1, 2]] },
    { w: 4, h: 1, rows: [[0, 2.5]] },
    { w: 4, h: 1, rows: [[2, 3, 0, 1]] },
    { w: 4, h: 1, rows: ['0,2'] },
    { w: 2, h: 1, rows: [[0, 1, 1, 2, 2, 2]] },
  ]) {
    assert.equal(parseMascotShape(bad), null, JSON.stringify(bad));
  }
});

test('with no padding the region is the character, cell for cell', () => {
  const cw = 5;
  const ch = 5;
  const boxes = rects(shapePath(FIGURE, FIGURE.w * cw, FIGURE.h * ch, 0));
  FIGURE.rows.forEach((runs, row) => {
    for (let cell = 0; cell < FIGURE.w; cell += 1) {
      const on = runs.some((_, i) => i % 2 === 0 && cell >= runs[i] && cell < runs[i + 1]);
      assert.equal(inside(boxes, cell * cw + cw / 2, row * ch + ch / 2), on, `cell ${cell},${row}`);
    }
  });
});

test('padding forgives every aim within reach and reaches no further than a row past it', () => {
  for (const [cw, ch, pad] of [
    [5, 5, 3],
    [5, 5, 8],
    [3.125, 3.125, 3],
    [1.25, 1.25, 8],
    [4, 6, 3],
  ]) {
    const width = FIGURE.w * cw;
    const height = FIGURE.h * ch;
    const boxes = rects(shapePath(FIGURE, width, height, pad));
    for (let y = 0.5; y < height; y += 1) {
      for (let x = 0.5; x < width; x += 1) {
        const d = distance(FIGURE, cw, ch, x, y);
        const hit = inside(boxes, x, y);
        /* A row is the vertical grain, and edges land on whole pixels. */
        if (d <= pad - 1) assert.ok(hit, `missed ${x},${y} at ${d.toFixed(2)}px (cell ${cw}x${ch}, pad ${pad})`);
        if (hit) assert.ok(d <= pad + ch + 3, `stray ${x},${y} at ${d.toFixed(2)}px (cell ${cw}x${ch}, pad ${pad})`);
      }
    }
  }
});

test('the gap between the legs stays the page’s under a mouse', () => {
  const cw = 12.5;
  const boxes = rects(shapePath(FIGURE, FIGURE.w * cw, FIGURE.h * cw, 3));
  /* Columns 7–10 of rows 11–14 are empty between two legs a cell wide. */
  assert.equal(inside(boxes, 8.5 * cw, 13 * cw), false);
  assert.equal(inside(boxes, 0.5 * cw, 12 * cw), false);
  assert.equal(inside(boxes, 20 * cw, 14 * cw), false);
});

test('rows that agree make one rectangle, and a slanting edge cannot drift a band wider', () => {
  const bar = drawn(['.##.', '.##.', '.##.', '.##.']);
  assert.equal(rects(shapePath(bar, 40, 40, 0)).length, 1);
  const slant = drawn(Array.from({ length: 12 }, (_, row) => '.'.repeat(row) + '#'.repeat(8) + '.'.repeat(12 - row)));
  const boxes = rects(shapePath(slant, 20, 12, 0));
  /* A cell a pixel wide: a band takes rows within a pixel of its first, so no rectangle is wider
     than a row plus that pixel. */
  for (const [x0, , x1] of boxes) assert.ok(x1 - x0 <= 9, `band ${x0}–${x1}`);
});

test('the head is the top of the silhouette, its middle the middle of its top tenth', () => {
  const head = shapeHead(FIGURE);
  /* The top tenth of a 14-row figure is one row, row 1: cells 17 and 18. */
  assert.deepEqual(head, { x: 18 / FIGURE.w, top: 1 / FIGURE.h });
  const ears = drawn([
    '.#..#.',
    '.#..#.',
    '######',
    '######',
    '######',
    '######',
    '######',
    '######',
    '######',
    '######',
    '######',
    '######',
    '######',
    '######',
    '######',
    '######',
    '######',
    '######',
    '######',
    '######',
  ]);
  assert.equal(shapeHead(ears).x, 3 / 6, 'two ears point between them');
  assert.equal(shapeHead(drawn(['...', '...'])), null);
});

test('a box near the head rises just clear of it, and one clear already stays put', () => {
  const cw = 5;
  const width = FIGURE.w * cw;
  const height = FIGURE.h * cw;
  /* The collapse control at the top-right corner: row 1's two cells (85–95px) are within 4px of it. */
  const corner = { left: width + 6 - 32, right: width + 6, top: -6, bottom: 26 };
  assert.equal(shapeLift(FIGURE, width, height, corner, 4), 26 + 4 - 5);
  /* Under the body's left end only from row 6 down, 30px — the box already ends 4px above. */
  assert.equal(shapeLift(FIGURE, width, height, { left: 0, right: 20, top: -6, bottom: 26 }, 4), 0);
  assert.equal(shapeLift(FIGURE, width, height, { left: 0, right: 20, top: -6, bottom: 27 }, 4), 1);
  assert.equal(shapeLift(drawn(['....', '....']), 40, 20, { left: 0, right: 40, top: 0, bottom: 20 }, 4), 0);
  /* Wherever it starts, the risen box keeps its distance from every cell it is beside. */
  for (let left = -20; left < width; left += 7) {
    for (let bottom = 0; bottom < height; bottom += 9) {
      const box = { left, right: left + 32, top: bottom - 32, bottom };
      const lift = shapeLift(FIGURE, width, height, box, 4);
      assert.ok(lift >= 0);
      FIGURE.rows.forEach((runs, row) => {
        for (let i = 0; i < runs.length; i += 2) {
          if (runs[i + 1] * cw <= box.left - 4 || runs[i] * cw >= box.right + 4) continue;
          assert.ok(row * cw >= box.bottom - lift + 4 - 1e-9, `box ${left},${bottom} lifted ${lift} meets row ${row}`);
        }
      });
    }
  }
});

/* ---- Precomputed backend shape validation ---- */

test('getMascotConfig parses valid embedded shape and rejects malformed or absent shapes', async () => {
  const validShape = {
    w: 4,
    h: 2,
    rows: [
      [0, 2],
      [1, 4],
    ],
  };
  mascotConfig = {
    enabled: true,
    revision: 2,
    tips: ['默认提示'],
    mascots: [
      {
        id: 10,
        name: '有轮廓',
        image_url: `/api/v1/mascots/images/${'b'.repeat(64)}`,
        tips: '你好',
        shape: validShape,
      },
      {
        id: 11,
        name: '无预计算轮廓',
        image_url: `/api/v1/mascots/images/${'e'.repeat(64)}`,
        tips: '',
      },
      {
        id: 12,
        name: '非法轮廓',
        image_url: `/api/v1/mascots/images/${'c'.repeat(64)}`,
        tips: '',
        shape: { w: 4, h: 1, rows: [[3, 1]] },
      },
    ],
  };
  const originalWindow = globalThis.window;
  globalThis.window = { __picponyRoutePolicy: { api: 'direct', image: 'direct' } };
  try {
    const withShape = await getMascotConfig('10');
    assert.deepEqual(withShape.shape, validShape);
    assert.equal(withShape.image, `/api/v1/mascots/images/${'b'.repeat(64)}`);

    const withoutShape = await getMascotConfig('11');
    assert.equal(withoutShape.shape, null);
    assert.equal(withoutShape.image, `/api/v1/mascots/images/${'e'.repeat(64)}`);

    const malformedShape = await getMascotConfig('12');
    assert.equal(malformedShape.shape, null);
  } finally {
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
  }
});
