/** 账号关系：谁能打开谁，以及由此推出的换号 / 丢手机清单。 */
import type { Category, Item, LinkRole, Plan, PlanStep } from './model.ts';
import { randomId } from './crypto.ts';

const TAKEOVER: ReadonlySet<LinkRole> = new Set(['code', 'oauth', 'recover']);
const alive = (i: Item) => !i.deletedAt && !i.purged && i.type !== 'plan';

export interface Dependent {
  item: Item;
  roles: LinkRole[];
}

export function dependentsOf(items: Item[], id: string): Dependent[] {
  return items
    .filter((i) => alive(i) && i.id !== id)
    .map((item) => ({ item, roles: item.links.filter((l) => l.to === id).map((l) => l.role) }))
    .filter((d) => d.roles.length > 0);
}

export type Exposure = 'exposed' | 'guarded' | 'weakened';
export interface Reach {
  item: Item;
  depth: number;
  via: string;
  roles: LinkRole[];
  /** exposed 可被直接接管；guarded 有另外的二次验证挡着；weakened 只丢了第二道验证 */
  state: Exposure;
}

/** 从一个手机号 / 账号失守出发，推算会牵连到哪些账号。guarded 与 weakened 不再向下传播。 */
export function blastRadius(items: Item[], startId: string): Reach[] {
  const live = items.filter(alive);
  const lost = new Set([startId]);
  const found = new Map<string, Reach>();
  let frontier = [startId];
  let depth = 0;
  while (frontier.length) {
    depth++;
    const next: string[] = [];
    for (const via of frontier) {
      for (const { item, roles } of dependentsOf(live, via)) {
        if (lost.has(item.id)) continue;
        const twofa = item.links.filter((l) => l.role === 'twofa');
        let state: Exposure;
        if (roles.some((r) => TAKEOVER.has(r))) {
          state = twofa.some((l) => !lost.has(l.to)) || item.hasTotp ? 'guarded' : 'exposed';
        } else if (roles.includes('twofa')) state = 'weakened';
        else continue;
        const prev = found.get(item.id);
        // 先被判为 guarded/weakened 的，后来可能因为第二道验证也失守而升级为 exposed
        if (state === 'exposed') {
          lost.add(item.id);
          next.push(item.id);
        } else if (prev) continue;
        // via 记的是真正让它失守的那一环，而不是最先碰到的那一环
        found.set(item.id, { item, depth, via, roles, state });
      }
    }
    // 新失守的账号可能正好是别人的第二道验证，重新检查那些 guarded 的条目
    if (next.length) {
      for (const r of found.values()) {
        if (r.state !== 'guarded' || r.item.hasTotp) continue;
        if (r.item.links.filter((l) => l.role === 'twofa').every((l) => lost.has(l.to))) {
          r.state = 'exposed';
          lost.add(r.item.id);
          next.push(r.item.id);
        }
      }
    }
    frontier = next;
  }
  return [...found.values()].sort((a, b) => a.depth - b.depth || rank(a.item) - rank(b.item));
}

const ORDER: Category[] = ['payment', 'email', 'social', 'work', 'shopping', 'other'];
const rank = (i: Item) => ORDER.indexOf(i.category);

export interface Anchor {
  item: Item;
  direct: number;
  total: number;
}

/** 被别的账号依赖的手机号 / 邮箱 / 社交账号，按牵连数量排序。 */
export function anchors(items: Item[]): Anchor[] {
  return items
    .filter((i) => alive(i) && (i.type === 'phone' || items.some((o) => alive(o) && o.links.some((l) => l.to === i.id))))
    .map((item) => ({ item, direct: dependentsOf(items, item.id).length, total: blastRadius(items, item.id).filter((r) => r.state === 'exposed').length }))
    .sort((a, b) => b.direct - a.direct);
}

const GROUP: Record<Category, string> = {
  payment: '支付理财', email: '邮箱', social: '社交', work: '工作', shopping: '购物', other: '其他',
};

/** 生成处理清单。change：主动更换，先绑新的再停旧的；lost：手机丢了 / 账号被盗，先止损。 */
export function makePlan(items: Item[], targetId: string, kind: Plan['kind']): Plan {
  const target = items.find((i) => i.id === targetId);
  if (!target) throw new Error('找不到这个条目');
  const isPhone = target.type === 'phone';
  const step = (group: string, text: string, itemId: string | null = null): PlanStep => ({ id: randomId(), group, text, itemId, done: false });
  const steps: PlanStep[] = [];

  if (kind === 'lost') {
    if (isPhone) {
      steps.push(
        step('马上做', '用别人的手机联系运营商，挂失这个号码（防止对方收验证码）'),
        step('马上做', '联系银行和支付平台，临时冻结支付功能'),
        step('马上做', '用查找手机功能锁定或抹掉丢失的手机'),
        step('马上做', '在钥谱的“设置”里移除丢失的手机'),
      );
    } else {
      steps.push(step('马上做', `修改“${target.title}”的密码，并退出所有其他设备`, target.id));
    }
    for (const r of blastRadius(items, targetId).sort((a, b) => rank(a.item) - rank(b.item) || a.depth - b.depth)) {
      const what = r.state === 'exposed' ? '改密码、退出其他设备，并检查登录记录'
        : r.state === 'guarded' ? '有二次验证保护，仍建议改密码' : '更换二次验证方式';
      steps.push(step(GROUP[r.item.category], what, r.item.id));
    }
    if (isPhone) steps.push(step('收尾', '补办手机卡后，确认各账号能正常收到验证码'));
  } else {
    steps.push(step('换之前', '先保留旧的，等下面全部换绑完再停用'));
    for (const d of dependentsOf(items, targetId).sort((a, b) => rank(a.item) - rank(b.item))) {
      steps.push(step(GROUP[d.item.category], '换绑到新的', d.item.id));
    }
    steps.push(step('收尾', '用新的方式逐个登录验证一次'), step('收尾', isPhone ? '去营业厅或线上办理旧号注销' : '停用旧账号'));
  }
  return { kind, targetId, steps };
}
