import { type Item, type Joining, type LocalMeta, Vault, beginJoin, domainOf, ready } from '@yuepu/core';
import { ExternalLink, Lock, Search } from 'lucide-react';
import { StrictMode, useCallback, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AppProvider, useAlive, useApp, useTask } from '../../web/src/app.tsx';
import { Generator } from '../../web/src/generator.tsx';
import { guessDeviceName } from '../../web/src/platform.ts';
import { IdbStorage } from '../../web/src/storage.ts';
import { Button, CopyButton, ErrorText, PasswordInput } from '../../web/src/ui.tsx';
import '../../web/src/style.css';
import './popup.css';
import { fillPage } from './fill.ts';
import { forget, recall, remember, touch } from './session.ts';

const storage = new IdbStorage();
const minutes = () => { try { return (JSON.parse(localStorage.getItem('yuepu.prefs') ?? '{}').lockMinutes as number | undefined) ?? 15; } catch { return 15; } };

function Root() {
  const [meta, setMeta] = useState<LocalMeta | null | undefined>(undefined);
  const [vault, setVault] = useState<Vault | null>(null);
  useEffect(() => {
    void (async () => {
      await ready();
      const [m, key] = [await storage.loadMeta(), await recall()];
      if (m && key) {
        try { setVault(await Vault.unlockWithKey(storage, key)); void touch(minutes()); } catch { await forget(); }
      }
      setMeta(m);
    })();
  }, []);
  const open = async (v: Vault) => { await remember(v.exportKeyForBiometrics(), minutes()); setVault(v); };
  const lock = useCallback(() => { void forget(); setVault((v) => { v?.lock(); return null; }); void storage.loadMeta().then(setMeta); }, []);
  if (vault) return <AppProvider vault={vault} onLock={lock}><Home /></AppProvider>;
  if (meta === undefined) return <main className="popup" />;
  return <main className="popup">{meta ? <Unlock onOpen={open} /> : <Join onOpen={open} />}</main>;
}

function Unlock({ onOpen }: { onOpen(v: Vault): Promise<void> }) {
  const [pw, setPw] = useState('');
  const { busy, error, run } = useTask();
  return (
    <form onSubmit={(e) => { e.preventDefault(); void run(async () => onOpen(await Vault.unlock(storage, pw))); }}>
      <h1>解锁钥谱</h1>
      <PasswordInput id="popup-password" label="主密码" value={pw} onChange={setPw} autoFocus autoComplete="current-password" />
      <ErrorText>{error}</ErrorText><Button primary busy={busy} disabled={!pw} className="full">解锁</Button>
    </form>
  );
}

function Join({ onOpen }: { onOpen(v: Vault): Promise<void> }) {
  const [text, setText] = useState('');
  const [joining, setJoining] = useState<Joining | null>(null);
  const [pw, setPw] = useState('');
  const { busy, error, run } = useTask();
  return (
    <form onSubmit={(e) => {
      e.preventDefault();
      void run(async () => {
        const j = joining ?? (await beginJoin(text));
        setJoining(j); // 配对码只能用一次，先记住，主密码输错才能重试
        await onOpen(await j.finish(storage, pw, await guessDeviceName()));
      });
    }}>
      <h1>连接钥谱</h1>
      <p className="muted">在电脑端或网页端打开“设置 → 添加设备”，复制配对码粘贴到这里。</p>
      {!joining && <div className="field"><label htmlFor="popup-pair">配对码</label><textarea id="popup-pair" rows={3} value={text} onChange={(e) => setText(e.target.value)} placeholder="yuepu:pair:…" /></div>}
      <PasswordInput id="popup-password" label="主密码" value={pw} onChange={setPw} autoComplete="current-password" />
      <ErrorText>{error}</ErrorText><Button primary busy={busy} disabled={!pw || (!joining && !text.trim())} className="full">连接</Button>
    </form>
  );
}

function Home() {
  const { vault, lock, secretsOf, toast } = useApp();
  const alive = useAlive();
  const [tab, setTab] = useState<{ id: number; domain: string | null } | null>(null);
  const [q, setQ] = useState('');
  const [gen, setGen] = useState(false);
  useEffect(() => {
    void chrome.tabs.query({ active: true, currentWindow: true }).then(([t]) => {
      const web = t?.url && /^https?:/.test(t.url);
      if (t?.id !== undefined) setTab({ id: t.id, domain: web ? domainOf(t.url!) : null });
    });
  }, []);
  const logins = useMemo(() => alive.filter((i) => i.type === 'login').sort((a, b) => a.title.localeCompare(b.title, 'zh')), [alive]);
  const domains = (i: Item) => i.urls.map(domainOf).filter((d): d is string => Boolean(d));
  const here = tab?.domain ? logins.filter((i) => domains(i).includes(tab.domain!)) : [];
  const word = q.trim().toLowerCase();
  const found = word ? logins.filter((i) => `${i.title}\n${i.username}\n${i.urls.join('\n')}`.toLowerCase().includes(word)).slice(0, 30) : here;

  const fill = async (i: Item) => {
    const s = await secretsOf(i);
    if (!s || !tab) return;
    const [r] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: fillPage, args: [i.username, s.fields.password ?? '', domains(i)] }).catch(() => []);
    if (r?.result === 'ok') { if (i.tail) toast(`还差最后 ${i.tail.missing} 位，请自己补上${i.tail.hint ? `（${i.tail.hint}）` : ''}`); else window.close(); }
    else toast(r?.result === 'user-only' ? '只填了用户名，这一页没有密码框' : r?.result === 'wrong-site' ? '网址对不上，没有填' : '这一页没有找到登录框');
  };
  const row = (i: Item) => (
    <li key={i.id}><span className="who"><b>{i.title}</b><small>{i.username || '没有用户名'}</small></span>
      {tab?.domain && domains(i).includes(tab.domain) && <Button primary onClick={() => void fill(i)}>填充</Button>}
      <CopyButton label="复制密码" secret get={async () => (await secretsOf(i))?.fields.password ?? null} onCopied={() => toast(i.tail ? `已复制，还差最后 ${i.tail.missing} 位` : '已复制密码')} /></li>
  );
  return (
    <main className="popup">
      <div className="inline"><div className="search"><Search /><input id="popup-search" type="search" aria-label="搜索" placeholder="搜索账号" value={q} onChange={(e) => setQ(e.target.value)} autoFocus /></div>
        <button className="icon" aria-label="锁定" onClick={lock}><Lock /></button></div>
      {gen ? <Generator /> : <>
        <h2>{word ? `找到 ${found.length} 个` : tab?.domain ? `${tab.domain} 的账号` : '这一页不能填充'}</h2>
        <ul className="hits">{found.map(row)}</ul>
        {!found.length && <p className="muted">{word ? '没有符合的账号。' : tab?.domain ? '没有登记过这个网址的账号。请核对网址是不是仿冒的，或搜索后手动复制。' : '搜索账号可以复制密码。'}</p>}
      </>}
      <footer><button className="link" onClick={() => setGen(!gen)}>{gen ? '返回' : '生成密码'}</button>{vault.serverUrl && <button className="link" onClick={() => void chrome.tabs.create({ url: vault.serverUrl! })}><ExternalLink />打开网页端</button>}</footer>
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><Root /></StrictMode>);
