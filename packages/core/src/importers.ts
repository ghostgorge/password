import { getDomain } from 'tldts';
import type { Category, Item } from './model.ts';
import { newItem } from './model.ts';
import { strengthOf } from './strength.ts';

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const src = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((x) => x !== '')) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x !== '')) rows.push(row);
  return rows;
}

export const toCsv = (rows: string[][]): string =>
  rows.map((r) => r.map((c) => (/[",\r\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(',')).join('\r\n');

/** 各家导出文件的列名对照。Chrome / Edge / Firefox / Safari / Bitwarden / 1Password / KeePass / LastPass */
const COLUMNS: Record<string, string[]> = {
  title: ['name', 'title', 'account', '名称', '标题'],
  url: ['url', 'login_uri', 'website', 'web site', 'urls', '网址', '网站'],
  username: ['username', 'login_username', 'login name', 'user name', 'email', '用户名', '账号'],
  password: ['password', 'login_password', '密码'],
  note: ['note', 'notes', 'comments', 'extra', '备注'],
  totp: ['totp', 'login_totp', 'otpauth', 'otp'],
  folder: ['folder', 'grouping', 'group', '分组'],
};

const GUESS: [RegExp, Category][] = [
  [/(alipay|paypal|unionpay|95516|icbc|ccb|boc|abchina|bankcomm|cmbchina|bank|stripe|eastmoney|futu)/, 'payment'],
  [/^(mail|outlook|gmail|qqmail|163|126|yeah|proton)\.|^(live|hotmail|google|proton)\./, 'email'],
  [/^(qq|weixin|wechat|weibo|douyin|xiaohongshu|zhihu|bilibili|facebook|instagram|twitter|x|telegram|discord)\./, 'social'],
  [/^(taobao|tmall|jd|pinduoduo|yangkeduo|amazon|meituan|ele|suning|vip|ebay)\./, 'shopping'],
  [/^(github|gitlab|dingtalk|feishu|larksuite|slack|notion|atlassian|aliyun|tencent)\./, 'work'],
];

export function guessCategory(url: string): Category {
  const d = domainOf(url);
  return d ? GUESS.find(([re]) => re.test(d))?.[1] ?? 'other' : 'other';
}

/** 可注册主域名，例如 https://login.taobao.com/x → taobao.com；IP 与内网主机名原样返回。 */
export function domainOf(url: string): string | null {
  try {
    const host = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url : `https://${url}`).hostname.toLowerCase();
    return getDomain(host, { allowPrivateDomains: true }) ?? (host || null);
  } catch {
    return null;
  }
}

export interface ImportResult {
  items: Item[];
  duplicates: number;
  skipped: number;
}

export function importCsv(text: string, existing: Item[] = []): ImportResult {
  const rows = parseCsv(text);
  const head = (rows.shift() ?? []).map((h) => h.trim().toLowerCase());
  const col = (k: string) => head.findIndex((h) => COLUMNS[k].includes(h));
  const at = Object.fromEntries(Object.keys(COLUMNS).map((k) => [k, col(k)])) as Record<string, number>;
  if (at.password < 0) throw new Error('没有找到“密码”列。请使用浏览器或密码管理器导出的 CSV 文件');

  const sig = (domain: string | null, title: string, user: string, pw: string) => JSON.stringify([domain ?? title, user, pw]);
  const seen = new Set(
    existing.filter((i) => !i.deletedAt && i.secrets?.fields.password)
      .map((i) => sig(i.urls[0] ? domainOf(i.urls[0]) : null, i.title, i.username, i.secrets!.fields.password)),
  );
  const out: ImportResult = { items: [], duplicates: 0, skipped: 0 };
  for (const r of rows) {
    const get = (k: string) => (at[k] >= 0 ? (r[at[k]] ?? '').trim() : '');
    // 密码首尾的空格可能是密码的一部分，不能裁剪
    const password = r[at.password] ?? '';
    const [url, username] = [get('url'), get('username')];
    if (!password && !username) { out.skipped++; continue; }
    const domain = url ? domainOf(url) : null;
    const title = get('title') || domain || '未命名';
    const s = sig(domain, title, username, password);
    if (seen.has(s)) { out.duplicates++; continue; }
    seen.add(s);
    const fields: Record<string, string> = {};
    if (password) fields.password = password;
    if (get('totp')) fields.totp = get('totp');
    out.items.push(newItem('login', {
      title, username, urls: url ? [url] : [], note: get('note'), category: url ? guessCategory(url) : 'other',
      tags: get('folder') ? [get('folder')] : [], secrets: { fields, history: [] }, hasTotp: Boolean(fields.totp),
      strength: password ? strengthOf(password, [username]) : null, pwChangedAt: null,
    }));
  }
  return out;
}

export function exportCsv(rows: { item: Item; fields: Record<string, string> }[]): string {
  return toCsv([
    ['name', 'url', 'username', 'password', 'note', 'totp'],
    ...rows.filter((r) => r.item.type === 'login').map(({ item, fields }) => [
      item.title, item.urls[0] ?? '', item.username, fields.password ?? '', item.note, fields.totp ?? '',
    ]),
  ]);
}
