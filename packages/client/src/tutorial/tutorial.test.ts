// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';
import { UI_STRINGS } from '@babelr/shared';
import { stepView, TUTORIAL_STEPS } from './steps';

describe('tutorial steps', () => {
  it('has seven steps, each with a title, text and an elsewhere line in the strings', () => {
    expect(TUTORIAL_STEPS).toHaveLength(7);
    const keys = new Set(Object.keys(UI_STRINGS));
    for (let i = 0; i < TUTORIAL_STEPS.length; i++) {
      const on = stepView(i, () => true)!;
      const off = stepView(i, () => false, true)!;
      expect(keys.has(on.titleKey), on.titleKey).toBe(true);
      expect(keys.has(on.textKey), on.textKey).toBe(true);
      expect(keys.has(off.whereKey!), String(off.whereKey)).toBe(true);
    }
  });

  it('points at a target only when it is on screen, and says where it is otherwise', () => {
    const here = stepView(2, (t) => t === 'composer')!;
    expect(here).toMatchObject({ target: 'composer', whereKey: null, index: 2, total: 7 });
    const away = stepView(1, () => false, true)!;
    expect(away).toMatchObject({ target: null, whereKey: 'tutorial.where.drawer' });
    // On a wide screen nothing is behind a drawer: a missing part means no room is open.
    expect(stepView(1, () => false, false)!.whereKey).toBe('tutorial.where.server');
  });

  it('knows the first and last step, and nothing past them', () => {
    expect(stepView(0, () => true)).toMatchObject({ first: true, last: false });
    expect(stepView(6, () => true)).toMatchObject({ first: false, last: true });
    expect(stepView(7, () => true)).toBeNull();
  });

  it('docks the guide at the top only where the target is at the bottom', () => {
    expect(
      TUTORIAL_STEPS.filter((_, i) => stepView(i, () => true)!.dock === 'top').map((s) => s.id),
    ).toEqual(['composer']);
  });

  it('gives every step its own target', () => {
    expect(new Set(TUTORIAL_STEPS.map((s) => s.target)).size).toBe(TUTORIAL_STEPS.length);
  });
});
