/**
 * 同步服务。只搬运密文：没有任何解密能力，也不接触主密码、设备密钥和标题等内容。
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createReadStream, statSync } from 'node:fs';
import { extname, join, normalize, sep } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { PullResponse, PushRequest, PushResponse } from '@yuepu/core';
import { type VaultHeader, safeEqual, sha, token, tx } from './db.ts';

const VERSION = '0.1.0';
const MAX_BODY = 8 * 1024 * 1024;
const MAX_BLOB = 512 * 1024;
const MAX_ITEMS = 20_000;
const PAGE = 300;
const PAGE_BYTES = 4 * 1024 * 1024;
const PAIR_MS = 5 * 60_000;

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
const bad = (m = '请求格式不对') => new HttpError(400, m);

interface Device {
  id: string;
  account: string;
}

export interface AppOptions {
  db: DatabaseSync;
  invite: string;
  /** 网页端构建产物目录，不填则只提供同步接口 */
  webRoot?: string;
  /** 在可信反向代理之后运行时，用 X-Forwarded-For 识别来源 */
  trustProxy?: boolean;
  /** 开户、配对、恢复这几个免登录接口，每个来源每分钟的次数 */
  publicRate?: number;
}

const isId = (s: unknown): s is string => typeof s === 'string' && /^[A-Za-z0-9_-]{16,64}$/.test(s);
const isBlob = (s: unknown): s is string => typeof s === 'string' && s.length > 2 && s.length <= MAX_BLOB;

function checkHeader(h: unknown): VaultHeader {
  const x = h as VaultHeader;
  if (!x || typeof x !== 'object' || x.v !== 1 || !isId(x.vaultId) || !Number.isSafeInteger(x.rev) || x.rev < 1
    || typeof x.mac !== 'string' || JSON.stringify(x).length > 16_384) throw bad();
  if (x.recovery && typeof x.recovery.authHash !== 'string') throw bad();
  return x;
}

export function createApp({ db, invite, webRoot, trustProxy, publicRate = 20 }: AppOptions): Server {
  const q = {
    device: db.prepare('SELECT id, account FROM devices WHERE token_hash = ?'),
    seen: db.prepare('UPDATE devices SET last_seen = ? WHERE id = ?'),
    account: db.prepare('SELECT id, header, header_rev, seq FROM accounts WHERE id = ?'),
    addAccount: db.prepare('INSERT INTO accounts (id, header, header_rev, created_at) VALUES (?, ?, ?, ?)'),
    addDevice: db.prepare('INSERT INTO devices (id, account, token_hash, created_at, last_seen) VALUES (?, ?, ?, ?, ?)'),
    since: db.prepare('SELECT id, seq, blob FROM items WHERE account = ? AND seq > ? ORDER BY seq LIMIT ?'),
    item: db.prepare('SELECT seq FROM items WHERE account = ? AND id = ?'),
    count: db.prepare('SELECT COUNT(*) AS n FROM items WHERE account = ?'),
    put: db.prepare('INSERT INTO items (account, id, seq, blob) VALUES (?, ?, ?, ?) ON CONFLICT (account, id) DO UPDATE SET seq = excluded.seq, blob = excluded.blob'),
    setSeq: db.prepare('UPDATE accounts SET seq = ? WHERE id = ?'),
    setHeader: db.prepare('UPDATE accounts SET header = ?, header_rev = ? WHERE id = ?'),
    addPair: db.prepare('INSERT INTO pairs (code_hash, account, expires_at) VALUES (?, ?, ?)'),
    takePair: db.prepare('DELETE FROM pairs WHERE code_hash = ? AND account = ? AND expires_at > ? RETURNING account'),
    prunePairs: db.prepare('DELETE FROM pairs WHERE expires_at <= ?'),
    devices: db.prepare('SELECT id, name, created_at, last_seen FROM devices WHERE account = ? ORDER BY created_at'),
    rename: db.prepare('UPDATE devices SET name = ? WHERE id = ?'),
    dropDevice: db.prepare('DELETE FROM devices WHERE id = ? AND account = ?'),
    dropAccount: db.prepare('DELETE FROM accounts WHERE id = ?'),
  };
  type Account = { id: string; header: string; header_rev: number; seq: number };

  // 令牌都是 128 位以上随机数，猜不中；限流只为挡住无意义的刷请求
  const hits = new Map<string, { n: number; reset: number }>();
  const limit = (req: IncomingMessage) => {
    const fwd = trustProxy ? String(req.headers['x-forwarded-for'] ?? '').split(',').pop()?.trim() : '';
    const key = fwd || req.socket.remoteAddress || '?';
    const now = Date.now();
    if (hits.size > 10_000) for (const [k, v] of hits) if (v.reset < now) hits.delete(k);
    const h = hits.get(key);
    if (!h || h.reset < now) return void hits.set(key, { n: 1, reset: now + 60_000 });
    if (++h.n > publicRate) throw new HttpError(429, '请求太频繁，请一分钟后再试');
  };

  const newDevice = (account: string) => {
    const cred = { deviceId: token(16), token: token(32) };
    const now = Date.now();
    q.addDevice.run(cred.deviceId, account, sha(cred.token), now, now);
    return cred;
  };

  const auth = (req: IncomingMessage): Device => {
    const m = /^Bearer ([A-Za-z0-9_-]{20,100})$/.exec(req.headers.authorization ?? '');
    const d = m && (q.device.get(sha(m[1])) as Device | undefined);
    if (!d) throw new HttpError(401, '这台设备已被移除，或登录信息无效');
    q.seen.run(Date.now(), d.id);
    return d;
  };

  const readBody = async (req: IncomingMessage): Promise<Record<string, unknown>> => {
    const parts: Buffer[] = [];
    let size = 0;
    for await (const c of req) {
      size += (c as Buffer).length;
      if (size > MAX_BODY) throw new HttpError(413, '内容太大');
      parts.push(c as Buffer);
    }
    try {
      const v = JSON.parse(Buffer.concat(parts).toString('utf8') || '{}');
      if (!v || typeof v !== 'object' || Array.isArray(v)) throw 0;
      return v;
    } catch {
      throw bad();
    }
  };

  const push = (d: Device, body: Record<string, unknown>): PushResponse => {
    const { changes, header } = body as unknown as PushRequest;
    if (!Array.isArray(changes) || changes.length > 500) throw bad();
    for (const c of changes) if (!isId(c?.id) || !isBlob(c.blob) || !Number.isSafeInteger(c.baseSeq)) throw bad();
    return tx(db, () => {
      const acc = q.account.get(d.account) as unknown as Account;
      let seq = acc.seq;
      let count = (q.count.get(acc.id) as { n: number }).n;
      const results = changes.map(({ id, baseSeq, blob }) => {
        const cur = (q.item.get(acc.id, id) as { seq: number } | undefined)?.seq ?? 0;
        // 基于旧版本的修改不接受，让客户端先拉取合并
        if (cur !== baseSeq) return { id, seq: null };
        if (!cur && ++count > MAX_ITEMS) throw new HttpError(413, '条目数量超过上限');
        q.put.run(acc.id, id, ++seq, blob);
        return { id, seq };
      });
      if (seq !== acc.seq) q.setSeq.run(seq, acc.id);
      let headerOk = true;
      if (header) {
        const h = checkHeader(header.value);
        headerOk = h.vaultId === acc.id && header.baseRev === acc.header_rev && h.rev > acc.header_rev;
        if (headerOk) q.setHeader.run(JSON.stringify(h), h.rev, acc.id);
      }
      return { results, headerOk };
    });
  };

  const api = async (req: IncomingMessage, path: string, query: URLSearchParams): Promise<unknown> => {
    const route = `${req.method} ${path}`;
    switch (route) {
      case 'GET /v1/health':
        return { name: 'yuepu', version: VERSION };
      case 'POST /v1/accounts': {
        limit(req);
        const b = await readBody(req);
        if (typeof b.invite !== 'string' || !safeEqual(b.invite.trim(), invite)) throw new HttpError(403, '邀请码不对');
        const h = checkHeader(b.header);
        return tx(db, () => {
          if (q.account.get(h.vaultId)) throw new HttpError(409, '这个保险库已经在服务器上了，请用已有设备的配对码加入');
          q.addAccount.run(h.vaultId, JSON.stringify(h), h.rev, Date.now());
          return newDevice(h.vaultId);
        });
      }
      case 'POST /v1/pair/claim': {
        limit(req);
        const b = await readBody(req);
        if (typeof b.code !== 'string' || !isId(b.vaultId)) throw bad();
        return tx(db, () => {
          // 取出即删除，一个配对码只能用一次
          if (!q.takePair.get(sha(b.code as string), b.vaultId as string, Date.now())) {
            throw new HttpError(403, '配对码已过期或已被使用，请在旧设备上重新生成');
          }
          return newDevice(b.vaultId as string);
        });
      }
      case 'POST /v1/recover': {
        limit(req);
        const b = await readBody(req);
        if (typeof b.auth !== 'string' || !isId(b.vaultId)) throw bad();
        const acc = q.account.get(b.vaultId) as unknown as Account | undefined;
        const want = acc && (JSON.parse(acc.header) as VaultHeader).recovery?.authHash;
        if (!acc || !want || !safeEqual(sha(b.auth), want)) throw new HttpError(403, '保险库编号或碎片不对，或碎片已被新的一套取代');
        return newDevice(acc.id);
      }
    }

    const d = auth(req);
    switch (route) {
      case 'GET /v1/sync': {
        const since = Number(query.get('since') ?? 0);
        if (!Number.isSafeInteger(since) || since < 0) throw bad();
        const acc = q.account.get(d.account) as unknown as Account;
        const items: PullResponse['items'] = [];
        let size = 0;
        let more = false;
        for (const row of q.since.iterate(acc.id, since, PAGE + 1) as Iterable<PullResponse['items'][number]>) {
          size += row.blob.length;
          if (items.length === PAGE || (items.length > 0 && size > PAGE_BYTES)) { more = true; break; }
          items.push(row);
        }
        return {
          header: JSON.parse(acc.header), items, more, seq: acc.seq,
          cursor: more ? items[items.length - 1].seq : acc.seq,
        } satisfies PullResponse;
      }
      case 'POST /v1/sync':
        return push(d, await readBody(req));
      case 'POST /v1/pair': {
        const code = token(18);
        const expiresAt = Date.now() + PAIR_MS;
        q.prunePairs.run(Date.now());
        q.addPair.run(sha(code), d.account, expiresAt);
        return { code, expiresAt };
      }
      case 'GET /v1/devices':
        return {
          devices: (q.devices.all(d.account) as { id: string; name: string | null; created_at: number; last_seen: number }[])
            .map((x) => ({ id: x.id, name: x.name, createdAt: x.created_at, lastSeen: x.last_seen, current: x.id === d.id })),
        };
      case 'PATCH /v1/devices/me': {
        const b = await readBody(req);
        if (typeof b.name !== 'string' || b.name.length > 2048) throw bad();
        q.rename.run(b.name, d.id);
        return { ok: true };
      }
      case 'DELETE /v1/account':
        q.dropAccount.run(d.account);
        return { ok: true };
    }
    const m = /^DELETE \/v1\/devices\/([A-Za-z0-9_-]{16,64})$/.exec(route);
    if (m) {
      tx(db, () => {
        if (!q.dropDevice.run(m[1], d.account).changes) throw new HttpError(404, '没有这台设备');
        if (!q.devices.all(d.account).length) q.dropAccount.run(d.account);
      });
      return { ok: true };
    }
    throw new HttpError(404, '没有这个接口');
  };

  const MIME: Record<string, string> = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
    '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
    '.wasm': 'application/wasm', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
  };

  const serveWeb = (req: IncomingMessage, res: ServerResponse, path: string) => {
    if (!webRoot) throw new HttpError(404, '这里只提供同步接口');
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, '不支持的方法');
    const root = normalize(webRoot);
    let file = join(root, normalize(path));
    if (file !== root && !file.startsWith(root + sep)) throw new HttpError(404, '没有这个文件');
    let st = statSync(file, { throwIfNoEntry: false });
    if (st?.isDirectory()) st = statSync((file = join(file, 'index.html')), { throwIfNoEntry: false });
    if (!st) {
      if (extname(file)) throw new HttpError(404, '没有这个文件');
      st = statSync((file = join(root, 'index.html')));
    }
    res.writeHead(200, {
      'Content-Type': MIME[extname(file)] ?? 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
      // 网页端解密发生在浏览器里，因此严格限制能执行什么、能连到哪里
      'Content-Security-Policy': "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' data: blob:; "
        + "font-src 'self'; connect-src 'self' https://api.pwnedpasswords.com; manifest-src 'self'; worker-src 'self'; media-src 'self' blob:; "
        + "base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Permissions-Policy': 'camera=(self), microphone=(), geolocation=()',
      'Cross-Origin-Opener-Policy': 'same-origin',
    });
    if (req.method === 'HEAD') return void res.end();
    createReadStream(file).on('error', () => res.destroy()).pipe(res);
  };

  return createServer(async (req, res) => {
    const json = (status: number, body: unknown) => {
      if (res.headersSent) return void res.destroy();
      res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
        // 桌面端与安卓端来自不同的源；接口只认 Bearer 令牌、不用 Cookie，所以可以放开
        'Access-Control-Allow-Origin': '*',
      });
      res.end(JSON.stringify(body));
    };
    try {
      let path: string;
      const u = new URL(req.url ?? '/', 'http://x');
      try { path = decodeURIComponent(u.pathname); } catch { throw bad(); }
      if (path.includes('\0')) throw bad();
      if (path.startsWith('/v1/')) {
        if (req.method === 'OPTIONS') {
          res.writeHead(204, {
            'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE',
            'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Max-Age': '86400',
          });
          return void res.end();
        }
        return json(200, await api(req, path, u.searchParams));
      }
      serveWeb(req, res, path);
    } catch (e) {
      if (e instanceof HttpError) return json(e.status, { error: e.message });
      console.error(e);
      json(500, { error: '服务器内部错误' });
    }
  });
}
