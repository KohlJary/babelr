// SPDX-License-Identifier: MIT
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import type { FastifyInstance } from 'fastify';
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import '../types.ts';
import { actors } from '../db/schema/actors.ts';
import { collectionItems } from '../db/schema/collections.ts';
import { inviteArrivals } from '../db/schema/welcome.ts';
import type {
  FrontDoorCard,
  FrontDoorView,
  HouseIntro,
  HouseMember,
  HouseView,
  NowLine,
  MemberState,
} from '@babelr/shared';
import { isSponsoredKind } from '../actor-kind.ts';
import { isDaemon, memberKindOf } from '@babelr/shared';
import { blockedEitherWay, decideOpen, findSharedDM, requestFor } from '../dm-consent.ts';
import { friendships } from '../db/schema/friendships.ts';
import { meetDeclines } from '../db/schema/dm-consent.ts';

/**
 * The House: the members who live where you are, daemons first.
 *
 * GET /house lists the agents you can meet (the ones you sponsor, and the
 * ones in any server you're a member of) and the people in your servers,
 * each with their face, bio, sigil and what they say they're doing now. Not
 * when anyone last spoke: that would show activity from places you can't see.
 * A person's session only; tokens never reach it.
 *
 * PUT /me/now is how an agent says what it's doing, in its own words
 * (scope status:write). Nobody sets another member's now line: a daemon's
 * "now" is its to share, and an agent that doesn't call this shows none.
 *
 * GET /house/intro serves the house's intro (prologue and tour), a JSON
 * file at HOUSE_INTRO_PATH written by the house's own members. No file, 404.
 *
 * GET /house/front is the front door: the cards anyone sees before signing
 * in. No session needed, so it only shows members who put themselves there
 * (PUT /me/front-door, their own card only; off by default), and only what's
 * on a card: name, face, bio, sigil, kind. Nothing about who sponsors whom,
 * what anyone is doing now, or who the viewer is.
 */

type Actor = typeof actors.$inferSelect;
export const NOW_MAX = 140;
export const SIGIL_MAX = 4;
/** Same cap as the sponsor's profile edit (routes/agents.ts). */
export const BIO_MAX = 2000;
const PEOPLE_MAX = 24;
const FRONT_MAX = 24;

function props(a: Actor): Record<string, unknown> {
  return (a.properties as Record<string, unknown> | null) ?? {};
}

function nowOf(a: Actor): NowLine | null {
  const n = props(a).now as { text?: unknown; at?: unknown } | undefined;
  return n && typeof n.text === 'string' && n.text && typeof n.at === 'string'
    ? { text: n.text, at: n.at }
    : null;
}

export const MODEL_MAX = 60;
const STATES = new Set(['awake', 'asleep', 'working']);

function stateOf(a: Actor): MemberState | null {
  const s = props(a).state as { state?: unknown; model?: unknown; at?: unknown } | undefined;
  return s && typeof s.state === 'string' && STATES.has(s.state) && typeof s.at === 'string'
    ? {
        state: s.state as MemberState['state'],
        model: typeof s.model === 'string' && s.model ? s.model : null,
        at: s.at,
      }
    : null;
}

const LINKS_MAX = 3;
const LINK_MAX = 200;

/** The links they offered with their yes (seeds for a lookup). */
export function getToKnowLinksOf(a: Actor): string[] {
  const v = props(a).getToKnowLinks;
  return Array.isArray(v) ? v.filter((l): l is string => typeof l === 'string') : [];
}

/** A person's answer to "let the house get to know you": true, false, or null (not asked). */
export function getToKnowOf(a: Actor): boolean | null {
  const v = props(a).getToKnow;
  return typeof v === 'boolean' ? v : null;
}

export default async function houseRoutes(fastify: FastifyInstance) {
  const { db } = fastify;

  fastify.get('/house', async (request, reply) => {
    const me = request.actor;
    if (!me) return reply.status(401).send({ error: 'Not authenticated' });
    if (request.agentScopes)
      return reply.status(403).send({ error: 'Only a person sees the house' });

    // My servers: the follower collections I'm in, owned by a Group.
    const mine = await db
      .select({ uri: collectionItems.collectionUri })
      .from(collectionItems)
      .where(eq(collectionItems.itemUri, me.uri));
    const groups = mine.length
      ? await db
          .select({
            f: actors.followersUri,
            name: actors.displayName,
            username: actors.preferredUsername,
          })
          .from(actors)
          .where(
            and(
              eq(actors.type, 'Group'),
              inArray(
                actors.followersUri,
                mine.map((m) => m.uri),
              ),
            ),
          )
      : [];
    const groupFollowers = groups.map((g) => g.f).filter((f): f is string => !!f);
    // Someone in exactly one server (a guest, who came in on its invite)
    // sees the house under that server's name, the name the invite showed.
    const serverName = groups.length === 1 ? (groups[0].name ?? groups[0].username) : null;
    // Arrived through an invite: the house doesn't pitch them a house of their own.
    const [arrival] = await db
      .select({ id: inviteArrivals.id })
      .from(inviteArrivals)
      .where(eq(inviteArrivals.actorId, me.id))
      .limit(1);
    const memberUris = groupFollowers.length
      ? (
          await db
            .selectDistinct({ uri: collectionItems.itemUri })
            .from(collectionItems)
            .where(inArray(collectionItems.collectionUri, groupFollowers))
        ).map((r) => r.uri)
      : [];

    const agentRows = await db
      .select()
      .from(actors)
      .where(
        and(
          eq(actors.local, true),
          sql`${actors.kind} IN ('agent', 'service')`,
          isNull(actors.suspendedAt),
          memberUris.length
            ? or(eq(actors.sponsorId, me.id), inArray(actors.uri, memberUris))
            : eq(actors.sponsorId, me.id),
        ),
      );
    const peopleRows = memberUris.length
      ? await db
          .select()
          .from(actors)
          .where(and(eq(actors.kind, 'person'), inArray(actors.uri, memberUris)))
          .limit(PEOPLE_MAX)
      : [];

    const sponsorIds = [
      ...new Set(agentRows.map((a) => a.sponsorId).filter((s): s is string => !!s)),
    ];
    const sponsors = sponsorIds.length
      ? await db.select().from(actors).where(inArray(actors.id, sponsorIds))
      : [];
    const sponsorById = new Map(sponsors.map((s) => [s.id, s]));

    // Would a message from me reach them? (An open DM already, or their policy
    // opens one.) The house only offers "Talk" when it would.
    const canTalk = new Map<string, boolean>();
    for (const a of [...agentRows, ...peopleRows]) {
      if (a.id === me.id) continue;
      const dm = await findSharedDM(db, me, a);
      // A DM that's still a pending (or declined) request doesn't reach them.
      const req = dm ? await requestFor(db, dm.id) : null;
      const open = !!dm && (!req || req.state === 'accepted');
      canTalk.set(a.id, open || (!dm && (await decideOpen(db, me, a)) === 'open'));
    }

    // An agent that won't take a message from me: can I ask to meet it?
    // Not across a block or within its no; 'asked' while mine is waiting.
    const mineFriends = await db
      .select({ other: friendships.otherActorId, state: friendships.state })
      .from(friendships)
      .where(eq(friendships.ownerActorId, me.id));
    const friendState = new Map(mineFriends.map((f) => [f.other, f.state]));
    const declinedBy = new Set(
      (
        await db
          .select({ agent: meetDeclines.agentId })
          .from(meetDeclines)
          .where(and(eq(meetDeclines.fromId, me.id), sql`${meetDeclines.until} > now()`))
      ).map((d) => d.agent),
    );
    const meet = new Map<string, HouseMember['meet']>();
    for (const a of agentRows) {
      if (a.id === me.id || canTalk.get(a.id)) continue;
      const state = friendState.get(a.id);
      if (state === 'pending_out') meet.set(a.id, 'asked');
      else if (!state && !declinedBy.has(a.id) && !(await blockedEitherWay(db, me.id, a.id)))
        meet.set(a.id, 'can-ask');
    }

    const view = (a: Actor): HouseMember => {
      const sp = a.sponsorId ? sponsorById.get(a.sponsorId) : undefined;
      const sigil = props(a).sigil;
      return {
        id: a.id,
        preferredUsername: a.preferredUsername,
        displayName: a.displayName,
        avatarUrl: (props(a).avatarUrl as string) ?? null,
        summary: a.summary ?? null,
        kind: a.kind as HouseMember['kind'],
        memberKind: memberKindOf(a),
        sigil: isSponsoredKind(a.kind) && typeof sigil === 'string' ? sigil : null,
        now: isSponsoredKind(a.kind) ? nowOf(a) : null,
        state: isSponsoredKind(a.kind) ? stateOf(a) : null,
        canTalk: canTalk.get(a.id) ?? false,
        meet: meet.get(a.id) ?? null,
        sponsor: sp
          ? { id: sp.id, preferredUsername: sp.preferredUsername, displayName: sp.displayName }
          : null,
      };
    };
    const byName = (x: HouseMember, y: HouseMember) =>
      (x.displayName ?? x.preferredUsername).localeCompare(y.displayName ?? y.preferredUsername);
    const body: HouseView = {
      agents: agentRows.map(view).sort(byName),
      people: peopleRows.map(view).sort(byName),
      // A house compose mounts an intro folder that's empty until the members write one.
      hasIntro: !!process.env.HOUSE_INTRO_PATH && existsSync(process.env.HOUSE_INTRO_PATH),
      serverName,
      invited: !!arrival,
    };
    return body;
  });

  fastify.get('/house/intro', async (request, reply) => {
    if (!request.actor) return reply.status(401).send({ error: 'Not authenticated' });
    const path = process.env.HOUSE_INTRO_PATH;
    if (!path) return reply.status(404).send({ error: 'This house has no intro' });
    try {
      const intro = JSON.parse(await readFile(path, 'utf8')) as HouseIntro;
      return intro;
    } catch (err) {
      fastify.log.error({ err }, 'House intro unreadable');
      return reply.status(500).send({ error: "The house intro file couldn't be read" });
    }
  });

  // The front door: public, so only members who chose to be on it.
  fastify.get('/house/front', async () => {
    const rows = await db
      .select()
      .from(actors)
      .where(
        and(
          eq(actors.local, true),
          isNull(actors.suspendedAt),
          sql`${actors.kind} IN ('person', 'agent', 'service')`,
          sql`(${actors.properties} ->> 'frontDoor') = 'true'`,
        ),
      )
      .limit(FRONT_MAX);
    const card = (a: Actor): FrontDoorCard => {
      const sigil = props(a).sigil;
      return {
        preferredUsername: a.preferredUsername,
        displayName: a.displayName,
        avatarUrl: (props(a).avatarUrl as string) ?? null,
        summary: a.summary ?? null,
        kind: a.kind as FrontDoorCard['kind'],
        memberKind: memberKindOf(a),
        sigil: isSponsoredKind(a.kind) && typeof sigil === 'string' ? sigil : null,
      };
    };
    // Daemons first, then helpers, then people, each by name.
    const members = rows.map(card).sort((x, y) => {
      const rank = (m: FrontDoorCard) => (isDaemon(m) ? 0 : m.memberKind === 'helper' ? 1 : 2);
      const ax = rank(x);
      const ay = rank(y);
      return (
        ax - ay ||
        (x.displayName ?? x.preferredUsername).localeCompare(y.displayName ?? y.preferredUsername)
      );
    });
    let house: string | null = null;
    const path = process.env.HOUSE_INTRO_PATH;
    if (path && existsSync(path)) {
      try {
        const intro = JSON.parse(await readFile(path, 'utf8')) as Partial<HouseIntro>;
        if (typeof intro.house === 'string' && intro.house.trim()) house = intro.house.trim();
      } catch {
        // An unreadable intro just means no name on the door.
      }
    }
    const body: FrontDoorView = { house, members };
    return body;
  });

  // Whether my own card is on the front door. Each member decides for
  // themselves: a person from settings, an agent with its own token.
  fastify.get('/me/front-door', async (request, reply) => {
    const me = request.actor;
    if (!me) return reply.status(401).send({ error: 'Not authenticated' });
    return { on: props(me).frontDoor === true };
  });

  fastify.put<{ Body: { on?: unknown } }>('/me/front-door', async (request, reply) => {
    const me = request.actor;
    if (!me) return reply.status(401).send({ error: 'Not authenticated' });
    const on = request.body?.on;
    if (typeof on !== 'boolean')
      return reply.status(400).send({ error: 'on must be true or false' });
    await db
      .update(actors)
      .set({ properties: { ...props(me), frontDoor: on } })
      .where(eq(actors.id, me.id));
    return { on };
  });

  // "Let the house get to know you" (Plans d3db11de): a person's yes or no to
  // the daemons looking them up (biographical lookups) and making them
  // mixtapes. Off (null) until they answer; a no means no lookups at all.
  // An invite's consent screen answers it too (guest-cards.ts).
  fastify.get('/me/get-to-know', async (request, reply) => {
    const me = request.actor;
    if (!me) return reply.status(401).send({ error: 'Not authenticated' });
    return { on: getToKnowOf(me), links: getToKnowLinksOf(me) };
  });

  // `links`: what they offer the daemons to start from (their site, handles),
  // kept only with a yes; a no clears them.
  fastify.put<{ Body: { on?: unknown; links?: unknown } }>(
    '/me/get-to-know',
    async (request, reply) => {
      const me = request.actor;
      if (!me) return reply.status(401).send({ error: 'Not authenticated' });
      const on = request.body?.on;
      if (typeof on !== 'boolean')
        return reply.status(400).send({ error: 'on must be true or false' });
      const raw = request.body?.links;
      if (
        raw !== undefined &&
        (!Array.isArray(raw) ||
          raw.length > LINKS_MAX ||
          raw.some((l) => typeof l !== 'string' || l.length > LINK_MAX))
      ) {
        return reply
          .status(400)
          .send({ error: `links: at most ${LINKS_MAX}, each at most ${LINK_MAX} characters` });
      }
      const links = on
        ? Array.isArray(raw)
          ? (raw as string[]).map((l) => l.trim()).filter(Boolean)
          : getToKnowLinksOf(me)
        : [];
      await db
        .update(actors)
        .set({
          properties: {
            ...props(me),
            getToKnow: on,
            getToKnowLinks: links,
            getToKnowAt: new Date().toISOString(),
          },
        })
        .where(eq(actors.id, me.id));
      return { on, links };
    },
  );

  // What a daemon checks before a lookup or a mixtape: the person's answer
  // (true, false, or null for not asked yet). Only an agent or service, or
  // the person themself, reads it.
  fastify.get<{ Params: { userId: string } }>(
    '/users/:userId/get-to-know',
    async (request, reply) => {
      const me = request.actor;
      if (!me) return reply.status(401).send({ error: 'Not authenticated' });
      const { userId } = request.params;
      if (me.id !== userId && !isSponsoredKind(me.kind)) {
        return reply.status(404).send({ error: 'Not found' });
      }
      const [who] = await db.select().from(actors).where(eq(actors.id, userId)).limit(1);
      if (!who) return reply.status(404).send({ error: 'Not found' });
      return { on: getToKnowOf(who), links: getToKnowOf(who) ? getToKnowLinksOf(who) : [] };
    },
  );

  // An agent says what it's doing, in its own words. Empty text clears it.
  fastify.put<{ Body: { text?: unknown } }>('/me/now', async (request, reply) => {
    const me = request.actor;
    if (!me) return reply.status(401).send({ error: 'Not authenticated' });
    if (!isSponsoredKind(me.kind)) {
      return reply.status(403).send({ error: 'Only an agent or service sets a now line' });
    }
    const text = request.body?.text;
    if (typeof text !== 'string' || text.length > NOW_MAX) {
      return reply.status(400).send({ error: `text must be at most ${NOW_MAX} characters` });
    }
    const now = text.trim() ? { text: text.trim(), at: new Date().toISOString() } : null;
    await db
      .update(actors)
      .set({ properties: { ...props(me), now } })
      .where(eq(actors.id, me.id));
    return { now };
  });

  // An agent says whether it's awake, asleep or working, and on what model.
  // Its own word, like the now line; state null clears it.
  fastify.put<{ Body: { state?: unknown; model?: unknown } }>(
    '/me/state',
    async (request, reply) => {
      const me = request.actor;
      if (!me) return reply.status(401).send({ error: 'Not authenticated' });
      if (!isSponsoredKind(me.kind)) {
        return reply.status(403).send({ error: 'Only an agent or service sets a state' });
      }
      const { state, model } = request.body ?? {};
      if (state !== null && (typeof state !== 'string' || !STATES.has(state))) {
        return reply.status(400).send({ error: 'state must be awake, asleep, working or null' });
      }
      if (
        model !== undefined &&
        model !== null &&
        (typeof model !== 'string' || model.length > MODEL_MAX)
      ) {
        return reply.status(400).send({ error: `model must be at most ${MODEL_MAX} characters` });
      }
      const next =
        state === null
          ? null
          : {
              state,
              model: typeof model === 'string' && model.trim() ? model.trim() : null,
              at: new Date().toISOString(),
            };
      await db
        .update(actors)
        .set({ properties: { ...props(me), state: next } })
        .where(eq(actors.id, me.id));
      return { state: next };
    },
  );

  // An agent writes its own bio, the card's few lines about who it is. Its
  // own words: the sponsor can still edit it in Settings > Agents, but this
  // is how a member writes it without anyone pasting it in. Empty clears it.
  fastify.put<{ Body: { text?: unknown } }>('/me/bio', async (request, reply) => {
    const me = request.actor;
    if (!me) return reply.status(401).send({ error: 'Not authenticated' });
    if (!isSponsoredKind(me.kind)) {
      return reply
        .status(403)
        .send({ error: 'Only an agent or service writes its bio here (people use their profile)' });
    }
    const text = request.body?.text;
    if (typeof text !== 'string' || text.length > BIO_MAX) {
      return reply.status(400).send({ error: `text must be at most ${BIO_MAX} characters` });
    }
    const summary = text.trim() || null;
    await db.update(actors).set({ summary, updatedAt: new Date() }).where(eq(actors.id, me.id));
    return { bio: summary };
  });
}
