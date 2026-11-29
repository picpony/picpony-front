/** Contracts for the /about QR keepsake diptych: geometry, functional safety and theme contrast. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
import { readRepoFile } from '../helpers/env.mjs';

requireTypeStripping('aboutQr');

const { ABOUT_QR_ITEMS, getAboutQrGeometry, serializeAboutQrSvg } = await import('@/app/about/aboutQrData.ts');
const { contrast, deriveCustomTheme, luminance } = await import('@/lib/paletteRule.ts');

const ALIGNMENT_CENTERS = {
  4: [6, 26],
  6: [6, 34],
};

function buildFunctionalMask(size, version) {
  const func = Array.from({ length: size }, () => Array(size).fill(false));
  for (let r = 0; r < 9; r++) {
    for (let c = 0; c < 9; c++) func[r][c] = true;
    for (let c = size - 8; c < size; c++) func[r][c] = true;
  }
  for (let r = size - 8; r < size; r++) {
    for (let c = 0; c < 9; c++) func[r][c] = true;
  }
  for (let i = 0; i < size; i++) {
    func[6][i] = true;
    func[i][6] = true;
  }
  const centers = ALIGNMENT_CENTERS[version] ?? [];
  for (const ar of centers) {
    for (const ac of centers) {
      if ((ar < 9 && ac < 9) || (ar < 9 && ac > size - 9) || (ar > size - 9 && ac < 9)) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) func[ar + dr][ac + dc] = true;
      }
    }
  }
  return func;
}

test('about QR matrices match their ISO versions and keep functional patterns outside the centre cutout', () => {
  assert.deepEqual(
    ABOUT_QR_ITEMS.map((item) => [item.id, item.url]),
    [
      ['community', 'https://qm.qq.com/q/760M9Xw5nq'],
      ['patron', 'https://www.ifdian.net/u/d1af2bcac58111ea9fef52540025c377?utm_source=qrpic&utm_medium=link'],
    ],
  );

  for (const item of ABOUT_QR_ITEMS) {
    const size = 17 + 4 * item.version;
    assert.equal(item.matrix.length, size, `${item.id} row count`);
    for (const row of item.matrix) {
      assert.equal(row.length, size, `${item.id} column count`);
      assert.match(row, /^[01]+$/);
    }

    // Verify all three 7x7 finder outer borders and 3x3 cores are intact in the source matrix.
    for (const [oy, ox] of [
      [0, 0],
      [0, size - 7],
      [size - 7, 0],
    ]) {
      for (let r = 0; r < 7; r++) {
        for (let c = 0; c < 7; c++) {
          const border = r === 0 || r === 6 || c === 0 || c === 6;
          const core = r >= 2 && r <= 4 && c >= 2 && c <= 4;
          const expected = border || core ? '1' : '0';
          assert.equal(item.matrix[oy + r][ox + c], expected, `${item.id} finder (${oy + r},${ox + c})`);
        }
      }
    }

    // Verify timing patterns alternate cleanly between finders.
    for (let i = 8; i < size - 8; i++) {
      const bit = i % 2 === 0 ? '1' : '0';
      assert.equal(item.matrix[6][i], bit, `${item.id} horizontal timing ${i}`);
      assert.equal(item.matrix[i][6], bit, `${item.id} vertical timing ${i}`);
    }

    // Verify the rounded centre halo cutout never touches any functional module.
    const func = buildFunctionalMask(size, item.version);
    const cx = size / 2;
    const haloRx = item.haloSize * 0.28;
    const innerHalf = item.haloSize / 2 - haloRx;
    let erased = 0;
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        const px = Math.min(Math.max(cx, c), c + 1);
        const py = Math.min(Math.max(cx, r), r + 1);
        const dist =
          Math.hypot(Math.max(Math.abs(px - cx) - innerHalf, 0), Math.max(Math.abs(py - cx) - innerHalf, 0)) - haloRx;
        if (dist < 0.12) {
          assert.equal(func[r][c], false, `${item.id} centre cutout hit functional module (${r},${c})`);
          erased += 1;
        }
      }
    }
    assert.ok(erased > 0 && erased <= 80, `${item.id} erased ${erased} cells`);

    // Verify geometry & standalone SVG serialization.
    const geometry = getAboutQrGeometry(item);
    assert.equal(geometry.viewBox, size + item.quiet * 2);
    assert.ok(geometry.dataPath.startsWith('M') && geometry.dataPath.endsWith('Z'));
    assert.ok(geometry.eyeRingPath.includes('A'));
    assert.ok(geometry.eyeCorePath.includes('A'));

    const svg = serializeAboutQrSvg(item, {
      paper: '#ffffff',
      ink: '#932c4c',
      eyeRing: '#3f0017',
      eyeCore: '#932c4c',
      badgeBg: '#932c4c',
      badgeFg: '#ffffff',
    });
    assert.ok(svg.startsWith('<svg ') && svg.endsWith('</svg>'));
    assert.ok(!svg.includes('linearGradient'), `${item.id} uses flat solid ink without gradients`);
    assert.ok(svg.includes(`viewBox="0 0 ${geometry.viewBox} ${geometry.viewBox}"`));
    assert.ok(svg.includes(item.emblemPath));
  }
});

test('about QR token pairings guarantee dark-on-light contrast across built-in, sky, mono and custom palettes', () => {
  const stripComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
  const parseVars = (block) =>
    Object.fromEntries(
      [...block.matchAll(/--md-sys-color-([a-z0-9-]+):\s*(#[0-9a-fA-F]{6})/g)].map((m) => [m[1], m[2]]),
    );

  const globals = stripComments(readRepoFile('app/globals.css'));
  const palettes = stripComments(readRepoFile('app/theme-palettes.css'));
  const defLight = parseVars(globals.match(/:root\s*\{([^}]+)\}/)[1]);
  const defDark = parseVars(globals.match(/\.dark\s*\{([^}]+)\}/)[1]);
  const skyDark = [
    "data-sky-phase='midnight'",
    "data-sky-phase='predawn'",
    "data-sky-phase='twilight'",
    "data-sky-phase='starlight'",
  ];

  const assertScheme = (label, scheme, tokens) => {
    const pairs =
      scheme === 'light'
        ? [
            ['community-eye-ring', tokens['surface-container-lowest'], tokens['on-primary-container']],
            ['community-ink', tokens['surface-container-lowest'], tokens['link-hover']],
            ['patron-eye-ring', tokens['surface-container-lowest'], tokens['on-tertiary-container']],
            ['patron-ink', tokens['surface-container-lowest'], tokens['secondary-ink']],
            ['community-badge', tokens['link-hover'], tokens['surface-container-lowest']],
            ['patron-badge', tokens['secondary-ink'], tokens['surface-container-lowest']],
          ]
        : [
            ['community-eye-ring', tokens['inverse-surface'], tokens['inverse-on-surface']],
            ['community-ink', tokens['inverse-surface'], tokens['primary-container']],
            ['patron-eye-ring', tokens['inverse-surface'], tokens['on-tertiary']],
            ['patron-ink', tokens['inverse-surface'], tokens['tertiary-container']],
            ['community-badge', tokens['primary-container'], tokens['on-primary-container']],
            ['patron-badge', tokens['tertiary-container'], tokens['on-tertiary-container']],
          ];

    for (const [role, a, b] of pairs) {
      const ratio = contrast(a, b);
      assert.ok(ratio >= 5.3, `${label} ${scheme} ${role}: ${ratio.toFixed(2)}:1 under 5.3:1 (${a} vs ${b})`);
      if (!role.endsWith('-badge')) {
        assert.ok(luminance(a) > luminance(b), `${label} ${scheme} ${role}: QR paper must be lighter than ink`);
      }
    }
  };

  assertScheme('default', 'light', defLight);
  assertScheme('default', 'dark', defDark);

  for (const [, selector, body] of palettes.matchAll(/(html[^{]+)\{([^}]+)\}/g)) {
    const isDark = selector.includes('.dark') || skyDark.some((marker) => selector.includes(marker));
    const merged = { ...(isDark ? defDark : defLight), ...parseVars(body) };
    assertScheme(selector.trim(), isDark ? 'dark' : 'light', merged);
  }

  for (const seed of [
    '#fff59d',
    '#ccff90',
    '#e0e0e0',
    '#888888',
    '#111111',
    '#ff0000',
    '#00e5ff',
    '#1a237e',
    '#ffffff',
    '#000000',
  ]) {
    const derived = deriveCustomTheme({ seed, accent: null });
    assertScheme(`custom(${seed}) multi`, 'light', derived.light);
    assertScheme(`custom(${seed}) multi`, 'dark', derived.dark);
    assertScheme(`custom(${seed}) mono`, 'light', derived.mono.light);
    assertScheme(`custom(${seed}) mono`, 'dark', derived.mono.dark);
  }
});
