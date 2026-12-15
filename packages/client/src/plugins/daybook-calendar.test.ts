// SPDX-License-Identifier: MIT
import { describe, it, expect } from 'vitest';
import {
  place,
  railLabel,
  railStrength,
  HOUR_PX,
  type CalRow,
} from '@babelr/plugin-daybook/calendar';

const row = (at: string, over: Partial<CalRow> = {}): CalRow => ({
  at: `2026-12-14T${at}:00`,
  kind: 'sessions',
  title: 'creative session · 60 min',
  daemon: 'cass',
  label: 'Cass',
  ...over,
});

describe('the week calendar', () => {
  it('a short session is still tall enough for its time and a title', () => {
    const [b] = place([row('07:30', { title: 'reflection session · 5 min' })], ['cass']);
    expect(b.type === 'block' && b.height).toBeGreaterThanOrEqual(40);
  });

  it('overlapping sessions in one lane go side by side; the next one gets the lane back', () => {
    const placed = place([row('09:00'), row('09:30'), row('11:00')], ['cass']).filter(
      (p) => p.type === 'block',
    );
    const cols = placed.map((p) => (p.type === 'block' ? [p.sub, p.subs] : null));
    expect(cols).toEqual([
      [0, 2],
      [1, 2],
      [0, 1],
    ]);
  });

  it('everything else is one rail mark per daemon per hour, at the hour, never on a block', () => {
    const rail = place(
      [
        row('09:00'),
        row('09:10', { kind: 'self_model', title: 'Noticed' }),
        row('09:40', { kind: 'self_model', title: 'Noticed' }),
        row('09:50', { kind: 'journals', title: 'Journal' }),
      ],
      ['cass'],
    ).filter((p) => p.type === 'rail');
    expect(rail).toHaveLength(1);
    expect(rail[0].top).toBe(9 * HOUR_PX);
    expect(railLabel(rail[0].rows, { self_model: 'self-model changes', journals: 'journal' })).toBe(
      '2 × self-model changes, 1 × journal',
    );
  });

  it('a busier hour is darker, up to solid', () => {
    expect(railStrength(1)).toBeLessThan(railStrength(10));
    expect(railStrength(1000)).toBe(1);
  });
});
