import { beforeAll, describe, expect, it } from 'vitest';
import {
  type Item, MemoryStorage, type Secrets, Vault, WrongPassword, anchors, blastRadius, breachCount, checkHealth, domainOf, exportCsv,
  generateChars, generatePinyin, importCsv, makePlan, newItem, parseBackup, parseTotp, ready, recover, restoreBackup,
  strengthOf, totp, DEFAULT_CHARS,
} from '../src/index.ts';
import { decodeHuman, decrypt, encodeHuman, encrypt, random, toB64, utf8 } from '../src/crypto.ts';
import { merge3 } from '../src/merge.ts';

const FAST = { ops: 1, memKiB: 8192 };
const seal = (id: string, s: unknown) => `sealed:${id}:${JSON.stringify(s)}`;
beforeAll(() => ready());

describe('加密原语', () => {
  it('密文绑定用途，改一位或换位置都解不开', () => {
    const k = random(32);
    const c = encrypt(k, utf8('你好'), 'a');
    expect(new TextDecoder().decode(decrypt(k, c, 'a'))).toBe('你好');
    expect(() => decrypt(k, c, 'b')).toThrow();
    expect(() => decrypt(random(32), c, 'a')).toThrow();
    const flipped = c.slice(0, 40) + (c[40] === 'A' ? 'B' : 'A') + c.slice(41);
    expect(() => decrypt(k, flipped, 'a')).toThrow();
  });
  it('填充后，长短不同的内容密文等长', () => {
    const k = random(32);
    expect(encrypt(k, utf8('a'), '').length).toBe(encrypt(k, utf8('a'.repeat(200)), '').length);
  });
  it('可抄写编码能发现抄错，并容忍大小写、空格和 O/0 混淆', () => {
    const d = random(20);
    const t = encodeHuman('YPK', d);
    expect(decodeHuman('YPK', ` ${t.toLowerCase()} `)).toEqual(d);
    expect(decodeHuman('YPK', 'YPK' + t.slice(3).replace(/0/g, 'O').replace(/1/g, 'l'))).toEqual(d);
    let missed = 0;
    for (let i = 4; i < t.length; i++) {
      if (t[i] === '-') continue;
      const bad = t.slice(0, i) + (t[i] === '7' ? '8' : '7') + t.slice(i + 1);
      try { if (toB64(decodeHuman('YPK', bad)) !== toB64(d)) missed++; } catch { /* 发现了 */ }
    }
    expect(missed).toBe(0);
  });
});

describe('保险库', () => {
  const login = (title: string, pw: string, patch: Partial<Item> = {}) =>
    [newItem('login', { title, ...patch }), { fields: { password: pw }, history: [] as Secrets['history'] }] as const;

  it('锁定后只剩密文；密码不对打不开', async () => {
    const st = new MemoryStorage();
    const v = await Vault.create(st, '主密码 123', '电脑', FAST);
    await v.save(...login('淘宝', 'hunter2-secret', { username: 'zhang' }));
    v.lock();
    const disk = JSON.stringify([st.meta, [...st.records.values()]]);
    for (const leak of ['淘宝', 'hunter2', 'zhang']) expect(disk).not.toContain(leak);
    await expect(Vault.unlock(st, '错的')).rejects.toBeInstanceOf(WrongPassword);
    const again = await Vault.unlock(st, '主密码 123');
    expect(again.all()[0].secrets?.fields.password).toBe('hunter2-secret');
  });

  it('同样的主密码，没有设备密钥也打不开', async () => {
    const st = new MemoryStorage();
    await Vault.create(st, 'pw', '电脑', FAST);
    st.meta!.deviceKey = toB64(random(20));
    await expect(Vault.unlock(st, 'pw')).rejects.toBeInstanceOf(WrongPassword);
  });

  it('“重要”内容：指纹解锁拿不到，必须主密码', async () => {
    const st = new MemoryStorage();
    const v = await Vault.create(st, 'pw', '手机', FAST);
    const saved = await v.save(...login('银行', 'bank-pass', { level: 'important' }));
    expect(saved.secrets).toBeNull();
    const bio = v.exportKeyForBiometrics();
    v.lock();
    const v2 = await Vault.unlockWithKey(st, bio);
    const it2 = v2.get(saved.id)!;
    expect(JSON.stringify(v2.all())).not.toContain('bank-pass');
    await expect(v2.reveal(it2, 'x')).rejects.toBeInstanceOf(WrongPassword);
    expect((await v2.reveal(it2, 'pw')).fields.password).toBe('bank-pass');
    // 不输主密码也能新写入重要内容
    const w = await v2.save(...login('新银行', 'b2', { level: 'important' }));
    expect((await v2.reveal(w, 'pw')).fields.password).toBe('b2');
    // 把一条的封存内容搬到另一条，会被识破
    await expect(v2.reveal({ ...w, sealed: it2.sealed }, 'pw')).rejects.toThrow('不属于');
    await expect(v2.save({ ...it2, level: 'normal' })).rejects.toThrow('主密码');
  });

  it('改主密码后旧密码失效，内容还在', async () => {
    const st = new MemoryStorage();
    const v = await Vault.create(st, 'old', '电脑', FAST);
    await v.save(...login('A', 'x'));
    await v.changePassword('old', 'new');
    v.lock();
    await expect(Vault.unlock(st, 'old')).rejects.toBeInstanceOf(WrongPassword);
    expect((await Vault.unlock(st, 'new')).all()).toHaveLength(1);
  });

  it('应急信封：任意 2 份可恢复，1 份不行，新的一套让旧的作废', async () => {
    const st = new MemoryStorage();
    const v = await Vault.create(st, 'forgot', '电脑', FAST);
    const imp = await v.save(...login('银行', 'bank', { level: 'important' }));
    const old = await v.makeEnvelope('forgot');
    const s = await v.makeEnvelope('forgot');
    const file = parseBackup(JSON.stringify(v.backup()));
    v.lock();
    await expect(recover(st, [s[0]], 'n', 'd', { kind: 'local' })).rejects.toThrow('至少需要 2 份');
    await expect(recover(st, [s[0], s[0]], 'n', 'd', { kind: 'local' })).rejects.toThrow('至少需要 2 份');
    await expect(recover(st, [s[0], old[1]], 'n', 'd', { kind: 'local' })).rejects.toThrow('不是同一套');
    await expect(recover(st, [old[0], old[1]], 'n', 'd', { kind: 'local' })).rejects.toThrow('取代');
    for (const [a, b] of [[0, 1], [0, 2], [1, 2]]) {
      const fresh = new MemoryStorage();
      const r = await recover(fresh, [s[a], s[b]], 'brand-new', '新电脑', { kind: 'backup', file });
      expect((await r.reveal(r.get(imp.id)!, 'brand-new')).fields.password).toBe('bank');
    }
    const r = await recover(st, [s[2], s[0]], 'n2', '电脑', { kind: 'local' });
    expect(r.all()).toHaveLength(1);
  });

  it('备份：新设备要主密码 + 设备密钥；也能合并进另一个库', async () => {
    const v = await Vault.create(new MemoryStorage(), 'pw', '电脑', FAST);
    const a = await v.save(...login('A', 'pa'));
    const b = await v.save(...login('B', 'pb', { level: 'important' }));
    const file = v.backup();
    const other = await Vault.create(new MemoryStorage(), 'other', '别的', FAST);
    await expect(restoreBackup(new MemoryStorage(), file, 'pw', other.deviceKeyText, 'x')).rejects.toThrow('设备密钥');
    const st = new MemoryStorage();
    const r = await restoreBackup(st, file, 'pw', v.deviceKeyText, '新');
    expect(r.all()).toHaveLength(2);
    expect(await other.mergeBackup(file, 'pw', v.deviceKeyText)).toEqual({ added: 2, kept: 0 });
    expect(other.get(a.id)!.secrets!.fields.password).toBe('pa');
    expect((await other.reveal(other.get(b.id)!, 'other')).fields.password).toBe('pb');
    expect(await other.mergeBackup(file, 'pw', v.deviceKeyText)).toEqual({ added: 0, kept: 2 });
  });

  it('彻底删除会清掉内容和别人指向它的关系', async () => {
    const st = new MemoryStorage();
    const v = await Vault.create(st, 'pw', '电脑', FAST);
    const phone = await v.save(newItem('phone', { title: '138' }));
    const acc = await v.save(newItem('login', { title: 'A', links: [{ to: phone.id, role: 'code' }] }));
    await v.trash(phone);
    await v.emptyTrash();
    expect(v.all().map((i) => i.id)).toEqual([acc.id]);
    expect(v.get(acc.id)!.links).toEqual([]);
  });

  it('编辑期间条目被别处更新：两边的修改都保留', async () => {
    const v = await Vault.create(new MemoryStorage(), 'pw', '电脑', FAST);
    const opened = await v.save(...login('A', 'p1', { note: 'n' }));
    await v.save({ ...opened, note: '别处改的备注' });
    await v.save({ ...opened, title: '我改的标题' }, undefined, opened);
    expect(v.get(opened.id)).toMatchObject({ title: '我改的标题', note: '别处改的备注', conflicts: [] });
  });
});

describe('三方合并', () => {
  const base = newItem('login', {
    title: 'T', username: 'u', tags: ['a', 'b'], rev: 1, updatedAt: 100, secrets: { fields: { password: 'p0' }, history: [] },
  });
  const pw = (i: Item, p: string, at: number, by: string): Item => ({ ...i, secrets: { fields: { ...i.secrets!.fields, password: p }, history: [] }, updatedAt: at, updatedBy: by, rev: i.rev + 1 });

  it('改了不同字段，自动合并', () => {
    const l = { ...base, title: 'T2', tags: ['a'], updatedAt: 200, rev: 2 };
    const r = pw({ ...base, tags: ['a', 'b', 'c'] }, 'p1', 150, '手机');
    const m = merge3(base, l, r, seal);
    expect(m).toMatchObject({ title: 'T2', tags: ['a', 'c'], conflicts: [], rev: 3 });
    expect(m.secrets!.fields.password).toBe('p1');
  });
  it('同一字段都改了：较新的生效，另一份留底', () => {
    const m = merge3(base, pw(base, 'mine', 200, '电脑'), pw(base, 'theirs', 300, '手机'), seal);
    expect(m.secrets!.fields.password).toBe('theirs');
    expect(m.conflicts).toMatchObject([{ field: 'secrets.password', value: 'mine', device: '电脑' }]);
  });
  it('一边删除一边编辑：保留；一边删除另一边没动：删除', () => {
    const gone = { ...base, deletedAt: 500, updatedAt: 500, rev: 2 };
    expect(merge3(base, gone, pw(base, 'x', 300, '手机'), seal).deletedAt).toBeNull();
    expect(merge3(base, gone, { ...base, rev: 2, updatedAt: 120 }, seal).deletedAt).toBe(500);
  });
  it('一边升为“重要”、另一边改了明文密码：结果仍是重要，明文不外露', () => {
    const l: Item = { ...base, level: 'important', secrets: null, sealed: 'SEALED', updatedAt: 200, rev: 2 };
    for (const at of [150, 300]) {
      const m = merge3(base, l, pw(base, 'plain', at, '手机'), seal);
      expect(m.level).toBe('important');
      expect(m.secrets).toBeNull();
      expect(m.conflicts).toHaveLength(1);
      const values = [m.sealed, m.conflicts[0].value];
      expect(values).toContain('SEALED');
      expect(values.some((v) => String(v).includes('plain') && String(v).startsWith('sealed:'))).toBe(true);
    }
  });
  it('“留一截”的信息跟着各自的密码走', async () => {
    const l = { ...pw(base, 'short', 200, '电脑'), tail: { missing: 4, hint: '门牌' } };
    const m = merge3(base, l, pw(base, 'full', 300, '手机'), seal);
    expect(m).toMatchObject({ tail: null, conflicts: [{ value: 'short', meta: { tail: { missing: 4 } } }] });
    const v = await Vault.create(new MemoryStorage(), 'pw', '电脑', FAST);
    const saved = await v.save(m);
    expect(await v.resolveConflict(saved, saved.conflicts[0], true)).toMatchObject({ tail: { missing: 4, hint: '门牌' }, secrets: { fields: { password: 'short' } } });
  });
  it('交换两边的顺序，结果一致', () => {
    const l = pw({ ...base, title: 'L' }, 'mine', 200, '电脑');
    const r = pw({ ...base, note: 'R' }, 'theirs', 300, '手机');
    const strip = (i: Item) => ({ ...i, conflicts: i.conflicts.map(({ id: _id, ...c }) => c) });
    expect(strip(merge3(base, l, r, seal))).toEqual(strip(merge3(base, r, l, seal)));
  });
});

describe('账号关系', () => {
  const phone = newItem('phone', { id: 'phone', title: '138' });
  const mail = newItem('login', { id: 'mail', title: '邮箱', category: 'email', links: [{ to: 'phone', role: 'code' }] });
  const bank = newItem('login', { id: 'bank', title: '银行', category: 'payment', links: [{ to: 'mail', role: 'recover' }, { to: 'phone', role: 'twofa' }] });
  const game = newItem('login', { id: 'game', title: '游戏', links: [{ to: 'mail', role: 'recover' }], hasTotp: true });
  const shop = newItem('login', { id: 'shop', title: '商店', links: [{ to: 'phone', role: 'bind' }] });
  const all = [phone, mail, bank, game, shop];
  const state = (id: string) => Object.fromEntries(blastRadius(all, id).map((r) => [r.item.id, r.state]));

  it('手机号失守：顺着邮箱牵连到银行（两道验证都在这个号上）', () => {
    expect(state('phone')).toEqual({ mail: 'exposed', bank: 'exposed', game: 'guarded' });
    expect(blastRadius(all, 'phone').find((r) => r.item.id === 'bank')).toMatchObject({ via: 'mail', depth: 2, roles: ['recover'] });
  });
  it('只丢邮箱：银行还有手机号挡着', () => {
    expect(state('mail')).toEqual({ bank: 'guarded', game: 'guarded' });
  });
  it('互相绑定的环不会死循环', () => {
    const a = newItem('login', { id: 'a', links: [{ to: 'b', role: 'recover' }] });
    const b = newItem('login', { id: 'b', links: [{ to: 'a', role: 'recover' }] });
    expect(blastRadius([a, b], 'a').map((r) => r.item.id)).toEqual(['b']);
  });
  it('清单按支付、邮箱、其他排序；换号清单包含仅绑定的账号', () => {
    const lost = makePlan(all, 'phone', 'lost').steps.filter((s) => s.itemId).map((s) => s.itemId);
    expect(lost).toEqual(['bank', 'mail', 'game']);
    const change = makePlan(all, 'phone', 'change').steps.filter((s) => s.itemId).map((s) => s.itemId);
    expect(change).toEqual(['bank', 'mail', 'shop']);
    expect(anchors(all).map((a) => [a.item.id, a.direct])).toEqual([['phone', 3], ['mail', 2]]);
  });
});

describe('工具', () => {
  it('TOTP 符合 RFC 6238 测试向量', () => {
    const b32 = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
    const at = (t: number, extra = '') => totp(parseTotp(`otpauth://totp/x?secret=${b32}&digits=8${extra}`), t * 1000).code;
    expect(at(59)).toBe('94287082');
    expect(at(1111111109)).toBe('07081804');
    expect(at(20000000000)).toBe('65353130');
    const b32_256 = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZA';
    expect(totp(parseTotp(`otpauth://totp/x?secret=${b32_256}&digits=8&algorithm=SHA256`), 59_000).code).toBe('46119246');
    expect(() => parseTotp('不是密钥')).toThrow();
  });
  it('生成器：满足要求且无易混字符', () => {
    for (let i = 0; i < 200; i++) {
      const { value } = generateChars({ ...DEFAULT_CHARS, length: 12 });
      expect(value).toHaveLength(12);
      expect(value).toMatch(/[A-Z]/); expect(value).toMatch(/[a-z]/); expect(value).toMatch(/\d/);
      expect(value).not.toMatch(/[0O1lI]/);
    }
    const p = generatePinyin(6);
    expect(p.value).toMatch(/^([a-z]+-){6}\d\d$/);
    expect(p.bits).toBeGreaterThan(55);
  });
  it('强度：常见弱密码与包含手机号的密码得低分', () => {
    expect(strengthOf('woaini1314')).toBeLessThanOrEqual(1);
    expect(strengthOf('13812345678', ['13812345678'])).toBe(0);
    expect(strengthOf(generateChars(DEFAULT_CHARS).value)).toBe(4);
  });
  it('导入 Chrome CSV：引号、换行、去重、分类', () => {
    const csv = '\uFEFFname,url,username,password,note\r\ntaobao.com,https://login.taobao.com/x,zhang,"a""b, c","两\n行"\r\ntaobao.com,https://www.taobao.com/,zhang,"a""b, c",\r\nqq,https://mail.qq.com/,1@qq.com, 空格 ,\r\n,,,,\r\n空,https://a.com,,,\r\n';
    const r = importCsv(csv);
    expect(r).toMatchObject({ duplicates: 1, skipped: 1 });
    expect(r.items.map((i) => [i.title, i.category, i.secrets!.fields.password])).toEqual([['taobao.com', 'shopping', 'a"b, c'], ['qq', 'social', ' 空格 ']]);
    expect(importCsv(csv, r.items).items).toHaveLength(0);
    const back = importCsv(exportCsv(r.items.map((item) => ({ item, fields: item.secrets!.fields }))));
    expect(back.items.map((i) => i.secrets!.fields.password)).toEqual(['a"b, c', ' 空格 ']);
    expect(() => importCsv('a,b\n1,2')).toThrow('密码');
  });
  it('主域名识别', () => {
    expect(domainOf('https://a.b.com.cn/x')).toBe('b.com.cn');
    expect(domainOf('user.github.io')).toBe('user.github.io');
    expect(domainOf('http://192.168.1.1/')).toBe('192.168.1.1');
  });
  it('安全检查：弱、重复、缺二次验证；未解封的如实计数', () => {
    const a = newItem('login', { id: 'a', category: 'payment', strength: 1, secrets: { fields: { password: 'x' }, history: [] } });
    const b = newItem('login', { id: 'b', strength: 4, secrets: { fields: { password: 'x' }, history: [] }, urls: ['http://x.com', 'http://192.168.1.1'] });
    const c = newItem('login', { id: 'c', level: 'important', secrets: null, sealed: 's' });
    const r = checkHealth([a, b, c], (i) => i.secrets);
    expect(r.issues.map((i) => i.kind).sort()).toEqual(['http', 'no-2fa', 'reused', 'weak']);
    expect(r.skipped).toBe(1);
  });
  it('泄露检测只发出哈希前 5 位', async () => {
    let url = '';
    // SHA1("password") = 5BAA61E4C9B93F3F0682250B6CF8331B7EE68FD8
    const fake = (async (u: string) => { url = u; return new Response('0018A45C4D1DEF81644B54AB7F969B88D65:0\r\n1E4C9B93F3F0682250B6CF8331B7EE68FD8:52256179\r\n'); }) as unknown as typeof fetch;
    expect(await breachCount('password', fake)).toBe(52256179);
    expect(url).toBe('https://api.pwnedpasswords.com/range/5BAA6');
  });
});
