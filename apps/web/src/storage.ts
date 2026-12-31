import type { LocalMeta, LocalRecord, VaultStorage } from '@yuepu/core';
import { type DBSchema, type IDBPDatabase, openDB } from 'idb';

interface Schema extends DBSchema {
  meta: { key: string; value: LocalMeta };
  records: { key: string; value: LocalRecord };
}

/** 本机存储：条目全部是密文；明文的只有保险库头、设备密钥和设备名。 */
export class IdbStorage implements VaultStorage {
  private db: Promise<IDBPDatabase<Schema>>;
  constructor(name = 'yuepu') {
    this.db = openDB<Schema>(name, 1, {
      upgrade(db) {
        db.createObjectStore('meta');
        db.createObjectStore('records', { keyPath: 'id' });
      },
    });
  }
  async loadMeta() { return (await (await this.db).get('meta', 'main')) ?? null; }
  async saveMeta(m: LocalMeta) { await (await this.db).put('meta', m, 'main'); }
  async loadRecords() { return (await this.db).getAll('records'); }
  async saveRecords(r: LocalRecord[]) {
    if (!r.length) return;
    const tx = (await this.db).transaction('records', 'readwrite', { durability: 'strict' });
    for (const x of r) void tx.store.put(x);
    await tx.done;
  }
  async clear() {
    const tx = (await this.db).transaction(['meta', 'records'], 'readwrite');
    await Promise.all([tx.objectStore('meta').clear(), tx.objectStore('records').clear(), tx.done]);
  }
}
