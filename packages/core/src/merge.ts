/**
 * 三方合并：base 是上次同步成功的版本，local / remote 是两端各自改过的版本。
 * 原则：能自动合并的自动合并；同一字段两边都改了，就取较新的一份生效，另一份存进 conflicts 等主人选，绝不悄悄丢弃。
 */
import { randomId } from './crypto.ts';
import type { Conflict, Item, Plan, Secrets } from './model.ts';
import { HISTORY_LIMIT } from './model.ts';

const same = (a: unknown, b: unknown): boolean => stable(a) === stable(b);
function stable(v: unknown): string {
  return JSON.stringify(v, (_k, x) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1)))
      : x,
  ) ?? 'undefined';
}

/** 集合型数组：两边的增删都保留 */
function mergeSet<T>(base: T[], local: T[], remote: T[], key: (t: T) => string): T[] {
  const [b, l, r] = [base, local, remote].map((a) => new Map(a.map((x) => [key(x), x])));
  const out: T[] = [];
  for (const k of new Set([...l.keys(), ...r.keys()])) {
    const inL = l.get(k);
    const inR = r.get(k);
    const was = b.get(k);
    if (inL !== undefined && inR !== undefined) out.push(same(inL, was) ? inR : inL);
    else {
      const only = (inL ?? inR) as T;
      // 只剩一边有：对方删了且这边没改 → 删；其余情况保留
      if (was === undefined || !same(only, was)) out.push(only);
    }
  }
  return out;
}

export type SealFn = (id: string, s: Secrets) => string;

export function merge3(base: Item | null, local: Item, remote: Item, seal: SealFn): Item {
  if (same(local, remote)) return remote;
  const b = base ?? ({ ...remote, conflicts: [] } as Item);
  // 没有共同祖先（例如从备份恢复到新库）时，把“两边不同”一律视为都改过
  const noBase = base === null;
  if (local.purged || remote.purged) {
    const [gone, alive] = local.purged ? [local, remote] : [remote, local];
    if (alive.purged) return remote;
    const aliveEdited = noBase || !sameContent(alive, b);
    const win = aliveEdited ? { ...alive, deletedAt: null } : gone;
    return { ...win, rev: Math.max(local.rev, remote.rev) + 1 };
  }

  const localNewer = local.updatedAt >= remote.updatedAt;
  const [win, lose] = localNewer ? [local, remote] : [remote, local];
  const conflicts: Conflict[] = [];
  const clash = (field: string, value: unknown, meta?: Conflict['meta']) => {
    conflicts.push({ id: randomId(), field, value, at: lose.updatedAt, device: lose.updatedBy, ...(meta ? { meta } : {}) });
  };

  /** 返回合并值；keep 表示冲突时要不要留底 */
  const pick = <K extends keyof Item>(k: K, keep: boolean): Item[K] => {
    if (same(local[k], remote[k])) return remote[k];
    if (!noBase && same(local[k], b[k])) return remote[k];
    if (!noBase && same(remote[k], b[k])) return local[k];
    if (keep && lose[k] !== '' && lose[k] !== null) clash(k, lose[k]);
    return win[k];
  };

  const out: Item = {
    ...win,
    title: pick('title', true),
    username: pick('username', true),
    note: pick('note', true),
    fav: pick('fav', false),
    category: pick('category', false),
    type: pick('type', false),
    tags: mergeSet(noBase ? [] : b.tags, local.tags, remote.tags, String),
    urls: mergeSet(noBase ? [] : b.urls, local.urls, remote.urls, String),
    links: mergeSet(noBase ? [] : b.links, local.links, remote.links, (l) => `${l.to}|${l.role}`),
    expires: mergeSet(noBase ? [] : b.expires, local.expires, remote.expires, (e) => e.id),
    plan: mergePlan(b.plan, local.plan, remote.plan),
    createdAt: Math.min(local.createdAt, remote.createdAt),
    updatedAt: Math.max(local.updatedAt, remote.updatedAt),
    rev: Math.max(local.rev, remote.rev) + 1,
    deletedAt: mergeDeleted(noBase ? null : b, local, remote),
  };

  mergeSecrets(noBase ? null : b, local, remote, win, lose, out, seal, clash);
  out.conflicts = [
    ...mergeSet(noBase ? [] : b.conflicts, local.conflicts, remote.conflicts, (c) => c.id),
    ...conflicts,
  ];
  return out;
}

const BOOK = { deletedAt: 0, rev: 0, updatedAt: 0, updatedBy: '' };
const sameContent = (a: Item, b: Item) => same({ ...a, ...BOOK }, { ...b, ...BOOK });

/** 一边删除、另一边继续编辑：以编辑为准，避免误删 */
function mergeDeleted(base: Item | null, local: Item, remote: Item): number | null {
  if (local.deletedAt !== null && remote.deletedAt !== null) return Math.max(local.deletedAt, remote.deletedAt);
  if (local.deletedAt === null && remote.deletedAt === null) return null;
  if (!base || base.deletedAt !== null) return null;
  const [gone, alive] = local.deletedAt !== null ? [local, remote] : [remote, local];
  return sameContent(base, alive) ? gone.deletedAt : null;
}

const secretGroup = (i: Item) => ({
  level: i.level, secrets: i.secrets, sealed: i.sealed, tail: i.tail,
  strength: i.strength, pwChangedAt: i.pwChangedAt, hasTotp: i.hasTotp,
});

function mergeSecrets(
  base: Item | null, local: Item, remote: Item, win: Item, lose: Item, out: Item, seal: SealFn,
  clash: (f: string, v: unknown, meta?: Conflict['meta']) => void,
): void {
  const [g, l, r] = [base && secretGroup(base), secretGroup(local), secretGroup(remote)];
  if (same(l, r)) return void Object.assign(out, r);
  if (g && same(l, g)) return void Object.assign(out, r);
  if (g && same(r, g)) return void Object.assign(out, l);

  if (local.secrets && remote.secrets && (!base || base.secrets)) {
    // 两边都是普通级别：逐个字段合并
    const bf = base?.secrets?.fields ?? {};
    const [lf, rf] = [local.secrets.fields, remote.secrets.fields];
    const fields: Record<string, string> = {};
    for (const k of new Set([...Object.keys(lf), ...Object.keys(rf)])) {
      const [x, y, z] = [lf[k] ?? '', rf[k] ?? '', bf[k] ?? ''];
      let v: string;
      if (x === y) v = x;
      else if (base && x === z) v = y;
      else if (base && y === z) v = x;
      else {
        v = win.secrets!.fields[k] ?? '';
        const other = lose.secrets!.fields[k] ?? '';
        if (other) clash(`secrets.${k}`, other, k === 'password' ? { tail: lose.tail, strength: lose.strength, pwChangedAt: lose.pwChangedAt } : undefined);
      }
      if (v) fields[k] = v;
    }
    const pwFrom = fields.password === (win.secrets!.fields.password ?? '') ? win : lose;
    Object.assign(out, secretGroup(pwFrom), {
      hasTotp: Boolean(fields.totp),
      secrets: {
        fields,
        history: mergeSet(base?.secrets?.history ?? [], local.secrets.history, remote.secrets.history, (h) => `${h.at}|${h.value}`)
          .sort((a, c) => c.at - a.at).slice(0, HISTORY_LIMIT),
      },
    });
    return;
  }

  // 任意一边是“重要”级别：密文无法逐字段比较，整组取较新的，另一组封存留底。
  // 如果较新的是普通级别，也按“重要”处理，避免合并让保护级别悄悄降低。
  const asSealed = (i: Item): string => i.sealed ?? seal(i.id, i.secrets!);
  Object.assign(out, secretGroup(win), { level: 'important', secrets: null, sealed: asSealed(win) });
  clash('sealed', asSealed(lose), { tail: lose.tail, strength: lose.strength, pwChangedAt: lose.pwChangedAt, hasTotp: lose.hasTotp });
}

function mergePlan(base: Plan | null, local: Plan | null, remote: Plan | null): Plan | null {
  if (!local || !remote) return local ?? remote;
  return {
    ...remote,
    steps: mergeSet(base?.steps ?? [], remote.steps, local.steps, (s) => s.id).map((s) => {
      const l = local.steps.find((x) => x.id === s.id);
      const r = remote.steps.find((x) => x.id === s.id);
      const was = base?.steps.find((x) => x.id === s.id);
      if (!l || !r || l.done === r.done) return s;
      return { ...s, done: was ? !was.done : true };
    }),
  };
}
