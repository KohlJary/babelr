// SPDX-License-Identifier: MIT
import type { AgentTokenView, AgentView } from '@babelr/shared';

/**
 * Your AI apps, as the house sees them (Plans a1d5baeb).
 *
 * `./house connect APP` (the house repo) gives the app an agent account and
 * mints it a token named "<Display> (./house connect APP)". That name is the
 * only mark a connection leaves in Babelr, so it's what this reads: the
 * newest live token with that suffix, on an agent this person sponsors.
 *
 * Cloud apps (claude.ai, ChatGPT) can't reach a house on someone's computer
 * without a relay, and which relay is still Kohl's call, so they're listed
 * as not yet possible rather than offered.
 */
export type ConnectApp = {
  id: string;
  name: string;
  /** Local apps connect from the house's own machine; cloud ones need a relay. */
  where: 'local' | 'cloud';
};

export const CONNECT_APPS: ConnectApp[] = [
  { id: 'claude-desktop', name: 'Claude Desktop', where: 'local' },
  { id: 'claude-ai', name: 'claude.ai', where: 'cloud' },
  { id: 'chatgpt', name: 'ChatGPT', where: 'cloud' },
];

export type Connection = {
  agent: AgentView;
  token: AgentTokenView;
};

export const connectMark = (appId: string) => `(./house connect ${appId})`;

/** The live connection for one app, or null. A suspended agent's tokens are
 *  revoked on the server, so it never counts as connected. */
export function connectionFor(
  appId: string,
  agents: AgentView[],
  tokens: Record<string, AgentTokenView[]>,
  now: Date = new Date(),
): Connection | null {
  const mark = connectMark(appId);
  let best: Connection | null = null;
  for (const agent of agents) {
    if (agent.suspendedAt) continue;
    for (const token of tokens[agent.id] ?? []) {
      if (token.revokedAt || !token.name.endsWith(mark)) continue;
      if (token.expiresAt && new Date(token.expiresAt) <= now) continue;
      if (!best || token.createdAt > best.token.createdAt) best = { agent, token };
    }
  }
  return best;
}

/** Agents worth asking for tokens: only ones with a live token at all. */
export const agentsWithTokens = (agents: AgentView[]) =>
  agents.filter((a) => !a.suspendedAt && a.activeTokens > 0);
