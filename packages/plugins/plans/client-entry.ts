// SPDX-License-Identifier: MIT
import type { PluginClientApi, PluginManifest } from '@babelr/plugin-sdk';

/** What the client needs of the manifest. manifest.ts is server code (it
 *  reads the work ledger with node:fs), so the browser never bundles it. */
export const clientManifest: PluginManifest = {
  id: 'plans',
  name: 'Plans',
  version: '0.1.0',
  dependencies: { babelr: '^0.1.0' },
};

/**
 * Client-only entry point for the plans plugin (same split as polls).
 * Registers the `plans` view, listed in the sidebar in servers and DMs
 * alike (plans span the house, and approvals wait on whoever is in DMs),
 * and the `plan` embed: [[plan:slug]] in any message.
 */
export async function setupClient(api: PluginClientApi): Promise<void> {
  const { createElement } = await import('react');
  const { PlansView, PlanInline, PlanPreview } = await import('./client.js');
  const routeBase = api.routeBase;

  // [[plan:slug]]: a plan card anywhere a message can link, the way
  // polls, tasks and wiki pages do. Click opens the plan in the view.
  const InlineBound = (props: unknown) =>
    createElement(PlanInline as never, { ...(props as Record<string, unknown>), routeBase });
  const PreviewBound = (props: unknown) =>
    createElement(PlanPreview as never, { ...(props as Record<string, unknown>), routeBase });
  api.registerEmbed({
    kind: 'plan',
    label: 'Plan',
    navigateLabel: 'Open plan',
    renderInline: InlineBound,
    renderPreview: PreviewBound,
    navigate: ({ slug }, ctx) => {
      (ctx as { openView: (id: string, state?: Record<string, unknown>) => void }).openView(
        'plans',
        {
          slug,
        },
      );
    },
  });

  api.registerView({
    id: 'plans',
    label: 'Plans',
    icon: '🗺️',
    everywhere: true,
    isAvailable: () => true,
    render: (props) => {
      const host = props.host as {
        closeView: () => void;
        selectedServer: { id: string; name: string } | null;
        actor?: unknown;
      };
      return createElement(PlansView as never, {
        routeBase,
        Thread: api.components?.ThingThread,
        actor: host.actor,
        onClose: host.closeView,
        serverId: host.selectedServer?.id ?? null,
        initialSlug: (props.viewState?.slug as string | undefined) ?? null,
        // Deep links (/v/plans#slug=…&phase=…, #goal=…): the view follows the
        // URL, and writes where it goes back to it.
        viewState: props.viewState ?? {},
        nav: (state: Record<string, string>) =>
          (
            host as { navCtx?: { openView: (id: string, s?: Record<string, unknown>) => void } }
          ).navCtx?.openView('plans', state),
        dm: api.dm,
      });
    },
  });
}
