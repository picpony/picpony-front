import assert from 'node:assert/strict';
import test from 'node:test';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';

requireTypeStripping('optionListMotion');
const { listReveal } = await import('@/lib/optionListMotion.ts');
const { COMPONENT_SPRING_MS, SPRING_MS } = await import('@/lib/spring.ts');
const { TRAVEL_PX } = await import('@/lib/motionTokens.ts');

test('list reveal settles after one small crest, proportional to its height', () => {
  for (const height of [64, 114, 266, 480]) {
    const { at } = listReveal(0, 1, 0, height, COMPONENT_SPRING_MS.optionList);
    assert.ok(at(120 / COMPONENT_SPRING_MS.optionList) > 0.9);
    const values = Array.from({ length: 101 }, (_, i) => at(i / 100));
    const overshoot = (Math.max(...values) - 1) * height;
    assert.equal(values[0], 0);
    assert.equal(values.at(-1), 1);
    assert.ok(overshoot > height * 0.007 && overshoot < Math.min(height * 0.02, TRAVEL_PX.small));
    const crest = values.indexOf(Math.max(...values));
    assert.ok(crest > 45 && crest < 85);
    assert.ok(values.slice(0, crest).every((p, i) => p <= values[i + 1]));
    assert.ok(values.slice(crest).every((p) => p >= 1 - 1 / 512));
    assert.ok(values.every(Number.isFinite));
  }
});

test('a reversal carries position and momentum across different opening and closing clocks', () => {
  const t = COMPONENT_SPRING_MS.optionList,
    c = SPRING_MS.defaultEffects;
  const opening = listReveal(0, 1, 0, 200, t);
  const from = opening.at(0.2),
    speed = opening.velocity(0.2 * t);
  const closing = listReveal(from, 0, speed, 200, c);
  assert.equal(closing.at(0), from);
  assert.ok(speed > 0 && closing.at(0.01) > from);
  assert.equal(closing.at(1), 0);
  const caught = closing.at(0.25);
  const reopen = listReveal(caught, 1, closing.velocity(0.25 * c), 200, t);
  assert.equal(reopen.at(0), caught);
  assert.ok(reopen.at(0.01) < caught);
  assert.equal(reopen.at(1), 1);
  assert.equal(reopen.velocity(t), 0);
});
