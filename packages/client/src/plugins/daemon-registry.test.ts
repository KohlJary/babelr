// SPDX-License-Identifier: MIT
import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  registerDaemonSection,
  listDaemonSections,
  onDaemonSectionsChange,
  daemonAvailabilityChanged,
  isDoorAvailable,
  cachedDoorAnswer,
  resetDaemonRegistry,
  AVAILABILITY_TTL_MS,
  type DaemonSectionDefinition,
} from './daemon-registry';

const door = (over: Partial<DaemonSectionDefinition> = {}): DaemonSectionDefinition => ({
  id: 'record',
  pluginId: 'record',
  label: 'Record',
  order: 100,
  place: 'door',
  routeBase: '/api/plugins/record',
  ...over,
});

beforeEach(() => {
  resetDaemonRegistry();
  vi.useRealTimers();
});

describe('the door registry', () => {
  it('lists doors and sections in order, and tells listeners', () => {
    const heard = vi.fn();
    const off = onDaemonSectionsChange(heard);
    registerDaemonSection(door({ id: 'b', label: 'B', order: 2 }));
    registerDaemonSection(door({ id: 'a', label: 'A', order: 1, place: 'section' }));
    expect(listDaemonSections().map((d) => d.id)).toEqual(['a', 'b']);
    expect(heard).toHaveBeenCalledTimes(2);
    off();
  });

  it('asks a door once per daemon, however many places want the answer', async () => {
    const ask = vi.fn(async () => true);
    const d = door({ isAvailable: ask });
    registerDaemonSection(d);
    expect(cachedDoorAnswer(d, 'cass')).toBeUndefined();
    await Promise.all([isDoorAvailable(d, 'cass'), isDoorAvailable(d, 'cass')]);
    expect(await isDoorAvailable(d, 'cass')).toBe(true);
    expect(cachedDoorAnswer(d, 'cass')).toBe(true);
    expect(ask).toHaveBeenCalledTimes(1);
    await isDoorAvailable(d, 'eris'); // another daemon is another question
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it("asks again when the plugin says its answers changed (only that plugin's)", async () => {
    const ask = vi.fn(async () => false);
    const other = vi.fn(async () => true);
    const d = door({ isAvailable: ask });
    const o = door({ id: 'room', pluginId: 'room', isAvailable: other });
    registerDaemonSection(d);
    registerDaemonSection(o);
    await isDoorAvailable(d, 'cass');
    await isDoorAvailable(o, 'cass');
    daemonAvailabilityChanged('record');
    await isDoorAvailable(d, 'cass');
    await isDoorAvailable(o, 'cass');
    expect(ask).toHaveBeenCalledTimes(2);
    expect(other).toHaveBeenCalledTimes(1);
  });

  it('a re-registered door is asked fresh; a throw is a no; answers expire', async () => {
    vi.useFakeTimers();
    const boom = door({
      isAvailable: async () => {
        throw new Error('offline');
      },
    });
    registerDaemonSection(boom);
    expect(await isDoorAvailable(boom, 'cass')).toBe(false);
    const yes = door({ isAvailable: async () => true });
    registerDaemonSection(yes);
    expect(await isDoorAvailable(yes, 'cass')).toBe(true);
    const ask = vi.fn(async () => true);
    const later = door({ id: 'music', pluginId: 'music', isAvailable: ask });
    registerDaemonSection(later);
    await isDoorAvailable(later, 'cass');
    vi.advanceTimersByTime(AVAILABILITY_TTL_MS + 1);
    expect(cachedDoorAnswer(later, 'cass')).toBeUndefined();
    await isDoorAvailable(later, 'cass');
    expect(ask).toHaveBeenCalledTimes(2);
  });
});
