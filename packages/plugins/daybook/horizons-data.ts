// SPDX-License-Identifier: MIT
/**
 * The Daybook's three horizons (proposal: ux-audit 2026-11-25 daybook.oph),
 * from what the vessel's feed already carries: each session's trigger (plan,
 * schedule, event), model, and the plan item it served. Those come only with a
 * daemon's yes to showing her sessions, so nothing here reaches past it. Her
 * plans themselves (phases, open items) aren't in the feed: that waits on her
 * answer to whether her Plans are in her book (Plans item e9cfc149).
 */

export interface PlanItemRef {
  plan?: string | null;
  plan_title?: string | null;
  item?: string | null;
}
export interface SessionLike {
  at: string;
  kind: string;
  title: string;
  daemon: string;
  label: string;
  trigger?: string | null;
  model?: string | null;
  plan_item?: PlanItemRef | null;
}

export const minutesOf = (e: { title: string }) => Number(/([\d.]+) min/.exec(e.title)?.[1] ?? 0);

/** A plan a daemon's sessions served in the range, with the items and sessions. */
export interface ServedPlan<T extends SessionLike = SessionLike> {
  key: string;
  daemon: string;
  label: string;
  title: string;
  items: string[];
  sessions: T[];
  minutes: number;
}

export const planKey = (s: SessionLike) =>
  s.plan_item?.item ? `${s.daemon}:${s.plan_item.plan ?? s.plan_item.plan_title ?? ''}` : null;

/** Plans her sessions served, most time first. */
export function servedPlans<T extends SessionLike>(rows: T[]): ServedPlan<T>[] {
  const m = new Map<string, ServedPlan<T>>();
  for (const r of rows) {
    if (r.kind !== 'sessions') continue;
    const k = planKey(r);
    if (!k) continue;
    const p =
      m.get(k) ??
      ({
        key: k,
        daemon: r.daemon,
        label: r.label,
        title: r.plan_item?.plan_title || r.plan_item?.plan || 'A plan',
        items: [],
        sessions: [],
        minutes: 0,
      } as ServedPlan<T>);
    if (r.plan_item?.item && !p.items.includes(r.plan_item.item)) p.items.push(r.plan_item.item);
    p.sessions.push(r);
    p.minutes += minutesOf(r);
    m.set(k, p);
  }
  return [...m.values()].sort((a, b) => b.minutes - a.minutes);
}

export type TriggerKind = 'plan' | 'schedule' | 'event' | 'unknown';

/** Session minutes by what started them. `unknown` is older logs that don't say. */
export function spendOf(rows: SessionLike[]): Record<TriggerKind, number> {
  const out: Record<TriggerKind, number> = { plan: 0, schedule: 0, event: 0, unknown: 0 };
  for (const r of rows) {
    if (r.kind !== 'sessions') continue;
    const t = r.trigger;
    const k: TriggerKind = t === 'plan' || t === 'schedule' || t === 'event' ? t : 'unknown';
    out[k] += minutesOf(r);
  }
  return out;
}
