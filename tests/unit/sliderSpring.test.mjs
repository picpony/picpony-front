/** Physics contracts for canonical fastSpatial slider springs, elastic rail overhang, rAF drag and range crossings. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadTsModule } from '../helpers/vmLoader.mjs';

const spring = loadTsModule('lib/spring.ts');
const sliderSpring = loadTsModule('components/slider/spring.ts');

function sampleCurve(leg, steps = 400) {
  const values = [];
  for (let i = 0; i <= steps; i += 1) {
    const t = (i / steps) * leg.durationSec;
    values.push(leg.at(t).x);
  }
  return values;
}

test('standard jumps use canonical fastSpatial with C2 rubber-band overhang past 0 and 1', () => {
  const overhang = 0.04;
  const interior = sliderSpring.solveSliderLeg({
    from: 0,
    v0: 0,
    target: 0.75,
    lo: 0,
    hi: 1,
    tier: 'standard',
    scale: 1,
    edgeOverhang: overhang,
  });
  const toMax = sliderSpring.solveSliderLeg({
    from: 0,
    v0: 0,
    target: 1,
    lo: 0,
    hi: 1,
    tier: 'standard',
    scale: 1,
    edgeOverhang: overhang,
  });
  const toMin = sliderSpring.solveSliderLeg({
    from: 1,
    v0: 0,
    target: 0,
    lo: 0,
    hi: 1,
    tier: 'standard',
    scale: 1,
    edgeOverhang: overhang,
  });
  assert.ok(interior && toMax && toMin);
  assert.equal(interior.damping, spring.SPRINGS.fastSpatial.damping);
  assert.equal(toMax.damping, spring.SPRINGS.fastSpatial.damping);
  assert.ok(Math.abs(interior.durationMs - spring.SPRING_DURATION.fastSpatial * 1000) < 0.01);
  assert.ok(Math.abs(toMax.durationMs - interior.durationMs) < 0.01);

  // Full canonical fastSpatial overshoot (~9.5%) in the interior.
  const interiorPeak = Math.max(...sampleCurve(interior));
  assert.ok(interiorPeak > 0.8 && interiorPeak < 0.84, `expected canonical fastSpatial peak, got ${interiorPeak}`);

  // Endpoint clicks genuinely overhang past 1 and 0 smoothly without slamming into a wall or exceeding edgeOverhang.
  const maxCurve = sampleCurve(toMax);
  const maxPeak = Math.max(...maxCurve);
  assert.ok(maxPeak > 1.02 && maxPeak <= 1 + overhang + 1e-9, `expected elastic max overhang, got ${maxPeak}`);
  assert.ok(maxCurve.every((x) => x >= -overhang - 1e-9 && x <= 1 + overhang + 1e-9));
  assert.equal(toMax.at(toMax.durationSec).x, 1);

  const minCurve = sampleCurve(toMin);
  const minTrough = Math.min(...minCurve);
  assert.ok(minTrough < -0.02 && minTrough >= -overhang - 1e-9, `expected elastic min overhang, got ${minTrough}`);
  assert.equal(toMin.at(toMin.durationSec).x, 0);

  // Mid-overhang retarget starts continuously at the exact painted overhang position with zero jump.
  const retarget = sliderSpring.solveSliderLeg({
    from: maxPeak,
    v0: 0,
    target: 0.2,
    lo: 0,
    hi: 1,
    tier: 'standard',
    scale: 1,
    edgeOverhang: overhang,
  });
  assert.ok(retarget);
  assert.ok(Math.abs(retarget.at(0).x - maxPeak) < 1e-9);
  assert.ok(Math.abs(retarget.paintedAt(0) - maxPeak) < 1e-9);
});

test('discrete drag glide mode uses critically damped defaultEffects with zero bounce or overhang', () => {
  for (const [from, target] of [
    [0, 0.5],
    [0.5, 1],
    [1, 0.5],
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
      mode: 'glide',
      edgeOverhang: 0.02,
    });
    assert.ok(leg);
    assert.equal(leg.damping, 1);
    assert.ok(Math.abs(leg.durationMs - spring.SPRING_DURATION.defaultEffects * 1000) < 0.01);
    const dir = Math.sign(target - from);
    const curve = sampleCurve(leg);
    for (let i = 1; i < curve.length; i += 1) {
      assert.ok((curve[i] - curve[i - 1]) * dir >= -1e-9, `glide overshot on ${from}->${target}`);
      assert.ok(curve[i] >= -1e-9 && curve[i] <= 1 + 1e-9);
    }
  }

  // Handing off from a mid-overhang click into a discrete drag preserves live start x without jumping or bouncing.
  const handoff = sliderSpring.solveSliderLeg({
    from: 1.015,
    v0: 0,
    target: 0.5,
    lo: 0,
    hi: 1,
    tier: 'standard',
    scale: 1,
    mode: 'glide',
    edgeOverhang: 0.02,
  });
  assert.ok(handoff);
  assert.ok(Math.abs(handoff.at(0).x - 1.015) < 1e-9);
  const handoffCurve = sampleCurve(handoff);
  for (let i = 1; i < handoffCurve.length; i += 1) {
    assert.ok(handoffCurve[i] <= handoffCurve[i - 1] + 1e-9 && handoffCurve[i] >= 0.5 - 1e-9);
  }
});

test('same-direction sweeps preserve forward velocity while reversals pivot immediately from rest', () => {
  const leg1 = sliderSpring.solveSliderLeg({ from: 0, v0: 0, target: 0.5, lo: 0, hi: 1, tier: 'standard', scale: 1 });
  assert.ok(leg1);
  const xNow = leg1.paintedAt(0.05);
  const vNow = leg1.at(0.05).v;
  assert.ok(xNow > 0.15 && xNow < 0.45 && vNow > 2);

  const forward = sliderSpring.solveSliderLeg({
    from: xNow,
    v0: vNow,
    target: 1,
    lo: 0,
    hi: 1,
    tier: 'standard',
    scale: 1,
    edgeOverhang: 0.04,
  });
  assert.ok(forward);
  assert.ok(Math.abs(forward.at(0).v - vNow) < 1e-9);
  assert.ok(sampleCurve(forward).every((x) => x >= -0.04 - 1e-9 && x <= 1.04 + 1e-9));

  const reverse = sliderSpring.solveSliderLeg({
    from: xNow,
    v0: vNow,
    target: 0,
    lo: 0,
    hi: 1,
    tier: 'standard',
    scale: 1,
    edgeOverhang: 0.04,
  });
  assert.ok(reverse);
  assert.equal(reverse.v0, 0);
  // Immediately heads toward 0 without wrong-way overshoot past xNow.
  const revCurve = sampleCurve(reverse);
  assert.ok(revCurve.every((x) => x <= xNow + 1e-9 && x >= -0.04 - 1e-9));
});

test('reduced tier matches fastSpatial from-rest duration and forbids overshoot and overhang everywhere', () => {
  const std = sliderSpring.solveSliderLeg({ from: 0, v0: 0, target: 0.75, lo: 0, hi: 1, tier: 'standard', scale: 1 });
  const red = sliderSpring.solveSliderLeg({ from: 0, v0: 0, target: 0.75, lo: 0, hi: 1, tier: 'reduced', scale: 1 });
  const redEnd = sliderSpring.solveSliderLeg({
    from: 0,
    v0: 0,
    target: 1,
    lo: 0,
    hi: 1,
    tier: 'reduced',
    scale: 1,
    edgeOverhang: 0.04,
  });
  assert.ok(std && red && redEnd);
  assert.ok(Math.abs(std.durationMs - red.durationMs) < 0.01);
  assert.equal(red.damping, 1);
  for (const leg of [red, redEnd]) {
    const curve = sampleCurve(leg);
    for (let i = 1; i < curve.length; i += 1) {
      assert.ok(curve[i] >= curve[i - 1] - 1e-9 && curve[i] <= leg.target + 1e-9);
    }
  }
});

test('speed scaling scales durations proportionally and zero distance returns null', () => {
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
  assert.ok(def && fast && slow);
  assert.ok(Math.abs(fast.durationMs - def.durationMs * 0.7) < 0.01);
  assert.ok(Math.abs(slow.durationMs - def.durationMs * 1.4) < 0.01);
  assert.equal(
    sliderSpring.solveSliderLeg({ from: 0.5, v0: 4, target: 0.5, lo: 0, hi: 1, tier: 'standard', scale: 1 }),
    null,
  );
});

test('continuous rAF drag follower tracks rapid left-right scrubbing tightly with zero wrong-way frames', () => {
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
  assert.equal(wrongWay, 0);
});

test('solveRangeLegs keeps stationary handle motionless on crossings, allows outer overhang and orders siblings', () => {
  // Swapped crossing: stationary handle sits at 0.60 (`start`), moving handle sweeps 0.45 -> 0.85 (`end`).
  const crossedRight = sliderSpring.solveRangeLegs({
    start: { from: 0.6, v0: 0, target: 0.6 },
    end: { from: 0.45, v0: 4, target: 0.85 },
    tier: 'standard',
    scale: 1,
    crossed: true,
    edgeOverhang: 0.03,
  });
  assert.equal(crossedRight.start, null, 'stationary handle must produce no leg on crossing');
  assert.ok(crossedRight.end);
  assert.ok(Math.abs(crossedRight.end.paintedAt(0) - 0.45) < 1e-9);
  assert.ok(Math.abs(crossedRight.end.paintedAt(crossedRight.end.durationSec) - 0.85) < 1e-9);
  assert.ok(Math.abs(crossedRight.end.at(0).v - 4) < 1e-9, 'forward momentum preserved across crossing');

  // Reverse crossing (`end` sweeps back across stationary `start` at 0.60 -> new `start` moves 0.72 -> 0.20).
  const crossedLeft = sliderSpring.solveRangeLegs({
    start: { from: 0.72, v0: -3, target: 0.2 },
    end: { from: 0.6, v0: 0, target: 0.6 },
    tier: 'standard',
    scale: 1,
    crossed: true,
    edgeOverhang: 0.03,
  });
  assert.equal(crossedLeft.end, null, 'stationary handle must produce no leg on reverse crossing');
  assert.ok(crossedLeft.start);
  assert.ok(Math.abs(crossedLeft.start.paintedAt(0) - 0.72) < 1e-9);
  assert.ok(Math.abs(crossedLeft.start.paintedAt(crossedLeft.start.durationSec) - 0.2) < 1e-9);

  // Outer endpoint click on start (0.5 -> 0) allows elastic overhang below 0 while keeping end stationary.
  const toZero = sliderSpring.solveRangeLegs({
    start: { from: 0.5, v0: 0, target: 0 },
    end: { from: 0.8, v0: 0, target: 0.8 },
    tier: 'standard',
    scale: 1,
    edgeOverhang: 0.03,
  });
  assert.ok(toZero.start && !toZero.end);
  const zeroMin = Math.min(...sampleCurve(toZero.start));
  assert.ok(zeroMin < -0.01 && zeroMin >= -0.03 - 1e-9, `expected elastic overhang at 0, got ${zeroMin}`);

  // Non-crossing sibling arrival (`gap -> 0`): never crosses the sibling handle.
  const meet = sliderSpring.solveRangeLegs({
    start: { from: 0.1, v0: 0, target: 0.6 },
    end: { from: 0.6, v0: 0, target: 0.6 },
    tier: 'standard',
    scale: 1,
    edgeOverhang: 0.03,
  });
  assert.ok(meet.start && !meet.end);
  const meetCurve = sampleCurve(meet.start);
  assert.ok(meetCurve.every((x) => x >= -0.03 - 1e-9 && x <= 0.6 + 1e-9));
});
