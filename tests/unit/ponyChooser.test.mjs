import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
import { readRepoFile, resolveRepoPath } from '../helpers/env.mjs';

requireTypeStripping('ponyChooser');

const { filterPonies, normalizePonyKey, ponyNameParts, ponyPreview, samePonySelection } =
  await import('@/lib/desktopPonies/chooser.ts');
const { PONY_PREVIEWS } = await import('@/lib/desktopPonies/previewCatalog.ts');

test('search finds original names and English paths; selected filter never changes selection order', () => {
  const catalog = [
    { name: '云宝黛西（幼驹）', path: 'rainbow_dash_filly' },
    { name: '小蝶', path: 'fluttershy' },
    { name: '云宝黛西', path: 'rainbow_dash' },
  ];
  assert.deepEqual(
    filterPonies(catalog, 'RAINBOW filly', false, []).map((p) => p.name),
    ['云宝黛西（幼驹）'],
  );
  assert.deepEqual(
    filterPonies(catalog, '云宝', false, []).map((p) => p.name),
    ['云宝黛西', '云宝黛西（幼驹）'],
  );
  assert.deepEqual(
    filterPonies(catalog, '', true, ['小蝶']).map((p) => p.name),
    ['小蝶'],
  );
  assert.equal(catalog[0].name, '云宝黛西（幼驹）');
  assert.equal(samePonySelection(['小蝶', '云宝黛西'], ['云宝黛西', '小蝶']), true);
});

test('featured ordering matches canonical ASCII slugs and legacy spaced paths identically', () => {
  const slugCatalog = [
    { name: 'AK叶琳', path: 'a_k_yearling' },
    { name: '塞拉斯蒂娅公主', path: 'princess_celestia' },
    { name: '露娜公主', path: 'princess_luna' },
    { name: 'DJ Pon-3', path: 'vinyl_scratch' },
    { name: '苹果杰克', path: 'applejack' },
    { name: '瑞瑞', path: 'rarity' },
    { name: '萍琪派', path: 'pinkie_pie' },
    { name: '小蝶', path: 'fluttershy' },
    { name: '云宝黛西', path: 'rainbow_dash' },
    { name: '暮光闪闪', path: 'twilight_sparkle' },
  ];
  const expectedOrder = [
    '暮光闪闪',
    '云宝黛西',
    '小蝶',
    '萍琪派',
    '瑞瑞',
    '苹果杰克',
    '露娜公主',
    '塞拉斯蒂娅公主',
    'AK叶琳',
    'DJ Pon-3',
  ];
  assert.deepEqual(
    filterPonies(slugCatalog, '', false, []).map((p) => p.name),
    expectedOrder,
  );

  const legacyCatalog = [
    { name: 'AK叶琳', path: 'a.k. yearling' },
    { name: '塞拉斯蒂娅公主', path: 'Princess Celestia' },
    { name: '露娜公主', path: 'princess luna' },
    { name: 'DJ Pon-3', path: 'vinyl scratch' },
    { name: '苹果杰克', path: 'applejack' },
    { name: '瑞瑞', path: 'rarity' },
    { name: '萍琪派', path: 'pinkie pie' },
    { name: '小蝶', path: 'fluttershy' },
    { name: '云宝黛西', path: 'rainbow dash' },
    { name: '暮光闪闪', path: 'Twilight Sparkle' },
  ];
  assert.deepEqual(
    filterPonies(legacyCatalog, '', false, []).map((p) => p.name),
    expectedOrder,
  );
});

test('long names separate their actual supplied variant without inventing labels or truncating names', () => {
  assert.deepEqual(ponyNameParts('塞拉斯蒂娅公主（幼驹其二）'), {
    name: '塞拉斯蒂娅公主',
    variant: '幼驹其二',
  });
  assert.deepEqual(ponyNameParts('暮光闪闪'), { name: '暮光闪闪', variant: '' });
});

test('every original preview is a static PNG with recorded provenance, and unknown artwork is explicit', () => {
  const provenance = JSON.parse(readRepoFile('public/companions/previews/provenance.json'));
  assert.equal(provenance.length, 36);
  const catalogKeys = Object.keys(PONY_PREVIEWS);
  assert.equal(catalogKeys.length, 36);
  for (const key of catalogKeys) {
    assert.match(key, /^[a-z0-9_-]+$/, `preview catalog key must be a normalized ASCII slug: ${key}`);
  }
  for (const record of provenance) {
    const slug = normalizePonyKey(record.path);
    const url = PONY_PREVIEWS[slug];
    assert.equal(url, `/companions/previews/${record.file}`, `preview URL mismatch for ${slug}`);
    assert.equal(ponyPreview({ name: record.name, path: slug }), url, `slug lookup failed for ${slug}`);
    assert.equal(ponyPreview({ name: record.name, path: slug.toUpperCase() }), url, `case lookup failed for ${slug}`);
    assert.equal(ponyPreview(record), url, `legacy lookup failed for ${record.path}`);
    assert.equal(new URL(record.source).hostname, 'picpony.top');
    assert.match(record.source_sha256, /^[a-f0-9]{64}$/);
    const local = resolveRepoPath('public', url.replace(/^\//, ''));
    assert.ok(existsSync(local));
    const bytes = readFileSync(local);
    assert.equal(bytes.subarray(1, 4).toString(), 'PNG');
    assert.equal(bytes.includes(Buffer.from('acTL')), false, 'No animated PNG');
  }
  assert.equal(ponyPreview({ name: 'AK叶琳', path: 'a_k_yearling' }), '/companions/previews/2c3a5695f63207e9.png');
  assert.equal(
    ponyPreview({ name: '云宝黛西（幼驹）', path: 'rainbow_dash_filly' }),
    '/companions/previews/978fccf3be5ace65.png',
  );
  assert.equal(
    ponyPreview({ name: '露娜公主（第1季）', path: 'princess_luna_season_1' }),
    '/companions/previews/bd14e5a7ae01ec2f.png',
  );
  assert.equal(ponyPreview({ name: '新角色', path: 'unknown new character' }), null);
  assert.equal(ponyPreview({ name: 'DJ Pon-3', path: 'vinyl_scratch' }), null);
  assert.equal(ponyPreview({ name: 'Fleur de lis', path: 'fleur_de_lis' }), null);
  assert.equal(ponyPreview({ name: '构造器', path: 'constructor' }), null);
  assert.equal(ponyPreview({ name: '空路径', path: '   ' }), null);
});
