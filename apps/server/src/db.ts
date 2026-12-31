import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type { VaultHeader } from '@yuepu/core';

export const token = (n = 32) => randomBytes(n).toString('base64url');
export const sha = (s: string) => createHash('sha256').update(s).digest('base64url');
export const safeEqual = (a: string, b: string) => {
  const [x, y] = [Buffer.from(sha(a)), Buffer.from(sha(b))];
  return timingSafeEqual(x, y);
};

export function openDb(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS config (k TEXT PRIMARY KEY, v TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY, header TEXT NOT NULL, header_rev INTEGER NOT NULL,
      seq INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS devices (
      id TEXT PRIMARY KEY, account TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE, name TEXT, created_at INTEGER NOT NULL, last_seen INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS items (
      account TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, id TEXT NOT NULL,
      seq INTEGER NOT NULL, blob TEXT NOT NULL, PRIMARY KEY (account, id)
    ) STRICT, WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS items_seq ON items(account, seq);
    CREATE TABLE IF NOT EXISTS pairs (
      code_hash TEXT PRIMARY KEY, account TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL
    ) STRICT;
  `);
  return db;
}

export function tx<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

/** 邀请码：环境变量优先；没有就在首次启动时生成并存库。 */
export function inviteCode(db: DatabaseSync): string {
  if (process.env.YUEPU_INVITE) return process.env.YUEPU_INVITE;
  const row = db.prepare('SELECT v FROM config WHERE k = ?').get('invite') as { v: string } | undefined;
  if (row) return row.v;
  const v = token(12);
  db.prepare('INSERT INTO config (k, v) VALUES (?, ?)').run('invite', v);
  return v;
}

export type { VaultHeader };
