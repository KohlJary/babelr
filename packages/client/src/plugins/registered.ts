// SPDX-License-Identifier: MIT
import type { PluginManifest, PluginClientApi } from '@babelr/plugin-sdk';

/**
 * Static list of in-tree plugins the client knows about. Each plugin
 * contributes a server-safe manifest (which the server also imports)
 * plus an optional client-entry setupClient that lives in a separate
 * file — keeping client-only JSX / bundler-style imports out of the
 * server's tsc pass.
 *
 * Keep alphabetized.
 */

// arcade's manifest.ts reads its token and config with node:fs.
import {
  clientManifest as arcadeManifest,
  setupClient as arcadeSetupClient,
} from '@babelr/plugin-arcade/client-entry';
import helloManifest from '@babelr/plugin-hello';
import pollsManifest from '@babelr/plugin-polls';
import pmManifest from '@babelr/plugin-project-management';
import reviewManifest from '@babelr/plugin-review';
// blinds' server manifest imports node:fs, so the client takes its
// browser-safe clientManifest from client-entry instead.
import {
  clientManifest as blindsManifest,
  setupClient as blindsSetupClient,
} from '@babelr/plugin-blinds/client-entry';
import deckManifest from '@babelr/plugin-deck';
import { setupClient as deckSetupClient } from '@babelr/plugin-deck/client-entry';
import { setupClient as pollsSetupClient } from '@babelr/plugin-polls/client-entry';
// plans' manifest.ts reads the work ledger with node:fs.
import {
  clientManifest as plansManifest,
  setupClient as plansSetupClient,
} from '@babelr/plugin-plans/client-entry';
import { setupClient as pmSetupClient } from '@babelr/plugin-project-management/client-entry';
import { setupClient as reviewSetupClient } from '@babelr/plugin-review/client-entry';
// room's manifest.ts reads its config with node:fs too.
import {
  clientManifest as roomManifest,
  setupClient as roomSetupClient,
} from '@babelr/plugin-room/client-entry';
// record's manifest.ts reads its config with node:fs too.
import {
  clientManifest as recordManifest,
  setupClient as recordSetupClient,
} from '@babelr/plugin-record/client-entry';
import {
  clientManifest as musicManifest,
  setupClient as musicSetupClient,
} from '@babelr/plugin-music/client-entry';
import {
  clientManifest as panelManifest,
  setupClient as panelSetupClient,
} from '@babelr/plugin-panel/client-entry';
import {
  clientManifest as daybookManifest,
  setupClient as daybookSetupClient,
} from '@babelr/plugin-daybook/client-entry';
import {
  clientManifest as remembersManifest,
  setupClient as remembersSetupClient,
} from '@babelr/plugin-remembers/client-entry';

export interface RegisteredPlugin {
  manifest: PluginManifest;
  /** Client-only setup. Wired here (on the client) rather than on the
   *  manifest so server tsc never traces into JSX-heavy client code. */
  setupClient?: (api: PluginClientApi) => Promise<void> | void;
}

export const registeredPlugins: RegisteredPlugin[] = [
  { manifest: arcadeManifest, setupClient: arcadeSetupClient },
  { manifest: blindsManifest, setupClient: blindsSetupClient },
  { manifest: deckManifest, setupClient: deckSetupClient },
  { manifest: helloManifest },
  { manifest: plansManifest, setupClient: plansSetupClient },
  { manifest: pollsManifest, setupClient: pollsSetupClient },
  { manifest: pmManifest, setupClient: pmSetupClient },
  { manifest: reviewManifest, setupClient: reviewSetupClient },
  { manifest: roomManifest, setupClient: roomSetupClient },
  { manifest: recordManifest, setupClient: recordSetupClient },
  { manifest: musicManifest, setupClient: musicSetupClient },
  { manifest: panelManifest, setupClient: panelSetupClient },
  { manifest: daybookManifest, setupClient: daybookSetupClient },
  { manifest: remembersManifest, setupClient: remembersSetupClient },
];
