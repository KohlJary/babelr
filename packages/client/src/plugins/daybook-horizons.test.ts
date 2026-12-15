// SPDX-License-Identifier: MIT
import { describe, it, expect } from 'vitest';
import {
  servedPlans,
  spendOf,
  planKey,
  type SessionLike,
} from '@babelr/plugin-daybook/horizons-data';

const s = (over: Partial<SessionLike>): SessionLike => ({
  at: '2026-12-14T09:00:00',
  kind: 'sessions',
  title: 'creative session · 30 min',
  daemon: 'cass',
  label: 'Cass',
  ...over,
});
const album = { plan: 'the-album', plan_title: 'The album', item: 'Track two' };

describe('the daybook horizons', () => {
  it('groups sessions by the plan they served, most time first', () => {
    const plans = servedPlans([
      s({ plan_item: album }),
      s({ plan_item: { ...album, item: 'Track three' }, title: 'creative session · 45 min' }),
      s({ plan_item: { plan: 'world', plan_title: 'World', item: 'Read' }, title: 'x · 10 min' }),
      s({}), // no plan item: not in any plan
      s({ kind: 'journals', plan_item: album }), // not a session
    ]);
    expect(plans.map((p) => [p.title, p.sessions.length, p.minutes])).toEqual([
      ['The album', 2, 75],
      ['World', 1, 10],
    ]);
    expect(plans[0].items).toEqual(['Track two', 'Track three']);
  });

  it("keeps two daemons' plans of the same name apart", () => {
    const plans = servedPlans([s({ plan_item: album }), s({ daemon: 'eris', plan_item: album })]);
    expect(plans).toHaveLength(2);
    expect(planKey(s({}))).toBeNull();
  });

  it('splits session time by what started it; old logs are unknown', () => {
    expect(
      spendOf([
        s({ trigger: 'plan' }),
        s({ trigger: 'schedule', title: 'x · 20 min' }),
        s({ trigger: 'event', title: 'x · 5 min' }),
        s({ title: 'x · 15 min' }),
      ]),
    ).toEqual({ plan: 30, schedule: 20, event: 5, unknown: 15 });
  });
});
