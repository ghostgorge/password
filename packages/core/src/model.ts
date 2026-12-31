import { randomId } from './crypto.ts';

export type ItemType = 'login' | 'phone' | 'card' | 'identity' | 'wifi' | 'license' | 'note' | 'plan';
export type Level = 'normal' | 'important';
export type Category = 'payment' | 'email' | 'social' | 'work' | 'shopping' | 'other';

/**
 * 账号之间的关系。箭头方向：本条目 → 它依赖的手机号 / 邮箱 / 第三方账号。
 * code / oauth / recover：控制了对方就能进入本账号
 * twofa：对方只是第二道验证
 * bind：只是登记了一下，不能用来登录
 */
export type LinkRole = 'code' | 'oauth' | 'recover' | 'twofa' | 'bind';
export interface Link {
  to: string;
  role: LinkRole;
}

export interface Expiry {
  id: string;
  label: string;
  /** YYYY-MM-DD */
  date: string;
  remindDays: number;
}

export interface Secrets {
  /** password / totp / number / cvv / pin / key / content … */
  fields: Record<string, string>;
  history: { value: string; at: number }[];
}

/** “留一截”：库里只存密码的前半部分，missing 位记在主人脑子里。 */
export interface Tail {
  missing: number;
  hint: string;
}

export interface PlanStep {
  id: string;
  itemId: string | null;
  text: string;
  group: string;
  done: boolean;
}
export interface Plan {
  kind: 'change' | 'lost';
  targetId: string;
  steps: PlanStep[];
}

export interface Conflict {
  id: string;
  field: string;
  value: unknown;
  at: number;
  device: string;
  /** 冲突的是密码时，连同它的“留一截”、强度等信息一起留底 */
  meta?: Partial<Pick<Item, 'tail' | 'strength' | 'pwChangedAt' | 'hasTotp'>>;
}

export interface Item {
  id: string;
  type: ItemType;
  title: string;
  fav: boolean;
  tags: string[];
  category: Category;
  level: Level;
  urls: string[];
  username: string;
  links: Link[];
  expires: Expiry[];
  note: string;
  /** normal 级别放 secrets；important 级别放 sealed，二者必居其一 */
  secrets: Secrets | null;
  sealed: string | null;
  hasTotp: boolean;
  tail: Tail | null;
  /** 保存密码时算好的强度（0-4）。important 级别不解封也能提示弱密码 */
  strength: number | null;
  pwChangedAt: number | null;
  plan: Plan | null;
  createdAt: number;
  updatedAt: number;
  updatedBy: string;
  deletedAt: number | null;
  /** 彻底删除后只留这个空壳，让其他设备知道它没了 */
  purged: boolean;
  rev: number;
  conflicts: Conflict[];
}

export const emptySecrets = (): Secrets => ({ fields: {}, history: [] });

export function newItem(type: ItemType, patch: Partial<Item> = {}): Item {
  const now = Date.now();
  return {
    id: randomId(), type, title: '', fav: false, tags: [], category: 'other', level: 'normal', urls: [],
    username: '', links: [], expires: [], note: '', secrets: emptySecrets(), sealed: null, hasTotp: false,
    tail: null, strength: null, pwChangedAt: null, plan: null, createdAt: now, updatedAt: now, updatedBy: '',
    deletedAt: null, purged: false, rev: 0, conflicts: [], ...patch,
  };
}

export function tombstone(it: Item, device: string): Item {
  return {
    ...newItem(it.type, { id: it.id }), secrets: null, purged: true, createdAt: it.createdAt,
    updatedAt: Date.now(), updatedBy: device, rev: it.rev + 1, deletedAt: it.deletedAt ?? Date.now(),
  };
}

export const HISTORY_LIMIT = 10;
export const TRASH_DAYS = 30;

export const TYPE_LABEL: Record<ItemType, string> = {
  login: '账号', phone: '手机号', card: '银行卡', identity: '证件', wifi: 'Wi-Fi', license: '序列号', note: '加密笔记', plan: '处理清单',
};
export const CATEGORY_LABEL: Record<Category, string> = {
  payment: '支付理财', email: '邮箱', social: '社交', work: '工作', shopping: '购物', other: '其他',
};
export const ROLE_LABEL: Record<LinkRole, string> = {
  code: '验证码登录', oauth: '扫码 / 授权登录', recover: '可找回密码', twofa: '二次验证', bind: '仅绑定',
};
export const SECRET_LABEL: Record<string, string> = {
  password: '密码', totp: '两步验证密钥', number: '号码', cvv: '安全码', pin: 'PIN / 服务密码', key: '序列号', content: '内容',
};
/** 每种类型默认显示哪些保密字段 */
export const TYPE_SECRETS: Record<ItemType, string[]> = {
  login: ['password', 'totp'], phone: ['pin'], card: ['number', 'cvv', 'pin'], identity: ['number'],
  wifi: ['password'], license: ['key'], note: ['content'], plan: [],
};
