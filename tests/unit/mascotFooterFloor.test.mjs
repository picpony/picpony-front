/** Pure footer-overlap floor math used by `Mascot` to keep the figure perched above `.site-footer`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';

requireTypeStripping('mascotFooterFloor');

const { computeFooterOverlap } = await import('@/lib/mascot/footerFloor.ts');

test('returns 0 when the footer sits below the scrollport', () => {
  assert.equal(computeFooterOverlap(900, 820, 900, false), 0);
  assert.equal(computeFooterOverlap(900, 820, 1240, false), 0);
});

test('returns rounded visible overlap while scrolling across or resting on the footer', () => {
  assert.equal(computeFooterOverlap(900, 820, 855.4, false), 45);
  assert.equal(computeFooterOverlap(900, 820, 747, false), 153);
  assert.equal(computeFooterOverlap(844, 780, 547, false), 297);
});

test('returns 0 while the footer is held behind a first-load placeholder', () => {
  assert.equal(computeFooterOverlap(900, 820, 747, true), 0);
});

test('clamps overlap to scrollerHeight on ultra-short viewports', () => {
  assert.equal(computeFooterOverlap(300, 120, 100, false), 120);
  assert.equal(computeFooterOverlap(300, 120.4, 50, false), 120);
});

test('returns 0 for zero, negative, or non-finite bounds', () => {
  assert.equal(computeFooterOverlap(900, 0, 700, false), 0);
  assert.equal(computeFooterOverlap(900, -10, 700, false), 0);
  assert.equal(computeFooterOverlap(Number.NaN, 800, 700, false), 0);
  assert.equal(computeFooterOverlap(900, Number.POSITIVE_INFINITY, 700, false), 0);
  assert.equal(computeFooterOverlap(900, 800, Number.NaN, false), 0);
});
