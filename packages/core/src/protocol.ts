/** 同步协议。服务器只看得到：密文、条目数量与大小、修改时间、设备编号。 */
import type { VaultHeader } from './keys.ts';

export interface RemoteItem {
  id: string;
  seq: number;
  blob: string;
}
export interface PullResponse {
  header: VaultHeader;
  items: RemoteItem[];
  /** 下次从这里继续拉取 */
  cursor: number;
  /** 服务器当前的最大序号；小于本地游标说明服务器被回滚过 */
  seq: number;
  more: boolean;
}
export interface PushRequest {
  changes: { id: string; baseSeq: number; blob: string }[];
  header?: { baseRev: number; value: VaultHeader };
}
export interface PushResponse {
  results: { id: string; seq: number | null }[];
  headerOk: boolean;
}
export interface DeviceInfo {
  id: string;
  name: string | null;
  createdAt: number;
  lastSeen: number;
  current: boolean;
}
export interface Credentials {
  deviceId: string;
  token: string;
}

export class RemoteError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'RemoteError';
    this.status = status;
  }
}

export interface Remote {
  pull(since: number): Promise<PullResponse>;
  push(req: PushRequest): Promise<PushResponse>;
}

export function normalizeServer(url: string): string {
  const u = new URL(/^https?:\/\//i.test(url.trim()) ? url.trim() : `https://${url.trim()}`);
  return `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
}

/** 明文 HTTP 只适合本机或家庭内网。 */
export function isInsecureServer(url: string): boolean {
  return /^http:\/\//i.test(url) && !/^http:\/\/(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[::1\])/i.test(url);
}

async function call<T>(url: string, method: string, token: string | null, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
      cache: 'no-store',
      credentials: 'omit',
    });
  } catch {
    throw new RemoteError(0, '连不上同步服务器');
  }
  const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok || !data) throw new RemoteError(res.status, data?.error ?? `服务器返回 ${res.status}`);
  return data;
}

/** 尚未取得设备令牌时可用的接口 */
export const publicApi = {
  health: (url: string) => call<{ name: string; version: string }>(`${url}/v1/health`, 'GET', null),
  register: (url: string, invite: string, header: VaultHeader) =>
    call<Credentials>(`${url}/v1/accounts`, 'POST', null, { invite, header }),
  claimPair: (url: string, vaultId: string, code: string) =>
    call<Credentials>(`${url}/v1/pair/claim`, 'POST', null, { vaultId, code }),
  recover: (url: string, vaultId: string, auth: string) =>
    call<Credentials>(`${url}/v1/recover`, 'POST', null, { vaultId, auth }),
};

export class HttpRemote implements Remote {
  readonly url: string;
  private token: string;
  constructor(url: string, token: string) {
    this.url = url;
    this.token = token;
  }
  private req<T>(method: string, path: string, body?: unknown): Promise<T> {
    return call<T>(`${this.url}${path}`, method, this.token, body);
  }
  pull(since: number) { return this.req<PullResponse>('GET', `/v1/sync?since=${since}`); }
  push(r: PushRequest) { return this.req<PushResponse>('POST', '/v1/sync', r); }
  createPair() { return this.req<{ code: string; expiresAt: number }>('POST', '/v1/pair', {}); }
  devices() { return this.req<{ devices: DeviceInfo[] }>('GET', '/v1/devices'); }
  renameDevice(name: string) { return this.req<{ ok: true }>('PATCH', '/v1/devices/me', { name }); }
  removeDevice(id: string) { return this.req<{ ok: true }>('DELETE', `/v1/devices/${encodeURIComponent(id)}`); }
  deleteAccount() { return this.req<{ ok: true }>('DELETE', '/v1/account'); }
}
