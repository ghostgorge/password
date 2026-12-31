import jsQR from 'jsqr';
import QRCode from 'qrcode';
import { useEffect, useRef, useState } from 'react';
import { Button, ErrorText } from './ui.tsx';

export function Qr({ text }: { text: string }) {
  const [src, setSrc] = useState('');
  useEffect(() => { void QRCode.toDataURL(text, { margin: 2, width: 560, errorCorrectionLevel: 'M' }).then(setSrc); }, [text]);
  return src ? <img className="qr" src={src} alt="二维码" /> : <div className="qr" />;
}

function decode(source: CanvasImageSource, w: number, h: number): string | null {
  const scale = Math.min(1, 1000 / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.round(w * scale);
  c.height = Math.round(h * scale);
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(source, 0, 0, c.width, c.height);
  return jsQR(ctx.getImageData(0, 0, c.width, c.height).data, c.width, c.height)?.data || null;
}

export function Scanner({ onText, onClose }: { onText(t: string): void; onClose(): void }) {
  const video = useRef<HTMLVideoElement>(null);
  const cb = useRef(onText);
  cb.current = onText;
  const [error, setError] = useState('');
  useEffect(() => {
    let stream: MediaStream | undefined;
    let timer: ReturnType<typeof setTimeout>;
    let off = false;
    void (async () => {
      try {
        if (!navigator.mediaDevices) throw new Error('当前网址不是 HTTPS，浏览器不允许使用摄像头');
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        if (off) return stream.getTracks().forEach((t) => t.stop());
        const v = video.current!;
        v.srcObject = stream;
        await v.play();
        const scan = () => {
          if (off) return;
          const t = v.videoWidth ? decode(v, v.videoWidth, v.videoHeight) : null;
          if (t) return cb.current(t);
          timer = setTimeout(scan, 150);
        };
        scan();
      } catch (e) {
        if (!off) setError((e as Error).name === 'NotAllowedError' ? '没有摄像头权限' : (e as Error).name === 'NotFoundError' ? '没有找到摄像头' : (e as Error).message);
      }
    })();
    return () => { off = true; clearTimeout(timer); stream?.getTracks().forEach((t) => t.stop()); };
  }, []);
  return (
    <div className="scanner">
      {!error && <video ref={video} muted playsInline />}
      <ErrorText>{error && `${error}。可以改为选择二维码图片，或返回粘贴文字。`}</ErrorText>
      <div className="row">
        <label className="btn file" htmlFor="qr-image">选择图片<input id="qr-image" type="file" accept="image/*" onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (!f) return;
          const b = await createImageBitmap(f).catch(() => null);
          const t = b && decode(b, b.width, b.height);
          if (t) cb.current(t); else setError('图片里没有找到二维码');
        }} /></label>
        <Button type="button" onClick={onClose}>返回</Button>
      </div>
    </div>
  );
}
