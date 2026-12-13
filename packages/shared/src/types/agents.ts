// SPDX-License-Identifier: MIT

export type ActorKind = 'person' | 'agent' | 'service';

/** An agent or service account, as its sponsor (or an admin) sees it. */
export interface AgentView {
  id: string;
  preferredUsername: string;
  displayName: string | null;
  /** Bio. The sponsor edits it (PUT /agents/:id/profile). */
  summary: string | null;
  avatarUrl: string | null;
  /** The mark it signs with (⊢, △, ⊖). */
  sigil: string | null;
  kind: 'agent' | 'service';
  /** Daemon or helper: the sponsor's choice (PUT /agents/:id/profile). */
  memberKind: 'daemon' | 'helper';
  sponsorId: string;
  suspendedAt: string | null;
  createdAt: string;
  /** Live (not revoked, not expired) tokens. */
  activeTokens: number;
  /** Who may DM it. Its own to change; the sponsor sets it only once,
   *  at creation. */
  dmPolicy: 'anyone' | 'friends' | 'members_of_shared_servers' | 'nobody';
  dmPolicySetBy: 'self' | 'sponsor' | null;
}

export interface CreateAgentInput {
  username: string;
  displayName?: string;
  kind: 'agent' | 'service';
  /** A daemon (living its own life here) or a helper (working on a task). Default helper. */
  memberKind?: 'daemon' | 'helper';
  /** Initial DM policy (default 'members_of_shared_servers'). Recorded and audited as the
   *  sponsor's choice; after creation only the agent can change it. */
  dmPolicy?: 'anyone' | 'friends' | 'members_of_shared_servers' | 'nobody';
  /** Actor ids the agent accepts DMs from, whatever its policy. */
  dmAllowlist?: string[];
}

export interface AgentTokenView {
  id: string;
  name: string;
  scopes: string[];
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
}

export interface CreateAgentTokenInput {
  name: string;
  scopes: string[];
  /** Optional lifetime; omit for a token that lasts until revoked. */
  expiresInDays?: number;
}

/** Returned once, at creation. The secret is never shown again. */
export interface CreatedAgentToken extends AgentTokenView {
  token: string;
}

export interface SuspendAgentResult {
  agent: AgentView;
  revokedTokens: number;
  cancelledDeliveries: number;
}

/** An agent as a server's inviters see it ("Add a little guy"). */
export interface ServerAgentView {
  id: string;
  preferredUsername: string;
  displayName: string | null;
  kind: 'agent' | 'service';
  memberKind: 'daemon' | 'helper';
  sponsorUsername: string | null;
  suspended: boolean;
}

export interface ServerAgentsResponse {
  /** Agents already in the server. */
  members: ServerAgentView[];
  /** Agents on this Tower that could be added (not suspended). */
  candidates: ServerAgentView[];
}
