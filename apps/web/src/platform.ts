/** 各端差异都收在这里：网页、桌面（Tauri）、安卓（Capacitor）、浏览器插件。 */

export interface FillEntry {
  id: string;
  title: string;
  username: string;
  password: string;
  domains: string[];
  /** “留一截”缺的位数，填充后提醒补上 */
  missing: number;
}

/** 安卓原生插件，实现见 apps/android/android/app/src/main/java/app/yuepu/android/YuepuPlugin.kt */
interface NativePlugin {
  info(): Promise<{ model: string }>;
  biometricStatus(): Promise<{ available: boolean; enrolled: boolean }>;
  biometricSave(o: { key: string }): Promise<void>;
  biometricLoad(): Promise<{ key: string }>;
  biometricClear(): Promise<void>;
  autofillStatus(): Promise<{ supported: boolean; active: boolean; ready: boolean }>;
  autofillOpenSettings(): Promise<void>;
  autofillSync(o: { entries: string }): Promise<void>;
  autofillClear(): Promise<void>;
  copy(o: { text: string; secret: boolean }): Promise<void>;
  saveFile(o: { name: string; mime: string; text: string }): Promise<{ saved: boolean }>;
  print(o: { name: string }): Promise<void>;
}

interface Globals {
  /** 由安卓壳注入，这里直接用它的底层调用，网页层因此不必依赖 Capacitor 的 JS 包 */
  Capacitor?: { isNativePlatform?(): boolean; nativePromise?(plugin: string, method: string, options?: unknown): Promise<unknown> };
  __TAURI__?: { clipboardManager?: { writeText(t: string): Promise<void>; readText(): Promise<string> } };
}
const g = globalThis as unknown as Globals;

export const native: NativePlugin | null = g.Capacitor?.isNativePlatform?.() && g.Capacitor.nativePromise
  ? (new Proxy({}, { get: (_t, method: string) => (o?: unknown) => g.Capacitor!.nativePromise!('Yuepu', method, o ?? {}) }) as NativePlugin)
  : null;
export const tauri = g.__TAURI__ ?? null;
export const isExtension = location.protocol === 'chrome-extension:' || location.protocol === 'moz-extension:';
export const kind: 'android' | 'desktop' | 'extension' | 'web' = native ? 'android' : tauri ? 'desktop' : isExtension ? 'extension' : 'web';

/** 网页端由同步服务器托管时，同步地址就是当前网址 */
export const defaultServer = kind === 'web' ? location.origin : '';

export async function guessDeviceName(): Promise<string> {
  if (native) return (await native.info().catch(() => ({ model: '' }))).model || '安卓手机';
  const ua = navigator.userAgent;
  const os = /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? '安卓' : /iPhone|iPad/.test(ua) ? 'iPhone' : /Mac/.test(ua) ? 'Mac' : 'Linux';
  return { desktop: `${os} 电脑`, extension: `${os} 浏览器插件`, web: `${os} 网页`, android: '安卓手机' }[kind];
}

const CLIP_SECONDS = 30;
/** 手机退到后台后系统可能暂停应用，清空时间不能保证准确，所以不报秒数 */
export const CLIP_NOTE = native ? '稍后会清空剪贴板' : `${CLIP_SECONDS} 秒后清空剪贴板`;
let clipTimer: ReturnType<typeof setTimeout> | undefined;

async function rawCopy(text: string): Promise<void> {
  if (tauri?.clipboardManager) return tauri.clipboardManager.writeText(text);
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(text);
  // 内网 HTTP 下没有剪贴板接口，退回老办法
  const ta = document.createElement('textarea');
  ta.value = text || ' ';
  ta.className = 'offscreen';
  document.body.append(ta);
  ta.select();
  const ok = document.execCommand('copy');
  ta.remove();
  if (!ok) throw new Error('无法写入剪贴板');
}

export async function copy(text: string, secret: boolean): Promise<void> {
  if (native) return native.copy({ text, secret }); // 清空由原生端负责，应用退到后台也有效
  await rawCopy(text);
  clearTimeout(clipTimer);
  if (!secret) return;
  clipTimer = setTimeout(() => void clearClip(text), CLIP_SECONDS * 1000);
}

async function clearClip(expected: string): Promise<void> {
  if (tauri?.clipboardManager) {
    const now = await tauri.clipboardManager.readText().catch(() => '');
    if (now === expected) await tauri.clipboardManager.writeText('');
    return;
  }
  // 浏览器只允许有焦点的页面改剪贴板；没焦点就等主人回来时再清
  if (document.hasFocus()) await rawCopy('').catch(() => undefined);
  else window.addEventListener('focus', () => void rawCopy('').catch(() => undefined), { once: true });
}

export async function saveFile(name: string, text: string, mime = 'application/octet-stream'): Promise<void> {
  if (native) return void (await native.saveFile({ name, mime, text }));
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export const print = (name: string): void => {
  if (native) void native.print({ name });
  else window.print();
};
