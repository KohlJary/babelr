// SPDX-License-Identifier: MIT
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { objects } from '../db/schema/objects.ts';
import { isServerMember } from '../plugins/plugin-loader.ts';

/**
 * A thread on any thing (Plans 649fc75f): a plan, a Review draft, a poll, an
 * event, a session, any `[[kind:slug]]` a server can point at. Each thing gets
 * one OrderedCollection, made the first time someone opens its thread and found
 * by its URI after that, so the whole message pipeline (reactions, replies,
 * translation, typing) works on it without special cases.
 *
 * The collection belongs to the server, so channel access and the server's
 * SEND_MESSAGES permission apply exactly as in a channel. It's marked
 * `isThingThread` and kept out of the channel list and federation.
 */

const KIND_RE = /^[a-z][a-z0-9_-]{0,31}$/;
const SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;

export function thingThreadUri(base: string, serverId: string, kind: string, slug: string): string {
  return `${base}/servers/${serverId}/things/${kind}/${encodeURIComponent(slug)}/thread`;
}

export default async function thingThreadRoutes(fastify: FastifyInstance) {
  const db = fastify.db;

  fastify.post<{ Params: { serverId: string; kind: string; slug: string } }>(
    '/servers/:serverId/things/:kind/:slug/thread',
    async (request, reply) => {
      if (!request.actor) return reply.status(401).send({ error: 'Not authenticated' });
      const { serverId, kind, slug } = request.params;
      if (!KIND_RE.test(kind) || !SLUG_RE.test(slug)) {
        return reply.status(400).send({ error: 'Bad kind or slug' });
      }
      if (!(await isServerMember(fastify, request.actor, serverId))) {
        return reply.status(403).send({ error: 'Not a member of this server' });
      }
      const cfg = fastify.config;
      const base = `${cfg.secureCookies ? 'https' : 'http'}://${cfg.domain}`;
      const uri = thingThreadUri(base, serverId, kind, slug);
      await db
        .insert(objects)
        .values({
          uri,
          type: 'OrderedCollection',
          belongsTo: serverId,
          properties: { name: `${kind}:${slug}`, isThingThread: true, thingKind: kind, thingSlug: slug },
        })
        .onConflictDoNothing({ target: objects.uri });
      const [row] = await db.select({ id: objects.id }).from(objects).where(eq(objects.uri, uri)).limit(1);
      return { chatId: row!.id, kind, slug };
    },
  );
}
