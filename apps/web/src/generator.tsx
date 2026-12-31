import { type CharOptions, DEFAULT_CHARS, generateChars, generatePinyin } from '@yuepu/core';
import { RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useApp } from './app.tsx';
import { CLIP_SECONDS } from './platform.ts';
import { Button, CopyButton, SecretText } from './ui.tsx';

export function Generator({ onUse }: { onUse?(v: string): void }) {
  const { toast } = useApp();
  const [mode, setMode] = useState<'chars' | 'pinyin'>('chars');
  const [o, setO] = useState<CharOptions>(DEFAULT_CHARS);
  const [words, setWords] = useState(6);
  const [n, again] = useState(0);
  const [out, setOut] = useState({ value: '', bits: 0 });
  useEffect(() => { setOut(mode === 'chars' ? generateChars(o) : generatePinyin(words)); }, [mode, o, words, n]);
  const flag = (k: 'upper' | 'lower' | 'digits' | 'symbols' | 'avoidAmbiguous', label: string) => {
    const only = k !== 'avoidAmbiguous' && o[k] && [o.upper, o.lower, o.digits, o.symbols].filter(Boolean).length === 1;
    return <label className="check"><input type="checkbox" checked={o[k]} disabled={only} onChange={(e) => setO({ ...o, [k]: e.target.checked })} />{label}</label>;
  };
  return (
    <div className="generator">
      <div className="output"><SecretText value={out.value} />
        <button type="button" className="icon" aria-label="换一个" onClick={() => again(n + 1)}><RefreshCw /></button>
        <CopyButton get={() => out.value} secret onCopied={() => toast(`已复制，${CLIP_SECONDS} 秒后清空剪贴板`)} />
      </div>
      <p className="muted">约 {out.bits} 位随机强度{out.bits >= 75 ? '，很强' : out.bits >= 55 ? '，够日常使用' : '，偏弱，建议加长'}</p>
      <fieldset className="seg"><legend className="offscreen">样式</legend>
        <label><input type="radio" name="gen-mode" checked={mode === 'chars'} onChange={() => setMode('chars')} />随机字符</label>
        <label><input type="radio" name="gen-mode" checked={mode === 'pinyin'} onChange={() => setMode('pinyin')} />念得出来的拼音</label>
      </fieldset>
      {mode === 'chars' ? <>
        <div className="field"><label htmlFor="gen-length">长度 {o.length}</label><input id="gen-length" type="range" min={8} max={48} value={o.length} onChange={(e) => setO({ ...o, length: Number(e.target.value) })} /></div>
        <div className="checks">{flag('upper', '大写字母')}{flag('lower', '小写字母')}{flag('digits', '数字')}{flag('symbols', '符号')}{flag('avoidAmbiguous', '避开 0 O 1 l I')}</div>
      </> : <>
        <div className="field"><label htmlFor="gen-words">音节数 {words}</label><input id="gen-words" type="range" min={4} max={12} value={words} onChange={(e) => setWords(Number(e.target.value))} /></div>
        <p className="muted">适合要在电视、路由器上手工输入，或需要自己记住的密码。</p>
      </>}
      {onUse && <Button type="button" primary className="full" onClick={() => onUse(out.value)}>用这个</Button>}
    </div>
  );
}
