// SPDX-License-Identifier: MIT
import { useSyncExternalStore } from 'react';
import type { PluginCatalogEntry, ServerPluginSettings } from '@babelr/shared';
import { pluginShown } from '@babelr/shared';
import * as api from '../api';
import { notifyViewsChanged } from '../session';

/**
 * Which plugins are on: the catalog with your own choices, and each
 * server's (fetched when that server is opened). Lists that show plugin
 * views and panels read this; a change redraws them (notifyViewsChanged).
 */
interface State {
  catalog: PluginCatalogEntry[] | null;
  mineOff: ReadonlySet<string>;
  servers: ReadonlyMap<string, { off: ReadonlySet<string>; canManage: boolean }>;
}

let state: State = { catalog: null, mineOff: new Set(), servers: new Map() };
const listeners = new Set<() => void>();

function update(next: Partial<State>) {
  state = { ...state, ...next };
  for (const l of [...listeners]) l();
  notifyViewsChanged();
}

export function getPluginSettings(): State {
  return state;
}

export function usePluginSettings(): State {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
    () => state,
  );
}

/** Is this plugin's UI shown here (for you, in this server if any)? */
export function shownHere(pluginId: string | undefined, serverId: string | null): boolean {
  const server = serverId ? (state.servers.get(serverId)?.off ?? null) : null;
  return pluginShown(pluginId, state.mineOff, server);
}

function withCatalog(catalog: PluginCatalogEntry[]): Partial<State> {
  return { catalog, mineOff: new Set(catalog.filter((p) => !p.on).map((p) => p.id)) };
}

export async function loadPluginCatalog(): Promise<void> {
  try {
    update(withCatalog((await api.getPluginCatalog()).plugins));
  } catch {
    // Off-line or signed out: everything stays on.
  }
}

export async function loadServerPlugins(serverId: string): Promise<void> {
  try {
    const s: ServerPluginSettings = await api.getServerPlugins(serverId);
    const servers = new Map(state.servers);
    servers.set(serverId, { off: new Set(s.off), canManage: s.canManage });
    update({ servers });
  } catch {
    // Not a member (or off-line): nothing turned off here.
  }
}

export async function setMyPlugin(pluginId: string, on: boolean): Promise<void> {
  await api.setMyPlugin(pluginId, on);
  const catalog = (state.catalog ?? []).map((p) => (p.id === pluginId ? { ...p, on } : p));
  update(withCatalog(catalog));
}

export async function setServerPlugin(serverId: string, pluginId: string, on: boolean) {
  await api.setServerPlugin(serverId, pluginId, on);
  const cur = state.servers.get(serverId) ?? { off: new Set<string>(), canManage: true };
  const off = new Set(cur.off);
  if (on) off.delete(pluginId);
  else off.add(pluginId);
  const servers = new Map(state.servers);
  servers.set(serverId, { ...cur, off });
  update({ servers });
}
