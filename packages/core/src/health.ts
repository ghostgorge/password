import { sha1 } from '@noble/hashes/legacy.js';
import type { Item, Secrets } from './model.ts';
import { utf8 } from './crypto.ts';

export type IssueKind = 'breached' | 'reused' | 'weak' | 'no-2fa' | 'http';
export interface Issue {
  kind: IssueKind;
  items: string[];
  detail?: string;
}

const active = (i: Item) => !i.deletedAt && !i.purged;

/** secretsOf 返回 null 表示该条目当前未解封，只能依据保存时记下的强度判断。 */
export function checkHealth(items: Item[], secretsOf: (i: Item) => Secrets | null): { issues: Issue[]; checked: number; skipped: number } {
  const logins = items.filter((i) => active(i) && (i.type === 'login' || i.type === 'wifi'));
  const issues: Issue[] = [];
  const byPw = new Map<string, string[]>();
  let skipped = 0;
  for (const it of logins) {
    const s = secretsOf(it);
    if (!s) skipped++;
    const pw = s?.fields.password;
    if (pw) byPw.set(pw, [...(byPw.get(pw) ?? []), it.id]);
    if (it.strength !== null && it.strength <= 2) issues.push({ kind: 'weak', items: [it.id] });
    const guarded = it.hasTotp || it.links.some((l) => l.role === 'twofa');
    if (it.type === 'login' && (it.category === 'payment' || it.category === 'email') && !guarded) {
      issues.push({ kind: 'no-2fa', items: [it.id] });
    }
    if (it.urls.some((u) => /^http:\/\//i.test(u) && !/^http:\/\/(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(u))) {
      issues.push({ kind: 'http', items: [it.id] });
    }
  }
  for (const ids of byPw.values()) if (ids.length > 1) issues.push({ kind: 'reused', items: ids });
  return { issues, checked: logins.length, skipped };
}

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('').toUpperCase();

/**
 * 泄露检测（Have I Been Pwned 的 range 接口）：只发送 SHA-1 的前 5 位，
 * 对方返回该前缀下的全部后缀，由本机比对，因此密码和完整哈希都不会离开设备。
 */
export async function breachCount(password: string, fetcher: typeof fetch = fetch): Promise<number> {
  const h = hex(sha1(utf8(password)));
  const res = await fetcher(`https://api.pwnedpasswords.com/range/${h.slice(0, 5)}`, { headers: { 'Add-Padding': 'true' } });
  if (!res.ok) throw new Error(`泄露检测服务返回 ${res.status}`);
  for (const line of (await res.text()).split('\n')) {
    const [suffix, n] = line.trim().split(':');
    if (suffix === h.slice(5)) return Number(n);
  }
  return 0;
}
