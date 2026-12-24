// SPDX-License-Identifier: MIT
import type {
  AgentReplyStatusView,
  RegisterInput,
  LoginInput,
  ActorProfile,
  ChannelView,
  ServerView,
  DMConversation,
  MessageView,
  MessageListResponse,
  MessageWithAuthor,
  CreateServerInput,
  CreateChannelInput,
  AgentView,
  AgentTokenView,
  HouseIntro,
  FrontDoorView,
  HouseView,
  SuspendAgentResult,
  ServerAgentsResponse,
  DmSettings,
  WelcomeSetting,
  GuestCardView,
  GuestCardInput,
  ArrivalConsentView,
  DmPolicy,
  BlockView,
  PluginCatalog,
  ServerPluginSettings,
  PairingRequestView,
  PublicEcJwk,
  SealedKey,
} from '@babelr/shared';

const API_BASE =
  typeof window !== 'undefined' && localStorage.getItem('babelr:server-url')
    ? localStorage.getItem('babelr:server-url')!
    : '/api';

class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

// A 429 means the server refused before doing anything, so the request
// is safe to repeat. Without this, one refused load left a view on its
// loading state for good.
const MAX_RATE_LIMIT_RETRIES = 3;
const MAX_RETRY_WAIT_MS = 10_000;

function retryDelayMs(res: Response, attempt: number): number {
  const seconds = Number(res.headers.get('retry-after'));
  const ms = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 1000 * 2 ** attempt;
  return Math.min(ms, MAX_RETRY_WAIT_MS);
}

// When the retries above run out, the account is over its per-minute
// budget (several tabs or fast reloads can do it). Say so once, for the
// whole app, and say again when the window has passed so it can reload
// what failed (FINDINGS #73). Listen with onRateLimitChange.
const RATE_LIMIT_EVENT = 'babelr:rate-limit';
const DEFAULT_RATE_LIMIT_WINDOW_MS = 60_000;
let rateLimitedUntil = 0;
let rateLimitClearTimer: ReturnType<typeof setTimeout> | undefined;

export interface RateLimitState {
  /** Epoch ms when requests should work again; 0 when not limited. */
  until: number;
  /** Bumped each time a rate-limited window passes. */
  recoveries: number;
}
let rateLimitRecoveries = 0;

function emitRateLimit() {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(RATE_LIMIT_EVENT));
}

function noteRateLimited(res: Response) {
  const seconds = Number(res.headers.get('retry-after'));
  const until =
    Date.now() +
    (Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : DEFAULT_RATE_LIMIT_WINDOW_MS);
  if (until <= rateLimitedUntil) return;
  rateLimitedUntil = until;
  clearTimeout(rateLimitClearTimer);
  // A little past the window, so the first request after it lands in a
  // fresh one.
  rateLimitClearTimer = setTimeout(
    () => {
      rateLimitedUntil = 0;
      rateLimitRecoveries += 1;
      emitRateLimit();
    },
    until - Date.now() + 1000,
  );
  emitRateLimit();
}

export function getRateLimitState(): RateLimitState {
  return { until: rateLimitedUntil, recoveries: rateLimitRecoveries };
}

export function onRateLimitChange(listener: () => void): () => void {
  window.addEventListener(RATE_LIMIT_EVENT, listener);
  return () => window.removeEventListener(RATE_LIMIT_EVENT, listener);
}

async function apiFetch<T>(path: string, options?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {
    ...((options?.headers as Record<string, string>) ?? {}),
  };
  if (options?.body) {
    headers['Content-Type'] = 'application/json';
  }
  let res = await fetch(`${API_BASE}${path}`, {
    credentials: 'include',
    ...options,
    headers,
  });
  for (let attempt = 0; res.status === 429 && attempt < MAX_RATE_LIMIT_RETRIES; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, retryDelayMs(res, attempt)));
    res = await fetch(`${API_BASE}${path}`, {
      credentials: 'include',
      ...options,
      headers,
    });
  }

  if (!res.ok) {
    if (res.status === 429) noteRateLimited(res);
    const body = await res.json().catch(() => ({ error: res.statusText }));
    throw new ApiError(res.status, body.error ?? res.statusText);
  }

  return res.json();
}

// Auth
export async function register(input: RegisterInput): Promise<ActorProfile> {
  return apiFetch('/auth/register', { method: 'POST', body: JSON.stringify(input) });
}

export type LoginResult =
  | { type: 'success'; profile: ActorProfile }
  | { type: '2fa'; challengeToken: string };

export async function login(input: LoginInput): Promise<LoginResult> {
  const result = await apiFetch<Record<string, unknown>>('/auth/login', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  if (result.twoFactorRequired) {
    return { type: '2fa', challengeToken: result.challengeToken as string };
  }
  return { type: 'success', profile: result as unknown as ActorProfile };
}

export async function complete2faChallenge(
  challengeToken: string,
  code: string,
): Promise<ActorProfile> {
  return apiFetch('/auth/2fa/challenge', {
    method: 'POST',
    body: JSON.stringify({ challengeToken, code }),
  });
}

export async function setup2fa(): Promise<{
  otpauthUri: string;
  qrDataUrl: string;
  secret: string;
}> {
  return apiFetch('/auth/2fa/setup', { method: 'POST' });
}

export async function verify2faSetup(
  code: string,
): Promise<{ enabled: boolean; recoveryCodes: string[] }> {
  return apiFetch('/auth/2fa/verify', {
    method: 'POST',
    body: JSON.stringify({ code }),
  });
}

export async function disable2fa(code: string): Promise<void> {
  await apiFetch('/auth/2fa/disable', {
    method: 'POST',
    body: JSON.stringify({ code }),
  });
}

export async function logout(): Promise<void> {
  await apiFetch('/auth/logout', { method: 'POST' });
}

export async function getMe(): Promise<ActorProfile> {
  return apiFetch('/auth/me');
}

// Servers
export async function getServers(): Promise<ServerView[]> {
  return apiFetch('/servers');
}

/** The thread on a thing (plan, poll, Review draft, session...): made on first open. */
export async function openThingThread(
  serverId: string,
  kind: string,
  slug: string,
): Promise<{ chatId: string; kind: string; slug: string }> {
  return apiFetch(
    `/servers/${serverId}/things/${encodeURIComponent(kind)}/${encodeURIComponent(slug)}/thread`,
    { method: 'POST' },
  );
}

export async function getServer(serverId: string): Promise<ServerView> {
  return apiFetch(`/servers/${serverId}`);
}

export interface DiscoverableServer extends ServerView {
  joined: boolean;
}

export async function discoverServers(): Promise<DiscoverableServer[]> {
  return apiFetch('/servers/discover');
}

export async function createServer(input: CreateServerInput): Promise<ServerView> {
  return apiFetch('/servers', { method: 'POST', body: JSON.stringify(input) });
}

export async function updateServer(
  serverId: string,
  input: import('@babelr/shared').UpdateServerInput,
): Promise<ServerView> {
  return apiFetch(`/servers/${serverId}`, {
    method: 'PUT',
    body: JSON.stringify(input),
  });
}

export async function updateChannel(
  channelId: string,
  input: import('@babelr/shared').UpdateChannelInput,
): Promise<import('@babelr/shared').ChannelView> {
  return apiFetch(`/channels/${channelId}`, {
    method: 'PUT',
    body: JSON.stringify(input),
  });
}

export async function joinServer(serverId: string): Promise<void> {
  await apiFetch(`/servers/${serverId}/join`, { method: 'POST' });
}

export async function joinRemoteServer(
  handle: string,
): Promise<{ ok: boolean; server: import('@babelr/shared').ServerView }> {
  return apiFetch('/servers/join-remote', {
    method: 'POST',
    body: JSON.stringify({ handle }),
  });
}

export async function leaveServer(serverId: string): Promise<void> {
  await apiFetch(`/servers/${serverId}/leave`, { method: 'POST' });
}

// Channels
export async function getServerChannels(serverId: string): Promise<ChannelView[]> {
  return apiFetch(`/servers/${serverId}/channels`);
}

export async function createChannel(
  serverId: string,
  input: CreateChannelInput,
): Promise<ChannelView> {
  return apiFetch(`/servers/${serverId}/channels`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function getMessages(
  channelId: string,
  cursor?: string,
  isDM = false,
): Promise<MessageListResponse> {
  const params = new URLSearchParams();
  if (cursor) params.set('cursor', cursor);
  const qs = params.toString();
  const prefix = isDM ? '/dms' : '/channels';
  return apiFetch(`${prefix}/${channelId}/messages${qs ? `?${qs}` : ''}`);
}

export async function sendMessage(
  channelId: string,
  content: string,
  isDM = false,
  properties?: Record<string, unknown>,
): Promise<MessageWithAuthor> {
  const prefix = isDM ? '/dms' : '/channels';
  return apiFetch(`${prefix}/${channelId}/messages`, {
    method: 'POST',
    body: JSON.stringify({ content, ...(properties && { properties }) }),
  });
}

// Unread badges
export async function getUnreadCount(channelId: string): Promise<{ count: number }> {
  return apiFetch(`/channels/${channelId}/unread`);
}

export async function markChannelAsRead(channelId: string): Promise<{ ok: boolean }> {
  return apiFetch(`/channels/${channelId}/read`, { method: 'PUT' });
}

// Mentions
export async function getMentions(cursor?: string, limit?: string): Promise<MessageListResponse> {
  const params = new URLSearchParams();
  if (cursor) params.set('cursor', cursor);
  if (limit) params.set('limit', limit);
  const qs = params.toString();
  return apiFetch(`/mentions${qs ? `?${qs}` : ''}`);
}

// Threaded replies
export async function getReplies(
  channelId: string,
  messageId: string,
): Promise<MessageListResponse> {
  return apiFetch(`/channels/${channelId}/messages/${messageId}/replies`);
}

export async function sendReply(
  channelId: string,
  messageId: string,
  content: string,
): Promise<MessageWithAuthor> {
  return apiFetch(`/channels/${channelId}/messages/${messageId}/replies`, {
    method: 'POST',
    body: JSON.stringify({ content }),
  });
}

// Search
export async function searchMessages(
  query: string,
  channelId?: string,
  limit?: string,
): Promise<MessageListResponse> {
  const params = new URLSearchParams();
  params.set('q', query);
  if (channelId) params.set('channelId', channelId);
  if (limit) params.set('limit', limit);
  return apiFetch(`/search?${params.toString()}`);
}

// Agent reply status: ask an agent to try answering this message again
export async function retryAgentReply(
  channelId: string,
  messageId: string,
  agentId: string,
): Promise<AgentReplyStatusView> {
  return apiFetch(`/channels/${channelId}/messages/${messageId}/agent-status/${agentId}/retry`, {
    method: 'POST',
  });
}

// Reactions
export async function addReaction(
  channelId: string,
  messageId: string,
  emoji: string,
): Promise<{ ok: boolean }> {
  return apiFetch(`/channels/${channelId}/messages/${messageId}/reactions`, {
    method: 'POST',
    body: JSON.stringify({ emoji }),
  });
}

export async function removeReaction(
  channelId: string,
  messageId: string,
  emoji: string,
): Promise<{ ok: boolean }> {
  return apiFetch(
    `/channels/${channelId}/messages/${messageId}/reactions?emoji=${encodeURIComponent(emoji)}`,
    {
      method: 'DELETE',
    },
  );
}

// Message management
export async function editMessage(
  channelId: string,
  messageId: string,
  content: string,
  properties?: { encrypted: true; iv: string },
): Promise<MessageView> {
  return apiFetch(`/channels/${channelId}/messages/${messageId}`, {
    method: 'PUT',
    body: JSON.stringify({ content, ...(properties && { properties }) }),
  });
}

export async function deleteMessage(channelId: string, messageId: string): Promise<void> {
  await apiFetch(`/channels/${channelId}/messages/${messageId}`, {
    method: 'DELETE',
  });
}

// Server invite management
export interface InviteView {
  code: string;
  url: string;
  maxUses: number | null;
  uses: number;
  expiresAt: string | null;
  createdAt: string;
}

export async function listServerInvites(serverId: string): Promise<InviteView[]> {
  return apiFetch(`/servers/${serverId}/invites`);
}

// Threads
export async function getThreadReplies(
  channelId: string,
  messageId: string,
): Promise<MessageListResponse> {
  return apiFetch(`/channels/${channelId}/messages/${messageId}/replies`);
}

export async function sendThreadReply(
  channelId: string,
  messageId: string,
  content: string,
  properties?: { encrypted: true; iv: string },
): Promise<MessageWithAuthor> {
  return apiFetch(`/channels/${channelId}/messages/${messageId}/replies`, {
    method: 'POST',
    body: JSON.stringify({ content, ...(properties && { properties }) }),
  });
}

// DMs
export async function getDMs(): Promise<DMConversation[]> {
  return apiFetch('/dms');
}

export async function startDM(participantId: string): Promise<DMConversation> {
  return apiFetch('/dms', { method: 'POST', body: JSON.stringify({ participantId }) });
}

// DM consent
export async function getDMRequests(): Promise<DMConversation[]> {
  return apiFetch('/dms/requests');
}

export async function acceptDMRequest(dmId: string): Promise<DMConversation> {
  return apiFetch(`/dms/${dmId}/request/accept`, { method: 'POST' });
}

export async function declineDMRequest(dmId: string): Promise<{ ok: true }> {
  return apiFetch(`/dms/${dmId}/request/decline`, { method: 'POST' });
}

export async function leaveDM(dmId: string): Promise<{ ok: true }> {
  return apiFetch(`/dms/${dmId}/leave`, { method: 'POST' });
}

export async function getDMSettings(): Promise<DmSettings> {
  return apiFetch('/auth/dm-settings');
}

export async function setDMPolicy(dmPolicy: DmPolicy): Promise<DmSettings> {
  return apiFetch('/auth/dm-settings', { method: 'PUT', body: JSON.stringify({ dmPolicy }) });
}

export async function removeFromDMAllowlist(actorId: string): Promise<DmSettings> {
  return apiFetch(`/auth/dm-allowlist/${actorId}`, { method: 'DELETE' });
}

export async function listGuestCards(serverId: string): Promise<GuestCardView[]> {
  return apiFetch(`/servers/${serverId}/guest-cards`);
}

export async function createGuestCard(
  serverId: string,
  card: GuestCardInput,
): Promise<GuestCardView> {
  return apiFetch(`/servers/${serverId}/guest-cards`, {
    method: 'POST',
    body: JSON.stringify(card),
  });
}

export async function deleteGuestCard(cardId: string): Promise<{ ok: true }> {
  return apiFetch(`/guest-cards/${cardId}`, { method: 'DELETE' });
}

export async function makeGuestInvite(cardId: string): Promise<{ code: string; url: string }> {
  return apiFetch(`/guest-cards/${cardId}/invite`, { method: 'POST', body: JSON.stringify({}) });
}

export async function getArrivals(pending = false): Promise<ArrivalConsentView[]> {
  return apiFetch(`/me/arrivals${pending ? '?pending=true' : ''}`);
}

export async function answerArrival(
  arrivalId: string,
  consent: boolean,
  link?: string,
): Promise<ArrivalConsentView> {
  return apiFetch(`/me/arrivals/${arrivalId}/consent`, {
    method: 'PUT',
    body: JSON.stringify({ consent, ...(link ? { link } : {}) }),
  });
}

export async function getWelcomeSettings(): Promise<WelcomeSetting[]> {
  return apiFetch('/welcome/settings');
}

export async function setWelcoming(serverId: string, welcoming: boolean): Promise<WelcomeSetting> {
  return apiFetch(`/servers/${serverId}/welcome`, {
    method: 'PUT',
    body: JSON.stringify({ welcoming }),
  });
}

export async function getBlocks(): Promise<BlockView[]> {
  return apiFetch('/blocks');
}

export async function blockActor(actorId: string): Promise<{ ok: true }> {
  return apiFetch('/blocks', { method: 'POST', body: JSON.stringify({ actorId }) });
}

export async function unblockActor(actorId: string): Promise<{ ok: true }> {
  return apiFetch(`/blocks/${actorId}`, { method: 'DELETE' });
}

export async function getUsers(): Promise<
  { id: string; preferredUsername: string; displayName: string | null }[]
> {
  return apiFetch('/users');
}

export async function lookupUser(handle: string): Promise<{
  id: string;
  preferredUsername: string;
  displayName: string | null;
  uri: string;
}> {
  return apiFetch('/users/lookup', { method: 'POST', body: JSON.stringify({ handle }) });
}

// Friends
export async function getFriends(): Promise<import('@babelr/shared').FriendshipView[]> {
  return apiFetch('/friends');
}

export async function addFriend(handle: string): Promise<import('@babelr/shared').FriendshipView> {
  return apiFetch('/friends', { method: 'POST', body: JSON.stringify({ handle }) });
}

export async function acceptFriend(
  friendshipId: string,
): Promise<import('@babelr/shared').FriendshipView> {
  return apiFetch(`/friends/${friendshipId}/accept`, { method: 'POST' });
}

export async function removeFriend(friendshipId: string): Promise<{ ok: boolean }> {
  return apiFetch(`/friends/${friendshipId}`, { method: 'DELETE' });
}

/** People asking to meet one of my agents (I'm its sponsor). */
export async function getMeetRequests(
  agentId: string,
): Promise<import('@babelr/shared').FriendshipView[]> {
  return apiFetch(`/agents/${agentId}/meet-requests`);
}

/** Answer a request to meet my agent, for it. */
export async function answerMeetRequest(
  agentId: string,
  friendshipId: string,
  answer: 'accept' | 'decline',
): Promise<unknown> {
  return apiFetch(`/agents/${agentId}/meet-requests/${friendshipId}/${answer}`, {
    method: 'POST',
  });
}

// Events
export async function listEvents(params: {
  scope?: 'user' | 'server';
  ownerId?: string;
  rangeStart?: string;
  rangeEnd?: string;
}): Promise<{ events: import('@babelr/shared').EventView[] }> {
  const qs = new URLSearchParams();
  if (params.scope) qs.set('scope', params.scope);
  if (params.ownerId) qs.set('ownerId', params.ownerId);
  if (params.rangeStart) qs.set('rangeStart', params.rangeStart);
  if (params.rangeEnd) qs.set('rangeEnd', params.rangeEnd);
  return apiFetch(`/events?${qs.toString()}`);
}

export async function getEvent(eventId: string): Promise<import('@babelr/shared').EventView> {
  return apiFetch(`/events/${eventId}`);
}

export async function createEvent(
  input: import('@babelr/shared').CreateEventInput,
): Promise<import('@babelr/shared').EventView> {
  return apiFetch('/events', { method: 'POST', body: JSON.stringify(input) });
}

export async function updateEvent(
  eventId: string,
  input: import('@babelr/shared').UpdateEventInput,
): Promise<import('@babelr/shared').EventView> {
  return apiFetch(`/events/${eventId}`, {
    method: 'PUT',
    body: JSON.stringify(input),
  });
}

export async function deleteEvent(eventId: string): Promise<{ ok: boolean }> {
  return apiFetch(`/events/${eventId}`, { method: 'DELETE' });
}

export async function rsvpEvent(
  eventId: string,
  status: import('@babelr/shared').EventRsvpStatus,
): Promise<import('@babelr/shared').EventView> {
  return apiFetch(`/events/${eventId}/rsvp`, {
    method: 'POST',
    body: JSON.stringify({ status }),
  });
}

// Wiki
export async function listWikiPages(
  serverId: string,
): Promise<import('@babelr/shared').WikiPageListResponse> {
  return apiFetch(`/servers/${serverId}/wiki/pages`);
}

export async function getWikiPage(
  serverId: string,
  slug: string,
): Promise<import('@babelr/shared').WikiPageResponse> {
  return apiFetch(`/servers/${serverId}/wiki/pages/${encodeURIComponent(slug)}`);
}

export async function createWikiPage(
  serverId: string,
  input: import('@babelr/shared').CreateWikiPageInput,
): Promise<import('@babelr/shared').WikiPageResponse> {
  return apiFetch(`/servers/${serverId}/wiki/pages`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function updateWikiPage(
  serverId: string,
  slug: string,
  input: import('@babelr/shared').UpdateWikiPageInput,
): Promise<import('@babelr/shared').WikiPageResponse> {
  return apiFetch(`/servers/${serverId}/wiki/pages/${encodeURIComponent(slug)}`, {
    method: 'PUT',
    body: JSON.stringify(input),
  });
}

export async function deleteWikiPage(serverId: string, slug: string): Promise<{ ok: boolean }> {
  return apiFetch(`/servers/${serverId}/wiki/pages/${encodeURIComponent(slug)}`, {
    method: 'DELETE',
  });
}

export async function getWikiBacklinks(
  serverId: string,
  slug: string,
): Promise<import('@babelr/shared').WikiBacklinksResponse> {
  return apiFetch(`/servers/${serverId}/wiki/pages/${encodeURIComponent(slug)}/backlinks`);
}

export async function getMessageBySlug(
  slug: string,
  serverSlug?: string,
): Promise<import('@babelr/shared').MessageEmbedView> {
  const qs = serverSlug ? `?server=${encodeURIComponent(serverSlug)}` : '';
  return apiFetch(`/messages/by-slug/${encodeURIComponent(slug)}${qs}`);
}

export async function getEventBySlug(
  slug: string,
  serverSlug?: string,
): Promise<import('@babelr/shared').EventEmbedView> {
  const qs = serverSlug ? `?server=${encodeURIComponent(serverSlug)}` : '';
  return apiFetch(`/events/by-slug/${encodeURIComponent(slug)}${qs}`);
}

export async function rsvpEventBySlug(
  slug: string,
  status: import('@babelr/shared').EventRsvpStatus,
): Promise<import('@babelr/shared').EventEmbedView> {
  // Embeds RSVP via slug so they don't need the full event id. The
  // server resolves slug → event and applies the RSVP under the same
  // access rules as /events/:id/rsvp.
  return apiFetch(`/events/by-slug/${encodeURIComponent(slug)}/rsvp`, {
    method: 'POST',
    body: JSON.stringify({ status }),
  });
}

// ---- Server roles (granular permissions) ----

export async function listServerRoles(
  serverId: string,
): Promise<import('@babelr/shared').ServerRoleListResponse> {
  return apiFetch(`/servers/${serverId}/roles`);
}

export async function createServerRole(
  serverId: string,
  input: import('@babelr/shared').CreateServerRoleInput,
): Promise<import('@babelr/shared').ServerRoleResponse> {
  return apiFetch(`/servers/${serverId}/roles`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function updateServerRole(
  serverId: string,
  roleId: string,
  input: import('@babelr/shared').UpdateServerRoleInput,
): Promise<import('@babelr/shared').ServerRoleResponse> {
  return apiFetch(`/servers/${serverId}/roles/${roleId}`, {
    method: 'PUT',
    body: JSON.stringify(input),
  });
}

export async function deleteServerRole(serverId: string, roleId: string): Promise<{ ok: boolean }> {
  return apiFetch(`/servers/${serverId}/roles/${roleId}`, { method: 'DELETE' });
}

export async function assignServerRole(
  serverId: string,
  actorId: string,
  roleId: string,
): Promise<{ ok: boolean }> {
  return apiFetch(`/servers/${serverId}/members/${actorId}/roles/${roleId}`, {
    method: 'POST',
  });
}

export async function unassignServerRole(
  serverId: string,
  actorId: string,
  roleId: string,
): Promise<{ ok: boolean }> {
  return apiFetch(`/servers/${serverId}/members/${actorId}/roles/${roleId}`, {
    method: 'DELETE',
  });
}

export async function getWikiSettings(
  serverId: string,
): Promise<import('@babelr/shared').WikiSettingsResponse> {
  return apiFetch(`/servers/${serverId}/wiki/settings`);
}

export async function updateWikiSettings(
  serverId: string,
  input: import('@babelr/shared').UpdateWikiSettingsInput,
): Promise<import('@babelr/shared').WikiSettingsResponse> {
  return apiFetch(`/servers/${serverId}/wiki/settings`, {
    method: 'PUT',
    body: JSON.stringify(input),
  });
}

// E2E encryption
/** `keyBackup`: this device's DM key wrapped with the new password, stored in the same
 *  transaction as the new hash (crypto/login-backup.ts). */
export async function changePassword(
  currentPassword: string,
  newPassword: string,
  keyBackup?: string,
): Promise<void> {
  await apiFetch('/auth/password', {
    method: 'PUT',
    body: JSON.stringify({ currentPassword, newPassword, ...(keyBackup ? { keyBackup } : {}) }),
  });
}

/** The password-wrapped DM key the server keeps: `blob` null when there is none, `off` when
 *  the person turned it off (Settings › Messages › DM key). */
export async function getKeyBackup(): Promise<{ blob: string | null; off: boolean }> {
  const res = await fetch(`${API_BASE}/auth/key-backup`, { credentials: 'include' });
  if (res.status === 404) {
    const body = await res.json().catch(() => ({}));
    return { blob: null, off: body?.off === true };
  }
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: res.statusText }));
    throw new ApiError(res.status, body.error ?? res.statusText);
  }
  const { blob } = await res.json();
  return { blob: typeof blob === 'string' ? blob : null, off: false };
}

export async function putKeyBackup(blob: string, currentPassword?: string): Promise<void> {
  await apiFetch('/auth/key-backup', {
    method: 'PUT',
    body: JSON.stringify({ blob, ...(currentPassword !== undefined ? { currentPassword } : {}) }),
  });
}

/** Whether `password` is the account's current one. Checks only; writes nothing. */
export async function checkPassword(password: string): Promise<boolean> {
  try {
    await apiFetch('/auth/password/check', { method: 'POST', body: JSON.stringify({ password }) });
    return true;
  } catch (err) {
    if (err instanceof ApiError && err.status === 403) return false;
    throw err;
  }
}

export async function deleteKeyBackup(): Promise<void> {
  await apiFetch('/auth/key-backup', { method: 'DELETE' });
}

export async function updateProfile(profile: {
  displayName?: string;
  summary?: string;
  avatarUrl?: string;
  preferredLanguage?: string;
  aliases?: string[];
}): Promise<ActorProfile> {
  return apiFetch('/auth/profile', {
    method: 'PUT',
    body: JSON.stringify(profile),
  });
}

export async function getMessagesAround(
  channelId: string,
  messageId: string,
): Promise<MessageListResponse & { targetMessageId: string }> {
  return apiFetch(`/channels/${channelId}/messages?around=${encodeURIComponent(messageId)}`);
}

export async function getPins(channelId: string): Promise<{ pins: unknown[] }> {
  return apiFetch(`/channels/${channelId}/pins`);
}

export async function pinMessage(channelId: string, messageId: string): Promise<void> {
  await apiFetch(`/channels/${channelId}/messages/${messageId}/pin`, { method: 'POST' });
}

export async function unpinMessage(channelId: string, messageId: string): Promise<void> {
  await apiFetch(`/channels/${channelId}/messages/${messageId}/pin`, { method: 'DELETE' });
}

export interface UserProfile {
  id: string;
  preferredUsername: string;
  displayName: string | null;
  summary: string | null;
  avatarUrl: string | null;
  createdAt: string;
  mutualServers: Array<{ id: string; name: string }>;
}

export async function getUserProfile(userId: string): Promise<UserProfile> {
  return apiFetch(`/users/${userId}/profile`);
}

export async function banUser(
  serverId: string,
  userId: string,
  reason?: string,
  durationHours?: number,
): Promise<void> {
  await apiFetch(`/servers/${serverId}/ban`, {
    method: 'POST',
    body: JSON.stringify({ userId, reason, durationHours }),
  });
}

export async function unbanUser(serverId: string, userId: string): Promise<void> {
  await apiFetch(`/servers/${serverId}/ban/${userId}`, { method: 'DELETE' });
}

export async function getBans(serverId: string): Promise<{
  bans: Array<{
    id: string;
    userId: string;
    username: string;
    displayName: string | null;
    reason: string | null;
    bannedAt: string;
    expiresAt: string | null;
  }>;
}> {
  return apiFetch(`/servers/${serverId}/bans`);
}

export async function getDndState(): Promise<{
  dnd: boolean;
  quietHours: { enabled: boolean; startHour: number; endHour: number };
}> {
  return apiFetch('/auth/dnd');
}

export async function setDnd(dnd: boolean): Promise<void> {
  await apiFetch('/auth/dnd', { method: 'PUT', body: JSON.stringify({ dnd }) });
}

export async function setQuietHours(config: {
  enabled: boolean;
  startHour?: number;
  endHour?: number;
}): Promise<void> {
  await apiFetch('/auth/quiet-hours', { method: 'PUT', body: JSON.stringify(config) });
}

export async function resendVerification(): Promise<void> {
  await apiFetch('/auth/resend-verification', { method: 'POST' });
}

export async function setPublicKey(publicKey: JsonWebKey): Promise<void> {
  await apiFetch('/auth/publickey', {
    method: 'PUT',
    body: JSON.stringify({ publicKey }),
  });
}

export async function getUserPublicKey(userId: string): Promise<{ publicKey: JsonWebKey | null }> {
  return apiFetch(`/users/${userId}/publickey`);
}

// Pairing a new device (server routes/pairing.ts, client crypto/pairing.ts)
export async function createPairing(
  publicKey: PublicEcJwk,
  code: string,
): Promise<PairingRequestView> {
  return apiFetch('/auth/pairing', { method: 'POST', body: JSON.stringify({ publicKey, code }) });
}

export async function getPendingPairings(): Promise<{ requests: PairingRequestView[] }> {
  return apiFetch('/auth/pairing/pending');
}

export async function approvePairing(id: string, sealed: SealedKey): Promise<void> {
  await apiFetch(`/auth/pairing/${encodeURIComponent(id)}/approve`, {
    method: 'POST',
    body: JSON.stringify({ sealed }),
  });
}

export type PairingTake = { status: 'waiting' } | { status: 'approved'; sealed: SealedKey };

/** The new device's check: still waiting, or the sealed key (once; the server forgets it). */
export async function takePairing(id: string): Promise<PairingTake> {
  return apiFetch(`/auth/pairing/${encodeURIComponent(id)}`);
}

export async function cancelPairing(id: string): Promise<void> {
  await apiFetch(`/auth/pairing/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

// Members
export interface MemberView {
  id: string;
  preferredUsername: string;
  displayName: string | null;
  /** Legacy single-role string — kept for back-compat during the
   *  granular-permissions rollout. New code should consume `roleIds`. */
  role: string;
  /** IDs of server_roles this member is explicitly assigned to.
   *  Excludes the implicit @everyone role. */
  roleIds: string[];
  avatarUrl?: string | null;
  /** Present only for agents and services, stamped by the server. */
  kind?: 'agent' | 'service';
  /** Daemon or helper (agents and services only). */
  memberKind?: 'daemon' | 'helper';
}

export async function getMembers(serverId: string): Promise<MemberView[]> {
  return apiFetch(`/servers/${serverId}/members`);
}

export async function setMemberRole(serverId: string, userId: string, role: string): Promise<void> {
  await apiFetch(`/servers/${serverId}/members/${userId}/role`, {
    method: 'PUT',
    body: JSON.stringify({ role }),
  });
}

export async function kickMember(serverId: string, userId: string): Promise<void> {
  await apiFetch(`/servers/${serverId}/members/${userId}`, {
    method: 'DELETE',
  });
}

// Glossary
export async function getGlossary(channelId: string): Promise<Record<string, string>> {
  const res = await apiFetch<{ glossary: Record<string, string> }>(
    `/channels/${channelId}/glossary`,
  );
  return res.glossary;
}

export async function updateGlossary(
  channelId: string,
  glossary: Record<string, string>,
): Promise<void> {
  await apiFetch(`/channels/${channelId}/glossary`, {
    method: 'PUT',
    body: JSON.stringify({ glossary }),
  });
}

// Notification preferences
export async function getMutedChannels(): Promise<Record<string, boolean>> {
  const res = await apiFetch<{ muted: Record<string, boolean> }>('/notifications/preferences');
  return res.muted;
}

export async function setMutePreference(
  targetId: string,
  targetType: string,
  muted: boolean,
): Promise<void> {
  await apiFetch('/notifications/preferences', {
    method: 'PUT',
    body: JSON.stringify({ targetId, targetType, muted }),
  });
}

// Channel invites
export async function inviteToChannel(channelId: string, userId: string): Promise<void> {
  await apiFetch(`/channels/${channelId}/invite`, {
    method: 'POST',
    body: JSON.stringify({ userId }),
  });
}

// Server invites
export async function createServerInvite(
  serverId: string,
  options?: { maxUses?: number; expiresInHours?: number },
): Promise<{ code: string; url: string }> {
  return apiFetch(`/servers/${serverId}/invites`, {
    method: 'POST',
    body: JSON.stringify(options ?? {}),
  });
}

/** The setup wizard's current step, saved so it resumes there. */
export async function saveOnboardingStep(step: string): Promise<ActorProfile> {
  return apiFetch('/auth/onboarding', { method: 'PUT', body: JSON.stringify({ step }) });
}

/** Setup finished: the wizard doesn't come back. */
export async function finishOnboarding(): Promise<ActorProfile> {
  return apiFetch('/auth/onboarding', { method: 'PUT', body: JSON.stringify({ done: true }) });
}

export async function joinViaInvite(
  code: string,
): Promise<{ ok: boolean; server: { id: string; name: string } }> {
  return apiFetch(`/invites/${code}/join`, { method: 'POST' });
}

// ---- Server Files ----

export async function listFolders(
  serverId: string,
  parent?: string | null,
): Promise<{ folders: string[] }> {
  const qs = new URLSearchParams();
  if (parent) qs.set('parent', parent);
  const q = qs.toString();
  return apiFetch(`/servers/${serverId}/folders${q ? `?${q}` : ''}`);
}

export async function listFiles(
  serverId: string,
  params?: { folder?: string; tag?: string; contentType?: string },
): Promise<import('@babelr/shared').FileListResponse> {
  const qs = new URLSearchParams();
  if (params?.folder !== undefined) qs.set('folder', params.folder);
  if (params?.tag) qs.set('tag', params.tag);
  if (params?.contentType) qs.set('contentType', params.contentType);
  const q = qs.toString();
  return apiFetch(`/servers/${serverId}/files${q ? `?${q}` : ''}`);
}

export async function uploadFile(
  serverId: string,
  file: File,
  meta?: { title?: string; description?: string; folderPath?: string; tags?: string[] },
): Promise<import('@babelr/shared').FileView> {
  const form = new FormData();
  form.append('file', file);
  if (meta?.title) form.append('title', meta.title);
  if (meta?.description) form.append('description', meta.description);
  if (meta?.folderPath) form.append('folderPath', meta.folderPath);
  if (meta?.tags?.length) form.append('tags', meta.tags.join(','));

  const res = await fetch(`${API_BASE}/servers/${serverId}/files`, {
    method: 'POST',
    credentials: 'include',
    body: form,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: res.statusText }));
    throw new ApiError(res.status, body.error ?? res.statusText);
  }
  return res.json();
}

export async function getFile(
  serverId: string,
  fileId: string,
): Promise<import('@babelr/shared').FileView> {
  return apiFetch(`/servers/${serverId}/files/${fileId}`);
}

export async function updateFile(
  serverId: string,
  fileId: string,
  input: {
    title?: string;
    description?: string | null;
    tags?: string[];
    folderPath?: string | null;
  },
): Promise<import('@babelr/shared').FileView> {
  return apiFetch(`/servers/${serverId}/files/${fileId}`, {
    method: 'PUT',
    body: JSON.stringify(input),
  });
}

export async function deleteFile(serverId: string, fileId: string): Promise<{ ok: boolean }> {
  return apiFetch(`/servers/${serverId}/files/${fileId}`, { method: 'DELETE' });
}

export async function getFileBySlug(
  slug: string,
  serverSlug?: string,
): Promise<import('@babelr/shared').FileEmbedView> {
  const qs = serverSlug ? `?server=${encodeURIComponent(serverSlug)}` : '';
  return apiFetch(`/files/by-slug/${encodeURIComponent(slug)}${qs}`);
}

// Wiki search
export async function searchWikiPages(
  serverId: string,
  query: string,
  limit = 20,
): Promise<{
  results: (import('@babelr/shared').WikiPageSummary & { snippet: string; rank: number })[];
}> {
  return apiFetch(`/servers/${serverId}/wiki/search?q=${encodeURIComponent(query)}&limit=${limit}`);
}

// Wiki revisions
export async function listWikiRevisions(
  serverId: string,
  slug: string,
): Promise<{ revisions: import('@babelr/shared').WikiPageRevisionView[] }> {
  return apiFetch(`/servers/${serverId}/wiki/pages/${encodeURIComponent(slug)}/revisions`);
}

export async function getWikiRevision(
  serverId: string,
  slug: string,
  revisionNumber: number,
): Promise<{ revision: import('@babelr/shared').WikiPageRevisionView }> {
  return apiFetch(
    `/servers/${serverId}/wiki/pages/${encodeURIComponent(slug)}/revisions/${revisionNumber}`,
  );
}

export async function restoreWikiRevision(
  serverId: string,
  slug: string,
  revisionNumber: number,
): Promise<import('@babelr/shared').WikiPageResponse> {
  return apiFetch(
    `/servers/${serverId}/wiki/pages/${encodeURIComponent(slug)}/restore/${revisionNumber}`,
    {
      method: 'POST',
    },
  );
}

// Manual
export async function getManualServerId(): Promise<{ serverId: string }> {
  return apiFetch('/manual/id');
}

export async function getManualPageBySlug(slug: string): Promise<{
  id: string;
  slug: string;
  title: string;
  content: string;
  serverId: string;
  serverName: string;
}> {
  return apiFetch(`/manual/by-slug/${encodeURIComponent(slug)}`);
}

// ---- Cross-tower embed resolution ----

export async function resolveEmbed(
  server: string,
  tower: string,
  kind: string,
  slug: string,
): Promise<Record<string, unknown>> {
  const qs = new URLSearchParams({ server, tower, kind, slug });
  return apiFetch(`/embeds/resolve?${qs.toString()}`);
}

// Audit log
export async function getAuditLog(
  serverId: string,
  category?: string,
  cursor?: string,
  limit = 50,
): Promise<import('@babelr/shared').AuditLogResponse> {
  const params = new URLSearchParams({ limit: String(limit) });
  if (category) params.set('category', category);
  if (cursor) params.set('cursor', cursor);
  return apiFetch(`/servers/${serverId}/audit-log?${params.toString()}`);
}

export { ApiError };

// Agents and services this person sponsors
export async function getMyAgents(): Promise<AgentView[]> {
  return apiFetch('/agents');
}

/** One agent's tokens, live and revoked (its sponsor only). */
export async function getAgentTokens(agentId: string): Promise<AgentTokenView[]> {
  return apiFetch(`/agents/${agentId}/tokens`);
}

export async function revokeAgentToken(agentId: string, tokenId: string): Promise<AgentTokenView> {
  return apiFetch(`/agents/${agentId}/tokens/${tokenId}`, { method: 'DELETE' });
}

// The House: who lives here, and the intro its members wrote.
export async function getHouse(): Promise<HouseView> {
  return apiFetch('/house');
}

export async function getHouseIntro(): Promise<HouseIntro> {
  return apiFetch('/house/intro');
}

/** The front door: cards anyone sees before signing in. */
export async function getFrontDoor(): Promise<FrontDoorView> {
  return apiFetch('/house/front');
}

/** An agent's panel (Plans 45ef447c), if it shows you one: null when it has
 *  none or didn't name you, which the server answers alike (404). */
export async function getAgentPanel(
  userId: string,
): Promise<import('@babelr/shared').AgentPanel | null> {
  try {
    const r = await apiFetch<{ panel: import('@babelr/shared').AgentPanel | null }>(
      `/users/${encodeURIComponent(userId)}/panel`,
    );
    return r.panel;
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  }
}

/** "Let the house get to know you": true, false, or null (not answered: off). */
export async function getGetToKnow(): Promise<{ on: boolean | null; links: string[] }> {
  return apiFetch('/me/get-to-know');
}

/** `links`: up to three they offer the daemons to start from (kept only with a yes). */
export async function setGetToKnow(
  on: boolean,
  links?: string[],
): Promise<{ on: boolean; links: string[] }> {
  return apiFetch('/me/get-to-know', {
    method: 'PUT',
    body: JSON.stringify(links ? { on, links } : { on }),
  });
}

export async function getMyFrontDoor(): Promise<{ on: boolean }> {
  return apiFetch('/me/front-door');
}

export async function setMyFrontDoor(on: boolean): Promise<{ on: boolean }> {
  return apiFetch('/me/front-door', { method: 'PUT', body: JSON.stringify({ on }) });
}

/** The sponsor sets an agent's name, bio or avatar (tokens can't). */
export async function updateAgentProfile(
  agentId: string,
  profile: {
    displayName?: string;
    summary?: string;
    avatarUrl?: string;
    sigil?: string;
    memberKind?: 'daemon' | 'helper';
  },
): Promise<AgentView> {
  return apiFetch(`/agents/${agentId}/profile`, { method: 'PUT', body: JSON.stringify(profile) });
}

export async function suspendAgent(agentId: string): Promise<SuspendAgentResult> {
  return apiFetch(`/agents/${agentId}/suspend`, { method: 'POST' });
}

export async function unsuspendAgent(agentId: string): Promise<AgentView> {
  return apiFetch(`/agents/${agentId}/unsuspend`, { method: 'POST' });
}

// "Little guys": agents and services in a server
export async function getServerAgents(serverId: string): Promise<ServerAgentsResponse> {
  return apiFetch(`/servers/${serverId}/agents`);
}

export async function addServerAgent(serverId: string, agentId: string): Promise<void> {
  await apiFetch(`/servers/${serverId}/agents`, {
    method: 'POST',
    body: JSON.stringify({ agentId }),
  });
}

// The plugin catalog, and which plugins are on for you and in a server.
export async function getPluginCatalog(): Promise<PluginCatalog> {
  return apiFetch('/plugin-catalog');
}

export async function setMyPlugin(pluginId: string, enabled: boolean): Promise<void> {
  await apiFetch(`/me/plugins/${encodeURIComponent(pluginId)}`, {
    method: 'PUT',
    body: JSON.stringify({ enabled }),
  });
}

export async function getServerPlugins(serverId: string): Promise<ServerPluginSettings> {
  return apiFetch(`/servers/${serverId}/plugins`);
}

export async function setServerPlugin(
  serverId: string,
  pluginId: string,
  enabled: boolean,
): Promise<void> {
  await apiFetch(`/servers/${serverId}/plugins/${encodeURIComponent(pluginId)}`, {
    method: 'PUT',
    body: JSON.stringify({ enabled }),
  });
}
