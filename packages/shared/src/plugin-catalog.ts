// SPDX-License-Identifier: MIT

/**
 * The plugin catalog: what's installed, described from each plugin's own
 * manifest, and whether it's on for you and in a server. A plugin is on
 * unless someone turned it off: a server's admins for that server, or you
 * for yourself. Off means its views and panels aren't shown; nothing is
 * deleted.
 */
export interface PluginCatalogEntry {
  id: string;
  name: string;
  version: string;
  description: string | null;
  /** On for you (you haven't turned it off). */
  on: boolean;
}

export interface PluginCatalog {
  plugins: PluginCatalogEntry[];
}

export interface ServerPluginSettings {
  /** Plugin ids this server's admins turned off. */
  off: string[];
  /** May you turn plugins on and off here (MANAGE_SERVER)? */
  canManage: boolean;
}

/** Shown in a place: on for the person, and on in the server (if any). */
export function pluginShown(
  pluginId: string | undefined,
  mine: ReadonlySet<string>,
  server: ReadonlySet<string> | null,
): boolean {
  if (!pluginId) return true; // built-ins are always there
  if (mine.has(pluginId)) return false;
  return !server?.has(pluginId);
}
