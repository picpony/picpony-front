import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
requireTypeStripping('mediaQuota.test');
process.env.NEXT_PUBLIC_PICPONY_MEDIA_RELAY_ORIGIN = 'https://media-relay.invalid';
const { MAX_MEDIA_BYTES: max } = await import('@/lib/mediaControl');
const {
  createMediaQuota,
  mediaMonthEnd,
  readForcedMediaMethod,
  MEDIA_MONTHLY_BYTES: cap,
  REMOTE_RELAY_MONTHLY_BYTES,
} = await import('@/lib/mediaQuota.server');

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

test('migrating a full legacy ledger keeps the debit; a higher cap and method survive restart', (t) => {
  const d = directory(t);
  const clock = () => Date.parse('2026-12-06T09:40:55Z');
  const untilMs = mediaMonthEnd(clock());
  const old = new DatabaseSync(join(d, 'media-usage.sqlite'));
  try {
    old.exec(`
      CREATE TABLE media_usage (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        until_ms INTEGER NOT NULL CHECK (until_ms > 0),
        used INTEGER NOT NULL CHECK (used > 0 AND used <= 100000000000)
      ) STRICT;
    `);
    old.prepare('INSERT INTO media_usage VALUES (1, ?, ?)').run(untilMs, cap);
  } finally {
    old.close();
  }
  const q = createMediaQuota(d, clock);
  try {
    const before = q.snapshot();
    assert.deepEqual(before, { untilMs, usedBytes: cap, limitBytes: cap, method: null, version: 0 });
    assert.equal(q.reserve(1), false);
    q.update({ ...before, limitBytes: max, method: 'relay' });
    assert.equal(q.reserve(max - cap), true);
    assert.equal(q.reserve(1), false);
  } finally {
    q.close();
  }
  const reopened = createMediaQuota(d, clock);
  try {
    assert.deepEqual(reopened.snapshot(), { untilMs, usedBytes: max, limitBytes: max, method: 'relay', version: 1 });
    assert.equal(reopened.reserve(1), false);
  } finally {
    reopened.close();
  }
});

test('v1 rollback keeps debits and can supersede a remote relay pin without changing the old table', (t) => {
  const d = directory(t);
  const untilMs = mediaMonthEnd(Date.now());
  const old = new DatabaseSync(join(d, 'media-usage.sqlite'));
  old.exec(`
    CREATE TABLE media_usage (
      id INTEGER PRIMARY KEY, until_ms INTEGER, used INTEGER, limit_bytes INTEGER,
      method TEXT CHECK (method IN ('worker', 'relay')), version INTEGER
    ) STRICT;
    PRAGMA user_version = 1;
  `);
  old.prepare("INSERT INTO media_usage VALUES (1, ?, 1234, 1500, 'relay', 7)").run(untilMs);
  old.close();
  const q = createMediaQuota(d);
  try {
    assert.deepEqual(q.snapshot(), { untilMs, usedBytes: 1234, limitBytes: 1500, method: 'relay', version: 7 });
    assert.equal(q.reserve(267), false);
    const saved = q.update({ version: 7, untilMs, method: 'taiwan' });
    assert.equal(saved.method, 'taiwan');
    assert.equal(saved.version, 8);
  } finally {
    q.close();
  }
  const rollback = new DatabaseSync(join(d, 'media-usage.sqlite'));
  try {
    assert.equal(rollback.prepare('PRAGMA user_version').get().user_version, 1);
    assert.equal(rollback.prepare('SELECT method FROM media_usage').get().method, null);
    rollback.exec('UPDATE media_usage SET used = used + 20 WHERE id = 1');
    const resumed = createMediaQuota(d);
    try {
      assert.deepEqual(resumed.snapshot(), {
        untilMs,
        usedBytes: 1254,
        limitBytes: 1500,
        method: 'taiwan',
        version: 8,
      });
      rollback.exec('UPDATE media_usage SET version = version + 1, method = NULL WHERE id = 1');
      assert.equal(resumed.snapshot().method, null);
      assert.equal(resumed.reserve(246), true);
      assert.equal(resumed.reserve(1), false);
    } finally {
      resumed.close();
    }
  } finally {
    rollback.close();
  }
});

test('an existing standalone v2 ledger keeps its remote allowance, usage and version', (t) => {
  const d = directory(t);
  const db = new DatabaseSync(join(d, 'media-usage.sqlite'));
  const untilMs = mediaMonthEnd(Date.now());
  db.exec(
    `CREATE TABLE media_usage(id INTEGER PRIMARY KEY, until_ms INTEGER, used INTEGER, limit_bytes INTEGER, method TEXT, version INTEGER) STRICT; PRAGMA user_version = 2;`,
  );
  db.prepare('INSERT INTO media_usage VALUES(1, ?, 456, 300000000000, NULL, 4)').run(untilMs);
  db.close();
  const q = createMediaQuota(d, Date.now, REMOTE_RELAY_MONTHLY_BYTES);
  try {
    assert.deepEqual(q.snapshot(), { untilMs, usedBytes: 456, limitBytes: 300e9, method: null, version: 4 });
    assert.equal(q.reserve(1), true);
  } finally {
    q.close();
  }
});

test('the remote monthly allowance is independent, survives restarts and resets only usage at Shanghai midnight', (t) => {
  const d = directory(t);
  let now = Date.parse('2027-02-01T00:00:00+08:00') - 1;
  const remote = createMediaQuota(d, () => now, REMOTE_RELAY_MONTHLY_BYTES);
  const local = createMediaQuota(directory(t), () => now);
  try {
    assert.equal(remote.snapshot().limitBytes, 300e9);
    assert.equal(remote.reserve(300e9), true);
    assert.equal(remote.reserve(1), false);
    assert.equal(local.snapshot().limitBytes, 100e9);
    assert.equal(local.snapshot().usedBytes, 0);
  } finally {
    remote.close();
    local.close();
  }
  const reopened = createMediaQuota(d, () => now, REMOTE_RELAY_MONTHLY_BYTES);
  try {
    assert.equal(reopened.reserve(1), false);
    now++;
    assert.equal(reopened.reserve(300e9), true);
    assert.equal(reopened.reserve(1), false);
  } finally {
    reopened.close();
  }
});

test('corrections retain concurrent charges, reject replays and enforce a lowered or disabled cap immediately', (t) => {
  const d = directory(t);
  const admin = createMediaQuota(d);
  const other = createMediaQuota(d);
  try {
    assert.ok(other.reserve(120));
    const { untilMs, version, usedBytes } = admin.snapshot();
    assert.ok(other.reserve(15));
    const patch = { untilMs, version, method: 'worker', limitBytes: 64, usage: { from: usedBytes, to: 50 } };
    const corrected = admin.update(patch);
    assert.deepEqual(corrected, { untilMs, version: 1, method: 'worker', limitBytes: 64, usedBytes: 65 });
    assert.equal(other.reserve(1), false);
    assert.equal(other.update(patch), null);
    assert.deepEqual(other.snapshot(), corrected);

    const unpinned = other.update({ untilMs, version: 1, method: null });
    assert.deepEqual(unpinned, { ...corrected, version: 2, method: null });
    assert.equal(admin.update({ ...corrected, limitBytes: max }), null);
    const stopped = admin.update({ ...unpinned, limitBytes: 0, usage: { from: 65, to: 0 } });
    assert.deepEqual(stopped, { ...unpinned, version: 3, limitBytes: 0, usedBytes: 0 });
    assert.equal(other.reserve(1), false);
    other.update({ ...stopped, limitBytes: 1 });
    assert.equal(admin.reserve(1), true);
    assert.equal(admin.reserve(1), false);
  } finally {
    admin.close();
    other.close();
  }
});

test('a Shanghai rollover expires pending edits but preserves the chosen route, cap and version', (t) => {
  const boundary = Date.parse('2027-01-01T00:00:00+08:00');
  let now = boundary - 1;
  const q = createMediaQuota(directory(t), () => now);
  try {
    const saved = q.update({ ...q.snapshot(), method: 'relay', limitBytes: 7, usage: { from: 0, to: 7 } });
    now = boundary;
    assert.equal(q.update({ ...saved, usage: { from: 7, to: 0 } }), null);
    assert.equal(q.reserve(8), false);
    const next = q.snapshot();
    assert.deepEqual(next, { ...saved, untilMs: mediaMonthEnd(now), usedBytes: 0 });
    now--;
    assert.equal(q.reserve(1), false);
    assert.equal(q.update(saved), null);
    now = boundary;
    assert.equal(q.reserve(7), true);
    assert.deepEqual(q.snapshot(), { ...next, usedBytes: 7 });
  } finally {
    q.close();
  }
});

test('invalid settings, impossible baselines and corrections beyond the maximum roll back the whole save', (t) => {
  const q = createMediaQuota(directory(t));
  try {
    assert.ok(q.reserve(10));
    const before = q.snapshot();
    for (const changes of [
      { method: 'direct' },
      { method: undefined },
      { version: -1 },
      { version: '0' },
      { untilMs: NaN },
      { limitBytes: null },
      { limitBytes: max + 1 },
      { limitBytes: -1 },
      { limitBytes: 1.5 },
      { usage: null },
      { usage: { from: 11, to: 12 } },
      { usage: { from: -1, to: 0 } },
      { usage: { from: 0, to: max } },
      { usage: { from: 10, to: max + 1 } },
      { usage: { from: 10, to: Infinity } },
      { usage: { from: 10, to: -1 } },
      { usage: { from: 10, to: '0' } },
    ]) {
      assert.throws(() => q.update({ ...before, method: 'relay', ...changes }), RangeError);
      assert.deepEqual(q.snapshot(), before);
    }
    assert.equal(q.update({ ...before, usage: { from: 10, to: max } }).usedBytes, max);
  } finally {
    q.close();
  }
});

test('a missing or unreadable SSR override never creates or resets the ledger', (t) => {
  const d = directory(t);
  const previous = process.env.PICPONY_MEDIA_STATE_DIR;
  try {
    process.env.PICPONY_MEDIA_STATE_DIR = d;
    assert.equal(readForcedMediaMethod(), null);
    assert.deepEqual(readdirSync(d), []);
    const file = join(d, 'media-usage.sqlite');
    writeFileSync(file, 'unreadable');
    assert.equal(readForcedMediaMethod(), null);
    assert.equal(readFileSync(file, 'utf8'), 'unreadable');
  } finally {
    if (previous === undefined) delete process.env.PICPONY_MEDIA_STATE_DIR;
    else process.env.PICPONY_MEDIA_STATE_DIR = previous;
  }
});
