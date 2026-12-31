import { hmac } from '@noble/hashes/hmac.js';
import { sha1 } from '@noble/hashes/legacy.js';
import { sha256, sha512 } from '@noble/hashes/sha2.js';

export interface TotpConfig {
  secret: Uint8Array;
  algorithm: 'SHA1' | 'SHA256' | 'SHA512';
  digits: number;
  period: number;
}

function base32(s: string): Uint8Array {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const out: number[] = [];
  let acc = 0;
  let bits = 0;
  for (const c of s.toUpperCase().replace(/[\s=-]/g, '')) {
    const v = A.indexOf(c);
    if (v < 0) throw new Error('两步验证密钥格式不对');
    acc = (acc << 5) | v;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((acc >> bits) & 255);
      acc &= (1 << bits) - 1;
    }
  }
  if (!out.length) throw new Error('两步验证密钥为空');
  return new Uint8Array(out);
}

/** 接受 otpauth:// 链接，或网站给出的 Base32 密钥。 */
export function parseTotp(text: string): TotpConfig {
  const t = text.trim();
  if (!t.toLowerCase().startsWith('otpauth://')) return { secret: base32(t), algorithm: 'SHA1', digits: 6, period: 30 };
  const u = new URL(t);
  if (!/^otpauth:\/\/totp/i.test(t)) throw new Error('只支持基于时间的验证码（TOTP）');
  const algorithm = (u.searchParams.get('algorithm') ?? 'SHA1').toUpperCase().replace('-', '') as TotpConfig['algorithm'];
  const digits = Number(u.searchParams.get('digits') ?? 6);
  const period = Number(u.searchParams.get('period') ?? 30);
  if (!['SHA1', 'SHA256', 'SHA512'].includes(algorithm) || !(digits >= 6 && digits <= 8) || !(period >= 10 && period <= 300)) {
    throw new Error('不支持的两步验证参数');
  }
  return { secret: base32(u.searchParams.get('secret') ?? ''), algorithm, digits, period };
}

export function totp(cfg: TotpConfig, now = Date.now()): { code: string; remaining: number } {
  const sec = Math.floor(now / 1000);
  const msg = new Uint8Array(8);
  new DataView(msg.buffer).setBigUint64(0, BigInt(Math.floor(sec / cfg.period)));
  const h = { SHA1: sha1, SHA256: sha256, SHA512: sha512 }[cfg.algorithm];
  const mac = hmac(h, cfg.secret, msg);
  const at = mac[mac.length - 1] & 15;
  const n = new DataView(mac.buffer, mac.byteOffset).getUint32(at) & 0x7fffffff;
  return { code: String(n % 10 ** cfg.digits).padStart(cfg.digits, '0'), remaining: cfg.period - (sec % cfg.period) };
}
