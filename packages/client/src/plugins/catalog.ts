// SPDX-License-Identifier: MIT
import type { PluginCatalogEntry } from '@babelr/shared';
import { registeredPlugins } from './registered';
import { notifyViewsChanged } from '../session';

/**
 * What each plugin puts on screen, recorded as its setupClient registers
 * it (plugin-loader): its views, its sidebar panels, its embed kinds and
 * its sections in a daemon's room. The catalog shows these beside the
 * name and description from the manifest, and the shell asks pluginOf()
 * whose a view or panel is before listing it.
 */
export type PluginSlotKind = 'view' | 'panel' | 'embed' | 'daemon-section';

export interface PluginSlot {
  kind: PluginSlotKind;
  id: string;
  label: string;
}

const slots = new Map<string, PluginSlot[]>();
const owners = new Map<string, string>();

export function recordSlot(pluginId: string, slot: PluginSlot): void {
  const list = slots.get(pluginId) ?? [];
  if (!list.some((s) => s.kind === slot.kind && s.id === slot.id)) list.push(slot);
  slots.set(pluginId, list);
  owners.set(`${slot.kind}:${slot.id}`, pluginId);
  // Some plugins finish setting up after the first render: redraw what lists them.
  notifyViewsChanged();
}

/** The plugin that registered this view, panel, embed or section (none: built in). */
export function pluginOf(kind: PluginSlotKind, id: string): string | undefined {
  return owners.get(`${kind}:${id}`);
}

export function slotsOf(pluginId: string): PluginSlot[] {
  return slots.get(pluginId) ?? [];
}

export interface CatalogItem extends PluginCatalogEntry {
  slots: PluginSlot[];
}

/**
 * The catalog as the client shows it: the server's entries (on or off for
 * you) with what each one adds. Before the server answers, the manifests
 * this client was built with stand in, all on.
 */
export function catalogItems(entries: PluginCatalogEntry[] | null): CatalogItem[] {
  const base: PluginCatalogEntry[] =
    entries ??
    registeredPlugins.map(({ manifest: m }) => ({
      id: m.id,
      name: m.name,
      version: m.version,
      description: m.description ?? null,
      on: true,
    }));
  return base
    .map((e) => ({ ...e, slots: slotsOf(e.id) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
