/** 保险库会话：本地存储、加解密、编辑、同步都从这里走。各端共用，界面不直接接触密钥。 */
import {
  type Bytes, decryptJson, encryptJson, fromB64, fromUtf8, openSealedJson, sealJson, toB64, utf8, wipe, DEFAULT_KDF,
  ready,
} from './crypto.ts';
import {
  type VaultHeader, combineShares, createEnvelope, createKeys, formatDeviceKey, itemKey, localKey, openRecovery,
  parseDeviceKey, removeEnvelope, rewrap, unlockKeys, verifyHeader,
} from './keys.ts';
import { merge3 } from './merge.ts';
import { type Conflict, type Item, type Secrets, HISTORY_LIMIT, TRASH_DAYS, tombstone } from './model.ts';
import {
  type Credentials, type DeviceInfo, type Remote, HttpRemote, RemoteError, normalizeServer, publicApi,
} from './protocol.ts';

export interface LocalRecord {
  id: string;
  /** 当前版本的密文 */
  blob: string;
  /** 上次与服务器一致时的密文，三方合并的共同祖先 */
  base: string | null;
  /** 上次一致时服务器给的序号，0 表示从未同步 */
  seq: number;
  dirty: boolean;
}
export interface LocalMeta {
  header: VaultHeader;
  /** 最近一次与服务器一致的 header.rev，0 表示从未同步 */
  headerSynced: number;
  deviceKey: string;
  deviceName: string;
  /** 加密后的同步凭据，锁定时读不到 */
  sync: string | null;
  cursor: number;
}
export interface VaultStorage {
  loadMeta(): Promise<LocalMeta | null>;
  saveMeta(m: LocalMeta): Promise<void>;
  loadRecords(): Promise<LocalRecord[]>;
  saveRecords(r: LocalRecord[]): Promise<void>;
  clear(): Promise<void>;
}

export class MemoryStorage implements VaultStorage {
  meta: LocalMeta | null = null;
  records = new Map<string, LocalRecord>();
  async loadMeta() { return this.meta && structuredClone(this.meta); }
  async saveMeta(m: LocalMeta) { this.meta = structuredClone(m); }
  async loadRecords() { return structuredClone([...this.records.values()]); }
  async saveRecords(r: LocalRecord[]) { for (const x of r) this.records.set(x.id, structuredClone(x)); }
  async clear() { this.meta = null; this.records.clear(); }
}

interface SyncCreds extends Credentials {
  url: string;
}

export interface SyncReport {
  pulled: number;
  pushed: number;
  conflicts: number;
  /** 服务器给出了比本机见过的更旧的数据；本机已拒绝并用新数据覆盖回去 */
  rollbacks: number;
  unreadable: number;
  headerReplaced: boolean;
}

export interface BackupFile {
  format: 'yuepu-backup';
  v: 1;
  createdAt: number;
  header: VaultHeader;
  items: { id: string; blob: string }[];
}

/** 单条密文上限，与服务器一致。超过的条目会被拒收并挡住整个同步，所以在保存时就拦下 */
const MAX_BLOB = 512 * 1024;
const MAX_BATCH = 4 * 1024 * 1024;

export class WrongPassword extends Error {
  constructor(withKey = false) {
    super(withKey ? '主密码或设备密钥不对' : '主密码不对');
    this.name = 'WrongPassword';
  }
}

const adItem = (vaultId: string, id: string) => `yuepu|item|${vaultId}|${id}`;
const adSync = (vaultId: string) => `yuepu|sync|${vaultId}`;
const adName = (vaultId: string) => `yuepu|device|${vaultId}`;

function unlockOrThrow(password: string, deviceKey: Bytes, h: VaultHeader, typedKey = false) {
  try {
    return unlockKeys(password, deviceKey, h);
  } catch (e) {
    if (e instanceof Error && e.name === 'DecryptError') throw new WrongPassword(typedKey);
    throw e;
  }
}

type KdfCost = { ops: number; memKiB: number };

export class Vault {
  private storage: VaultStorage;
  private meta: LocalMeta;
  private vk: Bytes;
  private ik: Bytes;
  private items = new Map<string, Item>();
  private records = new Map<string, LocalRecord>();
  private remote: HttpRemote | null = null;
  private deviceId: string | null = null;
  private listeners = new Set<() => void>();
  private syncing: Promise<SyncReport> | null = null;
  private snapshot: Item[] = [];
  locked = false;

  private constructor(storage: VaultStorage, meta: LocalMeta, vk: Bytes) {
    this.storage = storage;
    this.meta = meta;
    this.vk = vk;
    this.ik = itemKey(vk);
  }

  // ---------- 创建与解锁 ----------

  static async create(storage: VaultStorage, password: string, deviceName: string, cost: KdfCost = DEFAULT_KDF): Promise<Vault> {
    await ready();
    if (await storage.loadMeta()) throw new Error('这台设备上已经有一个保险库');
    const { header, vaultKey, deviceKey } = createKeys(password, cost);
    const meta: LocalMeta = { header, headerSynced: 0, deviceKey: toB64(deviceKey), deviceName, sync: null, cursor: 0 };
    await storage.saveMeta(meta);
    return new Vault(storage, meta, vaultKey);
  }

  static async unlock(storage: VaultStorage, password: string): Promise<Vault> {
    await ready();
    const meta = await storage.loadMeta();
    if (!meta) throw new Error('这台设备上还没有保险库');
    const { vaultKey, sealSk } = unlockOrThrow(password, fromB64(meta.deviceKey), meta.header);
    wipe(sealSk);
    return Vault.open(storage, meta, vaultKey);
  }

  /** 指纹 / 面容解锁：系统安全区交回 vaultKey。打不开“重要”内容，那需要主密码。 */
  static async unlockWithKey(storage: VaultStorage, key: string): Promise<Vault> {
    await ready();
    const meta = await storage.loadMeta();
    const vk = fromB64(key);
    if (!meta || !verifyHeader(vk, meta.header)) throw new Error('指纹解锁已失效，请用主密码解锁');
    return Vault.open(storage, meta, vk);
  }

  private static async open(storage: VaultStorage, meta: LocalMeta, vk: Bytes): Promise<Vault> {
    const v = new Vault(storage, meta, vk);
    await v.reload();
    v.loadCreds();
    await v.emptyTrash(Date.now() - TRASH_DAYS * 86_400_000);
    return v;
  }

  async reload(): Promise<void> {
    const recs = await this.storage.loadRecords();
    if (this.locked) return;
    this.records = new Map(recs.map((r) => [r.id, r]));
    this.items = new Map(recs.map((r) => [r.id, this.dec(r.id, r.blob)]));
    this.emit();
  }

  /** 供系统安全区保管，界面层拿到后应立即交给原生插件，不得另存。 */
  exportKeyForBiometrics(): string { return toB64(this.vk); }

  lock(): void {
    this.locked = true;
    wipe(this.vk, this.ik);
    this.items.clear();
    this.records.clear();
    this.snapshot = [];
    this.remote = null;
    this.listeners.clear();
  }

  // ---------- 读取 ----------

  get vaultId(): string { return this.meta.header.vaultId; }
  get deviceName(): string { return this.meta.deviceName; }
  get recoveryInfo() { return this.meta.header.recovery && { id: this.meta.header.recovery.id, createdAt: this.meta.header.recovery.createdAt }; }
  get deviceKeyText(): string { return formatDeviceKey(fromB64(this.meta.deviceKey)); }
  get serverUrl(): string | null { return this.remote?.url ?? null; }
  get pending(): number { return [...this.records.values()].filter((r) => r.dirty).length; }

  /** 不含已彻底删除的条目；引用在下次变更前保持不变，便于界面判断是否需要重绘 */
  all(): Item[] { return this.snapshot; }
  get(id: string): Item | null { return this.items.get(id) ?? null; }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private emit() {
    this.snapshot = [...this.items.values()].filter((i) => !i.purged);
    this.listeners.forEach((f) => f());
  }

  private enc(i: Item): string {
    // 锁定后密钥已清零，此时加密会写出谁都读不了的数据
    if (this.locked) throw new Error('保险库已锁定');
    return encryptJson(this.ik, i, adItem(this.vaultId, i.id));
  }
  private dec(id: string, blob: string): Item { return decryptJson<Item>(this.ik, blob, adItem(this.vaultId, id)); }

  // ---------- “重要”内容 ----------

  private sealSecrets = (id: string, s: Secrets): string =>
    sealJson(fromB64(this.meta.header.sealPk), { id, ...s });

  private openSeal(sk: Bytes, id: string, blob: string): Secrets {
    const { id: owner, ...s } = openSealedJson<Secrets & { id: string }>(sk, blob);
    if (owner !== id) throw new Error('这份内容不属于该条目，数据可能被篡改');
    return s;
  }

  /** 用主密码打开封存内容；私钥只在回调期间存在。 */
  async withMaster<T>(password: string, fn: (open: (item: Item, blob?: string) => Secrets, sk: Bytes) => T | Promise<T>): Promise<T> {
    const { vaultKey, sealSk } = unlockOrThrow(password, fromB64(this.meta.deviceKey), this.meta.header);
    wipe(vaultKey);
    try {
      return await fn((i, blob) => (blob ? this.openSeal(sealSk, i.id, blob) : i.secrets ?? this.openSeal(sealSk, i.id, i.sealed!)), sealSk);
    } finally {
      wipe(sealSk);
    }
  }

  reveal(item: Item, password: string): Promise<Secrets> {
    return this.withMaster(password, (open) => open(item));
  }

  // ---------- 编辑 ----------

  /**
   * 保存条目。secrets 传入时按 level 决定明放还是封存；不传则保持原样。
   * 改变 level 时必须同时传入 secrets，否则无法换一种方式存放。
   * original 是打开编辑框时的版本：编辑期间如果同步来了新内容，会据此合并，而不是盖掉别人的修改。
   */
  async save(item: Item, secrets?: Secrets, original?: Item): Promise<Item> {
    const [saved] = await this.saveMany([{ item, secrets, original }]);
    return saved;
  }

  async saveMany(entries: { item: Item; secrets?: Secrets; original?: Item }[]): Promise<Item[]> {
    const out = entries.map(({ item, secrets, original }) => {
      let next: Item = { ...item };
      if (secrets) {
        next.hasTotp = Boolean(secrets.fields.totp);
        next.secrets = next.level === 'normal' ? secrets : null;
        next.sealed = next.level === 'important' ? this.sealSecrets(next.id, secrets) : null;
      } else if ((next.level === 'important') !== (next.sealed !== null)) {
        if (next.level === 'important' && next.secrets) {
          next.sealed = this.sealSecrets(next.id, next.secrets);
          next.secrets = null;
        } else throw new Error('降低保护级别需要先用主密码打开内容');
      }
      next.updatedAt = Date.now();
      next.updatedBy = this.meta.deviceName;
      const cur = this.items.get(next.id);
      if (original && cur && cur.rev !== original.rev) next = merge3(original, next, cur, this.sealSecrets);
      next.rev = (cur?.rev ?? next.rev) + 1;
      return next;
    });
    await this.commit(out);
    return out;
  }

  private async commit(items: Item[]): Promise<void> {
    const recs = items.map((i) => {
      const old = this.records.get(i.id);
      const blob = this.enc(i);
      if (blob.length > MAX_BLOB) throw new Error(`“${i.title}”内容太长，请拆成几条保存`);
      return { id: i.id, blob, base: old?.base ?? null, seq: old?.seq ?? 0, dirty: true };
    });
    // 先同步更新内存再落盘：避免等待落盘期间同步流程基于旧状态写入
    recs.forEach((r) => this.records.set(r.id, r));
    items.forEach((i) => this.items.set(i.id, i));
    this.emit();
    await this.storage.saveRecords(recs);
  }

  trash(item: Item) { return this.save({ ...item, deletedAt: Date.now() }); }
  restore(item: Item) { return this.save({ ...item, deletedAt: null }); }

  /** 彻底删除：内容清空，并移除其他条目指向它的关系。 */
  async purge(ids: string[]): Promise<void> {
    const gone = new Set(ids);
    const targets = ids.map((id) => this.items.get(id)).filter((i): i is Item => Boolean(i && !i.purged));
    if (!targets.length) return;
    const orphans = this.snapshot.filter((i) => !gone.has(i.id) && i.links.some((l) => gone.has(l.to)));
    if (orphans.length) await this.saveMany(orphans.map((item) => ({ item: { ...item, links: item.links.filter((l) => !gone.has(l.to)) } })));
    await this.commit(targets.map((i) => tombstone(i, this.meta.deviceName)));
  }

  async emptyTrash(before = Infinity): Promise<void> {
    await this.purge(this.snapshot.filter((i) => i.deletedAt !== null && i.deletedAt < before).map((i) => i.id));
  }

  /** take=true 采用另一份，false 保留现在这份。被换下的密码进历史，不会丢。 */
  resolveConflict(item: Item, c: Conflict, take: boolean): Promise<Item> {
    const next: Item = { ...item, conflicts: item.conflicts.filter((x) => x.id !== c.id) };
    if (take) {
      Object.assign(next, c.meta);
      if (c.field.startsWith('secrets.')) {
        const k = c.field.slice(8);
        if (!next.secrets) throw new Error('该条目已改为“重要”，请用主密码打开后手动修改');
        const s = structuredClone(next.secrets);
        if (k === 'password' && s.fields.password) {
          s.history = [{ value: s.fields.password, at: Date.now() }, ...s.history].slice(0, HISTORY_LIMIT);
        }
        s.fields[k] = c.value as string;
        return this.save(next, s);
      }
      (next as unknown as Record<string, unknown>)[c.field] = c.value;
    }
    return this.save(next);
  }

  // ---------- 主密码与应急信封 ----------

  async changePassword(current: string, next: string): Promise<void> {
    const dk = fromB64(this.meta.deviceKey);
    const { vaultKey, sealSk } = unlockOrThrow(current, dk, this.meta.header);
    const { ops, memKiB } = this.meta.header.kdf;
    await this.setHeader(rewrap(this.meta.header, next, dk, vaultKey, sealSk, { ops, memKiB }));
    wipe(vaultKey, sealSk);
  }

  /** 生成新的一套碎片，旧的一套随即作废。碎片只返回这一次，不会保存。 */
  async makeEnvelope(password: string): Promise<string[]> {
    const dk = fromB64(this.meta.deviceKey);
    const { vaultKey, sealSk } = unlockOrThrow(password, dk, this.meta.header);
    const env = await createEnvelope(this.meta.header, dk, vaultKey, sealSk);
    wipe(vaultKey, sealSk);
    await this.setHeader(env.header);
    return env.shares;
  }

  async dropEnvelope(): Promise<void> {
    await this.setHeader(removeEnvelope(this.meta.header, this.vk));
  }

  private async setHeader(header: VaultHeader): Promise<void> {
    this.meta = { ...this.meta, header };
    await this.storage.saveMeta(this.meta);
    this.emit();
  }

  // ---------- 备份 ----------

  backup(): BackupFile {
    return {
      format: 'yuepu-backup', v: 1, createdAt: Date.now(), header: this.meta.header,
      items: [...this.records.values()].map(({ id, blob }) => ({ id, blob })),
    };
  }

  /** 把备份里有、而现在没有的条目补回来；现有条目一律不动。备份可以来自别的保险库。 */
  async mergeBackup(file: BackupFile, password: string, deviceKeyText: string): Promise<{ added: number; kept: number }> {
    const { vaultKey, sealSk } = unlockOrThrow(password, parseDeviceKey(deviceKeyText), file.header, true);
    const ik = itemKey(vaultKey);
    const add: { item: Item; secrets?: Secrets }[] = [];
    let kept = 0;
    try {
      for (const { id, blob } of file.items) {
        const item = decryptJson<Item>(ik, blob, adItem(file.header.vaultId, id));
        const cur = this.items.get(id);
        if (item.purged) continue;
        if (cur && !cur.purged) { kept++; continue; }
        // 封存内容要换成本库的公钥重新封存；冲突留底里的封存内容同理
        const conflicts = item.conflicts.map((c) =>
          c.field === 'sealed' ? { ...c, value: this.sealSecrets(id, this.openSeal(sealSk, id, c.value as string)) } : c);
        add.push({ item: { ...item, conflicts }, secrets: item.sealed ? this.openSeal(sealSk, id, item.sealed) : undefined });
      }
    } finally {
      wipe(vaultKey, sealSk, ik);
    }
    if (add.length) await this.saveMany(add);
    return { added: add.length, kept };
  }

  // ---------- 同步 ----------

  private loadCreds(): void {
    if (!this.meta.sync) return;
    const c = decryptJson<SyncCreds>(localKey(this.vk), this.meta.sync, adSync(this.vaultId));
    this.remote = new HttpRemote(c.url, c.token);
    this.deviceId = c.deviceId;
  }

  async attach(url: string, c: Credentials): Promise<void> {
    const sync = encryptJson(localKey(this.vk), { url, deviceId: c.deviceId, token: c.token }, adSync(this.vaultId));
    this.meta = { ...this.meta, sync };
    await this.storage.saveMeta(this.meta);
    this.loadCreds();
    await this.remote!.renameDevice(encryptJson(this.ik, this.meta.deviceName, adName(this.vaultId))).catch(() => undefined);
    this.emit();
  }

  /** 第一次开启同步：在服务器上登记这个保险库。 */
  async enableSync(server: string, invite: string): Promise<SyncReport> {
    const url = normalizeServer(server);
    const creds = await publicApi.register(url, invite, this.meta.header);
    this.meta = { ...this.meta, headerSynced: this.meta.header.rev, cursor: 0 };
    await this.attach(url, creds);
    return this.sync();
  }

  /** 本机已有这个保险库，但同步断开过（被移除或主动停止）：用另一台设备的配对码重新接上。 */
  async rejoin(pairing: string): Promise<SyncReport> {
    const p = parsePairing(pairing);
    if (p.v !== this.vaultId) throw new Error('这是另一个保险库的配对码');
    const url = normalizeServer(p.u);
    const creds = await publicApi.claimPair(url, p.v, p.c);
    this.meta = { ...this.meta, headerSynced: 0, cursor: 0 };
    await this.attach(url, creds);
    return this.sync();
  }

  /** 停止本机同步，本地数据保留。这是最后一台设备时，服务器上的密文会一并删除。
   * 连不上服务器时会抛错；force 表示仍然断开本机，但服务器上的内容不会被清理。 */
  async disableSync(force = false): Promise<void> {
    try {
      if (this.remote && this.deviceId) await this.remote.removeDevice(this.deviceId);
    } catch (e) {
      // 401 / 404 说明服务器上早已没有这台设备，等于已经移除
      if (!force && !(e instanceof RemoteError && (e.status === 401 || e.status === 404))) throw e;
    }
    this.remote = null;
    this.deviceId = null;
    const recs = [...this.records.values()].map((r) => ({ ...r, base: null, seq: 0, dirty: true }));
    await this.storage.saveRecords(recs);
    this.records = new Map(recs.map((r) => [r.id, r]));
    this.meta = { ...this.meta, sync: null, cursor: 0, headerSynced: 0 };
    await this.storage.saveMeta(this.meta);
    this.emit();
  }

  async devices(): Promise<DeviceInfo[]> {
    const { devices } = await this.requireRemote().devices();
    return devices.map((d) => {
      let name: string | null = null;
      try { name = d.name && decryptJson<string>(this.ik, d.name, adName(this.vaultId)); } catch { /* 名字读不出来不影响管理 */ }
      return { ...d, name };
    });
  }
  removeDevice(id: string) { return this.requireRemote().removeDevice(id); }

  /** 给新设备扫的二维码内容。里面有设备密钥和一次性配对码，没有主密码。 */
  async createPairing(): Promise<{ text: string; expiresAt: number }> {
    const r = this.requireRemote();
    const { code, expiresAt } = await r.createPair();
    const text = `yuepu:pair:${toB64(utf8(JSON.stringify({ u: r.url, v: this.vaultId, c: code, k: this.meta.deviceKey })))}`;
    return { text, expiresAt };
  }

  private requireRemote(): HttpRemote {
    if (!this.remote) throw new Error('还没有开启同步');
    return this.remote;
  }

  sync(remote: Remote | null = this.remote): Promise<SyncReport> {
    if (!remote) return Promise.reject(new Error('还没有开启同步'));
    this.syncing ??= this.runSync(remote).finally(() => { this.syncing = null; });
    return this.syncing;
  }

  private async runSync(remote: Remote): Promise<SyncReport> {
    const rep: SyncReport = { pulled: 0, pushed: 0, conflicts: 0, rollbacks: 0, unreadable: 0, headerReplaced: false };
    for (let round = 0; round < 6; round++) {
      // 连续冲突说明本地序号与服务器对不上（例如服务器从备份恢复过），从头核对一遍
      if (round === 3) this.meta = { ...this.meta, cursor: 0 };
      for (let more = true; more;) {
        const page = await remote.pull(this.meta.cursor);
        if (this.locked) return rep;
        // 与见过的最大序号比，而不是只比游标：刚推送成功的条目，序号会比游标大
        let known = this.meta.cursor;
        for (const r of this.records.values()) known = Math.max(known, r.seq);
        if (page.seq < known) {
          this.meta = { ...this.meta, cursor: 0 };
          const all = [...this.records.values()].map((r) => ({ ...r, seq: 0, dirty: true }));
          all.forEach((r) => this.records.set(r.id, r));
          await this.storage.saveRecords(all);
          continue;
        }
        this.applyHeader(page.header, rep);
        await this.applyRemote(page.items, rep);
        this.meta = { ...this.meta, cursor: page.cursor };
        await this.storage.saveMeta(this.meta);
        more = page.more;
      }
      if (await this.pushAll(remote, rep)) break;
      if (this.locked) return rep;
    }
    this.emit();
    return rep;
  }

  private serverHeaderRev = 0;

  private applyHeader(h: VaultHeader, rep: SyncReport): void {
    this.serverHeaderRev = h.rev;
    const { header, headerSynced } = this.meta;
    if (h.rev <= headerSynced) return; // 没有新变化；若比已知的还旧，稍后会用本地的覆盖回去
    if (h.vaultId !== header.vaultId || !verifyHeader(this.vk, h)) throw new Error('服务器返回的保险库头无法验证，已停止同步');
    const localChanged = header.rev > headerSynced && header.mac !== h.mac;
    if (localChanged) rep.headerReplaced = true;
    this.meta = { ...this.meta, header: h, headerSynced: h.rev };
  }

  private async applyRemote(items: { id: string; seq: number; blob: string }[], rep: SyncReport): Promise<void> {
    const changed: LocalRecord[] = [];
    for (const r of items) {
      const rec = this.records.get(r.id);
      if (rec && rec.seq === r.seq) continue;
      let theirs: Item;
      try {
        theirs = this.dec(r.id, r.blob);
      } catch {
        rep.unreadable++;
        continue;
      }
      let next: LocalRecord;
      const base = rec?.base ? this.dec(rec.id, rec.base) : null;
      const mine = this.items.get(r.id) ?? null;
      if (base && theirs.rev < base.rev) {
        rep.rollbacks++;
        next = { ...rec!, seq: r.seq, dirty: true };
      } else if (!rec || !mine || !rec.dirty) {
        next = { id: r.id, blob: r.blob, base: r.blob, seq: r.seq, dirty: false };
        this.items.set(r.id, theirs);
      } else {
        const merged = merge3(base, mine, theirs, this.sealSecrets);
        rep.conflicts += Math.max(0, merged.conflicts.length - Math.max(mine.conflicts.length, theirs.conflicts.length));
        const clean = merged === theirs;
        next = { id: r.id, blob: clean ? r.blob : this.enc(merged), base: r.blob, seq: r.seq, dirty: !clean };
        this.items.set(r.id, merged);
      }
      rep.pulled++;
      this.records.set(r.id, next);
      changed.push(next);
    }
    if (changed.length) {
      await this.storage.saveRecords(changed);
      this.emit();
    }
  }

  /** 返回 true 表示全部推送成功，无需再来一轮。 */
  private async pushAll(remote: Remote, rep: SyncReport): Promise<boolean> {
    let ok = true;
    const dirty = [...this.records.values()].filter((r) => r.dirty);
    const needHeader = this.meta.header.rev > this.serverHeaderRev;
    for (let i = 0, n = 0; i < dirty.length || (i === 0 && needHeader); i += Math.max(n, 1)) {
      n = 0;
      for (let size = 0; n < 100 && i + n < dirty.length && (n === 0 || size + dirty[i + n].blob.length <= MAX_BATCH); n++) size += dirty[i + n].blob.length;
      const batch = dirty.slice(i, i + n);
      const sentHeader = i === 0 && needHeader ? this.meta.header : null;
      const res = await remote.push({
        changes: batch.map((r) => ({ id: r.id, baseSeq: r.seq, blob: r.blob })),
        ...(sentHeader ? { header: { baseRev: this.serverHeaderRev, value: sentHeader } } : {}),
      });
      if (this.locked) return true;
      if (sentHeader) {
        if (res.headerOk) {
          this.serverHeaderRev = sentHeader.rev;
          this.meta = { ...this.meta, headerSynced: sentHeader.rev };
          await this.storage.saveMeta(this.meta);
        } else ok = false;
      }
      const sent = new Map(batch.map((r) => [r.id, r]));
      const done: LocalRecord[] = [];
      for (const { id, seq } of res.results) {
        const s = sent.get(id);
        if (!s) continue;
        if (seq === null) { ok = false; continue; }
        // 推送途中主人可能又改了同一条，那样它仍是待同步状态
        const now = this.records.get(id)!;
        const next = { ...now, base: s.blob, seq, dirty: now.blob !== s.blob };
        this.records.set(id, next);
        done.push(next);
        rep.pushed++;
      }
      await this.storage.saveRecords(done);
    }
    return ok;
  }
}

// ---------- 加入、恢复 ----------

export interface Joining {
  /** 主密码输错可以重试，配对码不会被重复消耗 */
  finish(storage: VaultStorage, password: string, deviceName: string): Promise<Vault>;
}

function parsePairing(text: string): { u: string; v: string; c: string; k: string } {
  try {
    const t = text.trim();
    if (!t.startsWith('yuepu:pair:')) throw new Error();
    return JSON.parse(fromUtf8(fromB64(t.slice(11))));
  } catch {
    throw new Error('这不是钥谱的配对码');
  }
}

export async function beginJoin(pairing: string): Promise<Joining> {
  await ready();
  const p = parsePairing(pairing);
  const url = normalizeServer(p.u);
  const creds = await publicApi.claimPair(url, p.v, p.c);
  const { header } = await new HttpRemote(url, creds.token).pull(0);
  if (header.vaultId !== p.v) throw new Error('服务器返回了另一个保险库');
  return {
    async finish(storage, password, deviceName) {
      const { vaultKey, sealSk } = unlockOrThrow(password, fromB64(p.k), header);
      wipe(vaultKey, sealSk);
      await install(storage, { header, deviceKey: p.k, deviceName });
      const v = await Vault.unlock(storage, password);
      await v.attach(url, creds);
      await v.sync();
      return v;
    },
  };
}

async function install(
  storage: VaultStorage, m: { header: VaultHeader; deviceKey: string; deviceName: string; headerSynced?: number }, items: BackupFile['items'] = [],
): Promise<void> {
  if (await storage.loadMeta()) throw new Error('这台设备上已经有一个保险库');
  // 先写条目再写 meta：中途失败时不会出现“有库头但缺数据”的状态
  await storage.saveRecords(items.map((i) => ({ ...i, base: null, seq: 0, dirty: true })));
  await storage.saveMeta({ headerSynced: 0, ...m, sync: null, cursor: 0 });
}

export function parseBackup(text: string): BackupFile {
  let f: BackupFile;
  try { f = JSON.parse(text); } catch { throw new Error('这不是钥谱的备份文件'); }
  if (f?.format !== 'yuepu-backup' || f.v !== 1 || !Array.isArray(f.items)) throw new Error('这不是钥谱的备份文件');
  return f;
}

/** 新设备上用备份恢复：需要主密码 + 设备密钥。 */
export async function restoreBackup(storage: VaultStorage, file: BackupFile, password: string, deviceKeyText: string, deviceName: string): Promise<Vault> {
  await ready();
  const dk = parseDeviceKey(deviceKeyText);
  const { vaultKey, sealSk } = unlockOrThrow(password, dk, file.header, true);
  wipe(vaultKey, sealSk);
  await install(storage, { header: file.header, deviceKey: toB64(dk), deviceName }, file.items);
  return Vault.unlock(storage, password);
}

/** 忘记主密码：凑齐碎片后重设。来源可以是本机、备份文件或服务器。 */
export async function recover(
  storage: VaultStorage, shares: string[], newPassword: string, deviceName: string,
  from: { kind: 'local' } | { kind: 'backup'; file: BackupFile } | { kind: 'server'; url: string; vaultId: string },
): Promise<Vault> {
  await ready();
  const { rk, auth } = await combineShares(shares);
  const reset = (header: VaultHeader) => {
    let k: ReturnType<typeof openRecovery>;
    try {
      k = openRecovery(header, rk);
    } catch (e) {
      if (e instanceof Error && e.name === 'DecryptError') throw new Error('这套碎片打不开保险库，可能已被新的一套取代');
      throw e;
    }
    const { ops, memKiB } = header.kdf;
    const next = rewrap(header, newPassword, k.deviceKey, k.vaultKey, k.sealSk, { ops, memKiB });
    const deviceKey = toB64(k.deviceKey);
    wipe(k.vaultKey, k.sealSk, k.deviceKey, rk);
    return { header: next, deviceKey };
  };

  if (from.kind === 'local') {
    const meta = await storage.loadMeta();
    if (!meta) throw new Error('这台设备上还没有保险库');
    await storage.saveMeta({ ...meta, ...reset(meta.header) });
    return Vault.unlock(storage, newPassword);
  }
  if (from.kind === 'backup') {
    await install(storage, { ...reset(from.file.header), deviceName }, from.file.items);
    return Vault.unlock(storage, newPassword);
  }
  const url = normalizeServer(from.url);
  const creds = await publicApi.recover(url, from.vaultId.trim(), auth);
  const { header } = await new HttpRemote(url, creds.token).pull(0);
  // 记下服务器现有的版本号，同步时才知道本地的新库头更新，应当推上去
  await install(storage, { ...reset(header), deviceName, headerSynced: header.rev });
  const v = await Vault.unlock(storage, newPassword);
  await v.attach(url, creds);
  await v.sync();
  return v;
}

export { RemoteError };
