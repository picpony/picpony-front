import assert from 'node:assert/strict';
import test from 'node:test';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';

requireTypeStripping('optionListMotion');
const { listReveal, listTracks } = await import('@/lib/optionListMotion.ts');
const { SPRING_MS } = await import('@/lib/spring.ts');
const { TRAVEL_PX } = await import('@/lib/motionTokens.ts');

test('field lists launch like menus while the free edge stays within its skirt', () => {
  for (const height of [64, 114, 266, 480]) {
    const { at, edge } = listReveal(0, 1, 0, height, SPRING_MS.fastSpatial);
    assert.ok(at(0.25) > 0.9 && at(0.25) < 1);
    assert.ok(at(0.4) > 1.08, 'the uncompressed spring carries through a reversal');
    const values = Array.from({ length: 101 }, (_, i) => edge(at(i / 100)));
    const overshoot = (Math.max(...values) - 1) * height;
    assert.equal(values[0], 0);
    assert.equal(values.at(-1), 1);
    assert.ok(overshoot > Math.min(height * 0.04, TRAVEL_PX.small / 2) && overshoot < TRAVEL_PX.small);
    assert.ok(edge(at(0.4)) < 1.05, 'a short list must not kick as far as a tall one');
    const crest = values.indexOf(Math.max(...values));
    assert.ok(crest > 30 && crest < 50);
    assert.ok(values.slice(0, crest).every((p, i) => p <= values[i + 1]));
    assert.ok(values.slice(crest).every((p) => p > 0.996));
    assert.ok(values.every(Number.isFinite));
  }
});

test('a reversal carries position and momentum across different opening and closing clocks', () => {
  const t = SPRING_MS.fastSpatial,
    c = SPRING_MS.defaultEffects;
  const opening = listReveal(0, 1, 0, 200, t);
  const from = opening.at(0.2),
    speed = opening.velocity(0.2 * t);
  const closing = listReveal(from, 0, speed, 200, c);
  assert.equal(closing.at(0), from);
  assert.equal(closing.edge(closing.at(0)), opening.edge(from));
  assert.ok(speed > 0 && closing.at(0.01) > from);
  assert.equal(closing.at(1), 0);
  const caught = closing.at(0.25);
  const reopen = listReveal(caught, 1, closing.velocity(0.25 * c), 200, t);
  assert.equal(reopen.at(0), caught);
  assert.ok(reopen.at(0.01) < caught);
  assert.equal(reopen.at(1), 1);
  assert.equal(reopen.velocity(t), 0);
});

test('the attached surface, chevron and type share one pose in either direction', () => {
  const motion = listReveal(0, 1, 0, 260, SPRING_MS.fastSpatial);
  for (const up of [false, true]) {
    for (const inset of [6, 8]) {
      const { mask, rows, follow, arrow, ink, visibility, joint } = listTracks(motion, up, inset);
      const seam = joint(20, false);
      assert.equal(rows.keyframes.length, mask.keyframes.length);
      assert.equal(arrow.keyframes.length, ink.keyframes.length);
      const direction = up ? 1 : -1;
      const start = (track) => track.keyframes[0];
      assert.equal(start(mask).transform, `translateY(calc(${direction * 100}% + ${direction * inset * 2}px))`);
      assert.equal(start(rows).transform, `translateY(calc(${-direction * 100}% + ${-direction * inset * 2}px))`);
      assert.equal(start(follow).translate, `0 ${direction * TRAVEL_PX.standard}px`);
      assert.equal(follow.keyframes.at(-1).translate, '0 0px');
      assert.equal(start(arrow).rotate, '0deg');
      assert.equal(arrow.keyframes.at(-1).rotate, '180deg');
      for (const [index, frame] of ink.keyframes.entries()) {
        assert.ok(frame.opacity >= 0 && frame.opacity <= 1);
        assert.ok(visibility.keyframes[index].opacity >= frame.opacity);
        const corners = seam.keyframes[index];
        const radius = parseFloat(up ? corners.borderTopLeftRadius : corners.borderBottomLeftRadius);
        assert.ok(radius >= 4 && radius <= 20);
        assert.ok((20 - radius) / 16 >= frame.opacity - 1e-8, 'the ink follows the joint');
      }
    }
  }
});
