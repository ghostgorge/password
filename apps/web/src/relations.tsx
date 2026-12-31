import { type Item, type Plan, ROLE_LABEL, type Reach, TYPE_LABEL, anchors, blastRadius, dependentsOf, makePlan, newItem } from '@yuepu/core';
import { ArrowLeft, GitFork } from 'lucide-react';
import { useMemo } from 'react';
import { useApp } from './app.tsx';
import { ICON } from './items.tsx';
import { go } from './shell.tsx';
import { Button, Empty, fmtDate } from './ui.tsx';

const STATE = { exposed: '会一起失守', guarded: '有二次验证挡着', weakened: '少一道验证' } as const;

export function Relations({ id }: { id: string | null }) {
  const { items, vault } = useApp();
  const list = useMemo(() => anchors(items), [items]);
  const plans = useMemo(() => items.filter((i) => i.type === 'plan' && !i.deletedAt).sort((a, b) => b.createdAt - a.createdAt), [items]);
  const plan = plans.find((p) => p.id === id);
  const root = items.find((i) => i.id === id && !i.deletedAt && i.type !== 'plan') ?? list[0]?.item ?? null;
  const reach = useMemo(() => (root ? blastRadius(items, root.id) : []), [items, root]);
  if (plan) return <PlanView item={plan} />;

  const start = async (kind: Plan['kind']) => {
    const p = await vault.save(newItem('plan', { title: kind === 'lost' ? `“${root!.title}”丢了` : `更换“${root!.title}”`, plan: makePlan(items, root!.id, kind) }));
    go(`/relations/${p.id}`);
  };
  const lost = reach.filter((r) => r.state === 'exposed').length;
  const bound = root ? dependentsOf(items, root.id).filter((d) => !reach.some((r) => r.item.id === d.item.id)) : [];

  return (
    <main className={`split ${id ? 'has-detail' : ''}`}>
      <section className="list" aria-label="根">
        <h1>谁连着谁</h1>
        {plans.length > 0 && <><h2>进行中的清单</h2><ul className="rows">{plans.map((p) => { const s = p.plan!.steps; const n = s.filter((x) => x.done).length; return <li key={p.id}><a href={`#/relations/${p.id}`}><span className="glyph"><GitFork /></span><span className="who"><b>{p.title}</b><small>{n === s.length ? '全部完成' : `完成 ${n} / ${s.length}`}</small></span></a></li>; })}</ul></>}
        {list.length > 0 && <h2>被别的账号依赖的</h2>}
        <ul className="rows">{list.map(({ item, direct }) => { const Icon = ICON[item.type]; return <li key={item.id}><a href={`#/relations/${item.id}`} aria-current={root?.id === item.id ? 'true' : undefined}><span className={`glyph ${item.level}`}><Icon /></span><span className="who"><b>{item.title}</b><small>{direct ? `${direct} 个账号连着它` : TYPE_LABEL[item.type]}</small></span></a></li>; })}</ul>
        {!list.length && <Empty title="还没有关系"><p>编辑账号时，在“怎么登录、绑着谁”里选上手机号或邮箱，这里就会画出来。</p><Button primary onClick={() => go('/items')}>去添加</Button></Empty>}
      </section>
      <section className="detail">
        {root && <article>
          <header className="head"><button className="icon back" aria-label="返回" onClick={() => go('/relations')}><ArrowLeft /></button>
            <div><h1>{lost ? `“${root.title}”一旦失守，${lost} 个账号会跟着失守` : reach.length ? `“${root.title}”失守时，其他账号还挡得住` : `没有账号能靠“${root.title}”登录`}</h1></div></header>
          <div className="row"><Button onClick={() => void start('change')}>我要更换它</Button><Button danger onClick={() => void start('lost')}>它丢了或被盗了</Button></div>
          <div className="tree"><Node item={root} reach={reach} top />{bound.length > 0 && <p className="muted">另有 {bound.length} 个账号只是绑定了它，换号时才需要处理：{bound.map((b) => b.item.title).join('、')}</p>}</div>
        </article>}
        {!root && <Empty title="" />}
      </section>
    </main>
  );
}

function Node({ item, reach: all, top }: { item: Item; reach: Reach[]; top?: boolean }) {
  const me = all.find((r) => r.item.id === item.id);
  const kids = all.filter((r) => r.via === item.id);
  const Icon = ICON[item.type];
  return (
    <div className={`node ${top ? 'top' : ''}`}>
      <a href={`#/items/${item.id}`} className={`leaf ${me?.state ?? 'root'}`}><Icon /><b>{item.title}</b>{me && <small>{me.roles.map((r) => ROLE_LABEL[r]).join('、')} · {STATE[me.state]}</small>}</a>
      {kids.length > 0 && <ul>{kids.map((k) => <li key={k.item.id}><Node item={k.item} reach={all} /></li>)}</ul>}
    </div>
  );
}

function PlanView({ item }: { item: Item }) {
  const { items, vault, toast } = useApp();
  const plan = item.plan!;
  const groups = [...new Set(plan.steps.map((s) => s.group))];
  const done = plan.steps.filter((s) => s.done).length;
  const toggle = (id: string) => void vault.save({ ...item, plan: { ...plan, steps: plan.steps.map((s) => (s.id === id ? { ...s, done: !s.done } : s)) } });
  return (
    <main className="single plan">
      <header className="head"><button className="icon" aria-label="返回" onClick={() => go('/relations')}><ArrowLeft /></button><div><h1>{item.title}</h1><p className="muted">{fmtDate(item.createdAt)}开始 · 从上往下做</p></div></header>
      <div className="progress"><i style={{ width: `${(done / plan.steps.length) * 100}%` }} /></div><p>完成 {done} / {plan.steps.length}</p>
      {groups.map((g) => <section key={g}><h2>{g}</h2><ul className="steps">{plan.steps.filter((s) => s.group === g).map((s) => {
        const t = s.itemId ? items.find((i) => i.id === s.itemId) : null;
        return <li key={s.id}><label className="check"><input type="checkbox" checked={s.done} onChange={() => toggle(s.id)} /><span className={s.done ? 'done' : ''}>{t && <b>{t.title}　</b>}{s.text}</span></label>{t && <a className="btn" href={`#/items/${t.id}`}>打开</a>}</li>;
      })}</ul></section>)}
      <button className="link danger" onClick={() => { void vault.trash(item).then((t) => toast('清单已删除', { label: '撤销', run: () => void vault.restore(t) })); go('/relations'); }}>删除这份清单</button>
    </main>
  );
}
