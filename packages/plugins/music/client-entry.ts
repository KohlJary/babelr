// SPDX-License-Identifier: MIT
import type { PluginClientApi, PluginManifest } from '@babelr/plugin-sdk';

/** Client-only entry for a daemon's music (apart from manifest.ts, which reads
 *  its config with node:fs, so the server's tsc never traces into JSX). Whose
 *  music it is comes from the server's config, never from here. */
export const clientManifest: PluginManifest = {
  id: 'music',
  name: 'Music',
  version: '0.1.0',
  dependencies: { babelr: '^0.1.0' },
};

export async function setupClient(api: PluginClientApi): Promise<void> {
  const { createElement } = await import('react');
  const { MusicView } = await import('./client.js');
  const routeBase = api.routeBase;

  api.registerView({
    id: 'music',
    label: 'Music',
    isAvailable: () => false, // opened from a daemon's door
    render: (props: unknown) => {
      const p = props as { host: { closeView: () => void }; viewState?: Record<string, unknown> };
      const who = typeof p.viewState?.label === 'string' ? p.viewState.label : undefined;
      return createElement(MusicView as never, { routeBase, who, onClose: p.host.closeView });
    },
  });

  // A door in the room of the daemon this house's config names (the column
  // beside her DM), for whoever she shares it with.
  api.registerDaemonSection?.({
    id: 'music',
    label: 'Music',
    icon: '🎧',
    order: 10,
    place: 'door',
    isAvailable: async (daemon) => {
      const r = await fetch(`${routeBase}/configured`, { credentials: 'include' }).catch(
        () => null,
      );
      if (!r?.ok) return false;
      const b = (await r.json()) as { configured?: boolean; daemon?: string | null };
      return !!b.configured && b.daemon === daemon.name.toLowerCase();
    },
    open: (props) => {
      const p = props as {
        daemon?: { name: string; label?: string };
        host: { openView: (id: string, state?: Record<string, unknown>) => void };
      };
      p.host.openView('music', {
        daemon: p.daemon?.name,
        label: p.daemon?.label ?? p.daemon?.name,
      });
    },
  });
}
