// SPDX-License-Identifier: MIT
import { describe, it, expect } from 'vitest';
import { initialShellState, shellReducer, type ShellState } from './shellState';
import { topSlot } from './RightColumn';

const s0: ShellState = initialShellState;

describe('shell state', () => {
  it('opening a view fills the main pane and closes the phone drawer', () => {
    const s = shellReducer(s0, { type: 'openView', id: 'wiki', state: { slug: 'x' } });
    expect(s.activeViewId).toBe('wiki');
    expect(s.viewState).toEqual({ slug: 'x' });
    expect(s.drawerClosed).toBe(true);
    expect(s.dmMode).toBe(false);
  });

  it('the House is the DM home, however it opens', () => {
    expect(shellReducer(s0, { type: 'openView', id: 'house' }).dmMode).toBe(true);
    expect(shellReducer(s0, { type: 'set', field: 'activeViewId', value: 'house' }).dmMode).toBe(
      true,
    );
    expect(
      shellReducer(s0, { type: 'set', field: 'activeViewId', value: (v) => v ?? 'house' }).dmMode,
    ).toBe(true);
  });

  it('landing on the House never replaces something already open', () => {
    const open = shellReducer(s0, { type: 'openView', id: 'deck', state: { slug: 'a' } });
    expect(shellReducer(open, { type: 'landHouse' })).toBe(open);
    const landed = shellReducer(s0, { type: 'landHouse' });
    expect(landed.activeViewId).toBe('house');
    expect(landed.dmMode).toBe(true);
  });

  it('closing a view clears its state; members in front clears the rest of the column', () => {
    const open = shellReducer(s0, { type: 'openView', id: 'wiki', state: { slug: 'x' } });
    expect(shellReducer(open, { type: 'closeView' })).toMatchObject({
      activeViewId: null,
      viewState: {},
    });
    let s = shellReducer(s0, { type: 'set', field: 'showPins', value: true });
    s = shellReducer(s, { type: 'set', field: 'embedSidebar', value: { kind: 'page', slug: 'p' } });
    s = shellReducer(s, { type: 'showMembers' });
    expect(s).toMatchObject({
      showPins: false,
      embedSidebar: null,
      showMembers: true,
      membersSheet: true,
    });
  });

  it('a setter takes a value or an updater, and a no-op keeps the same state', () => {
    const s = shellReducer(s0, { type: 'set', field: 'showPins', value: (v) => !v });
    expect(s.showPins).toBe(true);
    expect(shellReducer(s, { type: 'set', field: 'showPins', value: true })).toBe(s);
  });
});

describe('right column', () => {
  const slot = (id: string, active: boolean) => ({ id, active, render: () => id });
  it('shows the first active slot in the stack', () => {
    expect(topSlot([slot('embed', false), slot('thread', true), slot('members', true)])?.id).toBe(
      'thread',
    );
    expect(topSlot([slot('embed', false)])).toBeNull();
  });
});
