import type { VaultStorage } from '@yuepu/core';
import { AlarmClock, CloudOff, GitFork, KeyRound, Lock, RefreshCw, Settings as Gear, ShieldCheck, Sparkles, TriangleAlert } from 'lucide-react';
import { type ComponentType, useEffect, useMemo, useState } from 'react';
import { useAlive, useApp } from './app.tsx';
import { Generator } from './generator.tsx';
import { Items } from './items.tsx';
import { Relations } from './relations.tsx';
import { Reminders, Safety } from './safety.tsx';
import { Settings } from './settings.tsx';
import { daysUntil } from './ui.tsx';

/** 地址里只放页面名和随机编号，不放标题等内容 */
export const go = (path: string): void => { location.hash = path; };
export function useRoute(): string[] {
  const read = () => location.hash.replace(/^#?\/?/, '').split('/').filter(Boolean);
  const [r, set] = useState(read);
  useEffect(() => {
    const f = () => set(read());
    window.addEventListener('hashchange', f);
    return () => window.removeEventListener('hashchange', f);
  }, []);
  return r;
}

const NAV: [string, string, ComponentType][] = [
  ['items', '账号', KeyRound], ['relations', '关系', GitFork], ['safety', '安全', ShieldCheck], ['reminders', '到期', AlarmClock], ['generator', '生成', Sparkles], ['settings', '设置', Gear],
];

export function Shell({ storage, onErased }: { storage: VaultStorage; onErased(): void }) {
  const { lock, sync, syncNow } = useApp();
  const route = useRoute();
  const page = NAV.some(([k]) => k === route[0]) ? route[0] : 'items';
  const alive = useAlive();
  const due = useMemo(() => alive.reduce((n, i) => n + i.expires.filter((e) => daysUntil(e.date) <= e.remindDays).length, 0), [alive]);
  return (
    <div className="shell">
      <nav aria-label="主菜单">
        <h1>钥谱</h1>
        {NAV.map(([k, label, Icon]) => (
          <a key={k} href={`#/${k}`} aria-current={page === k ? 'page' : undefined}><Icon /><span>{label}</span>{k === 'reminders' && due > 0 && <b className="badge">{due}</b>}</a>
        ))}
        <div className="foot">
          {sync.state === 'off' ? <button onClick={() => go('/settings')}><CloudOff /><span>只存在本机</span></button>
            : <button onClick={() => void syncNow()} title={sync.message}>{sync.state === 'error' ? <TriangleAlert /> : <RefreshCw className={sync.state === 'busy' ? 'spinning' : ''} />}
              <span>{sync.state === 'busy' ? '正在同步' : sync.state === 'error' ? '同步出错' : '已同步'}</span></button>}
          <button onClick={lock}><Lock /><span>锁定</span></button>
        </div>
      </nav>
      <div className="page">
        {sync.state === 'error' && <p className="notice bar" role="status">同步出错：{sync.message}。本机的改动都在，恢复后会自动补传。</p>}
        {page === 'items' && <Items id={route[1] ?? null} />}
        {page === 'relations' && <Relations id={route[1] ?? null} />}
        {page === 'safety' && <Safety />}
        {page === 'reminders' && <Reminders />}
        {page === 'generator' && <main className="single"><h1>生成密码</h1><Generator /></main>}
        {page === 'settings' && <Settings storage={storage} onErased={onErased} />}
      </div>
    </div>
  );
}
