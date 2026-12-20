import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
requireTypeStripping('mediaQuota.test');
const { createMediaQuota, mediaMonthEnd, MEDIA_MONTHLY_BYTES: cap } = await import('@/lib/mediaQuota.server');

function directory(t) {
  const root = resolve('.workbuddy');
  mkdirSync(root, { recursive: true });
  const path = mkdtempSync(join(root, 'tmp-media-quota-'));
  t.after(() => {
    assert.equal(path, resolve(path));
    assert.ok(path.startsWith(join(root, 'tmp-media-quota-')));
    rmSync(path, { recursive: true, force: true });
  });
  return path;
}

test('a decimal 100 GB cap is shared by independent writers, exact to a byte and durable across restart', (t) => {
  const d = directory(t);
  assert.equal(cap, 100_000_000_000);
  const clock = () => Date.parse('2026-12-06T09:40:55Z');
  const inbound = createMediaQuota(d, clock),
    outbound = createMediaQuota(d, clock);
  try {
    assert.equal(inbound.reserve(cap / 2), true);
    assert.equal(outbound.reserve(cap / 2 - 1), true);
    assert.equal(inbound.reserve(2), false);
    assert.equal(outbound.reserve(1), true);
    assert.equal(inbound.reserve(1), false);
  } finally {
    inbound.close();
    outbound.close();
  }
  const next = createMediaQuota(d, clock);
  try {
    assert.equal(next.reserve(1), false);
  } finally {
    next.close();
  }
  assert.deepEqual(readdirSync(d), ['media-usage.sqlite']);
  assert.ok(readFileSync(join(d, 'media-usage.sqlite')).length < 64 * 1024);
});

test('the exact Shanghai calendar boundary rotates once; going backwards does not buy new quota', (t) => {
  const start = Date.parse('2027-01-01T00:00:00+08:00');
  let now = start - 1;
  assert.equal(mediaMonthEnd(now), start);
  assert.equal(mediaMonthEnd(Date.parse('2028-02-25T00:00:00Z')), Date.parse('2028-03-01T00:00:00+08:00'));
  const q = createMediaQuota(directory(t), () => now);
  try {
    assert.ok(q.reserve(cap));
    assert.ok(!q.reserve(1));
    now = start;
    assert.ok(q.reserve(15));
    now = start - 1;
    assert.equal(q.reserve(1), false);
    now = start + 100;
    assert.equal(q.reserve(cap - 14), false);
    assert.equal(q.reserve(cap - 15), true);
    assert.equal(q.reserve(1), false);
  } finally {
    q.close();
  }
});

test('invalid input and unusable state fail closed without erasing the existing ledger', (t) => {
  const d = directory(t);
  const q = createMediaQuota(d);
  try {
    for (const x of [-1, 0, Infinity, Number.NaN, 1.5]) assert.throws(() => q.reserve(x));
    assert.equal(q.reserve(cap + 1), false);
    assert.ok(q.reserve(cap));
  } finally {
    q.close();
  }
  assert.throws(() => createMediaQuota('relative'));
  const damaged = join(d, 'media-usage.sqlite');
  writeFileSync(damaged, 'not a ledger');
  assert.throws(() => createMediaQuota(d));
  assert.equal(readFileSync(damaged, 'utf8'), 'not a ledger');
});
