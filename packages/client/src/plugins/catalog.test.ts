// SPDX-License-Identifier: MIT
import { describe, it, expect } from 'vitest';
import { pluginShown } from '@babelr/shared';
import { recordSlot, pluginOf, slotsOf, catalogItems } from './catalog';

describe('plugin catalog', () => {
  it('remembers what each plugin put on screen, and whose it is', () => {
    recordSlot('polls', { kind: 'embed', id: 'poll', label: 'Poll' });
    recordSlot('polls', { kind: 'embed', id: 'poll', label: 'Poll' }); // once
    recordSlot('plans', { kind: 'view', id: 'plans', label: 'Plans' });
    expect(slotsOf('polls')).toEqual([{ kind: 'embed', id: 'poll', label: 'Poll' }]);
    expect(pluginOf('view', 'plans')).toBe('plans');
    expect(pluginOf('view', 'wiki')).toBeUndefined(); // built in
  });

  it("lists the server's entries with their slots, by name", () => {
    const items = catalogItems([
      { id: 'polls', name: 'Polls', version: '1', description: 'Vote', on: false },
      { id: 'plans', name: 'Plans', version: '1', description: null, on: true },
    ]);
    expect(items.map((i) => i.id)).toEqual(['plans', 'polls']);
    expect(items[1].slots[0].id).toBe('poll');
    expect(items[1].on).toBe(false);
  });

  it('falls back to the built-in manifests, all on, before the server answers', () => {
    const items = catalogItems(null);
    expect(items.length).toBeGreaterThan(5);
    expect(items.every((i) => i.on)).toBe(true);
  });

  it('shows a plugin unless you or the server turned it off; built-ins always', () => {
    const none = new Set<string>();
    expect(pluginShown('deck', none, null)).toBe(true);
    expect(pluginShown('deck', new Set(['deck']), null)).toBe(false);
    expect(pluginShown('deck', none, new Set(['deck']))).toBe(false);
    expect(pluginShown(undefined, new Set(['deck']), new Set(['deck']))).toBe(true);
  });
});
