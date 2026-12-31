import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { HttpRemote, MemoryStorage, type Remote, type Secrets, Vault, WrongPassword, beginJoin, newItem, recover } from '@yuepu/core';
import { createApp } from '../src/app.ts';
import { openDb } from '../src/db.ts';

const FAST = { ops: 1, memKiB: 8192 };
let app: Server;
let url: string;
const db = openDb(':memory:');
beforeAll(async () => {
  app = createApp({ db, invite: 'let-me-in', publicRate: 1000 });
  await new Promise<void>((r) => app.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
});
afterAll(() => { app.closeAllConnections(); app.close(); });

const pwItem = (title: string, password: string) => [newItem('login', { title }), { fields: { password }, history: [] as Secrets['history'] }] as const;

async function pair(from: Vault, password: string, name = '手机') {
  const st = new MemoryStorage();
  const j = await beginJoin((await from.createPairing()).text);
  return { v: await j.finish(st, password, name), st };
}
async function setup() {
  const st = new MemoryStorage();
  const a = await Vault.create(st, 'pw', '电脑', FAST);
  await a.save(...pwItem('淘宝', 'p0'));
  await a.enableSync(url, 'let-me-in');
  const { v: b, st: stB } = await pair(a, 'pw');
  return { a, b, st, stB };
}
const byTitle = (v: Vault, t: string) => v.all().find((i) => i.title === t)!;

describe('多设备同步', () => {
  it('邀请码不对不能开户；服务器上看不到明文', async () => {
    const v = await Vault.create(new MemoryStorage(), 'pw', '电脑', FAST);
    await v.save(...pwItem('明文标题检测', 'secret-value-xyz'));
    await expect(v.enableSync(url, 'nope')).rejects.toThrow('邀请码');
    await v.enableSync(url, 'let-me-in');
    const dump = JSON.stringify([db.prepare('SELECT * FROM items').all(), db.prepare('SELECT * FROM accounts').all(), db.prepare('SELECT * FROM devices').all()]);
    for (const s of ['明文标题检测', 'secret-value-xyz', '电脑']) expect(dump).not.toContain(s);
  });

  it('扫码加入：主密码错可重试；配对码只能用一次', async () => {
    const { a } = await setup();
    const { text } = await a.createPairing();
    const j = await beginJoin(text);
    const st = new MemoryStorage();
    await expect(j.finish(st, 'bad', '手机')).rejects.toBeInstanceOf(WrongPassword);
    const b = await j.finish(st, 'pw', '手机');
    expect(byTitle(b, '淘宝').secrets!.fields.password).toBe('p0');
    await expect(beginJoin(text)).rejects.toThrow('已被使用');
    expect((await a.devices()).map((d) => d.name)).toEqual(['电脑', '手机', '手机']);
  });

  it('两端离线各改一处 → 都保留；改同一处 → 较新的生效并留底', async () => {
    const { a, b } = await setup();
    await a.save({ ...byTitle(a, '淘宝'), note: 'A 的备注' });
    await b.save({ ...byTitle(b, '淘宝'), username: 'B 的用户名' });
    await a.sync(); await b.sync(); await a.sync();
    for (const v of [a, b]) expect(byTitle(v, '淘宝')).toMatchObject({ note: 'A 的备注', username: 'B 的用户名', conflicts: [] });

    await a.save(byTitle(a, '淘宝'), { fields: { password: 'fromA' }, history: [] });
    await new Promise((r) => setTimeout(r, 5));
    await b.save(byTitle(b, '淘宝'), { fields: { password: 'fromB' }, history: [] });
    await a.sync();
    const rep = await b.sync();
    expect(rep.conflicts).toBe(1);
    await a.sync();
    expect(a.all()).toEqual(b.all());
    const it = byTitle(a, '淘宝');
    expect(it.secrets!.fields.password).toBe('fromB');
    expect(it.conflicts[0]).toMatchObject({ value: 'fromA', device: '电脑' });
    const fixed = await a.resolveConflict(it, it.conflicts[0], true);
    expect(fixed.secrets).toMatchObject({ fields: { password: 'fromA' }, history: [{ value: 'fromB' }] });
    await a.sync(); await b.sync();
    expect(byTitle(b, '淘宝')).toMatchObject({ conflicts: [], secrets: { fields: { password: 'fromA' } } });
  });

  it('同时推送也不丢数据；超过一页能拉完', async () => {
    const { a, b } = await setup();
    await a.saveMany(Array.from({ length: 350 }, (_, i) => ({ item: newItem('note', { title: `a${i}` }) })));
    await b.saveMany(Array.from({ length: 40 }, (_, i) => ({ item: newItem('note', { title: `b${i}` }) })));
    await Promise.all([a.sync(), b.sync()]);
    await a.sync(); await b.sync();
    expect(a.all()).toHaveLength(391);
    expect(new Set(b.all().map((i) => i.id))).toEqual(new Set(a.all().map((i) => i.id)));
    expect(a.pending + b.pending).toBe(0);
  });

  it('改主密码会同步，另一台用新密码解锁', async () => {
    const { a, b, stB } = await setup();
    await a.changePassword('pw', 'pw2');
    await a.sync(); await b.sync();
    b.lock();
    await expect(Vault.unlock(stB, 'pw')).rejects.toBeInstanceOf(WrongPassword);
    expect((await Vault.unlock(stB, 'pw2')).all()).toHaveLength(1);
  });

  it('设备全丢了：凭 2 份碎片从服务器取回并重设主密码', async () => {
    const st = new MemoryStorage();
    const a = await Vault.create(st, 'pw', '电脑', FAST);
    await a.save(...pwItem('唯一', 'only'));
    const s = await a.makeEnvelope('pw'); // 先做信封、后开同步，也要能用
    await a.enableSync(url, 'let-me-in');
    const fresh = new MemoryStorage();
    const from = { kind: 'server', url, vaultId: a.vaultId } as const;
    const v = await recover(fresh, [s[0], s[2]], '新主密码', '新手机', from);
    expect(byTitle(v, '唯一').secrets!.fields.password).toBe('only');
    v.lock();
    const again = await Vault.unlock(fresh, '新主密码');
    await again.sync();
    await a.sync();
    a.lock();
    await expect(Vault.unlock(st, 'pw')).rejects.toBeInstanceOf(WrongPassword);
    const a2 = await Vault.unlock(st, '新主密码');
    const s2 = await a2.makeEnvelope('新主密码');
    await a2.sync();
    await expect(recover(new MemoryStorage(), [s[0], s[1]], 'x', 'x', from)).rejects.toThrow('取代');
    expect((await recover(new MemoryStorage(), [s2[0], s2[1]], 'x', 'x', from)).all()).toHaveLength(1);
  });

  it('移除设备后它不能再同步；重新配对可接回，期间的修改不丢', async () => {
    const { a, b } = await setup();
    const phone = (await a.devices()).find((d) => !d.current)!;
    await a.removeDevice(phone.id);
    await b.save(newItem('note', { title: '断开期间写的' }));
    await expect(b.sync()).rejects.toMatchObject({ status: 401 });
    await b.rejoin((await a.createPairing()).text);
    await a.sync();
    expect(byTitle(a, '断开期间写的')).toBeTruthy();
    expect(byTitle(a, '淘宝').conflicts).toEqual([]);
  });

  it('最后一台设备停止同步，服务器上的密文随之删除，本地仍在', async () => {
    const { a, b } = await setup();
    const n = () => (db.prepare('SELECT COUNT(*) AS n FROM items WHERE account = ?').get(a.vaultId) as { n: number }).n;
    await b.disableSync();
    expect(n()).toBe(1);
    await a.disableSync();
    expect(n()).toBe(0);
    expect(a.all()).toHaveLength(1);
    await a.enableSync(url, 'let-me-in');
    expect(n()).toBe(1);
  });

  it('大量大内容会分批上传；单条过大在保存时就拦下', async () => {
    const { a, b } = await setup();
    const big = 'x'.repeat(250_000);
    await a.saveMany(Array.from({ length: 40 }, (_, i) => ({ item: newItem('note', { title: `big${i}` }), secrets: { fields: { content: big }, history: [] } })));
    await a.sync();
    expect(a.pending).toBe(0);
    await b.sync();
    expect(b.all()).toHaveLength(41);
    await expect(a.save(newItem('note', { title: '超长' }), { fields: { content: 'x'.repeat(600_000) }, history: [] })).rejects.toThrow('太长');
    expect(a.all()).toHaveLength(41);
  });

  it('连不上服务器时，停止同步会报错而不是假装成功', async () => {
    const { a } = await setup();
    const r = (a as unknown as { remote: HttpRemote }).remote as unknown as { url: string };
    r.url = 'http://127.0.0.1:9';
    await expect(a.disableSync()).rejects.toThrow('连不上');
    expect(a.serverUrl).not.toBeNull();
    await a.disableSync(true);
    expect(a.serverUrl).toBeNull();
  });

  it('不同保险库互相访问不到', async () => {
    const x = await setup();
    const y = await setup();
    const before = y.a.all();
    const other = (await y.a.devices())[0];
    await expect(x.a.removeDevice(other.id)).rejects.toMatchObject({ status: 404 });
    await y.a.sync();
    expect(y.a.all()).toEqual(before);
    await expect(new HttpRemote(url, 'x'.repeat(43)).pull(0)).rejects.toMatchObject({ status: 401 });
  });
});

describe('恶意或出错的服务器', () => {
  const remoteOf = (v: Vault) => (v as unknown as { remote: HttpRemote }).remote;

  it('塞回旧版本：拒绝并用新的覆盖', async () => {
    const { a, b } = await setup();
    const id = byTitle(a, '淘宝').id;
    const old = (db.prepare('SELECT blob FROM items WHERE id = ?').get(id) as { blob: string }).blob;
    await a.save(byTitle(a, '淘宝'), { fields: { password: 'new' }, history: [] });
    await a.sync(); await b.sync();
    const seq = (db.prepare('SELECT seq FROM accounts WHERE id = ?').get(a.vaultId) as { seq: number }).seq + 1;
    db.prepare('UPDATE items SET blob = ?, seq = ? WHERE id = ?').run(old, seq, id);
    db.prepare('UPDATE accounts SET seq = ? WHERE id = ?').run(seq, a.vaultId);
    const rep = await b.sync();
    expect(rep.rollbacks).toBe(1);
    expect(byTitle(b, '淘宝').secrets!.fields.password).toBe('new');
    await a.sync();
    expect(byTitle(a, '淘宝').secrets!.fields.password).toBe('new');
  });

  it('服务器从旧备份恢复：客户端把缺的补回去', async () => {
    const { a, b } = await setup();
    await a.saveMany([{ item: newItem('note', { title: 'n1' }) }, { item: newItem('note', { title: 'n2' }) }]);
    await a.sync(); await b.sync();
    db.prepare('DELETE FROM items WHERE account = ? AND seq > 1').run(a.vaultId);
    db.prepare('UPDATE accounts SET seq = 1 WHERE id = ?').run(a.vaultId);
    await a.sync();
    const { v: c } = await pair(a, 'pw', '第三台');
    expect(c.all()).toHaveLength(3);
    await b.sync();
    expect(b.all().every((i) => i.conflicts.length === 0)).toBe(true);
  });

  it('乱改密文只会跳过；伪造库头会停止同步', async () => {
    const { a } = await setup();
    const real = remoteOf(a);
    const junk: Remote = {
      push: (r) => real.push(r),
      pull: async (s) => { const p = await real.pull(s); return { ...p, seq: p.seq + 1, items: [{ id: byTitle(a, '淘宝').id, seq: 999, blob: '1.AAAA' }] }; },
    };
    expect((await a.sync(junk)).unreadable).toBe(1);
    expect(byTitle(a, '淘宝').secrets!.fields.password).toBe('p0');
    const forged: Remote = {
      push: (r) => real.push(r),
      pull: async (s) => { const p = await real.pull(s); return { ...p, header: { ...p.header, rev: p.header.rev + 1, sealPk: 'A'.repeat(43) } }; },
    };
    await expect(a.sync(forged)).rejects.toThrow('无法验证');
  });
});

it('免登录接口有限流', async () => {
  const strict = createApp({ db: openDb(':memory:'), invite: 'i', publicRate: 3 });
  await new Promise<void>((r) => strict.listen(0, '127.0.0.1', r));
  const u = `http://127.0.0.1:${(strict.address() as AddressInfo).port}/v1/pair/claim`;
  const codes: number[] = [];
  for (let i = 0; i < 5; i++) codes.push((await fetch(u, { method: 'POST', body: JSON.stringify({ vaultId: 'a'.repeat(22), code: 'x' }) })).status);
  strict.closeAllConnections(); strict.close();
  expect(codes).toEqual([403, 403, 403, 429, 429]);
});
