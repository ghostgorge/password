/**
 * 加密原语的薄封装。这里不发明任何算法，只组合 libsodium 的现成构件：
 * Argon2id（口令派生）、XChaCha20-Poly1305（对称加密）、X25519 sealed box（只写加密）、BLAKE2b（哈希 / MAC）。
 */
import sodium from 'libsodium-wrappers-sumo';

export type Bytes = Uint8Array;

export const ready = (): Promise<void> => sodium.ready;

const B64 = () => sodium.base64_variants.URLSAFE_NO_PADDING;

export const toB64 = (b: Bytes): string => sodium.to_base64(b, B64());
export const fromB64 = (s: string): Bytes => sodium.from_base64(s, B64());
export const utf8 = (s: string): Bytes => new TextEncoder().encode(s);
export const fromUtf8 = (b: Bytes): string => new TextDecoder().decode(b);
export const random = (n: number): Bytes => sodium.randombytes_buf(n);
export const randomId = (): string => toB64(random(16));
export const wipe = (...keys: (Bytes | null | undefined)[]): void => keys.forEach((k) => k?.fill(0));

export function concat(...parts: Bytes[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** 无偏的 [0, n) 随机整数。 */
export const randomInt = (n: number): number => sodium.randombytes_uniform(n);

export const hash = (data: Bytes, key?: Bytes, len = 32): Bytes => sodium.crypto_generichash(len, data, key ?? null);

export const equal = (a: Bytes, b: Bytes): boolean => a.length === b.length && sodium.memcmp(a, b);

/** 由主密钥派生子密钥，purpose 必须恰好 8 个 ASCII 字符。 */
export const subkey = (key: Bytes, id: number, purpose: string): Bytes =>
  sodium.crypto_kdf_derive_from_key(32, id, purpose, key);

export interface KdfParams {
  alg: 'argon2id13';
  ops: number;
  memKiB: number;
  salt: string;
}

export const DEFAULT_KDF = { ops: 3, memKiB: 64 * 1024 } as const;

export function pwhash(password: string, p: KdfParams): Bytes {
  // 参数来自可能被篡改的服务器或备份文件，先限制范围，避免被用来耗尽内存。
  if (p.alg !== 'argon2id13' || p.ops < 1 || p.ops > 20 || p.memKiB < 8 || p.memKiB > 1024 * 1024) {
    throw new Error('不支持的密钥派生参数');
  }
  return sodium.crypto_pwhash(
    32,
    utf8(password.normalize('NFKC')),
    fromB64(p.salt),
    p.ops,
    p.memKiB * 1024,
    sodium.crypto_pwhash_ALG_ARGON2ID13,
  );
}

const PAD = 256;

/** 加密。ad（附加数据）把密文绑定到用途和位置，密文被挪到别处就解不开。 */
export function encrypt(key: Bytes, plain: Bytes, ad: string): string {
  const nonce = random(sodium.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES);
  // 填充到 256 字节的倍数，让服务器难以从长度猜内容。
  const padded = sodium.pad(plain, PAD);
  const ct = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(padded, utf8(ad), null, nonce, key);
  return `1.${toB64(concat(nonce, ct))}`;
}

export class DecryptError extends Error {
  constructor() {
    super('解密失败：密钥不对，或数据已损坏');
    this.name = 'DecryptError';
  }
}

export function decrypt(key: Bytes, blob: string, ad: string): Bytes {
  try {
    if (!blob.startsWith('1.')) throw new Error('version');
    const raw = fromB64(blob.slice(2));
    const n = sodium.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES;
    const padded = sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(
      null,
      raw.subarray(n),
      utf8(ad),
      raw.subarray(0, n),
      key,
    );
    return sodium.unpad(padded, PAD);
  } catch {
    throw new DecryptError();
  }
}

export const encryptJson = (key: Bytes, value: unknown, ad: string): string =>
  encrypt(key, utf8(JSON.stringify(value)), ad);
export const decryptJson = <T>(key: Bytes, blob: string, ad: string): T =>
  JSON.parse(fromUtf8(decrypt(key, blob, ad))) as T;

export function sealKeypair(): { pk: Bytes; sk: Bytes } {
  const kp = sodium.crypto_box_keypair();
  return { pk: kp.publicKey, sk: kp.privateKey };
}

/** 只写加密：任何人有公钥就能写，只有私钥能读。用于“重要”级别的内容。 */
export const sealJson = (pk: Bytes, value: unknown): string =>
  `1.${toB64(sodium.crypto_box_seal(sodium.pad(utf8(JSON.stringify(value)), PAD), pk))}`;

export function openSealedJson<T>(sk: Bytes, blob: string): T {
  try {
    const pk = sodium.crypto_scalarmult_base(sk);
    const padded = sodium.crypto_box_seal_open(fromB64(blob.slice(2)), pk, sk);
    return JSON.parse(fromUtf8(sodium.unpad(padded, PAD))) as T;
  } catch {
    throw new DecryptError();
  }
}

// ---- 人可以抄写的编码：Crockford Base32（没有 I L O U），4 个一组 ----

const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export function toB32(b: Bytes): string {
  let bits = 0;
  let acc = 0;
  let out = '';
  for (const byte of b) {
    acc = (acc << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += B32[(acc >> bits) & 31];
      acc &= (1 << bits) - 1;
    }
  }
  if (bits) out += B32[(acc << (5 - bits)) & 31];
  return out;
}

export function fromB32(s: string): Bytes {
  const clean = s.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  const out: number[] = [];
  let bits = 0;
  let acc = 0;
  for (const c of clean) {
    const v = B32.indexOf(c);
    if (v < 0) throw new Error(`无法识别的字符“${c}”`);
    acc = (acc << 5) | v;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((acc >> bits) & 255);
      acc &= (1 << bits) - 1;
    }
  }
  return new Uint8Array(out);
}

/** 带校验和的可抄写编码，抄错一个字符就能发现。 */
export function encodeHuman(prefix: string, data: Bytes): string {
  const sum = hash(concat(utf8(prefix), data), undefined, 16).subarray(0, 2);
  const body = toB32(concat(data, sum)).match(/.{1,4}/g)!.join('-');
  return `${prefix}-${body}`;
}

export function decodeHuman(prefix: string, text: string): Bytes {
  const t = text.trim().toUpperCase().replace(/\s/g, '');
  if (!t.startsWith(prefix)) throw new Error(`应以 ${prefix} 开头`);
  const raw = fromB32(t.slice(prefix.length));
  if (raw.length < 3) throw new Error('内容不完整');
  const data = raw.slice(0, -2);
  const sum = hash(concat(utf8(prefix), data), undefined, 16).subarray(0, 2);
  if (!equal(sum, raw.slice(-2))) throw new Error('校验不通过，请检查是否抄错');
  return data;
}
