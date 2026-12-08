'use client';

import { clamp01 } from '@/lib/utils';
import { springProgress, springVelocity, springVelocityFromSpeed, type SpringResponse } from './spring';

/**
 * A leg's progress function — always an analytic spring (`lib/hero/spring.ts`), normalised so
 * its shape is independent of duration. From-rest legs launch at velocity 0; reversals,
 * rebuilds and drag releases launch at the speed the flyer was already carrying (`relaunch`).
 * Differentiable in the same units, keeping velocity-continuous interruption and DOM-read-free
 * pose measurement exact.
 */

export type HeroProgressModel = { readonly kind: 'spring'; readonly response: SpringResponse };

export type ProgressFrame = {
  offset: number;
  progress: number;
};

export function progressAt(model: HeroProgressModel, time: number) {
  return springProgress(time, model.response);
}

export function velocityAt(model: HeroProgressModel, time: number) {
  return springVelocity(time, model.response);
}

/** Material's `ProgressThresholds`: a sub-timeline inside the leg's own progress. */
export function intervalProgress(progress: number, start: number, end: number) {
  if (end <= start) return progress >= end ? 1 : 0;
  return clamp01((progress - start) / (end - start));
}

/**
 * The model for a leg that has to leave at a speed the object already has. Always a spring,
 * and this is the **only** place a launch velocity is solved — a response field rebuilt field
 * by field at a call site silently drops ζ back to 1, which had shipped once. A spread that
 * must not be forgotten is a hazard; a function that owns the spread is not.
 */
export function relaunch(base: SpringResponse, speed: number, distance: number, duration: number): HeroProgressModel {
  return {
    kind: 'spring',
    response: {
      ...base,
      velocity: springVelocityFromSpeed(speed, distance, duration, base),
    },
  };
}

/** Velocity is quantized before caching so a live gesture reuses sample tables. */
const VELOCITY_QUANTUM = 100;
const MAX_CACHED_TABLES = 64;
const frameCache = new Map<string, readonly ProgressFrame[]>();

/**
 * Cache key including `damping`: without it a ζ0.9 leg and a ζ1.0 leg of the same rate shared
 * a table and the second one drawn wore the first one's curve.
 */
function progressKey(model: HeroProgressModel, samples: number) {
  const { rate, velocity, damping } = model.response;
  return `s:${rate}:${velocity}:${damping ?? 1}:${samples}`;
}

function quantize(model: HeroProgressModel): HeroProgressModel {
  const velocity = Math.round(model.response.velocity * VELOCITY_QUANTUM) / VELOCITY_QUANTUM;
  return { kind: 'spring', response: { ...model.response, velocity } };
}

/** Resolution of the measure a table's samples are spaced on. 256 places them as well as 2048
 *  did (`hero:path` reads the same to 0.005%) at a ninth of the cost — 0.1ms a table, which a
 *  reversal pays at its tap. */
const SPACING_STEPS = 256;
/** How strongly a leg's travel draws samples to itself, against a floor of time (`sampleOffsets`). */
const SPACING_TRAVEL = 1.5;
/** How strongly a leg's bend draws samples to itself, against the same floor. */
const SPACING_BEND = 1.5;

/**
 * Where a table's samples fall. Three things make a straight line between two samples wrong, and
 * each draws the samples to itself: **travel**, because whatever is computed from the progress errs
 * by the square of a segment's step — the window's scale pair and its compensator, which WAAPI lerps
 * independently, most of all; **bend**, because the progress itself errs by a segment's bend times
 * its length squared; and **time**, so that no segment is long. The density is whichever asks most,
 * `max(1, SPACING_BEND · √|p''|, SPACING_TRAVEL · |p'|)` in normalised time, and the samples cut it
 * into equal shares.
 *
 * Spaced evenly in time, a leg that leaves moving puts a long stretch of travel in its first
 * segments, just where a tall card's window is narrowest and its width changes fastest, and the
 * content under the compensator comes out squashed between samples: 0.499% for the shipped curve
 * at 48 samples against `hero:path`'s 0.6%, and 4.5% for the launched response the flight flew
 * for a round. Spaced on travel and bend too, the same 48 hold it to 0.332%, and every table —
 * the fastest reversal's dip included — to under 0.04% of the way.
 */
function sampleOffsets(model: HeroProgressModel, samples: number): number[] {
  const step = 1 / SPACING_STEPS;
  const values = new Float64Array(SPACING_STEPS + 1);
  for (let index = 0; index <= SPACING_STEPS; index += 1) values[index] = progressAt(model, index * step);
  const measure = new Float64Array(SPACING_STEPS + 1);
  let bend = 0;
  for (let index = 1; index <= SPACING_STEPS; index += 1) {
    const slope = Math.abs(values[index] - values[index - 1]) / step;
    if (index < SPACING_STEPS) {
      bend = Math.sqrt(Math.abs(values[index + 1] - 2 * values[index] + values[index - 1])) / step;
    }
    measure[index] = measure[index - 1] + Math.max(1, SPACING_BEND * bend, SPACING_TRAVEL * slope) * step;
  }
  const total = measure[SPACING_STEPS];
  const offsets = [0];
  let index = 1;
  for (let sample = 1; sample < samples - 1; sample += 1) {
    const target = (sample / (samples - 1)) * total;
    while (measure[index] < target) index += 1;
    const share = (target - measure[index - 1]) / (measure[index] - measure[index - 1]);
    offsets.push((index - 1 + share) * step);
  }
  offsets.push(1);
  return offsets;
}

/**
 * Sampled progress table for WAAPI. The compositor interpolates between these fixed offsets
 * at whatever refresh rate the display runs, so the sample count is a fidelity constant —
 * never scaled by device class. The offsets are spaced on time, travel and bend together
 * (`sampleOffsets`).
 *
 * Worth knowing which model the count is sized for: at 24 samples the largest error a linear
 * interpolation between offsets makes is 0.096% for `HERO_FLIGHT_CURVE`, 0.087% for the ζ0.9
 * spring at rest and **0.142%** at the −3 launch velocity a reversal may leave at (the floor in
 * `spring.ts`) — a fast reversal's dip is the hardest leg to table. At 48 those are 0.023% /
 * 0.021% / 0.034%, a tenth of the 0.4% `hero:path` tolerance; what sizes the count is the
 * container's anisotropy, not the progress. See `HERO_PROGRESS_SAMPLES`.
 */
export function sampleProgress(model: HeroProgressModel, count: number): readonly ProgressFrame[] {
  const samples = Math.max(2, Math.round(count));
  const quantized = quantize(model);
  const key = progressKey(quantized, samples);
  const cached = frameCache.get(key);
  if (cached) {
    // LRU touch so live gesture tables outlive one-off flights.
    frameCache.delete(key);
    frameCache.set(key, cached);
    return cached;
  }

  const offsets = sampleOffsets(quantized, samples);
  const frames: ProgressFrame[] = offsets.map((offset) => ({
    offset,
    progress: progressAt(quantized, offset),
  }));
  const table = frames as readonly ProgressFrame[];
  frameCache.set(key, table);
  while (frameCache.size > MAX_CACHED_TABLES) {
    const oldest = frameCache.keys().next().value;
    if (oldest === undefined) break;
    frameCache.delete(oldest);
  }
  return table;
}
