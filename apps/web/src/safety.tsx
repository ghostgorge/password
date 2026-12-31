import { type Issue, type IssueKind, type Item, type Secrets, breachCount, checkHealth } from '@yuepu/core';
import { useMemo, useState } from 'react';
import { useAlive, useApp, useTask } from './app.tsx';
import { Button, Empty, ErrorText, daysUntil } from './ui.tsx';

const KINDS: [IssueKind, string, string][] = [
  ['breached', '已经泄露', '这些密码出现在公开的泄露数据里，请尽快更换。'],
  ['reused', '重复使用', '一个网站泄露，其他用同样密码的账号也会被试开。'],
  ['weak', '太弱', '容易被猜到。'],
  ['no-2fa', '没有二次验证', '支付和邮箱账号建议开启。'],
  ['http', '网址不加密', '在这种页面上输入密码可能被旁人看到。'],
];

export function Safety() {
  const { vault, askMaster } = useApp();
  const alive = useAlive();
  const [opened, setOpened] = useState<Map<string, Secrets>>(new Map());
  const [breached, setBreached] = useState<Map<string, number> | null>(null);
  const [progress, setProgress] = useState('');
  const { busy, error, run } = useTask();
  const secretsOf = (i: Item) => i.secrets ?? opened.get(i.id) ?? null;
  const health = useMemo(() => checkHealth(alive, (i) => i.secrets ?? opened.get(i.id) ?? null), [alive, opened]);
  const issues: Issue[] = [...(breached ? [...breached].map(([id, n]) => ({ kind: 'breached' as const, items: [id], detail: `见于 ${n.toLocaleString('zh-CN')} 次泄露` })) : []), ...health.issues];
  const bad = new Set(issues.flatMap((i) => i.items)).size;
  const title = (id: string) => alive.find((i) => i.id === id)?.title ?? '';

  const includeImportant = async () => {
    const p = await askMaster('把重要账号也纳入检查');
    if (p === null) return;
    await vault.withMaster(p, (open) => setOpened(new Map(alive.filter((i) => i.sealed && i.type === 'login').map((i) => [i.id, open(i)]))));
  };
  const checkBreach = () => run(async () => {
    const todo = alive.filter((i) => i.type === 'login' && !i.tail && secretsOf(i)?.fields.password);
    const found = new Map<string, number>();
    const cache = new Map<string, number>();
    try {
      for (const [n, i] of todo.entries()) {
        setProgress(`正在检查 ${n + 1} / ${todo.length}`);
        const pw = secretsOf(i)!.fields.password;
        const c = cache.get(pw) ?? (await breachCount(pw).catch(() => { throw new Error('连不上泄露检测服务，请稍后再试'); }));
        cache.set(pw, c);
        if (c) found.set(i.id, c);
      }
      setBreached(found);
    } finally { setProgress(''); }
  });

  if (!health.checked) return <main className="single"><Empty title="还没有可以检查的账号" /></main>;
  return (
    <main className="single">
      <h1>{bad ? `${bad} 个账号需要处理` : '目前没有发现问题'}</h1>
      <p className="muted">共检查 {health.checked} 个账号{health.skipped > 0 && <>，其中 {health.skipped} 个重要账号没有比对是否重复。<button className="link" onClick={() => void includeImportant()}>输入主密码一起检查</button></>}</p>
      {KINDS.map(([k, label, why]) => {
        const rows = issues.filter((i) => i.kind === k);
        if (!rows.length) return null;
        return <section key={k} className={`issue ${k}`}><h2>{label}<b>{rows.length}</b></h2><p className="muted">{why}</p><ul>{rows.map((r) => <li key={r.items.join()}>{r.items.map((id) => <a key={id} href={`#/items/${id}`}>{title(id)}</a>)}{r.detail && <small>{r.detail}</small>}</li>)}</ul></section>;
      })}
      <section className="issue"><h2>查查是否已经泄露</h2>
        <p className="muted">会联网查询 Have I Been Pwned。只发送密码哈希的前 5 位，对方无法得知密码。用了“留一截”的账号不参与。</p>
        <ErrorText>{error}</ErrorText>
        {breached && !breached.size && <p className="good">没有在已知的泄露数据里发现你的密码。</p>}
        <Button busy={busy} onClick={() => void checkBreach()}>开始检查</Button>{progress && <span className="muted"> {progress}</span>}</section>
    </main>
  );
}

export function Reminders() {
  const alive = useAlive();
  const rows = useMemo(() => alive.flatMap((i) => i.expires.map((e) => ({ i, e, d: daysUntil(e.date) }))).sort((a, b) => a.d - b.d), [alive]);
  if (!rows.length) return <main className="single"><Empty title="还没有到期提醒"><p>编辑条目时可以添加到期日：会员续费、域名、护照、银行卡都可以。</p></Empty></main>;
  const due = rows.filter((r) => r.d <= r.e.remindDays);
  const later = rows.filter((r) => r.d > r.e.remindDays);
  const list = (rs: typeof rows) => <ul className="due">{rs.map(({ i, e, d }) => <li key={e.id}><a href={`#/items/${i.id}`}><strong className={d <= e.remindDays ? 'hot' : ''}>{Math.abs(d)}<small>天</small></strong><span><b>{i.title}</b><small>{e.label || '到期'} · {e.date}{d < 0 ? ' · 已过期' : ''}</small></span></a></li>)}</ul>;
  return <main className="single"><h1>{due.length ? `${due.length} 件事快到期了` : '近期没有要到期的'}</h1>{list(due)}{later.length > 0 && <><h2>以后的</h2>{list(later)}</>}<p className="muted">打开钥谱时会在菜单上显示数量，目前不会发系统通知。</p></main>;
}
