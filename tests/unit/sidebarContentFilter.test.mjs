/** Pure contracts for the sidebar home-gallery content-filter slider: stops, eligibility and visibility. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadTsModule } from '../helpers/vmLoader.mjs';

const model = loadTsModule('lib/contentFilterSlider.ts', { resolveImports: false });

test('signed-out, missing-birthday and under-16 visitors keep the sidebar filter unavailable and clamped to safe', () => {
  for (const reason of ['signed-out', 'no-birthday', 'too-young']) {
    for (const dev of [false, true]) {
      const state = model.buildContentFilterSliderModel('safe', reason, dev);
      assert.equal(state.available, false, `${reason} dev=${dev}`);
      assert.equal(state.valueIndex, 0, `${reason} dev=${dev}`);
      assert.equal(state.currentStop.value, 'safe', `${reason} dev=${dev}`);
      assert.equal(state.stops[1].disabled, true, `${reason} dev=${dev}`);
      assert.equal(model.resolveFilterSelection(state, 1), null, `${reason} dev=${dev}`);
      assert.equal(model.resolveFilterSelection(state, 2), null, `${reason} dev=${dev}`);

      // Even if storage briefly holds spoilers or developer, the pose clamps to safe while gated.
      for (const stored of ['spoilers', 'developer']) {
        const clamped = model.buildContentFilterSliderModel(stored, reason, dev);
        assert.equal(clamped.available, false, `${reason} stored=${stored}`);
        assert.equal(clamped.valueIndex, 0, `${reason} stored=${stored}`);
        assert.equal(clamped.currentStop.value, 'safe', `${reason} stored=${stored}`);
      }
    }
  }
});

test('eligible signed-in visitors without developer mode get 2 interactive stops (safe and spoilers)', () => {
  const safe = model.buildContentFilterSliderModel('safe', null, false);
  assert.equal(safe.available, true);
  assert.deepEqual(
    Array.from(safe.stops, (s) => s.value),
    ['safe', 'spoilers'],
  );
  assert.equal(safe.valueIndex, 0);
  assert.equal(model.resolveFilterSelection(safe, 1), 'spoilers');
  assert.equal(model.resolveFilterSelection(safe, 2), null);

  const spoilers = model.buildContentFilterSliderModel('spoilers', null, false);
  assert.equal(spoilers.available, true);
  assert.equal(spoilers.valueIndex, 1);
  assert.equal(spoilers.currentStop.label, '中等限制');
  assert.equal(model.resolveFilterSelection(spoilers, 0), 'safe');
});

test('eligible developer accounts or an active developer filter expose 3 discrete stops', () => {
  const devFlag = model.buildContentFilterSliderModel('safe', null, true);
  assert.equal(devFlag.available, true);
  assert.deepEqual(
    Array.from(devFlag.stops, (s) => s.value),
    ['safe', 'spoilers', 'developer'],
  );
  assert.equal(devFlag.valueIndex, 0);
  assert.equal(model.resolveFilterSelection(devFlag, 1), 'spoilers');
  assert.equal(model.resolveFilterSelection(devFlag, 2), 'developer');

  const devStored = model.buildContentFilterSliderModel('developer', null, false);
  assert.equal(devStored.available, true);
  assert.equal(devStored.stops.length, 3);
  assert.equal(devStored.valueIndex, 2);
  assert.equal(devStored.currentStop.label, '开发者模式');
});

test('unknown stored values normalize cleanly to safe', () => {
  const state = model.buildContentFilterSliderModel('unexpected', null, false);
  assert.equal(state.available, true);
  assert.equal(state.valueIndex, 0);
  assert.equal(state.currentStop.value, 'safe');
});

test('sidebar filter visibility is restricted to the home gallery tab in expanded layout', () => {
  assert.equal(model.isSidebarFilterVisible({ onHome: true, forumTab: false, expanded: true, compact: false }), true);
  assert.equal(model.isSidebarFilterVisible({ onHome: true, forumTab: true, expanded: true, compact: false }), false);
  assert.equal(model.isSidebarFilterVisible({ onHome: false, forumTab: false, expanded: true, compact: false }), false);
  assert.equal(model.isSidebarFilterVisible({ onHome: true, forumTab: false, expanded: false, compact: true }), false);
  assert.equal(
    model.isSidebarFilterVisible({ onHome: true, forumTab: false, expanded: false, compact: false }),
    false,
    'desktop hidden mode keeps the filter collapsed',
  );
  assert.equal(
    model.isSidebarFilterVisible({ onHome: true, forumTab: false, expanded: true, compact: true }),
    false,
    'compact flag always suppresses the filter',
  );
});
