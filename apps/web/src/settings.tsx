import { type DeviceInfo, type Item, type Vault, type VaultStorage, exportCsv, importCsv, isInsecureServer, normalizeServer, parseBackup } from '@yuepu/core';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import { useApp, useTask } from './app.tsx';
import { FilePick, KeyCard, NewPassword } from './gate.tsx';
import { defaultServer, kind, native, print, saveFile } from './platform.ts';
import { Qr } from './qr.tsx';
import { Button, CopyButton, Dialog, ErrorText, Field, PasswordInput, fmtDate, fmtTime } from './ui.tsx';

const Section = ({ title, children }: { title: string; children: ReactNode }) => <section className="set"><h2>{title}</h2><div>{children}</div></section>;
const today = () => { const d = new Date(); return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`; };

export function Settings({ storage, onErased }: { storage: VaultStorage; onErased(): void }) {
  const { vault, prefs, setPrefs, toast, askMaster } = useApp();
  const [dlg, setDlg] = useState<'password' | 'key' | 'erase' | null>(null);
  return (
    <main className="single settings">
      <h1>设置</h1>
      <Sync />
      <Section title="备份与导入">
        <p className="muted">备份文件是加密的，可以放心存到 U 盘或网盘。恢复时需要主密码和设备密钥。</p>
        <div className="row"><Button onClick={() => void saveFile(`钥谱备份-${today()}.ypbak`, JSON.stringify(vault.backup())).then(() => toast('备份已导出'))}>导出加密备份</Button><MergeBackup /></div>
        <Import />
      </Section>
      <Envelope />
      <Section title="解锁">
        <div className="field"><label htmlFor="lock-min">多久不用就锁定</label><select id="lock-min" value={prefs.lockMinutes} onChange={(e) => setPrefs({ lockMinutes: Number(e.target.value) })}>{[1, 5, 15, 60].map((n) => <option key={n} value={n}>{n} 分钟</option>)}<option value={0}>不自动锁定</option></select></div>
        <div className="row"><Button onClick={() => setDlg('password')}>修改主密码</Button><Button onClick={async () => { if ((await askMaster('查看设备密钥')) !== null) setDlg('key'); }}>查看设备密钥</Button></div>
      </Section>
      {native && <Android />}
      <Section title="带走或清除">
        <div className="row"><PlainExport /><Button danger onClick={() => setDlg('erase')}>清除本机数据</Button></div>
      </Section>
      {dlg === 'password' && <ChangePassword onClose={() => setDlg(null)} />}
      {dlg === 'key' && <Dialog title="设备密钥" onClose={() => setDlg(null)}><p>从备份恢复时，需要它和主密码。不要和主密码放在一起。</p><KeyCard text={vault.deviceKeyText} /></Dialog>}
      {dlg === 'erase' && <Erase storage={storage} onErased={onErased} onClose={() => setDlg(null)} />}
    </main>
  );
}

async function disconnect(vault: Vault): Promise<void> {
  try {
    await vault.disableSync();
  } catch (e) {
    if (!confirm(`${(e as Error).message}，没能在服务器上移除这台设备，那里的密文也不会清理。\n\n仍然断开吗？`)) throw e;
    await vault.disableSync(true);
  }
}

function Sync() {
  const { vault, sync, syncNow, toast } = useApp();
  const [url, setUrl] = useState(defaultServer);
  const [invite, setInvite] = useState('');
  const [pair, setPair] = useState<{ text: string; expiresAt: number } | null>(null);
  const [rejoin, setRejoin] = useState<string | null>(null);
  const [devices, setDevices] = useState<DeviceInfo[]>([]);
  const { busy, error, run } = useTask();
  const on = Boolean(vault.serverUrl);
  const load = useCallback(() => { if (vault.serverUrl) void vault.devices().then(setDevices).catch(() => undefined); }, [vault]);
  useEffect(load, [load, sync.at, pair]);
  let insecure = false;
  try { insecure = Boolean(url) && isInsecureServer(normalizeServer(url)); } catch { /* 还没输完 */ }

  const rejoinForm = rejoin !== null && (
    <Dialog title="重新配对" onClose={() => setRejoin(null)}>
      <form onSubmit={(e) => { e.preventDefault(); void run(async () => { await vault.rejoin(rejoin); setRejoin(null); await syncNow(); toast('已重新接上'); }); }}>
        <p className="muted">在另一台设备上打开“设置 → 添加设备”，把配对码粘贴到这里。本机的改动会合并过去。</p>
        <div className="field"><label htmlFor="rejoin">配对码</label><textarea id="rejoin" rows={3} value={rejoin} onChange={(e) => setRejoin(e.target.value)} /></div>
        <ErrorText>{error}</ErrorText><Button primary busy={busy} disabled={!rejoin.trim()}>接上</Button>
      </form>
    </Dialog>
  );
  if (!on) {
    return (
      <Section title="多设备同步">
        <p className="muted">数据在本机加密后才上传，服务器只看得到密文。需要先有一台自己的同步服务器。</p>
        <form onSubmit={(e) => { e.preventDefault(); void run(async () => { await vault.enableSync(url, invite); await syncNow(); toast('同步已开启，可以添加其他设备了'); }); }}>
          {kind !== 'web' && <Field id="sync-url" label="服务器地址" required value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://" autoCapitalize="none" />}
          {insecure && <p className="error">这个地址没有加密。内容仍是密文，但别人能截获这台设备的登录凭据，请给服务器配上 HTTPS。</p>}
          <Field id="sync-invite" label="邀请码" required value={invite} onChange={(e) => setInvite(e.target.value)} hint="服务器启动时会显示在日志里" autoCapitalize="none" />
          <ErrorText>{rejoin === null && error}</ErrorText>
          <div className="row"><Button primary busy={busy}>开启同步</Button><button type="button" className="link" onClick={() => setRejoin('')}>其他设备已开启过？用配对码接上</button></div>
        </form>
        {rejoinForm}
      </Section>
    );
  }
  const lone = devices.length <= 1;
  return (
    <Section title="多设备同步">
      <p>{vault.serverUrl}<br /><small className="muted">{sync.at ? `上次同步 ${fmtTime(sync.at)}` : '尚未同步'}{vault.pending > 0 && `，${vault.pending} 条待上传`}</small></p>
      <ul className="devices">{devices.map((d) => <li key={d.id}><span><b>{d.name ?? '未命名设备'}</b><small className="muted">{d.current ? '这台设备' : `最近在线 ${fmtTime(d.lastSeen)}`}</small></span>
        {!d.current && <Button danger onClick={() => { if (confirm(`移除“${d.name ?? '这台设备'}”？它将不能再同步。\n\n它本机上已有的数据仍在，但没有主密码打不开。`)) void vault.removeDevice(d.id).then(load); }}>移除</Button>}</li>)}</ul>
      <ErrorText>{rejoin === null && error}</ErrorText>
      <div className="row"><Button primary busy={busy} onClick={() => void run(async () => setPair(await vault.createPairing()))}>添加设备</Button>
        {sync.state === 'error' && <Button onClick={() => setRejoin('')}>重新配对</Button>}
        <Button onClick={() => { if (confirm(lone ? '停止同步？这是唯一的设备，服务器上的密文会一并删除，本机数据保留。' : '停止同步？本机数据保留，但不再与其他设备更新。')) void run(() => disconnect(vault)).then(() => syncNow()); }}>停止同步</Button></div>
      {pair && <PairDialog pair={pair} onClose={() => setPair(null)} />}
      {rejoinForm}
    </Section>
  );
}

function PairDialog({ pair, onClose }: { pair: { text: string; expiresAt: number }; onClose(): void }) {
  const [left, setLeft] = useState(Math.ceil((pair.expiresAt - Date.now()) / 1000));
  useEffect(() => { const t = setInterval(() => setLeft(Math.ceil((pair.expiresAt - Date.now()) / 1000)), 1000); return () => clearInterval(t); }, [pair]);
  return (
    <Dialog title="添加设备" onClose={onClose}>
      {left > 0 ? <><p>在新设备上选“加入已有的保险库”，扫这个码，再输入主密码。</p><Qr text={pair.text} />
        <p className="muted">还有 {Math.floor(left / 60)} 分 {left % 60} 秒有效，只能用一次。里面有设备密钥，不要截图发给别人。</p>
        <div className="row"><CopyButton secret get={() => pair.text} label="复制配对码" /><span className="muted">新设备没有摄像头时，复制配对码过去粘贴</span></div></>
        : <p>配对码已过期，请关闭后重新生成。</p>}
    </Dialog>
  );
}

function Envelope() {
  const { vault, askMaster, sync } = useApp();
  const [shares, setShares] = useState<string[] | null>(null);
  const { busy, error, run } = useTask();
  const info = vault.recoveryInfo;
  const make = async () => {
    if (info && !confirm('重新生成后，之前的三份碎片全部作废。继续吗？')) return;
    const p = await askMaster('生成应急信封');
    if (p !== null) await run(async () => setShares(await vault.makeEnvelope(p)));
  };
  return (
    <Section title="应急信封">
      <p className="muted">把恢复钥匙拆成 3 份，分别交给信得过的人。任意 2 份合起来能重设主密码，单独 1 份毫无用处。</p>
      <p>{info ? `已在 ${fmtDate(info.createdAt)} 生成（编号 ${info.id}）` : '还没有生成。忘了主密码又没有应急信封，数据就再也打不开了。'}</p>
      <ErrorText>{error}</ErrorText>
      <Button primary={!info} busy={busy} onClick={() => void make()}>{info ? '重新生成' : '生成应急信封'}</Button>
      {shares && <Dialog title="三份应急碎片" wide onClose={() => { if (confirm('碎片只显示这一次。三份都打印或抄好了吗？')) setShares(null); }}>
        <p>打印后剪开，分给三个人或放在三个地方。关闭后不能再看。{sync.state === 'off' && '目前没有开启同步，设备全丢时还需要备份文件才能恢复。'}</p>
        <div className="shares">{shares.map((s, i) => <div className="share" key={s}><h3>第 {i + 1} 份 / 共 3 份</h3><Qr text={s} /><code>{s}</code>
          <p>钥谱应急碎片，{fmtDate(Date.now())}。凑齐任意 2 份，在钥谱里选“用应急碎片恢复”。{vault.serverUrl && <><br />服务器：{vault.serverUrl}</>}<br />保险库编号：{vault.vaultId}</p></div>)}</div>
        <div className="row end"><Button primary onClick={() => print('钥谱应急碎片')}>打印</Button></div>
      </Dialog>}
    </Section>
  );
}

function ChangePassword({ onClose }: { onClose(): void }) {
  const { vault, toast } = useApp();
  const [old, setOld] = useState('');
  const [pw, setPw] = useState('');
  const [ok, setOk] = useState(false);
  const { busy, error, run } = useTask();
  return (
    <Dialog title="修改主密码" onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); void run(async () => { await vault.changePassword(old, pw); onClose(); toast('主密码已修改，其他设备同步后也要用新的'); }); }}>
        <PasswordInput id="old-password" label="现在的主密码" value={old} onChange={setOld} autoFocus autoComplete="current-password" />
        <NewPassword value={pw} onChange={(v, g) => { setPw(v); setOk(g); }} />
        <ErrorText>{error}</ErrorText><div className="row end"><Button type="button" onClick={onClose}>取消</Button><Button primary busy={busy} disabled={!ok || !old}>修改</Button></div>
      </form>
    </Dialog>
  );
}

function Import() {
  const { vault, toast } = useApp();
  const [found, setFound] = useState<ReturnType<typeof importCsv> | null>(null);
  const { busy, error, run, setError } = useTask();
  return (
    <>
      <p className="muted">从 Chrome、Edge、Bitwarden、1Password 等导出 CSV 文件，再在这里选择。</p>
      <FilePick id="import-csv" accept=".csv,text/csv" label="导入 CSV" onText={(t) => { try { setFound(importCsv(t, vault.all())); setError(''); } catch (e) { setError((e as Error).message); } }} />
      <ErrorText>{error}</ErrorText>
      {found && <Dialog title="确认导入" onClose={() => setFound(null)}>
        <p>找到 <b>{found.items.length}</b> 个账号{found.duplicates > 0 && `，跳过 ${found.duplicates} 个重复的`}{found.skipped > 0 && `，忽略 ${found.skipped} 行空内容`}。</p>
        <ul className="preview">{found.items.slice(0, 8).map((i: Item) => <li key={i.id}><b>{i.title}</b><small>{i.username}</small></li>)}{found.items.length > 8 && <li className="muted">还有 {found.items.length - 8} 个</li>}</ul>
        <p className="error">CSV 里的密码是明文的，导入后请立刻删除那个文件，并清空电脑的回收站。</p>
        <div className="row end"><Button onClick={() => setFound(null)}>取消</Button><Button primary busy={busy} disabled={!found.items.length} onClick={() => void run(async () => { await vault.saveMany(found.items.map((item) => ({ item }))); toast(`已导入 ${found.items.length} 个账号`); setFound(null); })}>导入</Button></div>
      </Dialog>}
    </>
  );
}

function MergeBackup() {
  const { vault, toast } = useApp();
  const [file, setFile] = useState<ReturnType<typeof parseBackup> | null>(null);
  const [pw, setPw] = useState('');
  const [key, setKey] = useState('');
  const { busy, error, run } = useTask();
  return (
    <>
      <FilePick id="merge-file" accept=".ypbak,application/json,application/octet-stream" label="从备份补回" onText={(t) => { try { setFile(parseBackup(t)); } catch (e) { toast((e as Error).message); } }} />
      {file && <Dialog title="从备份补回" onClose={() => setFile(null)}>
        <form onSubmit={(e) => { e.preventDefault(); void run(async () => { const r = await vault.mergeBackup(file, pw, key); toast(`补回 ${r.added} 条，原有的 ${r.kept} 条没有动`); setFile(null); }); }}>
          <p>只补回现在没有的条目，已有的不会改动。备份时间：{fmtTime(file.createdAt)}</p>
          <PasswordInput id="merge-password" label="备份当时的主密码" value={pw} onChange={setPw} />
          <Field id="merge-key" label="设备密钥" value={key} onChange={(e) => setKey(e.target.value)} placeholder="YPK-…" />
          <ErrorText>{error}</ErrorText><Button primary busy={busy} disabled={!pw || !key}>补回</Button>
        </form>
      </Dialog>}
    </>
  );
}

function PlainExport() {
  const { vault, askMaster, toast } = useApp();
  return <Button onClick={async () => {
    if (!confirm('导出的 CSV 是明文，任何人打开都能看到全部密码。只在要搬去别的软件时使用，用完马上删除。继续吗？')) return;
    const p = await askMaster('导出明文 CSV');
    if (p === null) return;
    await vault.withMaster(p, async (open) => {
      const rows = vault.all().filter((i) => !i.deletedAt && i.type === 'login').map((item) => ({ item, fields: open(item).fields }));
      await saveFile(`钥谱明文导出-${today()}.csv`, `\uFEFF${exportCsv(rows)}`, 'text/csv');
      toast(`已导出 ${rows.length} 个账号`);
    });
  }}>导出明文 CSV</Button>;
}

function Erase({ storage, onErased, onClose }: { storage: VaultStorage; onErased(): void; onClose(): void }) {
  const { vault, setPrefs } = useApp();
  const [text, setText] = useState('');
  const { busy, error, run } = useTask();
  return (
    <Dialog title="清除本机数据" onClose={onClose}>
      <p>{vault.serverUrl ? '本机会退出同步。如果这是唯一的设备，服务器上的密文也会删除。' : '没有开启同步，清除后只能靠备份文件找回。'}</p>
      <Field id="erase-confirm" label="输入“清除”两个字确认" value={text} onChange={(e) => setText(e.target.value)} />
      <ErrorText>{error}</ErrorText>
      <Button danger busy={busy} disabled={text.trim() !== '清除'} onClick={() => void run(async () => {
        if (vault.serverUrl) await disconnect(vault);
        if (native) await Promise.all([native.biometricClear(), native.autofillClear()]);
        setPrefs({ biometric: false, autofill: false });
        await storage.clear();
        onErased();
      })}>清除</Button>
    </Dialog>
  );
}

function Android() {
  const { vault, prefs, setPrefs, toast } = useApp();
  const [bio, setBio] = useState<{ available: boolean; enrolled: boolean } | null>(null);
  const [fill, setFill] = useState({ supported: false, active: false, ready: false });
  const load = useCallback(() => { void native!.biometricStatus().then(setBio).catch(() => undefined); void native!.autofillStatus().then(setFill).catch(() => undefined); }, []);
  useEffect(() => { load(); document.addEventListener('visibilitychange', load); return () => document.removeEventListener('visibilitychange', load); }, [load]);
  const fail = (e: Error) => toast(e.message || '没有完成');
  return (
    <Section title="手机">
      <label className="check"><input type="checkbox" disabled={!bio?.enrolled} checked={prefs.biometric} onChange={(e) => {
        const want = e.target.checked;
        void (want ? native!.biometricSave({ key: vault.exportKeyForBiometrics() }) : native!.biometricClear()).then(() => setPrefs({ biometric: want }), fail);
      }} /><span><b>指纹解锁</b>{!bio ? '：正在检查手机是否支持…' : !bio.available ? '：这台手机不支持' : !bio.enrolled ? '：请先在系统设置里录入指纹' : '：重要内容仍然要主密码'}</span></label>
      <label className="check"><input type="checkbox" disabled={!fill.supported || !bio?.enrolled} checked={prefs.autofill} onChange={(e) => {
        const want = e.target.checked;
        void (want ? Promise.resolve() : native!.autofillClear()).then(() => { setPrefs({ autofill: want }); if (want && !fill.active) return native!.autofillOpenSettings(); }).catch(fail);
      }} /><span><b>在其他应用里自动填充</b>：每次填充都要验证指纹，只包含普通账号</span></label>
      {prefs.autofill && !fill.active && <p className="notice">还没有在系统里选钥谱作为自动填充服务。<button className="link" onClick={() => void native!.autofillOpenSettings().catch(fail)}>去选择</button></p>}
    </Section>
  );
}
