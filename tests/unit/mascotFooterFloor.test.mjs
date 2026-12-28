/** Pure footer-overlap floor math used by `Mascot` to keep the figure perched above `.site-footer`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';

requireTypeStripping('mascotFooterFloor');

const { computeFooterOverlap } = await import('@/lib/mascot/footerFloor.ts');

test('returns 0 when the footer sits below the scrollport', () => {
  assert.equal(computeFooterOverlap(900, 820, 900), 0);
  assert.equal(computeFooterOverlap(900, 820, 1240), 0);
});

test('returns rounded visible overlap while scrolling across or resting on the footer', () => {
  assert.equal(computeFooterOverlap(900, 820, 855.4), 45);
  assert.equal(computeFooterOverlap(900, 820, 747), 153);
  assert.equal(computeFooterOverlap(844, 780, 547), 297);
});

test('clamps overlap to scrollerHeight on ultra-short viewports', () => {
  assert.equal(computeFooterOverlap(300, 120, 100), 120);
  assert.equal(computeFooterOverlap(300, 120.4, 50), 120);
});

test('returns 0 for zero, negative, or non-finite bounds', () => {
  assert.equal(computeFooterOverlap(900, 0, 700), 0);
  assert.equal(computeFooterOverlap(900, -10, 700), 0);
  assert.equal(computeFooterOverlap(Number.NaN, 800, 700), 0);
  assert.equal(computeFooterOverlap(900, Number.POSITIVE_INFINITY, 700), 0);
  assert.equal(computeFooterOverlap(900, 800, Number.NaN), 0);
});
