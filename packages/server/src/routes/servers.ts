// SPDX-License-Identifier: MIT
import type { FastifyInstance } from 'fastify';
import { eq, and, sql } from 'drizzle-orm';
import '../types.ts';
import { actors } from '../db/schema/actors.ts';
import { objects } from '../db/schema/objects.ts';
import { activities } from '../db/schema/activities.ts';
import { collectionItems } from '../db/schema/collections.ts';
import { invites } from '../db/schema/invites.ts';
import { serverRoles, serverRoleAssignments } from '../db/schema/roles.ts';
import { serverBans } from '../db/schema/bans.ts';
import { DEFAULT_ROLE_DEFINITIONS, PERMISSIONS } from '@babelr/shared';
import type { CreateServerInput, ServerView, UpdateServerInput } from '@babelr/shared';
import { hasPermission, ensureManageRolesSurvives, LockoutError } from '../permissions.ts';
import { lookupActorByHandle } from '../federation/resolve.ts';
import { isActorAllowed } from '../federation/policy.ts';
import { ensureActorKeys } from '../federation/keys.ts';
import { enqueueDelivery } from '../federation/delivery.ts';
import { serializeActivity, serializeActor } from '../federation/jsonld.ts';
import { enqueueToFollowers } from '../federation/delivery.ts';
import { writeAuditLog } from '../audit.ts';
import { serverAgentGrants, agentServerDepartures } from '../db/schema/server-agent-grants.ts';
import { isSponsoredKind, sponsoredMemberKind } from '../actor-kind.ts';
import { dropAgentServerGrant } from '../agent-tokens.ts';
import { consumeInvite, publicOrigin } from '../registration.ts';

function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 32);
}

function toServerView(server: typeof actors.$inferSelect, memberCount: number): ServerView {
  const props = (server.properties as Record<string, unknown> | null) ?? {};
  return {
    id: server.id,
    name: server.displayName ?? server.preferredUsername,
    description: server.summary,
    memberCount,
    tagline: (props.tagline as string | undefined) ?? null,
    longDescription: (props.longDescription as string | undefined) ?? null,
    logoUrl: (props.logoUrl as string | undefined) ?? null,
    tags: Array.isArray(props.tags) ? (props.tags as string[]) : [],
    isPublic: props.public === true,
    silenceApproves:
      typeof props.silenceApproves === 'number' && props.silenceApproves > 0
        ? props.silenceApproves
        : null,
  };
}

/** A server anyone may join without an invite (properties.public). */
function isPublicServer(server: typeof actors.$inferSelect): boolean {
  return (server.properties as Record<string, unknown> | null)?.public === true;
}

async function getCallerRole(
  db: ReturnType<typeof import('../db/index.ts').createDb>,
  serverId: string,
  actor: { id: string; uri: string },
): Promise<string | null> {
  const [server] = await db.select().from(actors).where(eq(actors.id, serverId)).limit(1);
  if (!server?.followersUri) return null;
  const [membership] = await db
    .select()
    .from(collectionItems)
    .where(
      and(
        eq(collectionItems.collectionUri, server.followersUri),
        eq(collectionItems.itemUri, actor.uri),
      ),
    )
    .limit(1);
  if (!membership) return null;
  return ((membership.properties as Record<string, unknown>)?.role as string) ?? 'member';
}

export default async function serverRoutes(fastify: FastifyInstance) {
  const db = fastify.db;
  const config = fastify.config;
  const protocol = config.secureCookies ? 'https' : 'http';

  // Create a server
  fastify.post<{ Body: CreateServerInput }>('/servers', async (request, reply) => {
    if (!request.actor) {
      return reply.status(401).send({ error: 'Not authenticated' });
    }

    const { name, description } = request.body;
    if (!name || name.trim().length === 0) {
      return reply.status(400).send({ error: 'Server name is required' });
    }

    const slug = slugify(name);
    const actor = request.actor;
    const baseUri = `${protocol}://${config.domain}/groups/${slug}-${crypto.randomUUID().slice(0, 8)}`;

    // Create Group actor
    const [server] = await db
      .insert(actors)
      .values({
        type: 'Group',
        preferredUsername: slug,
        displayName: name.trim(),
        summary: description?.trim() ?? null,
        uri: baseUri,
        inboxUri: `${baseUri}/inbox`,
        outboxUri: `${baseUri}/outbox`,
        followersUri: `${baseUri}/followers`,
        followingUri: `${baseUri}/following`,
        local: true,
        properties: { ownerId: actor.id },
      })
      .returning();

    // Add creator as owner
    await db.insert(collectionItems).values({
      collectionUri: server.followersUri!,
      collectionId: null,
      itemUri: actor.uri,
      itemId: actor.id,
      properties: { role: 'owner' },
    });

    // Bootstrap the three default roles (@everyone, Moderator, Admin)
    // and assign the creator to Admin. The DEFAULT_ROLE_DEFINITIONS
    // constant in `@babelr/shared` is the single source of truth for
    // the default permission sets; keep it in sync with the migration
    // SQL in 0011_nasty_giant_man.sql when it changes.
    const insertedRoles = await db
      .insert(serverRoles)
      .values(
        DEFAULT_ROLE_DEFINITIONS.map((def) => ({
          serverId: server.id,
          name: def.name,
          color: def.color ?? null,
          position: def.position,
          permissions: [...def.permissions],
          isDefault: def.isDefault,
          isSystem: def.isSystem,
        })),
      )
      .returning();

    const adminRole = insertedRoles.find((r) => r.name === 'Admin');
    if (adminRole) {
      await db.insert(serverRoleAssignments).values({
        serverId: server.id,
        actorId: actor.id,
        roleId: adminRole.id,
      });
    }

    // Create Follow activity
    await db.insert(activities).values({
      uri: `${protocol}://${config.domain}/activities/${crypto.randomUUID()}`,
      type: 'Follow',
      actorId: actor.id,
      objectUri: server.uri,
    });

    // Create default #general channel
    await db.insert(objects).values({
      uri: `${baseUri}/channels/general`,
      type: 'OrderedCollection',
      belongsTo: server.id,
      properties: { name: 'general' },
    });

    return reply.status(201).send(toServerView(server, 1));
  });

  // List servers the user is a member of
  fastify.get('/servers', async (request, reply) => {
    if (!request.actor) {
      return reply.status(401).send({ error: 'Not authenticated' });
    }

    const actor = request.actor;

    // Find all collection_items where the user is a member
    const memberships = await db
      .select({ collectionUri: collectionItems.collectionUri })
      .from(collectionItems)
      .where(eq(collectionItems.itemUri, actor.uri));

    if (memberships.length === 0) {
      return [];
    }

    const followerUris = memberships.map((m) => m.collectionUri);

    // Find Group actors whose followersUri matches — includes both
    // local servers and remote servers the user has joined via
    // federation, so cross-instance memberships show up in the sidebar.
    const servers = await db.select().from(actors).where(eq(actors.type, 'Group'));

    const results: ServerView[] = [];
    for (const server of servers) {
      if (!server.followersUri || !followerUris.includes(server.followersUri)) continue;

      // Count members
      const [count] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(collectionItems)
        .where(eq(collectionItems.collectionUri, server.followersUri));

      results.push(toServerView(server, count?.count ?? 0));
    }

    return results;
  });

  // Discover all servers (for join dialog)
  fastify.get('/servers/discover', async (request, reply) => {
    if (!request.actor) {
      return reply.status(401).send({ error: 'Not authenticated' });
    }

    const actor = request.actor;

    // Get user's current memberships
    const memberships = await db
      .select({ collectionUri: collectionItems.collectionUri })
      .from(collectionItems)
      .where(eq(collectionItems.itemUri, actor.uri));

    const memberUris = new Set(memberships.map((m) => m.collectionUri));

    // Get all local Group actors
    const servers = await db
      .select()
      .from(actors)
      .where(and(eq(actors.type, 'Group'), eq(actors.local, true)));

    const results = [];
    for (const server of servers) {
      if (!server.followersUri) continue;
      // Invite-only servers stay out of discovery unless you're in.
      if (!isPublicServer(server) && !memberUris.has(server.followersUri)) continue;

      const [count] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(collectionItems)
        .where(eq(collectionItems.collectionUri, server.followersUri));

      results.push({
        ...toServerView(server, count?.count ?? 0),
        joined: memberUris.has(server.followersUri),
      });
    }

    return results;
  });

  // Get server details
  fastify.get<{ Params: { serverId: string } }>('/servers/:serverId', async (request, reply) => {
    if (!request.actor) {
      return reply.status(401).send({ error: 'Not authenticated' });
    }

    const [server] = await db
      .select()
      .from(actors)
      .where(and(eq(actors.id, request.params.serverId), eq(actors.type, 'Group')))
      .limit(1);

    if (!server) {
      return reply.status(404).send({ error: 'Server not found' });
    }

    const [count] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(collectionItems)
      .where(eq(collectionItems.collectionUri, server.followersUri!));

    return toServerView(server, count?.count ?? 0);
  });

  // Update server info (admin+ only)
  fastify.put<{ Params: { serverId: string }; Body: UpdateServerInput }>(
    '/servers/:serverId',
    async (request, reply) => {
      if (!request.actor) {
        return reply.status(401).send({ error: 'Not authenticated' });
      }

      const [server] = await db
        .select()
        .from(actors)
        .where(and(eq(actors.id, request.params.serverId), eq(actors.type, 'Group')))
        .limit(1);

      if (!server) {
        return reply.status(404).send({ error: 'Server not found' });
      }

      if (!(await hasPermission(db, server.id, request.actor.id, PERMISSIONS.MANAGE_SERVER))) {
        return reply.status(403).send({ error: 'Insufficient permissions' });
      }

      const {
        name,
        description,
        tagline,
        longDescription,
        logoUrl,
        tags,
        isPublic,
        silenceApproves,
      } = request.body ?? {};
      const updates: Record<string, unknown> = {};

      if (name !== undefined) {
        const trimmed = name.trim();
        if (trimmed.length === 0) {
          return reply.status(400).send({ error: 'Server name cannot be empty' });
        }
        updates.displayName = trimmed;
      }

      if (description !== undefined) {
        updates.summary = description?.trim() || null;
      }

      // Custom properties
      const currentProps = (server.properties as Record<string, unknown> | null) ?? {};
      const nextProps = { ...currentProps };
      if (tagline !== undefined) nextProps.tagline = tagline?.trim() || null;
      if (longDescription !== undefined)
        nextProps.longDescription = longDescription?.trim() || null;
      if (logoUrl !== undefined) nextProps.logoUrl = logoUrl || null;
      if (isPublic !== undefined) nextProps.public = isPublic === true;
      if (silenceApproves !== undefined) {
        // Plans: hours a proposed phase waits for a hold before silence approves it.
        if (silenceApproves === null || silenceApproves === 0) {
          nextProps.silenceApproves = null;
        } else if (
          typeof silenceApproves === 'number' &&
          Number.isFinite(silenceApproves) &&
          silenceApproves > 0 &&
          silenceApproves <= 24 * 30
        ) {
          nextProps.silenceApproves = silenceApproves;
        } else {
          return reply
            .status(400)
            .send({ error: 'silenceApproves must be hours between 0 and 720, or null' });
        }
      }
      if (tags !== undefined) {
        const cleaned = Array.from(
          new Set(
            tags.map((t) => t.trim().toLowerCase()).filter((t) => t.length > 0 && t.length <= 32),
          ),
        ).slice(0, 10);
        nextProps.tags = cleaned;
      }
      updates.properties = nextProps;

      const [updated] = await db
        .update(actors)
        .set(updates)
        .where(eq(actors.id, server.id))
        .returning();

      const [count] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(collectionItems)
        .where(eq(collectionItems.collectionUri, updated.followersUri!));

      // Notify all connected clients so sidebars update live.
      fastify.broadcastToAllSubscribers({
        type: 'server:updated',
        payload: { serverId: updated.id },
      });

      // Federation: deliver Update(Actor) to the Group's remote
      // followers so they see the new name/icon/description. The
      // inbound handleUpdate already handles Group actor updates.
      if (updated.local) {
        ensureActorKeys(db, updated)
          .then((actorWithKeys) => {
            const actorJson = serializeActor(actorWithKeys);
            const proto = fastify.config.secureCookies ? 'https' : 'http';
            const actUri = `${proto}://${fastify.config.domain}/activities/${crypto.randomUUID()}`;
            const act = serializeActivity(
              actUri,
              'Update',
              updated.uri,
              actorJson,
              [updated.followersUri ?? 'https://www.w3.org/ns/activitystreams#Public'],
              [],
            );
            return enqueueToFollowers(fastify, actorWithKeys, act);
          })
          .catch((err) => fastify.log.error(err, 'Server metadata federation failed'));
      }

      await writeAuditLog(db, {
        serverId: request.params.serverId,
        actorId: request.actor.id,
        category: 'server',
        action: 'server.update',
        summary: 'Updated server settings',
        details: { serverId: request.params.serverId },
      });

      return toServerView(updated, count?.count ?? 0);
    },
  );

  // Join a server
  fastify.post<{ Params: { serverId: string } }>(
    '/servers/:serverId/join',
    async (request, reply) => {
      if (!request.actor) {
        return reply.status(401).send({ error: 'Not authenticated' });
      }

      const [server] = await db
        .select()
        .from(actors)
        .where(and(eq(actors.id, request.params.serverId), eq(actors.type, 'Group')))
        .limit(1);

      if (!server || !server.followersUri) {
        return reply.status(404).send({ error: 'Server not found' });
      }

      const actor = request.actor;

      // Check if banned
      const [ban] = await db
        .select()
        .from(serverBans)
        .where(and(eq(serverBans.serverId, server.id), eq(serverBans.userId, actor.id)))
        .limit(1);
      if (ban) {
        const expired = ban.expiresAt && new Date() > ban.expiresAt;
        if (!expired) {
          return reply.status(403).send({ error: 'You are banned from this server' });
        }
        // Expired ban — clean it up and allow join
        await db.delete(serverBans).where(eq(serverBans.id, ban.id));
      }

      // Check if already a member
      const [existing] = await db
        .select({ id: collectionItems.id })
        .from(collectionItems)
        .where(
          and(
            eq(collectionItems.collectionUri, server.followersUri),
            eq(collectionItems.itemUri, actor.uri),
          ),
        )
        .limit(1);

      if (existing) {
        return { ok: true };
      }

      // Who may walk in. Before 3c anyone holding a server's id could
      // join any server. Now:
      // - an agent or service only after a member with invite rights
      //   granted it (POST /servers/:id/agents);
      // - a person only if the server is marked public; otherwise they
      //   need an invite code (POST /invites/:code/join).
      if (isSponsoredKind(actor.kind)) {
        const [grant] = await db
          .select({ id: serverAgentGrants.id })
          .from(serverAgentGrants)
          .where(
            and(eq(serverAgentGrants.serverId, server.id), eq(serverAgentGrants.agentId, actor.id)),
          )
          .limit(1);
        if (!grant) {
          return reply
            .status(403)
            .send({ error: 'An agent joins only when a member of the server invites it' });
        }
      } else if (!isPublicServer(server)) {
        return reply
          .status(403)
          .send({ error: 'This server is invite-only; join with an invite code' });
      }

      await db.insert(collectionItems).values({
        collectionUri: server.followersUri,
        collectionId: null,
        itemUri: actor.uri,
        itemId: actor.id,
      });

      await db.insert(activities).values({
        uri: `${protocol}://${config.domain}/activities/${crypto.randomUUID()}`,
        type: 'Follow',
        actorId: actor.id,
        objectUri: server.uri,
      });

      return { ok: true };
    },
  );

  // Leave a server
  fastify.post<{ Params: { serverId: string } }>(
    '/servers/:serverId/leave',
    async (request, reply) => {
      if (!request.actor) {
        return reply.status(401).send({ error: 'Not authenticated' });
      }

      const [server] = await db
        .select()
        .from(actors)
        .where(and(eq(actors.id, request.params.serverId), eq(actors.type, 'Group')))
        .limit(1);

      if (!server || !server.followersUri) {
        return reply.status(404).send({ error: 'Server not found' });
      }

      // Prevent owner from leaving
      const props = server.properties as Record<string, unknown> | null;
      if (props?.ownerId === request.actor.id) {
        return reply.status(400).send({ error: 'Server owner cannot leave' });
      }

      const me = request.actor;
      await db.transaction(async (tx) => {
        await tx
          .delete(collectionItems)
          .where(
            and(
              eq(collectionItems.collectionUri, server.followersUri!),
              eq(collectionItems.itemUri, me.uri),
            ),
          );
        // An agent that leaves gives up the grant that let it in, so
        // coming back takes a member adding it again.
        if (isSponsoredKind(me.kind)) {
          await dropAgentServerGrant(tx, server.id, me.id);
          // It left by choice: from now on only it can bring itself back.
          await tx
            .insert(agentServerDepartures)
            .values({ serverId: server.id, agentId: me.id })
            .onConflictDoUpdate({
              target: [agentServerDepartures.serverId, agentServerDepartures.agentId],
              set: { leftAt: new Date() },
            });
        }
      });

      // Stop live delivery of the server's channels to this actor.
      const serverChannels = await db
        .select({ id: objects.id })
        .from(objects)
        .where(eq(objects.belongsTo, server.id));
      for (const ch of serverChannels) fastify.wsUnsubscribeActor(me.id, ch.id);

      if (isSponsoredKind(me.kind)) {
        await writeAuditLog(db, {
          serverId: server.id,
          actorId: me.id,
          sponsorId: me.sponsorId,
          category: 'agent',
          action: 'agent.server.grant_dropped',
          summary: `@${me.preferredUsername} left ${server.displayName ?? server.preferredUsername} and gave up its grant`,
          details: { agentId: me.id, serverId: server.id },
          scope: `servers:join:${server.id}`,
        });
      }

      // For remote servers, send Undo(Follow) so the origin removes
      // us from their followers list and stops delivering messages.
      if (!server.local && server.inboxUri && request.actor.local) {
        const activityUri = `${protocol}://${config.domain}/activities/${crypto.randomUUID()}`;
        const undoActivity = serializeActivity(
          activityUri,
          'Undo',
          request.actor.uri,
          {
            type: 'Follow',
            actor: request.actor.uri,
            object: server.uri,
          },
          [server.uri],
          [],
        );
        ensureActorKeys(db, request.actor)
          .then((actorWithKeys) =>
            enqueueDelivery(db, undoActivity, server.inboxUri!, actorWithKeys.id),
          )
          .catch((err) => fastify.log.error(err, 'Leave server Undo delivery failed'));
      }

      return { ok: true };
    },
  );

  // Join a remote server by handle (e.g. test-server@babelr-a.local:3000).
  // Resolves the Group actor via WebFinger, caches it locally, sends a
  // Follow activity to the remote inbox, and optimistically adds
  // membership since Groups auto-accept. The server appears in the
  // user's sidebar once the local collectionItems row is created.
  fastify.post<{ Body: { handle: string } }>('/servers/join-remote', async (request, reply) => {
    if (!request.actor) return reply.status(401).send({ error: 'Not authenticated' });

    const raw = (request.body?.handle ?? '').trim().replace(/^@/, '');
    if (!raw) return reply.status(400).send({ error: 'handle is required' });

    const remoteGroup = await lookupActorByHandle(db, raw);
    if (!remoteGroup || remoteGroup.type !== 'Group') {
      return reply.status(404).send({ error: 'Server not found' });
    }

    if (!isActorAllowed(fastify.config, remoteGroup.uri)) {
      return reply.status(403).send({ error: 'Federation policy: remote instance not allowed' });
    }

    if (!remoteGroup.followersUri) {
      // Groups should always have a followersUri. If the remote
      // actor doesn't, synthesize one from the URI convention.
      return reply.status(400).send({ error: 'Remote server has no followers collection' });
    }

    // Check if already a member
    const [existing] = await db
      .select({ id: collectionItems.id })
      .from(collectionItems)
      .where(
        and(
          eq(collectionItems.collectionUri, remoteGroup.followersUri),
          eq(collectionItems.itemUri, request.actor.uri),
        ),
      )
      .limit(1);

    if (existing) {
      return { ok: true, server: toServerView(remoteGroup, 1) };
    }

    // Optimistically add the local membership — Groups auto-accept
    // Follows so we don't need to wait for the Accept round-trip.
    await db.insert(collectionItems).values({
      collectionUri: remoteGroup.followersUri,
      collectionId: null,
      itemUri: request.actor.uri,
      itemId: request.actor.id,
      properties: { role: 'member' },
    });

    // Enqueue the Follow activity so the remote instance knows
    // about the new member and starts delivering channel messages.
    const actorWithKeys = await ensureActorKeys(db, request.actor);
    if (actorWithKeys.privateKeyPem && remoteGroup.inboxUri) {
      const activityUri = `${protocol}://${config.domain}/activities/${crypto.randomUUID()}`;
      const activity = serializeActivity(
        activityUri,
        'Follow',
        request.actor.uri,
        remoteGroup.uri,
        [remoteGroup.uri],
        [],
      );
      await enqueueDelivery(db, activity, remoteGroup.inboxUri, request.actor.id);
    }

    // Fetch the remote server's public channels and create local
    // shadow objects so the existing channel listing and WS
    // subscription paths work without any special remote-vs-local
    // branching on the client side. Each shadow object carries the
    // remote channel's URI so inbound Create(Note) activities can
    // be routed to the correct shadow by matching on context URI.
    try {
      const origin = new URL(remoteGroup.uri).origin;
      const slug = remoteGroup.preferredUsername;
      const channelsUrl = `${origin}/groups/${encodeURIComponent(slug)}/channels`;
      const res = await fetch(channelsUrl, {
        headers: { Accept: 'application/json', 'User-Agent': 'Babelr/0.1.0' },
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          channels: Array<{
            uri: string;
            name: string;
            channelType?: string;
            topic?: string;
            category?: string;
          }>;
        };
        for (const ch of data.channels ?? []) {
          await db
            .insert(objects)
            .values({
              uri: ch.uri,
              type: 'OrderedCollection',
              belongsTo: remoteGroup.id,
              properties: {
                name: ch.name,
                channelType: ch.channelType ?? 'text',
                ...(ch.topic ? { topic: ch.topic } : {}),
                ...(ch.category ? { category: ch.category } : {}),
              },
            })
            .onConflictDoNothing({ target: objects.uri });
        }
      }
    } catch {
      // Non-fatal — the user joined the server but channels couldn't
      // be fetched. They'll be retried on the next channel listing or
      // when the first message arrives and creates the shadow.
      fastify.log.warn({ group: remoteGroup.uri }, 'Failed to fetch remote channels on join');
    }

    return { ok: true, server: toServerView(remoteGroup, 1) };
  });

  // List server members with roles
  fastify.get<{ Params: { serverId: string } }>(
    '/servers/:serverId/members',
    async (request, reply) => {
      if (!request.actor) {
        return reply.status(401).send({ error: 'Not authenticated' });
      }

      const [server] = await db
        .select()
        .from(actors)
        .where(and(eq(actors.id, request.params.serverId), eq(actors.type, 'Group')))
        .limit(1);

      if (!server?.followersUri) {
        return reply.status(404).send({ error: 'Server not found' });
      }

      // For remote servers, fetch the member list from the origin so
      // the UI shows all members (not just the local user). Cache
      // any remote actors we haven't seen before so future lookups
      // (author views, etc.) resolve correctly.
      if (!server.local) {
        try {
          const origin = new URL(server.uri).origin;
          const slug = server.preferredUsername;
          const membersUrl = `${origin}/groups/${encodeURIComponent(slug)}/members`;
          const res = await fetch(membersUrl, {
            headers: { Accept: 'application/json', 'User-Agent': 'Babelr/0.1.0' },
            signal: AbortSignal.timeout(5_000),
          });
          if (res.ok) {
            const data = (await res.json()) as {
              members: Array<{
                id: string;
                preferredUsername: string;
                displayName: string | null;
                avatarUrl: string | null;
              }>;
            };
            return (data.members ?? []).map((m) => ({
              id: m.id,
              preferredUsername: m.preferredUsername,
              displayName: m.displayName,
              role: 'member',
              roleIds: [],
              avatarUrl: m.avatarUrl,
            }));
          }
        } catch {
          // Fall through to local query.
        }
      }

      const members = await db
        .select({ member: actors, item: collectionItems })
        .from(collectionItems)
        .innerJoin(actors, eq(collectionItems.itemId, actors.id))
        .where(eq(collectionItems.collectionUri, server.followersUri));

      // Batch-load role assignments for every member so the client
      // can render multi-role chips without an N+1 query. Group by
      // actorId into a Map for O(1) lookup during the response map.
      const assignmentRows = await db
        .select()
        .from(serverRoleAssignments)
        .where(eq(serverRoleAssignments.serverId, request.params.serverId));
      const roleIdsByActor = new Map<string, string[]>();
      for (const row of assignmentRows) {
        const list = roleIdsByActor.get(row.actorId) ?? [];
        list.push(row.roleId);
        roleIdsByActor.set(row.actorId, list);
      }

      return members.map((m) => {
        const itemProps = m.item.properties as Record<string, unknown> | null;
        const memberProps = m.member.properties as Record<string, unknown> | null;
        return {
          id: m.member.id,
          preferredUsername: m.member.preferredUsername,
          displayName: m.member.displayName,
          role: (itemProps?.role as string) ?? 'member',
          roleIds: roleIdsByActor.get(m.member.id) ?? [],
          avatarUrl: (memberProps?.avatarUrl as string | undefined) ?? null,
          // Agents and services are marked (from the actor row, never claimed), like message authors.
          ...(isSponsoredKind(m.member.kind)
            ? {
                kind: m.member.kind as 'agent' | 'service',
                memberKind: sponsoredMemberKind(m.member),
              }
            : {}),
        };
      });
    },
  );

  // Set member role (owner only)
  fastify.put<{ Params: { serverId: string; userId: string }; Body: { role: string } }>(
    '/servers/:serverId/members/:userId/role',
    async (request, reply) => {
      if (!request.actor) {
        return reply.status(401).send({ error: 'Not authenticated' });
      }

      const { serverId, userId } = request.params;
      const { role } = request.body;

      if (!['admin', 'moderator', 'member'].includes(role)) {
        return reply.status(400).send({ error: 'Invalid role' });
      }

      const [server] = await db
        .select()
        .from(actors)
        .where(and(eq(actors.id, serverId), eq(actors.type, 'Group')))
        .limit(1);

      if (!server?.followersUri) {
        return reply.status(404).send({ error: 'Server not found' });
      }

      if (!(await hasPermission(db, serverId, request.actor.id, PERMISSIONS.MANAGE_ROLES))) {
        return reply.status(403).send({ error: 'Insufficient permissions' });
      }

      // Cannot change your own role via this endpoint — prevents
      // accidentally demoting yourself out of MANAGE_ROLES. The lockout
      // invariant would catch it anyway, but failing fast with a
      // clearer error is nicer UX.
      if (userId === request.actor.id) {
        return reply.status(400).send({ error: 'Cannot change your own role' });
      }

      const [target] = await db.select().from(actors).where(eq(actors.id, userId)).limit(1);

      if (!target) {
        return reply.status(404).send({ error: 'User not found' });
      }

      // Resolve the target role from the requested string. 'member'
      // means "clear all Admin/Moderator assignments, fall back to
      // @everyone implicitly" — no row inserted.
      const [adminRole] = await db
        .select()
        .from(serverRoles)
        .where(and(eq(serverRoles.serverId, serverId), eq(serverRoles.name, 'Admin')))
        .limit(1);
      const [moderatorRole] = await db
        .select()
        .from(serverRoles)
        .where(and(eq(serverRoles.serverId, serverId), eq(serverRoles.name, 'Moderator')))
        .limit(1);

      try {
        await db.transaction(async (tx) => {
          // Update the legacy role string for back-compat (display
          // code still reads it; PR3 migrates the reader to the new
          // role-assignment tables).
          await tx
            .update(collectionItems)
            .set({ properties: { role } })
            .where(
              and(
                eq(collectionItems.collectionUri, server.followersUri!),
                eq(collectionItems.itemUri, target.uri),
              ),
            );

          // Clear existing Admin/Moderator assignments for this user.
          const roleIdsToClear = [adminRole?.id, moderatorRole?.id].filter((x): x is string => !!x);
          if (roleIdsToClear.length > 0) {
            for (const roleId of roleIdsToClear) {
              await tx
                .delete(serverRoleAssignments)
                .where(
                  and(
                    eq(serverRoleAssignments.serverId, serverId),
                    eq(serverRoleAssignments.actorId, userId),
                    eq(serverRoleAssignments.roleId, roleId),
                  ),
                );
            }
          }

          // Insert the new assignment if applicable.
          const newRoleId =
            role === 'admin' ? adminRole?.id : role === 'moderator' ? moderatorRole?.id : null;
          if (newRoleId) {
            await tx.insert(serverRoleAssignments).values({
              serverId,
              actorId: userId,
              roleId: newRoleId,
            });
          }

          // Verify the lockout invariant still holds after the change.
          await ensureManageRolesSurvives(tx, serverId);
        });
      } catch (err) {
        if (err instanceof LockoutError) {
          return reply.status(400).send({ error: err.message });
        }
        throw err;
      }

      await writeAuditLog(db, {
        serverId: request.params.serverId,
        actorId: request.actor.id,
        category: 'member',
        action: 'member.role_assign',
        summary: 'Assigned role to member',
        details: { targetActorId: userId, roleId: role },
      });

      return { ok: true };
    },
  );

  // Kick member (admin+ only)
  fastify.delete<{ Params: { serverId: string; userId: string } }>(
    '/servers/:serverId/members/:userId',
    async (request, reply) => {
      if (!request.actor) {
        return reply.status(401).send({ error: 'Not authenticated' });
      }

      const { serverId, userId } = request.params;

      const [server] = await db
        .select()
        .from(actors)
        .where(and(eq(actors.id, serverId), eq(actors.type, 'Group')))
        .limit(1);

      if (!server?.followersUri) {
        return reply.status(404).send({ error: 'Server not found' });
      }

      if (!(await hasPermission(db, serverId, request.actor.id, PERMISSIONS.KICK_MEMBERS))) {
        return reply.status(403).send({ error: 'Insufficient permissions' });
      }

      // Cannot kick yourself via this endpoint — use /servers/:id/leave
      // instead. The lockout invariant would catch the last-admin
      // self-kick anyway, but failing fast is clearer.
      if (userId === request.actor.id) {
        return reply.status(400).send({ error: 'Use /leave to remove yourself' });
      }

      // Cannot kick the server owner. Owner transfer is a deferred
      // feature; for now the ownerId property is the identity of
      // whoever created the server, and they're protected.
      const serverProps = server.properties as Record<string, unknown> | null;
      if (serverProps?.ownerId === userId) {
        return reply.status(400).send({ error: 'Cannot kick the server owner' });
      }

      const [target] = await db.select().from(actors).where(eq(actors.id, userId)).limit(1);

      if (!target) {
        return reply.status(404).send({ error: 'User not found' });
      }

      try {
        await db.transaction(async (tx) => {
          // A kicked agent loses its grant and its join scope, so it
          // can't walk back in.
          await dropAgentServerGrant(tx, serverId, userId);
          // Remove membership from the server's followers collection.
          await tx
            .delete(collectionItems)
            .where(
              and(
                eq(collectionItems.collectionUri, server.followersUri!),
                eq(collectionItems.itemUri, target.uri),
              ),
            );

          // Remove any role assignments for this member on this server.
          // The FK from server_role_assignments.actorId → actors.id has
          // ON DELETE CASCADE but that fires on actor deletion, not
          // kick — so we clean up explicitly here.
          await tx
            .delete(serverRoleAssignments)
            .where(
              and(
                eq(serverRoleAssignments.serverId, serverId),
                eq(serverRoleAssignments.actorId, userId),
              ),
            );

          // Verify the lockout invariant still holds.
          await ensureManageRolesSurvives(tx, serverId);
        });
      } catch (err) {
        if (err instanceof LockoutError) {
          return reply.status(400).send({ error: err.message });
        }
        throw err;
      }

      await writeAuditLog(db, {
        serverId: request.params.serverId,
        actorId: request.actor.id,
        category: 'member',
        action: 'member.kick',
        summary: 'Kicked member from server',
        details: { targetActorId: userId },
      });

      return { ok: true };
    },
  );

  // Create invite link for a server
  fastify.post<{
    Params: { serverId: string };
    Body: { maxUses?: number; expiresInHours?: number };
  }>('/servers/:serverId/invites', async (request, reply) => {
    if (!request.actor) return reply.status(401).send({ error: 'Not authenticated' });

    const { serverId } = request.params;
    const { maxUses, expiresInHours } = request.body ?? {};

    const [server] = await db
      .select()
      .from(actors)
      .where(and(eq(actors.id, serverId), eq(actors.type, 'Group')))
      .limit(1);

    if (!server) return reply.status(404).send({ error: 'Server not found' });

    if (!(await hasPermission(db, serverId, request.actor.id, PERMISSIONS.CREATE_INVITES))) {
      return reply.status(403).send({ error: 'Insufficient permissions' });
    }

    const code = crypto.randomUUID().replace(/-/g, '').slice(0, 8);
    const expiresAt = expiresInHours
      ? new Date(Date.now() + expiresInHours * 60 * 60 * 1000)
      : null;

    const [invite] = await db
      .insert(invites)
      .values({
        code,
        serverId,
        createdBy: request.actor.id,
        maxUses: maxUses ?? null,
        expiresAt,
      })
      .returning();

    await writeAuditLog(db, {
      serverId: request.params.serverId,
      actorId: request.actor.id,
      category: 'server',
      action: 'server.invite_create',
      summary: 'Created invite code',
      details: { code },
    });

    return reply.status(201).send({
      code: invite.code,
      url: `${publicOrigin(fastify.config, request)}/invite/${invite.code}`,
      maxUses: invite.maxUses,
      expiresAt: invite.expiresAt?.toISOString() ?? null,
    });
  });

  // Join via invite code
  fastify.post<{ Params: { code: string } }>('/invites/:code/join', async (request, reply) => {
    if (!request.actor) return reply.status(401).send({ error: 'Not authenticated' });

    const [invite] = await db
      .select()
      .from(invites)
      .where(eq(invites.code, request.params.code))
      .limit(1);

    if (!invite) return reply.status(404).send({ error: 'Invalid invite code' });

    const [server] = await db.select().from(actors).where(eq(actors.id, invite.serverId)).limit(1);

    if (!server?.followersUri) return reply.status(404).send({ error: 'Server not found' });

    // Invite codes are for people; agents come in through a member's
    // grant (POST /servers/:id/agents).
    if (isSponsoredKind(request.actor.kind)) {
      return reply.status(403).send({ error: 'Agents join through a member invite, not a code' });
    }

    const joined = {
      ok: true,
      server: { id: server.id, name: server.displayName ?? server.preferredUsername },
    };

    // Already in (opening the link again, or landing on it right after
    // registering through it): nothing to do, and no use spent, even if
    // that registration took the invite's last use.
    const [member] = await db
      .select({ id: collectionItems.id })
      .from(collectionItems)
      .where(
        and(
          eq(collectionItems.collectionUri, server.followersUri),
          eq(collectionItems.itemId, request.actor.id),
        ),
      )
      .limit(1);
    if (member) return joined;

    if (invite.expiresAt && invite.expiresAt < new Date()) {
      return reply.status(410).send({ error: 'Invite has expired' });
    }

    if (invite.maxUses && invite.uses >= invite.maxUses) {
      return reply.status(410).send({ error: 'Invite has been used up' });
    }

    // A ban outranks an invite (this route never checked bans before).
    const [ban] = await db
      .select()
      .from(serverBans)
      .where(and(eq(serverBans.serverId, server.id), eq(serverBans.userId, request.actor.id)))
      .limit(1);
    if (ban && !(ban.expiresAt && new Date() > ban.expiresAt)) {
      return reply.status(403).send({ error: 'You are banned from this server' });
    }

    // Add member, and spend a use atomically, so two people can't both
    // take an invite's last use.
    const added = await db
      .insert(collectionItems)
      .values({
        collectionUri: server.followersUri,
        itemUri: request.actor.uri,
        itemId: request.actor.id,
      })
      .onConflictDoNothing()
      .returning({ id: collectionItems.id });

    if (added.length > 0 && !(await consumeInvite(db, invite.id))) {
      await db.delete(collectionItems).where(eq(collectionItems.id, added[0].id));
      return reply.status(410).send({ error: 'Invite has been used up' });
    }

    return joined;
  });

  // List invites for a server (MANAGE_INVITES — previously ungated,
  // any member could enumerate every invite code)
  fastify.get<{ Params: { serverId: string } }>(
    '/servers/:serverId/invites',
    async (request, reply) => {
      if (!request.actor) return reply.status(401).send({ error: 'Not authenticated' });

      if (
        !(await hasPermission(
          db,
          request.params.serverId,
          request.actor.id,
          PERMISSIONS.MANAGE_INVITES,
        ))
      ) {
        return reply.status(403).send({ error: 'Insufficient permissions' });
      }

      const serverInvites = await db
        .select()
        .from(invites)
        .where(eq(invites.serverId, request.params.serverId));

      const origin = publicOrigin(fastify.config, request);

      return serverInvites.map((inv) => ({
        code: inv.code,
        url: `${origin}/invite/${inv.code}`,
        maxUses: inv.maxUses,
        uses: inv.uses,
        expiresAt: inv.expiresAt?.toISOString() ?? null,
        createdAt: inv.createdAt.toISOString(),
      }));
    },
  );

  // --- Bans ---

  // Ban a user from a server
  fastify.post<{
    Params: { serverId: string };
    Body: { userId: string; reason?: string; durationHours?: number };
  }>('/servers/:serverId/ban', async (request, reply) => {
    if (!request.actor) return reply.status(401).send({ error: 'Not authenticated' });

    const { serverId } = request.params;
    const { userId, reason, durationHours } = request.body ?? {};
    if (!userId) return reply.status(400).send({ error: 'userId is required' });

    // Permission check — BAN_MEMBERS or owner/admin
    const callerRole = await getCallerRole(db, serverId, request.actor);
    if (!callerRole || !['owner', 'admin'].includes(callerRole)) {
      return reply.status(403).send({ error: 'Insufficient permissions' });
    }

    // Can't ban yourself or the owner
    const [target] = await db.select().from(actors).where(eq(actors.id, userId)).limit(1);
    if (!target) return reply.status(404).send({ error: 'User not found' });
    if (target.id === request.actor.id)
      return reply.status(400).send({ error: 'Cannot ban yourself' });

    const targetRole = await getCallerRole(db, serverId, target);
    if (targetRole === 'owner')
      return reply.status(403).send({ error: 'Cannot ban the server owner' });

    const expiresAt = durationHours ? new Date(Date.now() + durationHours * 60 * 60 * 1000) : null;

    // Upsert ban
    await db
      .insert(serverBans)
      .values({
        serverId,
        userId,
        bannedBy: request.actor.id,
        reason: reason ?? null,
        expiresAt,
      })
      .onConflictDoNothing();

    // Remove from server membership
    const [server] = await db.select().from(actors).where(eq(actors.id, serverId)).limit(1);
    if (server?.followersUri) {
      await db
        .delete(collectionItems)
        .where(
          and(
            eq(collectionItems.collectionUri, server.followersUri),
            eq(collectionItems.itemUri, target.uri),
          ),
        );
    }

    // Audit log
    await writeAuditLog(db, {
      serverId,
      actorId: request.actor.id,
      action: 'member.ban',
      category: 'member',
      details: { targetId: userId },
      summary: `Banned ${target.preferredUsername}${reason ? `: ${reason}` : ''}`,
    });

    fastify.broadcastToAllSubscribers({
      type: 'member:banned',
      payload: { serverId, userId },
    } as never);

    return { ok: true };
  });

  // Unban a user
  fastify.delete<{
    Params: { serverId: string; userId: string };
  }>('/servers/:serverId/ban/:userId', async (request, reply) => {
    if (!request.actor) return reply.status(401).send({ error: 'Not authenticated' });

    const { serverId, userId } = request.params;

    const callerRole = await getCallerRole(db, serverId, request.actor);
    if (!callerRole || !['owner', 'admin'].includes(callerRole)) {
      return reply.status(403).send({ error: 'Insufficient permissions' });
    }

    await db
      .delete(serverBans)
      .where(and(eq(serverBans.serverId, serverId), eq(serverBans.userId, userId)));

    await writeAuditLog(db, {
      serverId,
      actorId: request.actor.id,
      action: 'member.unban',
      category: 'member',
      details: { targetId: userId },
      summary: `Unbanned user ${userId}`,
    });

    return { ok: true };
  });

  // List bans for a server
  fastify.get<{ Params: { serverId: string } }>(
    '/servers/:serverId/bans',
    async (request, reply) => {
      if (!request.actor) return reply.status(401).send({ error: 'Not authenticated' });

      const { serverId } = request.params;

      const callerRole = await getCallerRole(db, serverId, request.actor);
      if (!callerRole || !['owner', 'admin'].includes(callerRole)) {
        return reply.status(403).send({ error: 'Insufficient permissions' });
      }

      const bans = await db
        .select({
          ban: serverBans,
          user: {
            id: actors.id,
            preferredUsername: actors.preferredUsername,
            displayName: actors.displayName,
          },
        })
        .from(serverBans)
        .innerJoin(actors, eq(serverBans.userId, actors.id))
        .where(eq(serverBans.serverId, serverId));

      return {
        bans: bans.map((b) => ({
          id: b.ban.id,
          userId: b.ban.userId,
          username: b.user.preferredUsername,
          displayName: b.user.displayName,
          reason: b.ban.reason,
          bannedAt: b.ban.bannedAt.toISOString(),
          expiresAt: b.ban.expiresAt?.toISOString() ?? null,
        })),
      };
    },
  );
}
