/** 全局状态：当前保险库、同步状态、提示条、主密码确认框。 */
import { type FillEntry, native } from './platform.ts';
import { type Item, type Secrets, type SyncReport, RemoteError, Vault, domainOf } from '@yuepu/core';
import { type ReactNode, createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Button, Dialog, ErrorText, PasswordInput } from './ui.tsx';

export interface Prefs {
  lockMinutes: number;
  biometric: boolean;
  autofill: boolean;
}
const PREFS_KEY = 'yuepu.prefs';
export const loadPrefs = (): Prefs => {
  const d: Prefs = { lockMinutes: 5, biometric: false, autofill: false };
  try { return { ...d, ...JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') }; } catch { return d; }
};
export const savePrefs = (p: Prefs): void => localStorage.setItem(PREFS_KEY, JSON.stringify(p));

export type SyncState = { state: 'off' | 'idle' | 'busy' | 'error'; at: number | null; message: string };

interface Ctx {
  vault: Vault;
  items: Item[];
  /** 弹框要主密码；取消时返回 null。密码验证通过才会返回 */
  askMaster(reason: string): Promise<string | null>;
  /** 取得保密字段：普通条目直接给，重要条目先要主密码 */
  secretsOf(item: Item): Promise<Secrets | null>;
  toast(text: string, action?: { label: string; run(): void }): void;
  sync: SyncState;
  syncNow(): Promise<void>;
  prefs: Prefs;
  setPrefs(p: Partial<Prefs>): void;
  lock(): void;
}
const AppCtx = createContext<Ctx | null>(null);
export const useApp = (): Ctx => useContext(AppCtx)!;
export const useAlive = (): Item[] => {
  const { items } = useApp();
  return useMemo(() => items.filter((i) => !i.deletedAt && i.type !== 'plan'), [items]);
};

export function toFillEntries(items: Item[]): FillEntry[] {
  return items
    .filter((i) => i.type === 'login' && !i.deletedAt && i.secrets?.fields.password)
    .map((i) => ({
      id: i.id, title: i.title, username: i.username, password: i.secrets!.fields.password, missing: i.tail?.missing ?? 0,
      domains: [...new Set(i.urls.map(domainOf).filter((d): d is string => Boolean(d)))],
    }));
}

export function AppProvider({ vault, onLock, children }: { vault: Vault; onLock(): void; children: ReactNode }) {
  const items = useSyncExternalStore(useCallback((f) => vault.subscribe(f), [vault]), () => vault.all());
  const [prefs, setPrefsState] = useState(loadPrefs);
  const [note, setNote] = useState<{ text: string; action?: { label: string; run(): void } } | null>(null);
  const noteTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [ask, setAsk] = useState<{ reason: string; done(p: string | null): void } | null>(null);
  const [sync, setSync] = useState<SyncState>({ state: vault.serverUrl ? 'idle' : 'off', at: null, message: '' });

  const toast = useCallback<Ctx['toast']>((text, action) => {
    clearTimeout(noteTimer.current);
    setNote({ text, action });
    noteTimer.current = setTimeout(() => setNote(null), action ? 7000 : 3500);
  }, []);
  const askMaster = useCallback((reason: string) => new Promise<string | null>((done) => setAsk({ reason, done })), []);
  const secretsOf = useCallback(async (item: Item) => {
    if (item.secrets) return item.secrets;
    const p = await askMaster(`“${item.title}”是重要内容`);
    return p === null ? null : vault.reveal(item, p);
  }, [askMaster, vault]);

  const setPrefs = useCallback((p: Partial<Prefs>) => setPrefsState((old) => {
    const next = { ...old, ...p };
    savePrefs(next);
    return next;
  }), []);

  const syncNow = useCallback(async () => {
    if (!vault.serverUrl || vault.locked) return setSync({ state: 'off', at: null, message: '' });
    setSync((s) => ({ ...s, state: 'busy' }));
    try {
      const r: SyncReport = await vault.sync();
      setSync({ state: 'idle', at: Date.now(), message: '' });
      if (r.headerReplaced) toast('另一台设备也改过主密码或应急信封，已以那边的为准');
      else if (r.conflicts) toast(`${r.conflicts} 处两边都改过，已各留一份，请到条目里选择`);
      else if (r.rollbacks) toast(`服务器上有 ${r.rollbacks} 条过时数据，已用本机的新版本更正`);
      else if (r.unreadable) toast(`有 ${r.unreadable} 条同步数据无法解密，已跳过`);
    } catch (e) {
      if (vault.locked) return;
      const gone = e instanceof RemoteError && e.status === 401;
      setSync((s) => ({ ...s, state: 'error', message: gone ? '这台设备已被移除，需要重新配对' : (e as Error).message }));
    }
  }, [vault, toast]);

  // 改动后稍等片刻再同步；页面在前台时每 30 秒核对一次；回到前台时立即核对
  const pending = vault.pending;
  useEffect(() => {
    if (!pending || !vault.serverUrl) return;
    const t = setTimeout(() => void syncNow(), 1200);
    return () => clearTimeout(t);
  }, [items, pending, vault, syncNow]);
  useEffect(() => {
    void syncNow();
    const tick = () => { if (!document.hidden) void syncNow(); };
    const t = setInterval(tick, 30_000);
    document.addEventListener('visibilitychange', tick);
    window.addEventListener('online', tick);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', tick); window.removeEventListener('online', tick); };
  }, [syncNow]);

  // 自动锁定按真实时间差判断：电脑睡眠、页面被挂起后醒来也能立刻锁上
  useEffect(() => {
    if (!prefs.lockMinutes) return;
    let last = Date.now();
    const check = () => { if (Date.now() - last > prefs.lockMinutes * 60_000) onLock(); };
    const touch = () => { check(); last = Date.now(); };
    const evs = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const;
    evs.forEach((e) => window.addEventListener(e, touch, { passive: true, capture: true }));
    document.addEventListener('visibilitychange', check);
    const t = setInterval(check, 5000);
    return () => { evs.forEach((e) => window.removeEventListener(e, touch, { capture: true })); document.removeEventListener('visibilitychange', check); clearInterval(t); };
  }, [prefs.lockMinutes, onLock]);

  // 安卓自动填充读的是另一份由系统密钥保护的副本，只含普通级别
  useEffect(() => {
    if (!native || !prefs.autofill) return;
    const t = setTimeout(() => void native!.autofillSync({ entries: JSON.stringify(toFillEntries(items)) }).catch(() => undefined), 800);
    return () => clearTimeout(t);
  }, [items, prefs.autofill]);

  const value = useMemo<Ctx>(() => ({ vault, items, askMaster, secretsOf, toast, sync, syncNow, prefs, setPrefs, lock: onLock }),
    [vault, items, askMaster, secretsOf, toast, sync, syncNow, prefs, setPrefs, onLock]);
  return (
    <AppCtx value={value}>
      {children}
      {ask && <MasterDialog reason={ask.reason} vault={vault} onDone={(p) => { ask.done(p); setAsk(null); }} />}
      <div className="toasts" role="status">
        {note && <div className="toast"><span>{note.text}</span>{note.action && <button onClick={() => { note.action!.run(); setNote(null); }}>{note.action.label}</button>}</div>}
      </div>
    </AppCtx>
  );
}

function MasterDialog({ reason, vault, onDone }: { reason: string; vault: Vault; onDone(p: string | null): void }) {
  const [pw, setPw] = useState('');
  const { busy, error, run } = useTask();
  return (
    <Dialog title="请再输一次主密码" onClose={() => onDone(null)}>
      <form onSubmit={(e) => { e.preventDefault(); void run(async () => { await vault.withMaster(pw, () => undefined); onDone(pw); }); }}>
        <p className="muted">{reason}</p>
        <PasswordInput id="master-again" label="主密码" value={pw} onChange={setPw} autoFocus autoComplete="current-password" />
        <ErrorText>{error}</ErrorText>
        <div className="row end"><Button type="button" onClick={() => onDone(null)}>取消</Button><Button primary busy={busy} disabled={!pw}>确认</Button></div>
      </form>
    </Dialog>
  );
}

/** 让出一帧，先把“处理中”画出来，再做会卡住界面的密钥派生 */
export const nextPaint = () => new Promise<void>((r) => requestAnimationFrame(() => setTimeout(r, 0)));

export function useTask() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = useCallback(async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    await nextPaint();
    try { await fn(); return true; } catch (e) { setError((e as Error).message || '出错了'); return false; } finally { setBusy(false); }
  }, []);
  return { busy, error, setError, run };
}
