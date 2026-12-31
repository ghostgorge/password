import { type LocalMeta, Vault, ready } from '@yuepu/core';
import { StrictMode, useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AppProvider } from './app.tsx';
import { Gate, KeySheet } from './gate.tsx';
import { kind } from './platform.ts';
import { Shell } from './shell.tsx';
import { IdbStorage } from './storage.ts';
import './style.css';

const storage = new IdbStorage();
const channel = 'BroadcastChannel' in window ? new BroadcastChannel('yuepu') : null;

function Root() {
  const [meta, setMeta] = useState<LocalMeta | null | undefined>(undefined);
  const [vault, setVault] = useState<Vault | null>(null);
  const [fresh, setFresh] = useState(false);
  const [notice, setNotice] = useState('');

  const refresh = useCallback(() => storage.loadMeta().then(setMeta), []);
  useEffect(() => { void Promise.all([ready(), refresh()]).catch((e) => setNotice(`无法读取本机数据：${(e as Error).message}`)); }, [refresh]);

  const lock = useCallback((why = '') => {
    setVault((v) => { v?.lock(); return null; });
    setFresh(false);
    setNotice(why);
    void refresh();
  }, [refresh]);
  const lockQuiet = useCallback(() => lock(), [lock]);

  // 同一浏览器里只让一个标签页保持打开，避免两份内存状态互相覆盖
  useEffect(() => {
    if (!vault || !channel) return;
    const me = Math.random();
    channel.postMessage(me);
    channel.onmessage = (e) => { if (e.data !== me) lock('已在另一个标签页打开，这里先锁上了'); };
    return () => { channel.onmessage = null; };
  }, [vault, lock]);

  if (meta === undefined && !vault) return <div className="splash">{notice}</div>;
  if (!vault) return <Gate storage={storage} meta={meta ?? null} notice={notice} onOpen={(v, isNew) => { setNotice(''); setFresh(isNew); setVault(v); }} onChanged={refresh} />;
  return (
    <AppProvider key={vault.vaultId} vault={vault} onLock={lockQuiet}>
      {fresh ? <KeySheet onDone={() => setFresh(false)} /> : <Shell storage={storage} onErased={lockQuiet} />}
    </AppProvider>
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><Root /></StrictMode>);

if (kind === 'web' && 'serviceWorker' in navigator && import.meta.env.PROD) {
  void navigator.serviceWorker.register('/sw.js').catch(() => undefined);
}
