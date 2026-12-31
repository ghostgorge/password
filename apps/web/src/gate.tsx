/** 未解锁时的界面：新建、解锁、加入、恢复。 */
import { type BackupFile, type LocalMeta, STRENGTH_LABEL, Vault, type VaultStorage, beginJoin, type Joining, generatePinyin, parseBackup, recover, restoreBackup, strengthOf } from '@yuepu/core';
import { Fingerprint, KeyRound, Printer } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { loadPrefs, savePrefs, useApp, useTask } from './app.tsx';
import { defaultServer, guessDeviceName, kind, native, print, saveFile } from './platform.ts';
import { Qr, Scanner } from './qr.tsx';
import { Button, CopyButton, ErrorText, Field, Meter, PasswordInput } from './ui.tsx';

type Mode = 'home' | 'create' | 'join' | 'restore' | 'recover';
interface Props {
  storage: VaultStorage;
  meta: LocalMeta | null;
  notice: string;
  onOpen(v: Vault, fresh: boolean): void;
  onChanged(): void;
}

export function Gate(p: Props) {
  const [mode, setMode] = useState<Mode>('home');
  const back = () => setMode('home');
  return (
    <main className="gate">
      <Pedigree />
      <section className="panel">
        {p.notice && <p className="notice">{p.notice}</p>}
        {mode === 'home' && (p.meta ? <Unlock {...p} meta={p.meta} go={setMode} /> : <Welcome go={setMode} />)}
        {mode === 'create' && <Create {...p} back={back} />}
        {mode === 'join' && <Join {...p} back={back} />}
        {mode === 'restore' && <Restore {...p} back={back} />}
        {mode === 'recover' && <Recover {...p} back={back} />}
      </section>
    </main>
  );
}

/** 宗谱里的“吊线图”：红线从一个手机号垂到各个账号 */
const Pedigree = () => (
  <div className="pedigree">
    <h1>钥谱</h1>
    <p>每个账号怎么登录、绑着谁，都记得清清楚楚。</p>
    <svg viewBox="0 0 520 330" role="img" aria-label="手机号连着邮箱、支付和社交账号的关系图">
      <g className="lines"><path d="M260 60v40M80 140v-40h360v40M260 100v40M80 186v34M20 256v-36h120v36M440 186v34M380 256v-36h120v36" /></g>
      {([[260, 36, '手机号', 1], [80, 163, '邮箱', 0], [260, 163, '支付', 0], [440, 163, '微信', 0], [20, 279, '论坛', 0], [140, 279, '网盘', 0], [380, 279, '外卖', 0], [500, 279, '视频', 0]] as const).map(([x, y, t, root]) => (
        <g key={t} transform={`translate(${Math.min(Math.max(x, 42), 478)} ${y})`} className={root ? 'root' : ''}><rect x="-42" y="-23" width="84" height="46" rx="6" /><text y="6">{t}</text></g>
      ))}
    </svg>
  </div>
);

const Welcome = ({ go }: { go(m: Mode): void }) => (
  <>
    <h2>开始使用</h2>
    <div className="choices">
      <button onClick={() => go('create')}><b>新建保险库</b><span>第一次用钥谱选这个</span></button>
      <button onClick={() => go('join')}><b>加入已有的保险库</b><span>另一台设备上已经在用，扫码同步过来</span></button>
      <button onClick={() => go('restore')}><b>从备份文件恢复</b><span>需要主密码和设备密钥</span></button>
      <button onClick={() => go('recover')}><b>用应急碎片恢复</b><span>忘了主密码，或设备全丢了</span></button>
    </div>
  </>
);

function Unlock({ storage, meta, onOpen, go }: Props & { meta: LocalMeta; go(m: Mode): void }) {
  const [pw, setPw] = useState('');
  const { busy, error, run } = useTask();
  const bio = Boolean(native) && loadPrefs().biometric;
  const tried = useRef(false);
  const byFinger = useCallback(() => run(async () => {
    const { key } = await native!.biometricLoad();
    onOpen(await Vault.unlockWithKey(storage, key), false);
  }), [run, storage, onOpen]);
  useEffect(() => {
    if (!bio || tried.current) return;
    tried.current = true;
    void byFinger();
  }, [bio, byFinger]);
  return (
    <form onSubmit={(e) => { e.preventDefault(); void run(async () => onOpen(await Vault.unlock(storage, pw), false)); }}>
      <h2>解锁</h2>
      <p className="muted">{meta.deviceName}</p>
      <PasswordInput id="unlock-password" label="主密码" value={pw} onChange={setPw} autoFocus={!bio} autoComplete="current-password" />
      <ErrorText>{error}</ErrorText>
      <Button primary busy={busy} disabled={!pw} className="full">解锁</Button>
      {bio && <Button type="button" className="full" onClick={() => void byFinger()} disabled={busy}><Fingerprint />用指纹解锁</Button>}
      <button type="button" className="link" onClick={() => go('recover')}>忘了主密码？用应急碎片恢复</button>
    </form>
  );
}

const useDeviceName = () => {
  const [name, setName] = useState('');
  useEffect(() => { void guessDeviceName().then(setName); }, []);
  return [name, setName] as const;
};

/** 设置新主密码：两次一致且强度够才放行 */
export function NewPassword({ value, onChange }: { value: string; onChange(v: string, ok: boolean): void }) {
  const [again, setAgain] = useState('');
  const score = value ? strengthOf(value) : 0;
  const set = (a: string, b: string) => { setAgain(b); onChange(a, strengthOf(a) >= 3 && a.length >= 10 && a === b); };
  return (
    <>
      <PasswordInput id="new-password" label="主密码" value={value} onChange={(v) => set(v, again)} autoComplete="new-password"
        hint={value ? <Meter score={score} label={score < 3 || value.length < 10 ? `${STRENGTH_LABEL[score]}，再长一些` : STRENGTH_LABEL[score]} /> : '至少 10 位。它不会上传，忘了谁也找不回来'} />
      <button type="button" className="link" onClick={() => { const p = generatePinyin(5).value; set(p, ''); }}>帮我想一个念得出来的</button>
      <PasswordInput id="new-password-2" label="再输一遍" value={again} onChange={(v) => set(value, v)} autoComplete="new-password"
        hint={again && again !== value ? '两次不一致' : undefined} />
    </>
  );
}

const Back = ({ back }: { back(): void }) => <button type="button" className="link" onClick={back}>返回</button>;

function Create({ storage, onOpen, back }: Props & { back(): void }) {
  const [pw, setPw] = useState('');
  const [ok, setOk] = useState(false);
  const [name, setName] = useDeviceName();
  const { busy, error, run } = useTask();
  return (
    <form onSubmit={(e) => { e.preventDefault(); void run(async () => onOpen(await Vault.create(storage, pw, name || '我的设备'), true)); }}>
      <h2>新建保险库</h2>
      <NewPassword value={pw} onChange={(v, good) => { setPw(v); setOk(good); }} />
      <Field id="device-name" label="这台设备叫什么" value={name} onChange={(e) => setName(e.target.value)} />
      <ErrorText>{error}</ErrorText>
      <Button primary busy={busy} disabled={!ok} className="full">新建</Button>
      <Back back={back} />
    </form>
  );
}

/** 新建后强制看一眼设备密钥 */
export function KeySheet({ onDone }: { onDone(): void }) {
  const { vault } = useApp();
  const [saved, setSaved] = useState(false);
  return (
    <main className="gate">
      <Pedigree />
      <section className="panel">
        <h2>先收好设备密钥</h2>
        <p>它和主密码是两把不同的钥匙。平时用不到，但<b>从备份恢复时两把都要</b>。抄下来或打印，放在家里。</p>
        <KeyCard text={vault.deviceKeyText} />
        <label className="check"><input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />我已经收好了</label>
        <Button primary disabled={!saved} className="full" onClick={onDone}>进入钥谱</Button>
      </section>
    </main>
  );
}

export function KeyCard({ text }: { text: string }) {
  return (
    <>
      <div className="keycard"><KeyRound /><code>{text}</code></div>
      <div className="row">
        <CopyButton get={() => text} label="复制设备密钥" secret />
        <Button type="button" onClick={() => void saveFile('钥谱-设备密钥.txt', `钥谱设备密钥\r\n${text}\r\n\r\n从备份恢复时，需要它和主密码。不要和主密码放在一起。\r\n`, 'text/plain')}>存成文件</Button>
        <Button type="button" onClick={() => print('钥谱设备密钥')}><Printer />打印</Button>
      </div>
      <div className="print-only"><h1>钥谱 · 设备密钥</h1><p className="big-code">{text}</p><Qr text={text} /><p>从备份恢复时，需要它和主密码。不要和主密码放在一起。</p></div>
    </>
  );
}

function Join({ storage, onOpen, back }: Props & { back(): void }) {
  const [text, setText] = useState('');
  const [scan, setScan] = useState(false);
  const [joining, setJoining] = useState<Joining | null>(null);
  const [pw, setPw] = useState('');
  const [name, setName] = useDeviceName();
  const { busy, error, run } = useTask();
  const claim = (t: string) => { setText(t); setScan(false); void run(async () => setJoining(await beginJoin(t))); };
  if (scan) return <><h2>扫描配对码</h2><Scanner onText={claim} onClose={() => setScan(false)} /></>;
  if (joining) {
    return (
      <form onSubmit={(e) => { e.preventDefault(); void run(async () => onOpen(await joining.finish(storage, pw, name || '我的设备'), false)); }}>
        <h2>已连上，输入主密码</h2>
        <PasswordInput id="join-password" label="主密码" hint="和另一台设备上的一样" value={pw} onChange={setPw} autoFocus autoComplete="current-password" />
        <Field id="device-name" label="这台设备叫什么" value={name} onChange={(e) => setName(e.target.value)} />
        <ErrorText>{error}</ErrorText>
        <Button primary busy={busy} disabled={!pw} className="full">加入</Button>
      </form>
    );
  }
  return (
    <form onSubmit={(e) => { e.preventDefault(); claim(text); }}>
      <h2>加入已有的保险库</h2>
      <p className="muted">在已经用着钥谱的设备上打开“设置 → 添加设备”，然后扫码，或把配对码粘贴到这里。</p>
      <Button type="button" primary className="full" onClick={() => setScan(true)}>扫码</Button>
      <div className="field"><label htmlFor="pair-text">或粘贴配对码</label><textarea id="pair-text" rows={3} value={text} onChange={(e) => setText(e.target.value)} placeholder="yuepu:pair:…" /></div>
      <ErrorText>{error}</ErrorText>
      <Button busy={busy} disabled={!text.trim()} className="full">连接</Button>
      <Back back={back} />
    </form>
  );
}

export function FilePick({ label, accept, onText, id }: { label: ReactNode; accept: string; onText(t: string, name: string): void; id: string }) {
  return (
    <label className="btn file" htmlFor={id}>{label}
      <input id={id} type="file" accept={accept} onChange={async (e) => {
        const f = e.target.files?.[0];
        e.target.value = '';
        if (f) onText(await f.text(), f.name);
      }} />
    </label>
  );
}

function Restore({ storage, onOpen, back }: Props & { back(): void }) {
  const [file, setFile] = useState<{ data: BackupFile; name: string } | null>(null);
  const [pw, setPw] = useState('');
  const [key, setKey] = useState('');
  const [name, setName] = useDeviceName();
  const { busy, error, run, setError } = useTask();
  return (
    <form onSubmit={(e) => { e.preventDefault(); void run(async () => onOpen(await restoreBackup(storage, file!.data, pw, key, name || '我的设备'), false)); }}>
      <h2>从备份文件恢复</h2>
      <FilePick id="backup-file" accept=".ypbak,application/json,application/octet-stream" label={file ? file.name : '选择备份文件'} onText={(t, n) => { try { setFile({ data: parseBackup(t), name: n }); setError(''); } catch (x) { setError((x as Error).message); } }} />
      <PasswordInput id="restore-password" label="主密码" value={pw} onChange={setPw} autoComplete="current-password" />
      <Field id="restore-key" label="设备密钥" placeholder="YPK-…" value={key} onChange={(e) => setKey(e.target.value)} />
      <Field id="device-name" label="这台设备叫什么" value={name} onChange={(e) => setName(e.target.value)} />
      <ErrorText>{error}</ErrorText>
      <Button primary busy={busy} disabled={!file || !pw || !key} className="full">恢复</Button>
      <Back back={back} />
    </form>
  );
}

function Recover({ storage, meta, onOpen, back }: Props & { back(): void }) {
  const [shares, setShares] = useState(['', '']);
  const [scan, setScan] = useState<number | null>(null);
  const [src, setSrc] = useState<'local' | 'backup' | 'server'>(meta ? 'local' : 'server');
  const [file, setFile] = useState<{ data: BackupFile; name: string } | null>(null);
  const [server, setServer] = useState(defaultServer);
  const [vaultId, setVaultId] = useState('');
  const [pw, setPw] = useState('');
  const [ok, setOk] = useState(false);
  const [name, setName] = useDeviceName();
  const { busy, error, run, setError } = useTask();
  const put = (i: number, t: string) => setShares((s) => s.map((x, j) => (j === i ? t : x)));
  if (scan !== null) return <><h2>扫描第 {scan + 1} 份碎片</h2><Scanner onText={(t) => { put(scan, t); setScan(null); }} onClose={() => setScan(null)} /></>;
  const from = src === 'local' ? { kind: 'local' as const } : src === 'backup' ? file && { kind: 'backup' as const, file: file.data } : { kind: 'server' as const, url: server, vaultId };
  return (
    <form onSubmit={(e) => {
      e.preventDefault();
      void run(async () => {
        const v = await recover(storage, shares, pw, name || '我的设备', from!);
        if (native) { await native.biometricClear().catch(() => undefined); savePrefs({ ...loadPrefs(), biometric: false }); }
        onOpen(v, false);
      });
    }}>
      <h2>用应急碎片恢复</h2>
      <p className="muted">凑齐任意 2 份碎片，就能重设主密码。</p>
      {shares.map((s, i) => (
        <div className="field" key={i}><label htmlFor={`share-${i}`}>第 {i + 1} 份</label>
          <div className="inline"><textarea id={`share-${i}`} rows={3} value={s} onChange={(e) => put(i, e.target.value)} placeholder="YPS-…" /><Button type="button" onClick={() => setScan(i)}>扫码</Button></div></div>
      ))}
      {!meta && (
        <fieldset className="seg"><legend>数据从哪里来</legend>
          <label><input type="radio" name="src" checked={src === 'server'} onChange={() => setSrc('server')} />同步服务器</label>
          <label><input type="radio" name="src" checked={src === 'backup'} onChange={() => setSrc('backup')} />备份文件</label>
        </fieldset>
      )}
      {src === 'server' && <>
        {kind !== 'web' && <Field id="recover-server" label="服务器地址" value={server} onChange={(e) => setServer(e.target.value)} placeholder="https://" />}
        <Field id="recover-vault" label="保险库编号" hint="印在应急碎片的纸上" value={vaultId} onChange={(e) => setVaultId(e.target.value)} />
      </>}
      {src === 'backup' && <FilePick id="recover-file" accept=".ypbak,application/json,application/octet-stream" label={file ? file.name : '选择备份文件'} onText={(t, n) => { try { setFile({ data: parseBackup(t), name: n }); setError(''); } catch (x) { setError((x as Error).message); } }} />}
      <NewPassword value={pw} onChange={(v, good) => { setPw(v); setOk(good); }} />
      {!meta && <Field id="device-name" label="这台设备叫什么" value={name} onChange={(e) => setName(e.target.value)} />}
      <ErrorText>{error}</ErrorText>
      <Button primary busy={busy} disabled={!ok || !from || shares.some((s) => !s.trim())} className="full">恢复并重设主密码</Button>
      <Back back={back} />
    </form>
  );
}
