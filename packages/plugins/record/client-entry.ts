// SPDX-License-Identifier: MIT
import type { PluginClientApi, PluginManifest } from '@babelr/plugin-sdk';

/** Client-only entry for a daemon's record (apart from manifest.ts, which reads
 *  its config with node:fs, so the server's tsc never traces into JSX). Whose
 *  record it is comes from the server's config, never from here. */
export const clientManifest: PluginManifest = {
  id: 'record',
  name: 'Record',
  version: '0.1.0',
  dependencies: { babelr: '^0.1.0' },
};

export async function setupClient(api: PluginClientApi): Promise<void> {
  const { createElement } = await import('react');
  const { RecordView } = await import('./client.js');
  const routeBase = api.routeBase;

  api.registerView({
    id: 'record',
    label: 'Record',
    isAvailable: () => false, // opened from a daemon's door
    render: (props: unknown) => {
      const p = props as { host: { closeView: () => void }; viewState?: Record<string, unknown> };
      const who = typeof p.viewState?.label === 'string' ? p.viewState.label : undefined;
      return createElement(RecordView as never, { routeBase, who, onClose: p.host.closeView });
    },
  });

  // A door in the room of the daemon this house's config names (the column
  // beside her DM), for whoever she shares it with.
  api.registerDaemonSection?.({
    id: 'record',
    label: 'Record',
    icon: '📼',
    order: 20,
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
      p.host.openView('record', {
        daemon: p.daemon?.name,
        label: p.daemon?.label ?? p.daemon?.name,
      });
    },
  });
}
