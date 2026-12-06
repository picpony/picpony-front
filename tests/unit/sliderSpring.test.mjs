/** Physics contracts for unified critically damped slider motion and continuous drag smoothing. */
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

test('interior, near-edge and endpoint clicks share one identical unified critically damped curve', () => {
  const pairs = [
    [0, 0.5],
    [0, 0.75],
    [0, 0.96],
    [0, 1],
    [0.25, 1],
    [1, 0],
    [0.75, 0],
    [1, 0.04],
  ];
  let referenceNormalized = null;

  for (const [from, target] of pairs) {
    const leg = sliderSpring.solveSliderLeg({ from, v0: 0, target, scale: 1 });
    assert.ok(leg);
    assert.equal(Math.round(leg.durationMs), spring.SPRING_MS.defaultEffects);
    assert.equal(leg.at(0).x, from);
    assert.equal(leg.at(leg.durationSec).x, target);
    assert.equal(leg.paintedAt(0), from);
    assert.equal(leg.paintedAt(leg.durationSec), target);

    const dir = Math.sign(target - from);
    const values = sampleCurve(leg, 300);
    for (let i = 1; i < values.length; i += 1) {
      assert.ok(
        (values[i] - values[i - 1]) * dir >= -1e-9,
        `recoil on ${from}->${target} at ${i}: ${values[i - 1]} -> ${values[i]}`,
      );
      assert.ok(values[i] >= Math.min(from, target) - 1e-9 && values[i] <= Math.max(from, target) + 1e-9);
    }

    // Normalized shape must match identically between interior and edge destinations (zero feel split).
    const normalized = [0.1, 0.25, 0.5, 0.75, 0.9].map((u) => (leg.at(u * leg.durationSec).x - from) / (target - from));
    if (!referenceNormalized) referenceNormalized = normalized;
    else {
      for (let i = 0; i < normalized.length; i += 1) {
        assert.ok(
          Math.abs(normalized[i] - referenceNormalized[i]) < 1e-5,
          `shape mismatch on ${from}->${target}: ${normalized[i]} vs ${referenceNormalized[i]}`,
        );
      }
    }

    // Sampled CSS `linear()` polyline also remains strictly monotonic.
    for (let i = 1; i < leg.samples.length; i += 1) {
      assert.ok((leg.samples[i].progress - leg.samples[i - 1].progress) * dir >= -1e-9);
    }
  }
});

test('same-direction sweeps keep forward velocity while reversals pivot immediately with zero wrong-way drift', () => {
  const leg1 = sliderSpring.solveSliderLeg({ from: 0, v0: 0, target: 0.5, scale: 1 });
  assert.ok(leg1);
  const interruptSec = 0.04;
  const xNow = leg1.paintedAt(interruptSec);
  const vNow = leg1.at(interruptSec).v;
  assert.ok(xNow > 0.1 && xNow < 0.45 && vNow > 2, `unexpected mid-flight state x=${xNow} v=${vNow}`);

  // Continuing rightward across stop 1 -> stop 2 preserves exact forward velocity and stays monotone into 1.0.
  const forward = sliderSpring.solveSliderLeg({ from: xNow, v0: vNow, target: 1, scale: 1 });
  assert.ok(forward);
  assert.ok(Math.abs(forward.paintedAt(0) - xNow) < 1e-9);
  assert.ok(Math.abs(forward.at(0).v - vNow) < 1e-9);
  const forwardCurve = sampleCurve(forward);
  for (let i = 1; i < forwardCurve.length; i += 1) {
    assert.ok(forwardCurve[i] >= forwardCurve[i - 1] - 1e-9 && forwardCurve[i] <= 1 + 1e-9);
  }

  // Reversing leftward pivots immediately from rest so the handle never continues rightward against the cursor.
  const reverse = sliderSpring.solveSliderLeg({ from: xNow, v0: vNow, target: 0, scale: 1 });
  assert.ok(reverse);
  assert.equal(reverse.v0, 0);
  assert.ok(Math.abs(reverse.paintedAt(0) - xNow) < 1e-9);
  const reverseCurve = sampleCurve(reverse);
  for (let i = 1; i < reverseCurve.length; i += 1) {
    assert.ok(reverseCurve[i] <= reverseCurve[i - 1] + 1e-9 && reverseCurve[i] >= -1e-9);
  }
});

test('fast fling into an edge cushions smoothly with C1 velocity continuity and zero overshoot', () => {
  const leg = sliderSpring.solveSliderLeg({ from: 0.92, v0: 8, target: 1, scale: 1 });
  assert.ok(leg);
  assert.ok(Math.abs(leg.at(0).x - 0.92) < 1e-9);
  assert.ok(Math.abs(leg.at(0).v - 8) < 1e-9);
  const values = sampleCurve(leg);
  for (let i = 1; i < values.length; i += 1) {
    assert.ok(values[i] >= values[i - 1] - 1e-9 && values[i] <= 1 + 1e-9);
  }
});

test('continuous rAF drag follower tracks rapid left-right scrubbing tightly with zero wrong-way frames', () => {
  // Simulate 1140 px/s triangle scrub on a 356 px rail at 60 Hz display refresh.
  const railPx = 356;
  const targetAt = (t) => {
    const phase = (t % 0.5) / 0.25;
    return phase <= 1 ? 0.1 + 0.8 * phase : 0.9 - 0.8 * (phase - 1);
  };
  let x = 0.1;
  let prevX = x;
  let prevTarget = 0.1;
  let maxLagPx = 0;
  let wrongWay = 0;
  for (let f = 1; f <= 60; f += 1) {
    const target = targetAt(f / 60);
    x = sliderSpring.stepDragFollow(x, target, 1 / 60, 1);
    assert.ok(x >= 0 && x <= 1);
    maxLagPx = Math.max(maxLagPx, Math.abs(x - target) * railPx);
    if ((target - prevTarget) * (x - prevX) < -1e-6) wrongWay += 1;
    prevX = x;
    prevTarget = target;
  }
  assert.ok(maxLagPx < 20, `scrub lag too high: ${maxLagPx}px`);
  assert.equal(wrongWay, 0, 'continuous drag must reverse on the first frame without opposing drift');
});

test('speed scaling scales durations proportionally and zero distance returns null', () => {
  const def = sliderSpring.solveSliderLeg({ from: 0, v0: 0, target: 0.75, scale: 1 });
  const fast = sliderSpring.solveSliderLeg({ from: 0, v0: 0, target: 0.75, scale: 0.7 });
  const slow = sliderSpring.solveSliderLeg({ from: 0, v0: 0, target: 0.75, scale: 1.4 });
  assert.ok(Math.abs(fast.durationMs - def.durationMs * 0.7) < 0.01);
  assert.ok(Math.abs(slow.durationMs - def.durationMs * 1.4) < 0.01);
  assert.equal(sliderSpring.solveSliderLeg({ from: 0.5, v0: 4, target: 0.5, scale: 1 }), null);
});

test('solveRangeLegs preserves start <= end across sibling arrivals, crossings and overlapping shifts', () => {
  const meet = sliderSpring.solveRangeLegs({
    start: { from: 0.1, v0: 0, target: 0.6 },
    end: { from: 0.6, v0: 0, target: 0.6 },
    scale: 1,
  });
  assert.ok(meet.start && !meet.end);
  const meetCurve = sampleCurve(meet.start);
  for (let i = 1; i < meetCurve.length; i += 1) {
    assert.ok(meetCurve[i] >= meetCurve[i - 1] - 1e-9 && meetCurve[i] <= 0.6 + 1e-9);
  }

  const cross = sliderSpring.solveRangeLegs({
    start: { from: 0.3, v0: 0, target: 0.2 },
    end: { from: 0.34, v0: -3, target: 0.3 },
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

  const overlap = sliderSpring.solveRangeLegs({
    start: { from: 0.2, v0: 8, target: 0.5 },
    end: { from: 0.4, v0: 0, target: 0.8 },
    scale: 1,
  });
  assert.ok(overlap.start && overlap.end);
  const overlapMax = Math.max(overlap.start.durationSec, overlap.end.durationSec);
  for (let i = 0; i <= 200; i += 1) {
    const t = (i / 200) * overlapMax;
    assert.ok(overlap.start.at(t).x <= overlap.end.at(t).x + 1e-7);
  }
});
