// SPDX-License-Identifier: MIT
import { describe, it, expect } from 'vitest';
import { initialShellState, shellReducer, type ShellState } from './shellState';
import { stackOrder, shownSlot } from './RightColumn';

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

  it('closing a view clears its state; asking for members closes nothing else', () => {
    const open = shellReducer(s0, { type: 'openView', id: 'wiki', state: { slug: 'x' } });
    expect(shellReducer(open, { type: 'closeView' })).toMatchObject({
      activeViewId: null,
      viewState: {},
    });
    let s = shellReducer(s0, { type: 'set', field: 'showPins', value: true });
    s = shellReducer(s, { type: 'set', field: 'embedSidebar', value: { kind: 'page', slug: 'p' } });
    s = shellReducer(s, { type: 'showMembers' });
    expect(s).toMatchObject({
      showPins: true,
      embedSidebar: { kind: 'page', slug: 'p' },
      showMembers: true,
      membersSheet: true,
    });
    // A view open beside the chat stays open too.
    const withView = shellReducer(open, { type: 'showMembers' });
    expect(withView.activeViewId).toBe('wiki');
  });

  it('a setter takes a value or an updater, and a no-op keeps the same state', () => {
    const s = shellReducer(s0, { type: 'set', field: 'showPins', value: (v) => !v });
    expect(s.showPins).toBe(true);
    expect(shellReducer(s, { type: 'set', field: 'showPins', value: true })).toBe(s);
  });
});

describe('right column: a stack, nothing evicts', () => {
  it('what just opened goes on top; what is still open keeps its place', () => {
    expect(stackOrder([], ['members'])).toEqual(['members']);
    // Pins opens on a server: members stays, pins on top.
    expect(stackOrder(['members'], ['pins', 'members'])).toEqual(['members', 'pins']);
    // Then a thread: all three open, the thread on top.
    expect(stackOrder(['members', 'pins'], ['thread', 'pins', 'members'])).toEqual([
      'members',
      'pins',
      'thread',
    ]);
  });

  it('closing one shows the one opened before it', () => {
    const after = stackOrder(['members', 'pins', 'thread'], ['pins', 'members']);
    expect(after).toEqual(['members', 'pins']);
    expect(shownSlot(after, null)).toBe('pins');
  });

  it('a picked tab shows while it is open; closed, the top shows', () => {
    expect(shownSlot(['members', 'pins', 'thread'], 'members')).toBe('members');
    expect(shownSlot(['pins', 'thread'], 'members')).toBe('thread');
    expect(shownSlot([], null)).toBeNull();
  });
});
