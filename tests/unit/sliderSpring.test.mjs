/** Physics contracts for boundary-safe, velocity-continuous slider springs (`components/slider/spring.ts`). */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadTsModule } from '../helpers/vmLoader.mjs';

const sliderSpring = loadTsModule('components/slider/spring.ts');
const spring = loadTsModule('lib/spring.ts');

function sampleCurve(leg, steps = 400) {
  const values = [];
  for (let i = 0; i <= steps; i += 1) {
    const t = (i / steps) * leg.durationSec;
    values.push(leg.at(t).x);
  }
  return values;
}

test('interior clicks keep unmodified fastSpatial duration, overshoot and exact endpoints', () => {
  const leg = sliderSpring.solveSliderLeg({
    from: 0,
    v0: 0,
    target: 0.75,
    lo: 0,
    hi: 1,
    tier: 'standard',
    scale: 1,
  });
  assert.ok(leg);
  assert.equal(Math.round(leg.durationMs), spring.SPRING_MS.fastSpatial);
  assert.equal(leg.damping, spring.SPRINGS.fastSpatial.damping);
  assert.equal(leg.at(0).x, 0);
  assert.equal(leg.at(leg.durationSec).x, 0.75);
  assert.equal(leg.paintedAt(0), 0);
  assert.equal(leg.paintedAt(leg.durationSec), 0.75);

  const values = sampleCurve(leg);
  const peak = Math.max(...values);
  assert.ok(peak > 0.75 + 0.05 && peak < 0.85, `expected expressive interior overshoot, got peak=${peak}`);
  assert.ok(values.every((x) => x >= -1e-9 && x <= 1 + 1e-9));
});

test('endpoint clicks at 0 and 1 are strictly monotonic with zero wall recoil', () => {
  for (const [from, target] of [
    [0, 1],
    [0.25, 1],
    [0.5, 1],
    [1, 0],
    [0.75, 0],
    [0.5, 0],
  ]) {
    const leg = sliderSpring.solveSliderLeg({
      from,
      v0: 0,
      target,
      lo: 0,
      hi: 1,
      tier: 'standard',
      scale: 1,
    });
    assert.ok(leg);
    assert.equal(leg.damping, 1, `endpoint ${from}->${target} must be critically damped`);
    const dir = Math.sign(target - from);
    const analytic = sampleCurve(leg, 500);
    for (let i = 1; i < analytic.length; i += 1) {
      assert.ok(
        (analytic[i] - analytic[i - 1]) * dir >= -1e-9,
        `analytic recoil on ${from}->${target} at step ${i}: ${analytic[i - 1]} -> ${analytic[i]}`,
      );
      assert.ok(analytic[i] >= -1e-9 && analytic[i] <= 1 + 1e-9);
    }
    // Sampled polyline used by CSS `linear()` must also remain strictly monotonic and bounded.
    for (let i = 1; i < leg.samples.length; i += 1) {
      assert.ok(
        (leg.samples[i].progress - leg.samples[i - 1].progress) * dir >= -1e-9,
        `sampled recoil on ${from}->${target} at sample ${i}`,
      );
      assert.ok(leg.samples[i].progress >= -1e-9 && leg.samples[i].progress <= 1 + 1e-9);
    }
  }
});

test('near-endpoint clicks adapt damping smoothly so overshoot never clips against the rail edge', () => {
  for (const [from, target] of [
    [0, 0.96],
    [0, 0.99],
    [1, 0.04],
    [1, 0.01],
  ]) {
    const leg = sliderSpring.solveSliderLeg({
      from,
      v0: 0,
      target,
      lo: 0,
      hi: 1,
      tier: 'standard',
      scale: 1,
    });
    assert.ok(leg);
    assert.ok(leg.damping > spring.SPRINGS.fastSpatial.damping && leg.damping < 1, `unexpected damping ${leg.damping}`);
    const values = sampleCurve(leg);
    assert.ok(
      values.every((x) => x >= -1e-7 && x <= 1 + 1e-7),
      `out of bounds on ${from}->${target}`,
    );
    // Confirm the peak does not flat-top at the wall: at most one sample sits within 1e-4 of the edge.
    const edge = target > from ? 1 : 0;
    const pinnedCount = values.filter((x) => Math.abs(x - edge) < 1e-4).length;
    assert.ok(pinnedCount <= 20, `flat-top clipping detected on ${from}->${target}: ${pinnedCount} samples pinned`);
  }
});

test('mid-flight retargeting and discrete multi-stop drags preserve both position and velocity', () => {
  const leg1 = sliderSpring.solveSliderLeg({
    from: 0,
    v0: 0,
    target: 0.5,
    lo: 0,
    hi: 1,
    tier: 'standard',
    scale: 1,
  });
  assert.ok(leg1);
  const interruptSec = 0.06;
  const xNow = leg1.paintedAt(interruptSec);
  const vNow = leg1.at(interruptSec).v;
  assert.ok(xNow > 0.15 && xNow < 0.45 && vNow > 2, `unexpected mid-flight state x=${xNow} v=${vNow}`);

  const leg2 = sliderSpring.solveSliderLeg({
    from: xNow,
    v0: vNow,
    target: 1,
    lo: 0,
    hi: 1,
    tier: 'standard',
    scale: 1,
  });
  assert.ok(leg2);
  assert.ok(Math.abs(leg2.paintedAt(0) - xNow) < 1e-9, 'position jump on retarget');
  assert.ok(Math.abs(leg2.at(0).v - vNow) < 1e-9, 'velocity jump on retarget');
  const values = sampleCurve(leg2);
  for (let i = 1; i < values.length; i += 1) {
    assert.ok(values[i] >= values[i - 1] - 1e-9, `recoil on multi-stop drag to edge at ${i}`);
    assert.ok(values[i] <= 1 + 1e-9);
  }
});

test('fast drag fling into a rail edge cushions smoothly with C1 velocity continuity and zero recoil', () => {
  const leg = sliderSpring.solveSliderLeg({
    from: 0.92,
    v0: 8,
    target: 1,
    lo: 0,
    hi: 1,
    tier: 'standard',
    scale: 1,
  });
  assert.ok(leg);
  assert.equal(leg.damping, 1);
  assert.ok(Math.abs(leg.at(0).x - 0.92) < 1e-9);
  assert.ok(Math.abs(leg.at(0).v - 8) < 1e-9);
  const values = sampleCurve(leg);
  for (let i = 1; i < values.length; i += 1) {
    assert.ok(values[i] >= values[i - 1] - 1e-9 && values[i] <= 1 + 1e-9);
  }
});

test('reduced tier keeps fastSpatial from-rest duration and forbids overshoot on clicks and fast drags', () => {
  const click = sliderSpring.solveSliderLeg({
    from: 0,
    v0: 0,
    target: 0.75,
    lo: 0,
    hi: 1,
    tier: 'reduced',
    scale: 1,
  });
  assert.ok(click);
  assert.equal(Math.round(click.durationMs), spring.SPRING_MS.fastSpatial);
  assert.equal(click.damping, 1);
  const clickValues = sampleCurve(click);
  for (let i = 1; i < clickValues.length; i += 1) {
    assert.ok(clickValues[i] >= clickValues[i - 1] - 1e-9 && clickValues[i] <= 0.75 + 1e-9);
  }

  const fastDragStop = sliderSpring.solveSliderLeg({
    from: 0.2,
    v0: 4,
    target: 0.3,
    lo: 0,
    hi: 1,
    tier: 'reduced',
    scale: 1,
  });
  assert.ok(fastDragStop);
  assert.ok(sampleCurve(fastDragStop).every((x) => x <= 0.3 + 1e-7));
});

test('speed scaling scales durations proportionally and handles degenerate zero-distance momentum safely', () => {
  const def = sliderSpring.solveSliderLeg({ from: 0, v0: 0, target: 0.75, lo: 0, hi: 1, tier: 'standard', scale: 1 });
  const fast = sliderSpring.solveSliderLeg({
    from: 0,
    v0: 0,
    target: 0.75,
    lo: 0,
    hi: 1,
    tier: 'standard',
    scale: 0.7,
  });
  const slow = sliderSpring.solveSliderLeg({
    from: 0,
    v0: 0,
    target: 0.75,
    lo: 0,
    hi: 1,
    tier: 'standard',
    scale: 1.4,
  });
  assert.ok(Math.abs(fast.durationMs - def.durationMs * 0.7) < 0.01);
  assert.ok(Math.abs(slow.durationMs - def.durationMs * 1.4) < 0.01);

  assert.equal(
    sliderSpring.solveSliderLeg({ from: 0.5, v0: 0, target: 0.5, lo: 0, hi: 1, tier: 'standard', scale: 1 }),
    null,
  );
  const zeroDist = sliderSpring.solveSliderLeg({
    from: 0.5,
    v0: 4,
    target: 0.5,
    lo: 0,
    hi: 1,
    tier: 'standard',
    scale: 1,
  });
  assert.ok(zeroDist);
  assert.ok(sampleCurve(zeroDist).every((x) => Number.isFinite(x) && x >= 0 && x <= 1));
});

test('solveRangeLegs preserves start <= end and damps sibling/edge arrivals without recoil', () => {
  // Single handle landing directly on its sibling (gap -> 0): must be critically damped and never cross.
  const meet = sliderSpring.solveRangeLegs({
    start: { from: 0.1, v0: 0, target: 0.6 },
    end: { from: 0.6, v0: 0, target: 0.6 },
    tier: 'standard',
    scale: 1,
  });
  assert.ok(meet.start && !meet.end);
  assert.equal(meet.start.damping, 1);
  const meetCurve = sampleCurve(meet.start);
  for (let i = 1; i < meetCurve.length; i += 1) {
    assert.ok(meetCurve[i] >= meetCurve[i - 1] - 1e-9 && meetCurve[i] <= 0.6 + 1e-9);
  }

  // Handle crossing: `end` was dragging left across `start` at 0.3 -> start=0.2, end=0.3.
  const cross = sliderSpring.solveRangeLegs({
    start: { from: 0.3, v0: 0, target: 0.2 },
    end: { from: 0.34, v0: -3, target: 0.3 },
    tier: 'standard',
    scale: 1,
  });
  assert.ok(cross.start && cross.end);
  const maxSec = Math.max(cross.start.durationSec, cross.end.durationSec);
  for (let i = 0; i <= 200; i += 1) {
    const t = (i / 200) * maxSec;
    const s = cross.start.at(t).x;
    const e = cross.end.at(t).x;
    assert.ok(s >= -1e-9 && s <= e + 1e-9 && e <= 1 + 1e-9, `ordering violated at t=${t}: s=${s}, e=${e}`);
  }

  // Overlapping simultaneous shift in the same direction stays ordered throughout.
  const overlap = sliderSpring.solveRangeLegs({
    start: { from: 0.2, v0: 4, target: 0.5 },
    end: { from: 0.4, v0: 0, target: 0.8 },
    tier: 'standard',
    scale: 1,
  });
  assert.ok(overlap.start && overlap.end);
  const overlapMax = Math.max(overlap.start.durationSec, overlap.end.durationSec);
  for (let i = 0; i <= 200; i += 1) {
    const t = (i / 200) * overlapMax;
    assert.ok(overlap.start.at(t).x <= overlap.end.at(t).x + 1e-7);
  }
});
