// SPDX-License-Identifier: MIT
import type { PluginClientApi, PluginManifest } from '@babelr/plugin-sdk';

/** Browser-safe manifest: manifest.ts reads its config with node:fs, so
 *  the client takes this one instead (as blinds does). */
export const clientManifest: PluginManifest = {
  id: 'room',
  name: 'Rooms',
  version: '0.2.0',
  dependencies: { babelr: '^0.1.0' },
};

export async function setupClient(api: PluginClientApi): Promise<void> {
  const { createElement } = await import('react');
  const { RoomView } = await import('./client.js');
  const routeBase = api.routeBase;

  // Each daemon's room lives under /d/<name> (the top daemon's at the old paths too).
  const base = (name: string) => `${routeBase}/d/${encodeURIComponent(name)}`;

  api.registerView({
    id: 'room',
    label: 'Room',
    isAvailable: () => false, // opened from a daemon's door
    render: (props: unknown) => {
      const p = props as { host: { closeView: () => void }; viewState?: Record<string, unknown> };
      // No daemon named: the old paths, which the server sends to its top daemon.
      const name = typeof p.viewState?.daemon === 'string' ? p.viewState.daemon : null;
      const who = typeof p.viewState?.label === 'string' ? p.viewState.label : (name ?? undefined);
      return createElement(RoomView as never, {
        key: name ?? '',
        routeBase: name ? base(name) : routeBase,
        who,
        onClose: p.host.closeView,
      });
    },
  });

  // A door in each daemon's room (the column beside her DM), not a server-sidebar
  // entry (Kohl, 2026-11-23: daemon plugins live with the daemon). Shown only to
  // someone her vessel minted a token for (Kohl, 2026-11-24: every daemon).
  api.registerDaemonSection?.({
    id: 'room',
    label: 'Room',
    icon: '🖼️',
    order: 5,
    place: 'door',
    isAvailable: async (daemon) => {
      const r = await fetch(`${base(daemon.name)}/configured`, { credentials: 'include' }).catch(
        () => null,
      );
      return !!r?.ok && !!((await r.json()) as { configured?: boolean }).configured;
    },
    open: (props) => {
      const p = props as {
        daemon?: { name: string; label?: string };
        host: { openView: (id: string, state?: Record<string, unknown>) => void };
      };
      if (!p.daemon) return;
      p.host.openView('room', { daemon: p.daemon.name, label: p.daemon.label ?? p.daemon.name });
    },
  });
}
