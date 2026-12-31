import { existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import {
  MAX_MEDIA_BYTES,
  validMediaBytes,
  validMediaControlPatch,
  type MediaControl,
  type MediaControlPatch,
} from '@/lib/mediaControl';
import { isMediaMethod, REMOTE_RELAY_METHOD, type MediaMethod } from '@/lib/mediaRoute';

/** Shanghai calendar month, decimal GB. Charge reservations before moving bytes;
 * a cancelled request cannot give back bytes that may already have crossed the wire. */
export const MEDIA_MONTHLY_BYTES = 100_000_000_000;
export const REMOTE_RELAY_MONTHLY_BYTES = 300_000_000_000;
const SHANGHAI_OFFSET = 8 * 60 * 60 * 1000;
const LEDGER = 'media-usage.sqlite';

export function mediaMonthEnd(now: number) {
  const date = new Date(now + SHANGHAI_OFFSET);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1) - SHANGHAI_OFFSET;
}

// The app's Node 20 declarations predate the built-in SQLite shipped in our Node 22 runtime.
type Sqlite = {
  DatabaseSync: new (path: string) => {
    exec(sql: string): void;
    prepare<Row = unknown>(
      sql: string,
    ): {
      get(): Row | undefined;
      run(...params: (number | string | null | Record<string, number>)[]): { changes: number };
    };
    close(): void;
  };
};

/** One private row on local disk, never any media bytes, URLs or per-user data.
 * The SQLite commit is the reservation: other workers and restarts see the same cap.
 * A busy, unreadable or unsupported database must fail closed, not reset to zero. */
export function createMediaQuota(
  directory: string,
  clock: () => number = Date.now,
  initialLimit = MEDIA_MONTHLY_BYTES,
) {
  if (!isAbsolute(directory)) throw new Error('Media state needs an absolute directory');
  if (!validMediaBytes(initialLimit)) throw new RangeError('Invalid initial media allowance');
  const sqlite = process.getBuiltinModule('node:sqlite') as Sqlite | undefined;
  if (!sqlite) throw new Error('Media quota requires Node SQLite');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const db = new sqlite.DatabaseSync(join(directory, LEDGER));
  function transaction<T>(write: () => T): T {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = write();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  try {
    db.exec('PRAGMA busy_timeout = 100; PRAGMA synchronous = FULL;');
    // Keep the v1 table, CHECK and user_version readable by the previous site release.
    // A versioned adjunct lets an older writer see an unpinned route and supersede it
    // on its next edit. Reservations and month changes leave the version untouched.
    transaction(() => {
      const schema = db.prepare<{ user_version: number }>('PRAGMA user_version').get()?.user_version;
      if (schema !== 0 && schema !== 1 && schema !== 2) throw new Error('Unsupported media quota schema');
      db.exec(`
        CREATE TABLE IF NOT EXISTS media_taiwan_pin (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          version INTEGER NOT NULL CHECK (version BETWEEN 1 AND ${Number.MAX_SAFE_INTEGER})
        ) STRICT;
      `);
      // Some standalone nodes already have the wider v2 method constraint.
      if (schema !== 0) {
        if (!db.prepare('SELECT 1 FROM media_usage WHERE id = 1').get()) throw new Error('Missing media quota');
        return;
      }
      const legacy = db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'media_usage'").get();
      if (legacy) db.exec('ALTER TABLE media_usage RENAME TO media_usage_legacy');
      db.exec(`
        CREATE TABLE media_usage (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          until_ms INTEGER NOT NULL CHECK (until_ms > 0),
          used INTEGER NOT NULL CHECK (used BETWEEN 0 AND ${MAX_MEDIA_BYTES}),
          limit_bytes INTEGER NOT NULL CHECK (limit_bytes BETWEEN 0 AND ${MAX_MEDIA_BYTES}),
          method TEXT CHECK (method IN ('worker', 'relay')),
          version INTEGER NOT NULL CHECK (version BETWEEN 0 AND ${Number.MAX_SAFE_INTEGER})
        ) STRICT;
      `);
      if (legacy) {
        db.exec(`
          INSERT INTO media_usage(id, until_ms, used, limit_bytes, version)
            SELECT id, until_ms, used, ${MEDIA_MONTHLY_BYTES}, 0 FROM media_usage_legacy;
          DROP TABLE media_usage_legacy;
        `);
      }
      db.prepare(
        `
        INSERT INTO media_usage(id, until_ms, used, limit_bytes, version) VALUES (1, ?, 0, ?, 0)
        ON CONFLICT(id) DO NOTHING
      `,
      ).run(mediaMonthEnd(clock()), initialLimit);
      db.exec('PRAGMA user_version = 1');
    });

    // Never move the monthly window backwards after a clock adjustment. The check
    // and increment are a single write, not a read-modify-write race.
    const charge = db.prepare(`
      UPDATE media_usage SET
        until_ms = $month,
        used = CASE WHEN until_ms < $month THEN $bytes ELSE used + $bytes END
      WHERE id = 1 AND until_ms <= $month AND $bytes <= limit_bytes
        AND (until_ms < $month OR used + $bytes <= limit_bytes)
    `);
    const current = db.prepare<MediaControl>(`
      SELECT until_ms AS untilMs, used AS usedBytes, limit_bytes AS limitBytes, version,
        CASE WHEN method IS NULL AND version = (SELECT version FROM media_taiwan_pin WHERE id = 1)
          THEN 'taiwan' ELSE method END AS method
      FROM media_usage WHERE id = 1
    `);
    const pinRemoteRelay = db.prepare('INSERT OR REPLACE INTO media_taiwan_pin(id, version) VALUES (1, ?)');
    const rotate = db.prepare('UPDATE media_usage SET until_ms = ?, used = 0 WHERE id = 1 AND until_ms < ?');
    const save = db.prepare(`
      UPDATE media_usage SET used = ?, limit_bytes = ?, method = ?, version = version + 1 WHERE id = 1
    `);
    function read(): MediaControl {
      const row = current.get();
      if (!row) throw new Error('Missing media quota');
      return { ...row, method: isMediaMethod(row.method) ? row.method : null };
    }
    function snapshot(untilMs: number) {
      const row = read();
      if (row.untilMs >= untilMs) return row;
      // A different connection may already have charged the new month.
      rotate.run(untilMs, untilMs);
      return read();
    }

    return {
      reserve(bytes: number) {
        if (!Number.isSafeInteger(bytes) || bytes <= 0) throw new RangeError('Invalid media reservation');
        if (bytes > MAX_MEDIA_BYTES) return false;
        return charge.run({ $month: mediaMonthEnd(clock()), $bytes: bytes }).changes === 1;
      },
      snapshot: () => snapshot(mediaMonthEnd(clock())),
      update(patch: MediaControlPatch): MediaControl | null {
        if (!validMediaControlPatch(patch)) throw new RangeError('Invalid media control');
        const { method, version, untilMs, limitBytes, usage } = patch;

        return transaction(() => {
          if (untilMs !== mediaMonthEnd(clock())) return null;
          const row = snapshot(untilMs);
          if (row.untilMs !== untilMs || row.version !== version) return null;
          // Preserve reservations since the administrator opened the panel. Only
          // admin writes advance the revision, including a replayable correction.
          const used = usage ? row.usedBytes - usage.from + usage.to : row.usedBytes;
          if ((usage && usage.from > row.usedBytes) || !validMediaBytes(used))
            throw new RangeError('Invalid media usage');
          save.run(used, limitBytes ?? row.limitBytes, method === REMOTE_RELAY_METHOD ? null : method);
          if (method === REMOTE_RELAY_METHOD) pinRemoteRelay.run(version + 1);
          return read();
        });
      },
      close: () => db.close(),
    };
  } catch (error) {
    db.close();
    throw error;
  }
}

let quota: ReturnType<typeof createMediaQuota> | undefined;

function stateDirectory() {
  return process.env.PICPONY_MEDIA_STATE_DIR ?? join(homedir(), '.picpony', 'state');
}

function ledger() {
  return (quota ??= createMediaQuota(stateDirectory()));
}

export async function reserveMediaBytes(bytes: number): Promise<boolean> {
  return ledger().reserve(bytes);
}

export function readMediaControl(): MediaControl {
  return ledger().snapshot();
}

export function updateMediaControl(patch: MediaControlPatch): MediaControl | null {
  return ledger().update(patch);
}

/** An optional route override must not create a database or break SSR on an unconfigured host. */
export function readForcedMediaMethod(): MediaMethod | null {
  try {
    if (!quota && !existsSync(join(stateDirectory(), LEDGER))) return null;
    return readMediaControl().method;
  } catch {
    return null;
  }
}
