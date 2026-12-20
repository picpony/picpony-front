import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

/** Shanghai calendar month, decimal GB. Charge reservations before moving bytes;
 * a cancelled request cannot give back bytes that may already have crossed the wire. */
export const MEDIA_MONTHLY_BYTES = 100_000_000_000;
const SHANGHAI_OFFSET = 8 * 60 * 60 * 1000;

export function mediaMonthEnd(now: number) {
  const date = new Date(now + SHANGHAI_OFFSET);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1) - SHANGHAI_OFFSET;
}

// The app's Node 20 declarations predate the built-in SQLite shipped in our Node 22 runtime.
type Sqlite = {
  DatabaseSync: new (path: string) => {
    exec(sql: string): void;
    prepare(sql: string): { run(month: number, bytes: number): { changes: number } };
    close(): void;
  };
};

/** One private row on local disk, never any media bytes, URLs or per-user data.
 * The SQLite commit is the reservation: other workers and restarts see the same cap.
 * A busy, unreadable or unsupported database must fail closed, not reset to zero. */
export function createMediaQuota(directory: string, clock: () => number = Date.now) {
  if (!isAbsolute(directory)) throw new Error('Media state needs an absolute directory');
  const sqlite = process.getBuiltinModule('node:sqlite') as Sqlite | undefined;
  if (!sqlite) throw new Error('Media quota requires Node SQLite');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const db = new sqlite.DatabaseSync(join(directory, 'media-usage.sqlite'));
  try {
    db.exec(`
      PRAGMA busy_timeout = 100;
      PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS media_usage (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        until_ms INTEGER NOT NULL CHECK (until_ms > 0),
        used INTEGER NOT NULL CHECK (used > 0 AND used <= ${MEDIA_MONTHLY_BYTES})
      ) STRICT;
    `);
    // Never move the monthly window backwards after a clock adjustment. The check
    // and increment are a single write, not a read-modify-write race.
    const charge = db.prepare(`
      INSERT INTO media_usage(id, until_ms, used) VALUES (1, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        until_ms = excluded.until_ms,
        used = CASE WHEN excluded.until_ms > until_ms THEN excluded.used ELSE used + excluded.used END
      WHERE excluded.until_ms > until_ms
         OR (excluded.until_ms = until_ms AND used + excluded.used <= ${MEDIA_MONTHLY_BYTES})
    `);
    return {
      reserve(bytes: number) {
        if (!Number.isSafeInteger(bytes) || bytes <= 0) throw new RangeError('Invalid media reservation');
        if (bytes > MEDIA_MONTHLY_BYTES) return false;
        return charge.run(mediaMonthEnd(clock()), bytes).changes === 1;
      },
      close: () => db.close(),
    };
  } catch (error) {
    db.close();
    throw error;
  }
}

let quota: ReturnType<typeof createMediaQuota> | undefined;

export async function reserveMediaBytes(bytes: number): Promise<boolean> {
  quota ??= createMediaQuota(process.env.PICPONY_MEDIA_STATE_DIR ?? join(homedir(), '.picpony', 'state'));
  return quota.reserve(bytes);
}
