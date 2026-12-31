import {
  CATEGORY_LABEL, type Item, ROLE_LABEL, SECRET_LABEL, STRENGTH_LABEL, type Secrets, TRASH_DAYS, TYPE_LABEL, type ItemType, dependentsOf, newItem, parseTotp, totp,
} from '@yuepu/core';
import { ArrowLeft, CreditCard, FileKey, Fingerprint, GitFork, IdCard, KeyRound, Lock, NotebookText, Pencil, Phone, Plus, RotateCcw, Search, Star, Trash2, Wifi } from 'lucide-react';
import { type ComponentType, useDeferredValue, useEffect, useMemo, useState } from 'react';
import { useApp } from './app.tsx';
import { Editor } from './editor.tsx';
import { CLIP_SECONDS } from './platform.ts';
import { go } from './shell.tsx';
import { Button, CopyButton, Dialog, Empty, Meter, SecretText, daysUntil, fmtDate, fmtTime } from './ui.tsx';

export const ICON: Record<ItemType, ComponentType> = {
  login: KeyRound, phone: Phone, card: CreditCard, identity: IdCard, wifi: Wifi, license: FileKey, note: NotebookText, plan: GitFork,
};
export const USER_LABEL: Partial<Record<ItemType, string>> = { login: '用户名', phone: '号码', card: '持卡人', identity: '姓名', license: '授权邮箱' };

function loginHint(i: Item, items: Item[]): string {
  const l = i.links.find((x) => x.role === 'code' || x.role === 'oauth');
  const t = l && items.find((x) => x.id === l.to);
  return t ? `${l.role === 'code' ? '验证码' : '授权'}登录：${t.title}` : '';
}

type Filter = 'all' | 'fav' | 'trash' | ItemType;
const PAGE = 200;

export function Items({ id }: { id: string | null }) {
  const { items, vault, toast } = useApp();
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [tag, setTag] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const [editing, setEditing] = useState<Item | null>(null);
  const [adding, setAdding] = useState(false);
  const query = useDeferredValue(q.trim().toLowerCase());

  const base = useMemo(() => items.filter((i) => i.type !== 'plan'), [items]);
  const tags = useMemo(() => [...new Set(base.filter((i) => !i.deletedAt).flatMap((i) => i.tags))].sort((a, b) => a.localeCompare(b, 'zh')), [base]);
  const shown = useMemo(() => {
    const words = query.split(/\s+/).filter(Boolean);
    return base.filter((i) => {
      if (filter === 'trash' ? !i.deletedAt : i.deletedAt) return false;
      if (filter === 'fav' && !i.fav) return false;
      if (filter !== 'all' && filter !== 'fav' && filter !== 'trash' && i.type !== filter) return false;
      if (tag && !i.tags.includes(tag)) return false;
      if (!words.length) return true;
      const hay = [i.title, i.username, i.note, ...i.urls, ...i.tags, CATEGORY_LABEL[i.category]].join('\n').toLowerCase();
      return words.every((w) => hay.includes(w));
    }).sort((a, b) => Number(b.fav) - Number(a.fav) || a.title.localeCompare(b.title, 'zh'));
  }, [base, filter, tag, query]);
  const current = id ? items.find((i) => i.id === id) ?? null : null;
  const used = useMemo(() => new Set(base.filter((i) => !i.deletedAt).map((i) => i.type)), [base]);

  return (
    <main className={`split ${current ? 'has-detail' : ''}`}>
      <section className="list" aria-label="条目列表">
        <div className="toolbar">
          <div className="search"><Search /><input id="search" type="search" aria-label="搜索" placeholder="搜索名称、用户名、网址" value={q} onChange={(e) => { setQ(e.target.value); setLimit(PAGE); }} /></div>
          <Button primary onClick={() => setAdding(true)}><Plus />添加</Button>
        </div>
        <div className="chips">
          {([['all', '全部'], ['fav', '收藏'], ...(Object.keys(ICON) as ItemType[]).filter((t) => used.has(t)).map((t) => [t, TYPE_LABEL[t]]), ['trash', '回收站']] as [Filter, string][]).map(([k, l]) => (
            <button key={k} aria-pressed={filter === k} onClick={() => { setFilter(k); setLimit(PAGE); }}>{l}</button>
          ))}
          {tags.length > 0 && <select aria-label="标签" value={tag} onChange={(e) => setTag(e.target.value)}><option value="">全部标签</option>{tags.map((t) => <option key={t}>{t}</option>)}</select>}
        </div>
        {filter === 'trash' && shown.length > 0 && <p className="notice">{TRASH_DAYS} 天后自动彻底删除。<button className="link" onClick={() => { if (confirm(`彻底删除回收站里的 ${shown.length} 条？无法恢复。`)) void vault.emptyTrash(); }}>现在清空</button></p>}
        <ul className="rows">
          {shown.slice(0, limit).map((i) => {
            const Icon = ICON[i.type];
            return (
              <li key={i.id}><a href={`#/items/${i.id}`} aria-current={i.id === id ? 'true' : undefined}>
                <span className={`glyph ${i.level}`}><Icon /></span>
                <span className="who"><b>{i.title || '未命名'}</b><small>{i.username || loginHint(i, items) || TYPE_LABEL[i.type]}</small></span>
                {i.conflicts.length > 0 && <em className="tag warn">待选择</em>}
                {i.fav && <Star className="star" aria-label="已收藏" />}
              </a></li>
            );
          })}
        </ul>
        {shown.length > limit && <Button className="full" onClick={() => setLimit(limit + PAGE)}>再显示 {Math.min(PAGE, shown.length - limit)} 条（共 {shown.length} 条）</Button>}
        {!shown.length && (base.some((i) => !i.deletedAt) || filter === 'trash'
          ? <Empty title={filter === 'trash' ? '回收站是空的' : '没有符合的条目'} />
          : <Empty title="还没有账号"><p>建议先添加你的手机号和常用邮箱，之后记账号时就能选“用哪个登录”。</p><div className="row center"><Button primary onClick={() => setEditing(newItem('phone', { title: '我的手机号' }))}>添加手机号</Button><Button onClick={() => go('/settings')}>从浏览器导入</Button></div></Empty>)}
      </section>
      <section className="detail" aria-label="条目详情">
        {current ? <Detail key={current.id} item={current} onEdit={setEditing} /> : <Empty title={shown.length ? '选一条查看' : ''} />}
      </section>
      {adding && (
        <Dialog title="添加什么？" onClose={() => setAdding(false)}>
          <div className="types">{(Object.keys(ICON) as ItemType[]).filter((t) => t !== 'plan').map((t) => { const Icon = ICON[t]; return <button key={t} onClick={() => { setAdding(false); setEditing(newItem(t, { category: t === 'card' ? 'payment' : 'other', level: t === 'card' || t === 'identity' ? 'important' : 'normal' })); }}><Icon /><span>{TYPE_LABEL[t]}</span></button>; })}</div>
        </Dialog>
      )}
      {editing && <Editor item={editing} onClose={(saved) => { setEditing(null); if (saved) { go(`/items/${saved.id}`); toast('已保存'); } }} />}
    </main>
  );
}

function useSecrets(item: Item) {
  const { secretsOf } = useApp();
  const [opened, setOpened] = useState<{ from: string | null; value: Secrets } | null>(null);
  // 封存内容更新后（改过密码或同步来了新的），之前打开的那份就不能再显示
  const value = item.secrets ?? (opened && opened.from === item.sealed ? opened.value : null);
  useEffect(() => {
    if (!opened || item.secrets) return;
    const t = setTimeout(() => setOpened(null), 60_000);
    return () => clearTimeout(t);
  }, [opened, item.secrets]);
  const open = async (): Promise<Secrets | null> => {
    if (value) return value;
    const s = await secretsOf(item);
    if (s) setOpened({ from: item.sealed, value: s });
    return s;
  };
  return { value, open };
}

function Detail({ item, onEdit }: { item: Item; onEdit(i: Item): void }) {
  const { items, vault, toast } = useApp();
  const { value: secrets, open } = useSecrets(item);
  const deps = useMemo(() => dependentsOf(items, item.id), [items, item.id]);
  const Icon = ICON[item.type];
  const copied = (tail = false) => toast(tail && item.tail ? `已复制，还要补上最后 ${item.tail.missing} 位${item.tail.hint ? `（${item.tail.hint}）` : ''}` : `已复制，${CLIP_SECONDS} 秒后清空剪贴板`);
  const keys = Object.keys(secrets?.fields ?? {}).filter((k) => k !== 'totp' && secrets!.fields[k]);

  return (
    <article>
      <header className="head">
        <button className="icon back" aria-label="返回列表" onClick={() => go('/items')}><ArrowLeft /></button>
        <span className={`glyph big ${item.level}`}><Icon /></span>
        <div><h1>{item.title || '未命名'}</h1><p className="muted">{TYPE_LABEL[item.type]}{item.type === 'login' && ` · ${CATEGORY_LABEL[item.category]}`}{item.level === 'important' && ' · 重要'}</p></div>
        {!item.deletedAt && <>
          <button className="icon" aria-label={item.fav ? '取消收藏' : '收藏'} aria-pressed={item.fav} onClick={() => void vault.save({ ...item, fav: !item.fav })}><Star className={item.fav ? 'star' : ''} /></button>
          <Button onClick={() => onEdit(item)}><Pencil />编辑</Button>
        </>}
      </header>

      {item.deletedAt && <div className="notice"><p>在回收站里，{fmtDate(item.deletedAt + TRASH_DAYS * 86_400_000)}后彻底删除。</p><div className="row">
        <Button onClick={() => void vault.restore(item)}><RotateCcw />恢复</Button>
        <Button danger onClick={() => { if (confirm(`彻底删除“${item.title}”？无法恢复。`)) void vault.purge([item.id]).then(() => go('/items')); }}><Trash2 />彻底删除</Button></div></div>}

      {item.conflicts.map((c) => <ConflictCard key={c.id} item={item} c={c} />)}

      <dl className="facts">
        {item.username && <Row label={USER_LABEL[item.type] ?? '用户名'} actions={<CopyButton get={() => item.username} onCopied={() => toast('已复制')} />}>{item.username}</Row>}
        {!secrets && <Row label="保密内容"><Button onClick={() => void open()}><Lock />输入主密码查看</Button></Row>}
        {keys.map((k) => <SecretRow key={k} label={SECRET_LABEL[k] ?? k} value={secrets!.fields[k]} onCopied={() => copied(k === 'password')} plain={k === 'content'} />)}
        {item.tail && <Row label="留了一截">缺最后 {item.tail.missing} 位{item.tail.hint && `，提示：${item.tail.hint}`}</Row>}
        {item.strength !== null && item.type !== 'wifi' && <Row label="强度"><Meter score={item.strength} label={STRENGTH_LABEL[item.strength]} /></Row>}
        {secrets?.fields.totp && <TotpRow text={secrets.fields.totp} onCopied={() => toast('已复制')} />}
        {item.urls.length > 0 && <Row label="网址">{item.urls.map((u) => <Url key={u} url={u} />)}</Row>}
        {item.links.length > 0 && <Row label="怎么登录">{item.links.map((l) => {
          const t = items.find((x) => x.id === l.to);
          return <a key={l.to + l.role} className="tie" href={`#/items/${l.to}`}><i />{t?.title ?? '（已不在）'}<small>{ROLE_LABEL[l.role]}</small></a>;
        })}</Row>}
        {deps.length > 0 && <Row label="谁靠它登录" actions={<a className="btn" href={`#/relations/${item.id}`}><GitFork />看关系</a>}>{deps.length} 个账号</Row>}
        {item.expires.map((e) => { const d = daysUntil(e.date); return <Row key={e.id} label={e.label || '到期'}>{e.date}<small className={d <= e.remindDays ? 'warn-text' : 'muted'}>{d < 0 ? `已过期 ${-d} 天` : d === 0 ? '今天到期' : `还有 ${d} 天`}</small></Row>; })}
        {item.tags.length > 0 && <Row label="标签">{item.tags.map((t) => <em className="tag" key={t}>{t}</em>)}</Row>}
        {item.note && <Row label="备注"><p className="pre">{item.note}</p></Row>}
      </dl>
      {secrets && secrets.history.length > 0 && (
        <details><summary>用过的密码（{secrets.history.length}）</summary><dl className="facts">{secrets.history.map((h) => <SecretRow key={h.at} label={`${fmtDate(h.at)}换下`} value={h.value} onCopied={() => copied()} />)}</dl></details>
      )}
      <footer className="muted">最后修改 {fmtTime(item.updatedAt)}{item.updatedBy && ` · ${item.updatedBy}`}
        {!item.deletedAt && <button className="link danger" onClick={() => { const n = deps.length; if (n && !confirm(`有 ${n} 个账号靠它登录，确定删除？`)) return; void vault.trash(item).then((t) => toast('已移到回收站', { label: '撤销', run: () => void vault.restore(t) })); go('/items'); }}>删除</button>}
      </footer>
    </article>
  );
}

const Row = ({ label, children, actions }: { label: string; children: React.ReactNode; actions?: React.ReactNode }) => (
  <div><dt>{label}</dt><dd><div className="val">{children}</div>{actions && <div className="acts">{actions}</div>}</dd></div>
);

/** 只有 http(s) 才做成可点的链接，防止导入的数据里夹带脚本地址 */
function Url({ url }: { url: string }) {
  const href = /^https?:\/\//i.test(url) ? url : /^[\w.-]+\.[a-z]{2,}(\/|$)/i.test(url) ? `https://${url}` : null;
  return href ? <a href={href} target="_blank" rel="noopener noreferrer">{url}</a> : <span>{url}</span>;
}

function SecretRow({ label, value, onCopied, plain }: { label: string; value: string; onCopied(): void; plain?: boolean }) {
  const [show, setShow] = useState(false);
  return (
    <Row label={label} actions={<CopyButton secret get={() => value} label={`复制${label}`} onCopied={onCopied} />}>
      <button type="button" className="reveal" aria-label={show ? `隐藏${label}` : `显示${label}`} onClick={() => setShow(!show)}>
        {show ? (plain ? <span className="pre">{value}</span> : <SecretText value={value} />) : <span className="dots">••••••••••</span>}
      </button>
    </Row>
  );
}

function TotpRow({ text, onCopied }: { text: string; onCopied(): void }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const cfg = useMemo(() => { try { return parseTotp(text); } catch { return null; } }, [text]);
  if (!cfg) return <Row label="验证码"><span className="warn-text">密钥格式不对，请重新填写</span></Row>;
  const { code, remaining } = totp(cfg, now);
  return <Row label="验证码" actions={<CopyButton secret get={() => totp(cfg).code} label="复制验证码" onCopied={onCopied} />}><code className="totp">{code.slice(0, code.length / 2)} {code.slice(code.length / 2)}</code><small className={remaining <= 5 ? 'warn-text' : 'muted'}>{remaining} 秒</small></Row>;
}

const FIELD_LABEL: Record<string, string> = { title: '名称', username: '用户名', note: '备注', sealed: '保密内容' };

function ConflictCard({ item, c }: { item: Item; c: Item['conflicts'][number] }) {
  const { vault, askMaster, toast } = useApp();
  const secret = c.field.startsWith('secrets.');
  const label = secret ? SECRET_LABEL[c.field.slice(8)] ?? c.field.slice(8) : FIELD_LABEL[c.field] ?? c.field;
  const now = secret ? item.secrets?.fields[c.field.slice(8)] : c.field === 'sealed' ? null : String((item as unknown as Record<string, unknown>)[c.field] ?? '');
  const [pair, setPair] = useState<[string, string] | null>(null);
  const peek = async () => {
    const p = await askMaster('查看两份保密内容的差别');
    if (p === null) return;
    await vault.withMaster(p, (open) => {
      const f = (s: Secrets) => Object.entries(s.fields).map(([k, v]) => `${SECRET_LABEL[k] ?? k}：${v}`).join('\n');
      setPair([f(open(item)), f(open(item, c.value as string))]);
    });
  };
  const choose = (take: boolean) => vault.resolveConflict(item, c, take).then(() => toast(take ? '已换成另一份' : '已保留现在这份'), (e: Error) => toast(e.message));
  return (
    <div className="conflict">
      <h2>“{label}”在两台设备上都改过，留哪一份？</h2>
      {c.field === 'sealed' && !pair && <Button onClick={() => void peek()}><Fingerprint />输入主密码比较</Button>}
      <div className="pair">
        <div><small>现在用的（{item.updatedBy || '本机'}）</small><p className="pre mono">{pair?.[0] ?? now ?? '••••••'}</p><Button onClick={() => void choose(false)}>留这份</Button></div>
        <div><small>{c.device || '另一台设备'}，{fmtTime(c.at)}</small><p className="pre mono">{pair?.[1] ?? (c.field === 'sealed' ? '••••••' : String(c.value))}</p><Button onClick={() => void choose(true)}>换成这份</Button></div>
      </div>
    </div>
  );
}
