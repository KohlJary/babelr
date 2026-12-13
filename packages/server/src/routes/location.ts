// SPDX-License-Identifier: MIT
/**
 * Location sharing (Plans "The house in Kohl's car", phase 4, item 0d569aeb).
 *
 * Off by default. The person turns it on in the house car app and chooses
 * the precision and which members see it. While on, the app sends fixes
 * here, over Tailscale only: a fix arriving any other way (the public
 * tunnel included) is refused, so where someone is never crosses the open
 * internet. Turning it off stops sending at once and hides the last fix;
 * history stays until the person deletes it, which is its own action.
 *
 * Settings live on the actor (properties.locationSharing); fixes in
 * location_points, rounded to the chosen precision before they're stored.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { and, count, desc, eq } from 'drizzle-orm';
import { BlockList, isIP } from 'node:net';
import { actors } from '../db/schema/actors.ts';
import { locationPoints } from '../db/schema/location-points.ts';

export const PRECISIONS = ['exact', 'street', 'neighborhood', 'city'] as const;
export type Precision = (typeof PRECISIONS)[number];
/** Decimal places kept: ~1 m, ~110 m, ~1.1 km, ~11 km. */
const DECIMALS: Record<Precision, number> = { exact: 5, street: 3, neighborhood: 2, city: 1 };
export const STATES = ['driving', 'stopped', 'walking', 'home', 'away'] as const;
/** A last fix older than this isn't "where they are" any more. */
export const LOCATION_FRESH_MS = 30 * 60 * 1000;

export interface Sharing {
  on: boolean;
  precision: Precision;
  /** Actor ids who may see it. Nobody by default. */
  members: string[];
  changedAt: string | null;
}

const DEFAULT_SHARING: Sharing = {
  on: false,
  precision: 'neighborhood',
  members: [],
  changedAt: null,
};

export function sharingOf(props: unknown): Sharing {
  const s = (props as { locationSharing?: Partial<Sharing> } | null)?.locationSharing;
  if (!s) return { ...DEFAULT_SHARING };
  return {
    on: s.on === true,
    precision: PRECISIONS.includes(s.precision as Precision)
      ? (s.precision as Precision)
      : 'neighborhood',
    members: Array.isArray(s.members) ? s.members.filter((m) => typeof m === 'string') : [],
    changedAt: typeof s.changedAt === 'string' ? s.changedAt : null,
  };
}

export function coarsen(v: number, precision: Precision): number {
  const f = 10 ** DECIMALS[precision];
  return Math.round(v * f) / f;
}

/**
 * Tailscale's addresses: 100.64.0.0/10 and fd7a:115c:a1e0::/48.
 * LOCATION_NETWORKS (comma-separated CIDRs) replaces the list, e.g. for tests.
 */
export function viaAllowedNetwork(
  address: string | undefined,
  env = process.env.LOCATION_NETWORKS,
): boolean {
  if (!address) return false;
  const addr = address.startsWith('::ffff:') ? address.slice(7) : address;
  const family = isIP(addr);
  if (!family) return false;
  const list = new BlockList();
  const cidrs = (env ?? '100.64.0.0/10,fd7a:115c:a1e0::/48')
    .split(',')
    .map((c) => c.trim())
    .filter(Boolean);
  for (const c of cidrs) {
    const [net, bits] = c.split('/');
    const f = isIP(net);
    if (!f || !bits) continue;
    list.addSubnet(net, Number(bits), f === 6 ? 'ipv6' : 'ipv4');
  }
  return list.check(addr, family === 6 ? 'ipv6' : 'ipv4');
}

/** The socket's own address: never X-Forwarded-For, which a client can write. */
const peer = (request: FastifyRequest) => request.raw.socket?.remoteAddress;

export default async function locationRoutes(fastify: FastifyInstance) {
  const db = fastify.db;

  /** The signed-in person, or null after answering 401/403 (agent tokens never do these). */
  const person = (request: FastifyRequest, reply: FastifyReply) => {
    if (!request.actor) {
      void reply.status(401).send({ error: 'Not authenticated' });
      return null;
    }
    if (request.agentScopes) {
      void reply.status(403).send({ error: 'Only the person does this' });
      return null;
    }
    return request.actor;
  };

  async function currentProps(actorId: string) {
    const [row] = await db
      .select({ properties: actors.properties })
      .from(actors)
      .where(eq(actors.id, actorId))
      .limit(1);
    return (row?.properties as Record<string, unknown>) ?? {};
  }

  // The person's own setting, always readable by them (the app shows it at all times).
  fastify.get('/me/location/sharing', async (request, reply) => {
    const me = person(request, reply);
    if (!me) return reply;
    const sharing = sharingOf(await currentProps(me.id));
    const [{ n }] = await db
      .select({ n: count() })
      .from(locationPoints)
      .where(eq(locationPoints.actorId, me.id));
    return { ...sharing, history: Number(n) };
  });

  fastify.put<{ Body: { on?: unknown; precision?: unknown; members?: unknown } }>(
    '/me/location/sharing',
    async (request, reply) => {
      const me = person(request, reply);
      if (!me) return reply;
      const b = request.body ?? {};
      if (typeof b.on !== 'boolean')
        return reply.status(400).send({ error: 'on must be true or false' });
      const props = await currentProps(me.id);
      const prev = sharingOf(props);
      let precision = prev.precision;
      if (b.precision !== undefined) {
        if (!PRECISIONS.includes(b.precision as Precision)) {
          return reply.status(400).send({ error: `precision is one of ${PRECISIONS.join(', ')}` });
        }
        precision = b.precision as Precision;
      }
      let members = prev.members;
      if (b.members !== undefined) {
        if (
          !Array.isArray(b.members) ||
          !b.members.every((m) => typeof m === 'string') ||
          b.members.length > 50
        ) {
          return reply.status(400).send({ error: 'members is a list of user ids' });
        }
        members = [...new Set(b.members as string[])].filter((m) => m !== me.id);
      }
      const sharing: Sharing = {
        on: b.on,
        precision,
        members,
        changedAt: new Date().toISOString(),
      };
      await db
        .update(actors)
        .set({ properties: { ...props, locationSharing: sharing }, updatedAt: new Date() })
        .where(eq(actors.id, me.id));
      return sharing;
    },
  );

  // A fix from the phone. Only over Tailscale, only while sharing is on.
  fastify.post<{
    Body: { lat?: unknown; lon?: unknown; accuracy?: unknown; state?: unknown; at?: unknown };
  }>('/me/location', async (request, reply) => {
    const me = person(request, reply);
    if (!me) return reply;
    if (!viaAllowedNetwork(peer(request))) {
      return reply.status(403).send({ error: 'Location is only accepted over Tailscale' });
    }
    const sharing = sharingOf(await currentProps(me.id));
    if (!sharing.on) return reply.status(409).send({ error: 'Location sharing is off' });
    const { lat, lon, accuracy, state, at } = request.body ?? {};
    if (
      typeof lat !== 'number' ||
      typeof lon !== 'number' ||
      Math.abs(lat) > 90 ||
      Math.abs(lon) > 180
    ) {
      return reply.status(400).send({ error: 'lat and lon are numbers in range' });
    }
    if (
      state !== undefined &&
      state !== null &&
      !STATES.includes(state as (typeof STATES)[number])
    ) {
      return reply.status(400).send({ error: `state is one of ${STATES.join(', ')}` });
    }
    const when =
      typeof at === 'string' && !Number.isNaN(Date.parse(at)) ? new Date(at) : new Date();
    if (when.getTime() > Date.now() + 5 * 60 * 1000)
      return reply.status(400).send({ error: 'at is in the future' });
    const p = sharing.precision;
    await db.insert(locationPoints).values({
      actorId: me.id,
      lat: coarsen(lat, p),
      lon: coarsen(lon, p),
      accuracyM: typeof accuracy === 'number' && accuracy >= 0 ? accuracy : null,
      precision: p,
      state: (state as string | undefined) ?? null,
      at: when,
    });
    return reply.status(201).send({ ok: true, precision: p });
  });

  // Deleting history: separate from turning sharing off, and explicit.
  fastify.delete('/me/location/history', async (request, reply) => {
    const me = person(request, reply);
    if (!me) return reply;
    const gone = await db
      .delete(locationPoints)
      .where(eq(locationPoints.actorId, me.id))
      .returning({ id: locationPoints.id });
    return { deleted: gone.length };
  });

  // Where someone is: the person, and the members they chose, while it's on.
  fastify.get<{ Params: { userId: string } }>('/users/:userId/location', async (request, reply) => {
    if (!request.actor) return reply.status(401).send({ error: 'Not authenticated' });
    const { userId } = request.params;
    const [user] = await db
      .select({ properties: actors.properties })
      .from(actors)
      .where(eq(actors.id, userId))
      .limit(1);
    const sharing = user ? sharingOf(user.properties) : null;
    const self = request.actor.id === userId;
    if (!sharing || (!self && !sharing.members.includes(request.actor.id))) {
      return reply.status(404).send({ error: 'Not found' });
    }
    if (!sharing.on) return { sharing: false };
    const [last] = await db
      .select()
      .from(locationPoints)
      .where(and(eq(locationPoints.actorId, userId)))
      .orderBy(desc(locationPoints.at))
      .limit(1);
    if (!last || Date.now() - last.at.getTime() > LOCATION_FRESH_MS)
      return { sharing: true, location: null };
    // Never finer than the precision chosen now, even for an older, finer fix.
    const p =
      PRECISIONS.indexOf(last.precision as Precision) > PRECISIONS.indexOf(sharing.precision)
        ? (last.precision as Precision)
        : sharing.precision;
    return {
      sharing: true,
      location: {
        lat: coarsen(last.lat, p),
        lon: coarsen(last.lon, p),
        precision: p,
        state: last.state,
        at: last.at.toISOString(),
      },
    };
  });
}
