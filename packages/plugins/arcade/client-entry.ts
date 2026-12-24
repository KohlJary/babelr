// SPDX-License-Identifier: MIT
import type { PluginClientApi, PluginManifest } from '@babelr/plugin-sdk';

/** Client-only entry for the Arcade (manifest.ts reads its token and config with node:fs). */
export const clientManifest: PluginManifest = {
  id: 'arcade',
  name: 'Arcade',
  version: '0.1.0',
  dependencies: { babelr: '^0.1.0' },
};

export async function setupClient(api: PluginClientApi): Promise<void> {
  const { createElement } = await import('react');
  const { ArcadeView } = await import('./client.js');
  const routeBase = api.routeBase;
  // A house plugin, like the Daybook: listed everywhere. The server decides what
  // each viewer may see; someone outside the house sees an empty arcade.
  api.registerView({
    id: 'arcade',
    label: 'Arcade',
    icon: '🕹️',
    everywhere: true,
    isAvailable: () => true,
    render: (props: unknown) => {
      const h = (props as { host: unknown }).host as { closeView: () => void };
      return createElement(ArcadeView as never, { routeBase, onClose: h.closeView });
    },
  });
}
