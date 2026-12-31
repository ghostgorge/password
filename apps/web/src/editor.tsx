import {
  CATEGORY_LABEL, type Category, type Expiry, HISTORY_LIMIT, type Item, type Link, type LinkRole, ROLE_LABEL, SECRET_LABEL, STRENGTH_LABEL, type Secrets, TYPE_LABEL, TYPE_SECRETS, emptySecrets, guessCategory, newItem, parseTotp, randomId, strengthOf,
} from '@yuepu/core';
import { Plus, QrCode, Sparkles, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useAlive, useApp, useTask } from './app.tsx';
import { Generator } from './generator.tsx';
import { USER_LABEL } from './items.tsx';
import { Scanner } from './qr.tsx';
import { Button, Dialog, ErrorText, Field, Meter, PasswordInput } from './ui.tsx';

export function Editor({ item, onClose }: { item: Item; onClose(saved: Item | null): void }) {
  const { vault, secretsOf } = useApp();
  const isNew = item.rev === 0;
  const [secrets, setSecrets] = useState<Secrets | null>(isNew ? emptySecrets() : item.secrets);
  const [asked, setAsked] = useState(false);
  useEffect(() => {
    if (secrets || asked) return;
    setAsked(true);
    void secretsOf(item).then((s) => (s ? setSecrets(s) : onClose(null)));
  }, [secrets, asked, secretsOf, item, onClose]);
  if (!secrets) return null;
  return <Form item={item} initial={secrets} isNew={isNew} onClose={onClose} save={(i, s) => vault.save(i, s, isNew ? undefined : item)} />;
}

function Form({ item, initial, isNew, onClose, save }: { item: Item; initial: Secrets; isNew: boolean; onClose(i: Item | null): void; save(i: Item, s: Secrets): Promise<Item> }) {
  const [d, setD] = useState(item);
  const [f, setF] = useState<Record<string, string>>(initial.fields);
  const [urls, setUrls] = useState(item.urls.length ? item.urls : ['']);
  const [tags, setTags] = useState(item.tags.join(' '));
  const [tailOn, setTailOn] = useState(Boolean(item.tail));
  const [missing, setMissing] = useState(item.tail?.missing ?? 4);
  const [hint, setHint] = useState(item.tail?.hint ?? '');
  const [gen, setGen] = useState(false);
  const [scan, setScan] = useState(false);
  const { busy, error, run } = useTask();
  const set = (p: Partial<Item>) => setD((x) => ({ ...x, ...p }));
  const pw = f.password ?? '';
  const pwChanged = pw !== (initial.fields.password ?? '');
  const wasShort = Boolean(item.tail) && !pwChanged;
  const score = useMemo(() => (pw ? strengthOf(pw, [d.username, d.title]) : 0), [pw, d.username, d.title]);
  const dirty = pwChanged || JSON.stringify([d, f, urls, tags, tailOn, missing, hint]) !== JSON.stringify([item, initial.fields, item.urls.length ? item.urls : [''], item.tags.join(' '), Boolean(item.tail), item.tail?.missing ?? 4, item.tail?.hint ?? '']);
  const close = () => { if (!dirty || confirm('放弃这次修改？')) onClose(null); };

  const submit = () => run(async () => {
    if (f.totp) parseTotp(f.totp);
    const now = Date.now();
    const next: Item = { ...d, title: d.title.trim(), username: d.username.trim(), urls: urls.map((u) => u.trim()).filter(Boolean), tags: [...new Set(tags.split(/[\s,，、]+/).filter(Boolean))], links: d.links.filter((l) => l.to) };
    const fields = Object.fromEntries(Object.entries(f).filter(([, v]) => v));
    let history = initial.history;
    if (pwChanged) {
      if (initial.fields.password) history = [{ value: initial.fields.password, at: now }, ...history].slice(0, HISTORY_LIMIT);
      next.strength = pw ? score : null;
      next.pwChangedAt = pw ? now : null;
    }
    next.tail = null;
    if (tailOn && pw && next.type === 'login') {
      if (wasShort) {
        if (missing !== item.tail!.missing) throw new Error('要改留几位，请重新填写完整密码');
      } else {
        if ([...pw].length < missing + 6) throw new Error(`密码太短，留下 ${missing} 位后剩得太少`);
        // 完整密码从不落盘：存之前就截掉
        fields.password = [...pw].slice(0, -missing).join('');
      }
      next.tail = { missing, hint: hint.trim() };
    } else if (wasShort && pw) throw new Error('库里只有前半截。要取消“留一截”，请填写完整密码');
    onClose(await save(next, { fields, history }));
  });

  const keys = TYPE_SECRETS[d.type];
  return (
    <Dialog title={`${isNew ? '添加' : '编辑'}${TYPE_LABEL[d.type]}`} onClose={close} wide>
      <form className="editor" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <Field id="e-title" label={d.type === 'wifi' ? '网络名称' : '名称'} required autoFocus={isNew} value={d.title} onChange={(e) => set({ title: e.target.value })} placeholder={{ login: '例如：淘宝', phone: '例如：我的手机号', card: '例如：工资卡', identity: '例如：护照', wifi: '例如：家里的 Wi-Fi', license: '例如：Office', note: '', plan: '' }[d.type]} />
        {USER_LABEL[d.type] && <Field id="e-user" label={USER_LABEL[d.type]!} value={d.username} onChange={(e) => set({ username: e.target.value })} autoCapitalize="none" spellCheck={false} />}
        {keys.includes('password') && (
          <PasswordInput id="e-password" label="密码" value={pw} onChange={(v) => setF({ ...f, password: v })} autoComplete="new-password"
            hint={wasShort && pw ? `库里存的是去掉最后 ${item.tail!.missing} 位的前半截` : pw ? <Meter score={score} label={STRENGTH_LABEL[score]} /> : d.type === 'login' ? '用验证码或扫码登录的账号可以不填，在下面选“怎么登录”' : undefined}>
            <button type="button" className="icon" aria-label="生成密码" title="生成密码" onClick={() => setGen(true)}><Sparkles /></button>
          </PasswordInput>
        )}
        {d.type === 'login' && pw && (
          <div className="group">
            <label className="check"><input type="checkbox" checked={tailOn} onChange={(e) => setTailOn(e.target.checked)} /><span><b>留一截</b>：库里不存最后几位，由我自己记</span></label>
            {tailOn && <div className="cols">
              <div className="field"><label htmlFor="e-missing">留几位</label><select id="e-missing" value={missing} onChange={(e) => setMissing(Number(e.target.value))}>{[2, 3, 4, 5, 6].map((n) => <option key={n}>{n}</option>)}</select></div>
              <Field id="e-hint" label="给自己的提示（别写答案）" value={hint} onChange={(e) => setHint(e.target.value)} />
            </div>}
          </div>
        )}
        {keys.filter((k) => k !== 'password' && k !== 'totp' && k !== 'content').map((k) => <PasswordInput key={k} id={`e-${k}`} label={SECRET_LABEL[k]} value={f[k] ?? ''} onChange={(v) => setF({ ...f, [k]: v })} inputMode={k === 'cvv' || k === 'pin' ? 'numeric' : undefined} />)}
        {keys.includes('content') && <div className="field"><label htmlFor="e-content">内容</label><textarea id="e-content" rows={8} value={f.content ?? ''} onChange={(e) => setF({ ...f, content: e.target.value })} /></div>}
        {(d.type === 'login' || d.type === 'card') && <Links item={d} links={d.links} onChange={(links) => set({ links })} />}
        {(d.type === 'login' || d.type === 'license') && (
          <div className="field"><label htmlFor="e-url-0">网址</label>
            {urls.map((u, i) => <div className="inline" key={i}><input id={`e-url-${i}`} inputMode="url" value={u} placeholder="https://" autoCapitalize="none" spellCheck={false}
              onChange={(e) => setUrls(urls.map((x, j) => (j === i ? e.target.value : x)))}
              onBlur={() => { if (isNew && d.category === 'other' && u) set({ category: guessCategory(u) }); }} />
              {urls.length > 1 && <button type="button" className="icon" aria-label="移除这个网址" onClick={() => setUrls(urls.filter((_, j) => j !== i))}><X /></button>}</div>)}
            <button type="button" className="link" onClick={() => setUrls([...urls, ''])}>再加一个网址</button></div>
        )}
        {d.type === 'login' && (
          <div className="field"><label htmlFor="e-totp">两步验证密钥</label>
            <div className="inline"><input id="e-totp" className="mono" value={f.totp ?? ''} onChange={(e) => setF({ ...f, totp: e.target.value })} placeholder="otpauth:// 或一串字母" autoCapitalize="none" spellCheck={false} autoComplete="off" /><button type="button" className="icon" aria-label="扫码填入" onClick={() => setScan(true)}><QrCode /></button></div>
            {f.totp && (d.level === 'important' || d.category === 'payment') && <small className="warn-text">密码和验证码放在一起，等于两道锁共用一把钥匙。重要账号建议把验证码放在另一台设备上。</small>}</div>
        )}
        <div className="cols">
          {d.type === 'login' && <div className="field"><label htmlFor="e-category">类别</label><select id="e-category" value={d.category} onChange={(e) => set({ category: e.target.value as Category })}>{Object.entries(CATEGORY_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>}
          <Field id="e-tags" label="标签" value={tags} onChange={(e) => setTags(e.target.value)} placeholder="用空格分开" />
        </div>
        <div className="group">
          <label className="check"><input type="checkbox" checked={d.level === 'important'} onChange={(e) => set({ level: e.target.checked ? 'important' : 'normal' })} /><span><b>重要</b>：每次查看都要主密码，指纹打不开，也不参与自动填充</span></label>
        </div>
        <Expiries value={d.expires} onChange={(expires) => set({ expires })} />
        <div className="field"><label htmlFor="e-note">备注</label><textarea id="e-note" rows={3} value={d.note} onChange={(e) => set({ note: e.target.value })} />{d.level === 'important' && <small>备注不受“重要”保护，解锁后就能看到。密码、答案请不要写在这里。</small>}</div>
        <ErrorText>{error}</ErrorText>
        <div className="row end sticky"><Button type="button" onClick={close}>取消</Button><Button primary busy={busy} disabled={!d.title.trim()}>保存</Button></div>
      </form>
      {gen && <Dialog title="生成密码" onClose={() => setGen(false)}><Generator onUse={(v) => { setF({ ...f, password: v }); setGen(false); }} /></Dialog>}
      {scan && <Dialog title="扫描两步验证二维码" onClose={() => setScan(false)}><Scanner onText={(t) => { setF({ ...f, totp: t }); setScan(false); }} onClose={() => setScan(false)} /></Dialog>}
    </Dialog>
  );
}

const QUICK = [
  { key: 'phone', label: '新的手机号', make: (t: string) => newItem('phone', { title: t }), role: 'code' as LinkRole },
  { key: 'email', label: '新的邮箱', make: (t: string) => newItem('login', { title: t, username: t.includes('@') ? t : '', category: 'email' }), role: 'recover' as LinkRole },
  { key: 'social', label: '新的微信 / QQ 等', make: (t: string) => newItem('login', { title: t, category: 'social' }), role: 'oauth' as LinkRole },
];

function Links({ item, links, onChange }: { item: Item; links: Link[]; onChange(l: Link[]): void }) {
  const { vault } = useApp();
  const alive = useAlive();
  const [quick, setQuick] = useState<{ row: number; key: string; title: string } | null>(null);
  const options = useMemo(() => {
    const used = new Set(alive.flatMap((i) => i.links.map((l) => l.to)));
    const rank = (i: Item) => (i.type === 'phone' ? 0 : i.category === 'email' ? 1 : i.category === 'social' ? 2 : used.has(i.id) ? 3 : 4);
    return alive.filter((i) => i.id !== item.id && (i.type === 'phone' || i.type === 'login')).sort((a, b) => rank(a) - rank(b) || a.title.localeCompare(b.title, 'zh'));
  }, [alive, item.id]);
  const put = (n: number, p: Partial<Link>) => onChange(links.map((l, i) => (i === n ? { ...l, ...p } : l)));
  const pick = (n: number, v: string) => {
    if (v.startsWith('+')) return setQuick({ row: n, key: v.slice(1), title: '' });
    const t = options.find((o) => o.id === v);
    put(n, { to: v, ...(t && !links[n].to ? { role: t.type === 'phone' ? 'code' : t.category === 'email' ? 'recover' : 'oauth' } : {}) });
  };
  const addQuick = async () => {
    const q = QUICK.find((x) => x.key === quick!.key)!;
    const saved = await vault.save(q.make(quick!.title.trim()));
    put(quick!.row, { to: saved.id, role: q.role });
    setQuick(null);
  };
  return (
    <div className="field"><span className="label">怎么登录、绑着谁</span>
      {links.map((l, i) => (
        <div key={i}>
          <div className="inline tie-edit"><i />
            <select aria-label={`关联 ${i + 1}`} value={l.to} onChange={(e) => pick(i, e.target.value)}>
              <option value="" disabled>选择手机号、邮箱或账号</option>
              {options.map((o) => <option key={o.id} value={o.id}>{o.title}{o.username && o.username !== o.title ? `（${o.username}）` : ''}</option>)}
              {QUICK.map((q) => <option key={q.key} value={`+${q.key}`}>＋ {q.label}</option>)}
            </select>
            <select aria-label={`方式 ${i + 1}`} value={l.role} onChange={(e) => put(i, { role: e.target.value as LinkRole })}>{Object.entries(ROLE_LABEL).map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select>
            <button type="button" className="icon" aria-label="移除这条关联" onClick={() => onChange(links.filter((_, j) => j !== i))}><X /></button>
          </div>
          {quick?.row === i && <div className="inline"><input autoFocus aria-label="新条目的名称" placeholder={{ phone: '例如：138 开头的主号', email: '例如：name@qq.com', social: '例如：微信' }[quick.key]} value={quick.title} onChange={(e) => setQuick({ ...quick, title: e.target.value })} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (quick.title.trim()) void addQuick(); } }} /><Button type="button" disabled={!quick.title.trim()} onClick={() => void addQuick()}>建好并选上</Button></div>}
        </div>
      ))}
      <button type="button" className="link" onClick={() => onChange([...links, { to: '', role: 'code' }])}><Plus />添加登录方式</button>
    </div>
  );
}

function Expiries({ value, onChange }: { value: Expiry[]; onChange(e: Expiry[]): void }) {
  const put = (id: string, p: Partial<Expiry>) => onChange(value.map((e) => (e.id === id ? { ...e, ...p } : e)));
  return (
    <div className="field"><span className="label">到期提醒</span>
      {value.map((e) => (
        <div className="inline wrap" key={e.id}>
          <input aria-label="提醒什么" placeholder="例如：会员续费" value={e.label} onChange={(x) => put(e.id, { label: x.target.value })} />
          <input aria-label="到期日" type="date" required value={e.date} onChange={(x) => put(e.id, { date: x.target.value })} />
          <select aria-label="提前几天" value={e.remindDays} onChange={(x) => put(e.id, { remindDays: Number(x.target.value) })}>{[1, 3, 7, 14, 30, 90].map((n) => <option key={n} value={n}>提前 {n} 天</option>)}</select>
          <button type="button" className="icon" aria-label="移除这个提醒" onClick={() => onChange(value.filter((x) => x.id !== e.id))}><X /></button>
        </div>
      ))}
      <button type="button" className="link" onClick={() => onChange([...value, { id: randomId(), label: '', date: '', remindDays: 7 }])}><Plus />添加到期日</button>
    </div>
  );
}
