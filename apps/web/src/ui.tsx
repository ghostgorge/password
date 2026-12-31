import { Check, Copy, Eye, EyeOff, X } from 'lucide-react';
import { type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, useEffect, useRef, useState } from 'react';
import { copy } from './platform.ts';

export function Button({ primary, danger, busy, children, className, ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { primary?: boolean; danger?: boolean; busy?: boolean }) {
  return (
    <button {...p} disabled={p.disabled || busy} aria-busy={busy} className={`btn ${primary ? 'primary' : ''} ${danger ? 'danger' : ''} ${className ?? ''}`}>
      {busy ? <><i className="spin" />请稍候</> : children}
    </button>
  );
}

export const ErrorText = ({ children }: { children?: ReactNode }) => (children ? <p className="error" role="alert">{children}</p> : null);

export function Field({ label, hint, id, ...p }: InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: ReactNode; id: string }) {
  return (
    <div className="field"><label htmlFor={id}>{label}</label><input id={id} autoComplete="off" {...p} />{hint && <small>{hint}</small>}</div>
  );
}

export function PasswordInput({ id, label, value, onChange, hint, children, ...p }: Omit<InputHTMLAttributes<HTMLInputElement>, 'onChange'> & {
  id: string; label: string; value: string; onChange(v: string): void; hint?: ReactNode; children?: ReactNode;
}) {
  const [show, setShow] = useState(false);
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <div className="inline">
        <input id={id} type={show ? 'text' : 'password'} className="mono" value={value} onChange={(e) => onChange(e.target.value)}
          autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} {...p} />
        <button type="button" className="icon" aria-label={show ? '隐藏' : '显示'} onClick={() => setShow(!show)}>{show ? <EyeOff /> : <Eye />}</button>
        {children}
      </div>
      {hint && <small>{hint}</small>}
    </div>
  );
}

export function Dialog({ title, onClose, children, wide }: { title: string; onClose(): void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    if (!d.open) d.showModal();
  }, []);
  return (
    <dialog ref={ref} className={wide ? 'wide' : ''} aria-label={title} onCancel={(e) => { e.preventDefault(); onClose(); }}>
      <header><h2>{title}</h2><button type="button" className="icon" aria-label="关闭" onClick={onClose}><X /></button></header>
      {children}
    </dialog>
  );
}

export function CopyButton({ get, label = '复制', secret = false, onCopied }: { get(): string | Promise<string | null>; label?: string; secret?: boolean; onCopied?(): void }) {
  const [ok, setOk] = useState(false);
  return (
    <button type="button" className="icon" aria-label={label} title={label} onClick={async () => {
      const v = await get();
      if (v === null) return;
      try { await copy(v, secret); } catch { return; }
      setOk(true);
      onCopied?.();
      setTimeout(() => setOk(false), 1500);
    }}>{ok ? <Check className="good" /> : <Copy />}</button>
  );
}

/** 数字和符号换颜色，抄写时不容易看错 */
export const SecretText = ({ value }: { value: string }) => (
  <code className="secret">{[...value].map((c, i) => <span key={i} className={/\d/.test(c) ? 'd' : /[a-z]/i.test(c) ? '' : 's'}>{c}</span>)}</code>
);

export const Meter = ({ score, label }: { score: number; label: string }) => (
  <span className={`meter s${score}`}><i /><i /><i /><i /><em>{label}</em></span>
);

export const Empty = ({ title, children }: { title: string; children?: ReactNode }) => <div className="empty"><h2>{title}</h2>{children}</div>;

export const fmtDate = (t: number) => new Date(t).toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' });
export const fmtTime = (t: number) => new Date(t).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

/** 距今天数，按本地日历日计算 */
export function daysUntil(date: string): number {
  const [y, m, d] = date.split('-').map(Number);
  const now = new Date();
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())) / 86_400_000);
}
