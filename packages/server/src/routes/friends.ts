// SPDX-License-Identifier: MIT
import type { FastifyInstance } from 'fastify';
import { eq, and, gt } from 'drizzle-orm';
import '../types.ts';
import { actors } from '../db/schema/actors.ts';
import { friendships } from '../db/schema/friendships.ts';
import type { FriendshipView, FriendshipState } from '@babelr/shared';
import { toAuthorView } from '../serializers.ts';
import { lookupActorByHandle } from '../federation/resolve.ts';
import { ensureActorKeys } from '../federation/keys.ts';
import {
  sendFollowRequest,
  sendFriendAccept,
  sendFriendUndo,
} from '../federation/friends-delivery.ts';
import { actorLikeType, isSponsoredKind } from '../actor-kind.ts';
import { dmAllowlist, meetDeclines } from '../db/schema/dm-consent.ts';
import { blockedEitherWay, DECLINE_COOLDOWN_MS } from '../dm-consent.ts';
import { writeAuditLog } from '../audit.ts';

/** The one answer when a friend request can't be sent (a block, a recent no). */
export const MEET_REFUSED = "You can't send them a request right now.";

function toFriendshipView(
  row: typeof friendships.$inferSelect,
  otherActor: typeof actors.$inferSelect,
): FriendshipView {
  return {
    id: row.id,
    state: row.state as FriendshipState,
    other: toAuthorView(otherActor),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export default async function friendsRoutes(fastify: FastifyInstance) {
  const db = fastify.db;

  // List friendships
  fastify.get('/friends', async (request, reply) => {
    if (!request.actor) return reply.status(401).send({ error: 'Not authenticated' });

    const rows = await db
      .select({ friendship: friendships, other: actors })
      .from(friendships)
      .innerJoin(actors, eq(friendships.otherActorId, actors.id))
      .where(eq(friendships.ownerActorId, request.actor.id));

    return rows.map((r) => toFriendshipView(r.friendship, r.other));
  });

  // Send a friend request by handle
  fastify.post<{ Body: { handle: string } }>('/friends', async (request, reply) => {
    if (!request.actor) return reply.status(401).send({ error: 'Not authenticated' });

    const raw = (request.body?.handle ?? '').trim().replace(/^@/, '');
    if (!raw) return reply.status(400).send({ error: 'handle is required' });

    const domain = fastify.config.domain;
    const atIndex = raw.indexOf('@');
    let other: typeof actors.$inferSelect | null = null;

    if (atIndex === -1 || raw.slice(atIndex + 1) === domain) {
      const username = atIndex === -1 ? raw : raw.slice(0, atIndex);
      const [local] = await db
        .select()
        .from(actors)
        .where(
          and(
            eq(actors.preferredUsername, username),
            eq(actors.local, true),
            actorLikeType(actors.type),
          ),
        )
        .limit(1);
      other = local ?? null;
    } else {
      other = await lookupActorByHandle(db, raw);
    }

    if (!other) return reply.status(404).send({ error: 'User not found' });
    if (other.id === request.actor.id)
      return reply.status(400).send({ error: 'Cannot friend yourself' });

    // A block either way, or an agent's recent no to meeting this person,
    // means no request. One neutral answer, so it never says which.
    const [declined] = isSponsoredKind(other.kind)
      ? await db
          .select({ id: meetDeclines.id })
          .from(meetDeclines)
          .where(
            and(
              eq(meetDeclines.agentId, other.id),
              eq(meetDeclines.fromId, request.actor.id),
              gt(meetDeclines.until, new Date()),
            ),
          )
          .limit(1)
      : [];
    if (declined || (await blockedEitherWay(db, request.actor.id, other.id))) {
      return reply.status(403).send({ error: MEET_REFUSED });
    }

    // Check existing friendship row
    const [existing] = await db
      .select()
      .from(friendships)
      .where(
        and(eq(friendships.ownerActorId, request.actor.id), eq(friendships.otherActorId, other.id)),
      )
      .limit(1);

    if (existing) {
      // If already pending_in (they requested us), treat POST as acceptance
      if (existing.state === 'pending_in') {
        return reply.status(409).send({
          error: 'Friend request already received — use accept endpoint',
          friendshipId: existing.id,
        });
      }
      return toFriendshipView(existing, other);
    }

    // Create pending_out row
    const [row] = await db
      .insert(friendships)
      .values({
        ownerActorId: request.actor.id,
        otherActorId: other.id,
        state: 'pending_out',
      })
      .returning();

    // If the other side is also local, immediately create their pending_in mirror
    if (other.local) {
      await db
        .insert(friendships)
        .values({
          ownerActorId: other.id,
          otherActorId: request.actor.id,
          state: 'pending_in',
        })
        .onConflictDoNothing();

      // Push WS notification to the local recipient
      const [mirror] = await db
        .select()
        .from(friendships)
        .where(
          and(
            eq(friendships.ownerActorId, other.id),
            eq(friendships.otherActorId, request.actor.id),
          ),
        )
        .limit(1);
      if (mirror) {
        fastify.broadcastToActor(other.id, {
          type: 'friend:request',
          payload: { friendship: toFriendshipView(mirror, request.actor) },
        });
      }
    } else {
      // Federate: send Follow activity to remote inbox
      ensureActorKeys(db, request.actor)
        .then((actorWithKeys) => sendFollowRequest(fastify, actorWithKeys, other!, row.id))
        .catch((err) => fastify.log.error(err, 'Friend Follow enqueue failed'));
    }

    return reply.status(201).send(toFriendshipView(row, other));
  });

  type Actor = typeof actors.$inferSelect;
  type Row = typeof friendships.$inferSelect;

  /** `owner`'s row by id, if it's theirs. */
  async function rowOf(owner: Actor, friendshipId: string): Promise<Row | null> {
    const [row] = await db
      .select()
      .from(friendships)
      .where(and(eq(friendships.id, friendshipId), eq(friendships.ownerActorId, owner.id)))
      .limit(1);
    return row ?? null;
  }

  /**
   * `owner` accepts a request (`by` is owner, or an agent's sponsor answering
   * for it). An agent's yes also lets the requester message it whatever its
   * DM policy says (its allowlist): meeting means being able to talk.
   */
  async function accept(owner: Actor, row: Row, by: Actor): Promise<FriendshipView | null> {
    const now = new Date();
    const [updated] = await db
      .update(friendships)
      .set({ state: 'accepted', updatedAt: now })
      .where(eq(friendships.id, row.id))
      .returning();

    const [other] = await db.select().from(actors).where(eq(actors.id, row.otherActorId)).limit(1);
    if (!other) return null;

    if (isSponsoredKind(owner.kind)) {
      await db
        .insert(dmAllowlist)
        .values({ ownerId: owner.id, allowedId: other.id, addedBy: by.id })
        .onConflictDoNothing();
      await db
        .delete(meetDeclines)
        .where(and(eq(meetDeclines.agentId, owner.id), eq(meetDeclines.fromId, other.id)));
    }

    if (other.local) {
      await db
        .update(friendships)
        .set({ state: 'accepted', updatedAt: now })
        .where(and(eq(friendships.ownerActorId, other.id), eq(friendships.otherActorId, owner.id)));

      const [mirror] = await db
        .select()
        .from(friendships)
        .where(and(eq(friendships.ownerActorId, other.id), eq(friendships.otherActorId, owner.id)))
        .limit(1);
      if (mirror) {
        fastify.broadcastToActor(other.id, {
          type: 'friend:accepted',
          payload: { friendship: toFriendshipView(mirror, owner) },
        });
      }
    } else {
      ensureActorKeys(db, owner)
        .then((actorWithKeys) => sendFriendAccept(fastify, actorWithKeys, other, row.id))
        .catch((err) => fastify.log.error(err, 'Friend Accept enqueue failed'));
    }

    return toFriendshipView(updated, other);
  }

  /**
   * Remove `owner`'s row and its mirror (cancel, decline or unfriend). An
   * agent declining a request to meet it (itself or through its sponsor)
   * holds for DECLINE_COOLDOWN_MS: the requester can't ask again until then.
   */
  async function remove(owner: Actor, row: Row, by: Actor): Promise<void> {
    const [other] = await db.select().from(actors).where(eq(actors.id, row.otherActorId)).limit(1);

    if (row.state === 'pending_in' && isSponsoredKind(owner.kind) && other) {
      const until = new Date(Date.now() + DECLINE_COOLDOWN_MS);
      await db
        .insert(meetDeclines)
        .values({ agentId: owner.id, fromId: other.id, declinedBy: by.id, until })
        .onConflictDoUpdate({
          target: [meetDeclines.agentId, meetDeclines.fromId],
          set: { until, declinedBy: by.id, createdAt: new Date() },
        });
    }

    await db.delete(friendships).where(eq(friendships.id, row.id));

    // Remove mirror on the other side if local; otherwise federate Undo
    if (other?.local) {
      const [mirror] = await db
        .select()
        .from(friendships)
        .where(and(eq(friendships.ownerActorId, other.id), eq(friendships.otherActorId, owner.id)))
        .limit(1);
      if (mirror) {
        await db.delete(friendships).where(eq(friendships.id, mirror.id));
        fastify.broadcastToActor(other.id, {
          type: 'friend:removed',
          payload: { friendshipId: mirror.id },
        });
      }
    } else if (other) {
      ensureActorKeys(db, owner)
        .then((actorWithKeys) => sendFriendUndo(fastify, actorWithKeys, other, row.id))
        .catch((err) => fastify.log.error(err, 'Friend Undo enqueue failed'));
    }
  }

  // Accept a friend request
  fastify.post<{ Params: { friendshipId: string } }>(
    '/friends/:friendshipId/accept',
    async (request, reply) => {
      if (!request.actor) return reply.status(401).send({ error: 'Not authenticated' });
      const row = await rowOf(request.actor, request.params.friendshipId);
      if (!row) return reply.status(404).send({ error: 'Friendship not found' });
      if (row.state !== 'pending_in')
        return reply.status(400).send({ error: `Cannot accept in state ${row.state}` });
      const view = await accept(request.actor, row, request.actor);
      if (!view) return reply.status(500).send({ error: 'Other actor missing' });
      return view;
    },
  );

  // Remove a friendship (cancel request, decline, or unfriend)
  fastify.delete<{ Params: { friendshipId: string } }>(
    '/friends/:friendshipId',
    async (request, reply) => {
      if (!request.actor) return reply.status(401).send({ error: 'Not authenticated' });
      const row = await rowOf(request.actor, request.params.friendshipId);
      if (!row) return reply.status(404).send({ error: 'Friendship not found' });
      await remove(request.actor, row, request.actor);
      return { ok: true };
    },
  );

  // ---- Asks to meet an agent, answered by its sponsor ----
  // The agent can answer with its own token (the routes above); its sponsor
  // can answer for it here, from their session. Either way it's audited.

  /** The sponsor's own agent, or a reply already sent. */
  async function sponsoredAgent(
    request: { actor?: Actor; agentScopes?: string[]; params: { agentId: string } },
    reply: { status: (n: number) => { send: (b: unknown) => unknown } },
  ): Promise<Actor | null> {
    const me = request.actor;
    if (!me) {
      reply.status(401).send({ error: 'Not authenticated' });
      return null;
    }
    if (request.agentScopes || me.kind !== 'person') {
      reply.status(403).send({ error: "Only an agent's sponsor answers for it" });
      return null;
    }
    const [agent] = await db
      .select()
      .from(actors)
      .where(eq(actors.id, request.params.agentId))
      .limit(1);
    if (!agent || !isSponsoredKind(agent.kind) || agent.sponsorId !== me.id) {
      reply.status(404).send({ error: 'Agent not found' });
      return null;
    }
    return agent;
  }

  function auditMeet(me: Actor, agent: Actor, action: string, summary: string, otherId: string) {
    return writeAuditLog(db, {
      serverId: null,
      actorId: me.id,
      sponsorId: agent.sponsorId,
      category: 'agent',
      action,
      summary,
      details: { agentId: agent.id, otherId },
    });
  }

  // Who's waiting to meet my agent.
  fastify.get<{ Params: { agentId: string } }>(
    '/agents/:agentId/meet-requests',
    async (request, reply) => {
      const agent = await sponsoredAgent(request, reply);
      if (!agent) return reply;
      const rows = await db
        .select({ friendship: friendships, other: actors })
        .from(friendships)
        .innerJoin(actors, eq(friendships.otherActorId, actors.id))
        .where(and(eq(friendships.ownerActorId, agent.id), eq(friendships.state, 'pending_in')));
      return rows.map((r) => toFriendshipView(r.friendship, r.other));
    },
  );

  for (const answer of ['accept', 'decline'] as const) {
    fastify.post<{ Params: { agentId: string; friendshipId: string } }>(
      `/agents/:agentId/meet-requests/:friendshipId/${answer}`,
      async (request, reply) => {
        const agent = await sponsoredAgent(request, reply);
        if (!agent) return reply;
        const me = request.actor!;
        const row = await rowOf(agent, request.params.friendshipId);
        if (!row || row.state !== 'pending_in')
          return reply.status(404).send({ error: 'No request to meet with that id' });
        if (answer === 'accept') {
          const view = await accept(agent, row, me);
          if (!view) return reply.status(500).send({ error: 'Other actor missing' });
          await auditMeet(
            me,
            agent,
            'agent.meet.accept',
            `Said yes for @${agent.preferredUsername} to meet @${view.other.preferredUsername}`,
            row.otherActorId,
          );
          return view;
        }
        await remove(agent, row, me);
        await auditMeet(
          me,
          agent,
          'agent.meet.decline',
          `Said no for @${agent.preferredUsername} to a request to meet`,
          row.otherActorId,
        );
        return { ok: true };
      },
    );
  }
}
