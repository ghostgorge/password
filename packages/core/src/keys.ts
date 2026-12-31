/**
 * 密钥层级（详见 docs/安全设计.md）
 *
 *   主密码 ──Argon2id──┐
 *                      ├─ BLAKE2b ─→ root ─┬→ 包住 vaultKey（日常解锁）
 *   设备密钥（随机）───┘                   └→ 包住 sealSk（打开“重要”内容）
 *
 *   vaultKey：加密全部条目。指纹解锁只能取回它。
 *   sealSk  ：“重要”内容用 sealPk 写入，只有 sealSk 能读，因此读取时必须再输主密码。
 *             这是密码学上的限制，不只是界面上多弹一个框。
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { combine, split } from 'shamir-secret-sharing';
import {
  type Bytes, type KdfParams, DEFAULT_KDF, concat, decodeHuman, decrypt, encodeHuman, encrypt, equal,
  fromB64, hash, pwhash, random, randomId, sealKeypair, subkey, toB64, utf8, wipe,
} from './crypto.ts';

export interface RecoveryBox {
  /** 应急信封编号，用来核对几份碎片是否属于同一套 */
  id: string;
  box: string;
  createdAt: number;
  /** 恢复口令的 SHA-256。全部设备丢失时，服务器凭它确认来者持有足够的碎片 */
  authHash: string;
}

/** 保险库头：不含任何明文秘密，可以放心同步和备份。 */
export interface VaultHeader {
  v: 1;
  vaultId: string;
  rev: number;
  kdf: KdfParams;
  wrapVault: string;
  wrapSeal: string;
  sealPk: string;
  recovery: RecoveryBox | null;
  mac: string;
}

export const DEVICE_KEY_BYTES = 20;
const SHARE_PREFIX = 'YPS';
const DEVICE_KEY_PREFIX = 'YPK';

export const formatDeviceKey = (k: Bytes): string => encodeHuman(DEVICE_KEY_PREFIX, k);
export function parseDeviceKey(text: string): Bytes {
  const k = decodeHuman(DEVICE_KEY_PREFIX, text);
  if (k.length !== DEVICE_KEY_BYTES) throw new Error('设备密钥长度不对');
  return k;
}

function rootKeys(password: string, deviceKey: Bytes, kdf: KdfParams): { a: Bytes; b: Bytes } {
  const pw = pwhash(password, kdf);
  const root = hash(deviceKey, pw);
  const keys = { a: subkey(root, 1, 'yp-vault'), b: subkey(root, 2, 'yp-sealk') };
  wipe(pw, root);
  return keys;
}

const macKey = (vaultKey: Bytes): Bytes => subkey(vaultKey, 2, 'yp-headr');
export const itemKey = (vaultKey: Bytes): Bytes => subkey(vaultKey, 1, 'yp-items');
export const localKey = (vaultKey: Bytes): Bytes => subkey(vaultKey, 3, 'yp-local');

function headerMac(vaultKey: Bytes, h: VaultHeader): string {
  // 用固定顺序的数组做规范化，避免 JSON 键顺序带来歧义
  const canon = JSON.stringify([
    h.v, h.vaultId, h.rev, h.kdf.alg, h.kdf.ops, h.kdf.memKiB, h.kdf.salt,
    h.wrapVault, h.wrapSeal, h.sealPk,
    h.recovery ? [h.recovery.id, h.recovery.box, h.recovery.createdAt, h.recovery.authHash] : null,
  ]);
  return toB64(hash(utf8(canon), macKey(vaultKey)));
}

export const verifyHeader = (vaultKey: Bytes, h: VaultHeader): boolean => {
  try {
    return equal(fromB64(h.mac), fromB64(headerMac(vaultKey, h)));
  } catch {
    return false;
  }
};

function signed(vaultKey: Bytes, h: Omit<VaultHeader, 'mac'>): VaultHeader {
  const full = { ...h, mac: '' };
  return { ...full, mac: headerMac(vaultKey, full) };
}

const adVault = (id: string) => `yuepu|vault|${id}`;
const adSeal = (id: string) => `yuepu|seal|${id}`;
const adRecovery = (id: string, env: string) => `yuepu|recovery|${id}|${env}`;

function wrap(password: string, deviceKey: Bytes, vaultId: string, vaultKey: Bytes, sealSk: Bytes, params: { ops: number; memKiB: number }) {
  const kdf: KdfParams = { alg: 'argon2id13', ...params, salt: toB64(random(16)) };
  const { a, b } = rootKeys(password, deviceKey, kdf);
  const out = {
    kdf,
    wrapVault: encrypt(a, vaultKey, adVault(vaultId)),
    wrapSeal: encrypt(b, sealSk, adSeal(vaultId)),
  };
  wipe(a, b);
  return out;
}

export function createKeys(password: string, params: { ops: number; memKiB: number } = DEFAULT_KDF) {
  const vaultId = randomId();
  const vaultKey = random(32);
  const deviceKey = random(DEVICE_KEY_BYTES);
  const { pk, sk } = sealKeypair();
  const header = signed(vaultKey, {
    v: 1, vaultId, rev: 1, sealPk: toB64(pk), recovery: null,
    ...wrap(password, deviceKey, vaultId, vaultKey, sk, params),
  });
  wipe(sk);
  return { header, vaultKey, deviceKey };
}

export function unlockKeys(password: string, deviceKey: Bytes, h: VaultHeader): { vaultKey: Bytes; sealSk: Bytes } {
  const { a, b } = rootKeys(password, deviceKey, h.kdf);
  try {
    const vaultKey = decrypt(a, h.wrapVault, adVault(h.vaultId));
    if (!verifyHeader(vaultKey, h)) throw new Error('保险库头校验失败，数据可能被篡改');
    return { vaultKey, sealSk: decrypt(b, h.wrapSeal, adSeal(h.vaultId)) };
  } finally {
    wipe(a, b);
  }
}

export function rewrap(
  h: VaultHeader, password: string, deviceKey: Bytes, vaultKey: Bytes, sealSk: Bytes,
  params: { ops: number; memKiB: number } = DEFAULT_KDF,
): VaultHeader {
  return signed(vaultKey, { ...h, rev: h.rev + 1, ...wrap(password, deviceKey, h.vaultId, vaultKey, sealSk, params) });
}

// ---- 应急信封：恢复密钥拆成 n 份，任意 k 份可还原 ----

const recoveryWrapKey = (rk: Bytes) => subkey(rk, 1, 'yp-recov');
/** 凭碎片向同步服务器证明身份用的口令，与解密密钥相互独立。 */
const recoveryAuth = (rk: Bytes) => toB64(subkey(rk, 2, 'yp-rauth'));

export interface Envelope {
  header: VaultHeader;
  shares: string[];
}

export async function createEnvelope(
  h: VaultHeader, deviceKey: Bytes, vaultKey: Bytes, sealSk: Bytes, shares = 3, threshold = 2,
): Promise<Envelope> {
  const rk = random(32);
  const envId = random(4);
  const id = toB64(envId);
  const wk = recoveryWrapKey(rk);
  const payload = concat(vaultKey, sealSk, deviceKey);
  const header = signed(vaultKey, {
    ...h, rev: h.rev + 1,
    recovery: {
      id, box: encrypt(wk, payload, adRecovery(h.vaultId, id)), createdAt: Date.now(),
      authHash: toB64(sha256(utf8(recoveryAuth(rk)))),
    },
  });
  const parts = await split(rk, shares, threshold);
  const out = {
    header,
    shares: parts.map((p) => encodeHuman(SHARE_PREFIX, concat(new Uint8Array([threshold]), envId, p))),
  };
  wipe(rk, wk, payload, ...parts);
  return out;
}

export function removeEnvelope(h: VaultHeader, vaultKey: Bytes): VaultHeader {
  return signed(vaultKey, { ...h, rev: h.rev + 1, recovery: null });
}

export async function combineShares(texts: string[]): Promise<{ rk: Bytes; auth: string; envelopeId: string }> {
  const parsed = [...new Set(texts.map((t) => t.trim()).filter(Boolean))].map((t) => {
    const raw = decodeHuman(SHARE_PREFIX, t);
    return { k: raw[0], env: toB64(raw.slice(1, 5)), part: raw.slice(5) };
  });
  if (!parsed.length) throw new Error('请填写应急碎片');
  if (parsed.some((p) => p.env !== parsed[0].env)) throw new Error('这几份碎片不是同一套，请核对打印日期');
  const uniq = new Map(parsed.map((p) => [toB64(p.part), p]));
  if (uniq.size < parsed[0].k) throw new Error(`至少需要 ${parsed[0].k} 份不同的碎片`);
  const rk = await combine([...uniq.values()].map((p) => p.part));
  return { rk, auth: recoveryAuth(rk), envelopeId: parsed[0].env };
}

export function openRecovery(h: VaultHeader, rk: Bytes): { vaultKey: Bytes; sealSk: Bytes; deviceKey: Bytes } {
  if (!h.recovery) throw new Error('这个保险库没有设置应急信封');
  const raw = decrypt(recoveryWrapKey(rk), h.recovery.box, adRecovery(h.vaultId, h.recovery.id));
  const keys = { vaultKey: raw.slice(0, 32), sealSk: raw.slice(32, 64), deviceKey: raw.slice(64) };
  if (!verifyHeader(keys.vaultKey, h)) throw new Error('保险库头校验失败，数据可能被篡改');
  return keys;
}
