// SPDX-License-Identifier: MIT
import { definePlugin } from '@babelr/plugin-sdk';
import { loadConfig } from '@babelr/plugin-panel';
import { sql } from 'drizzle-orm';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import {
  REC_ID,
  mayShare,
  mayWatch,
  roleFor,
  shareableToMembers,
  viewerOf,
  visibleEvents,
  type ArcadeEvent,
  type ArcadeMeta,
  type Viewer,
} from './sharing.js';
import { SHARE_PLAYER_JS, sharePage } from './share-page.js';

export * from './sharing.js';

/**
 * The Arcade (docs/arcade-plugin.md): watch the house's daemons play, live, and replay
 * past sessions with the decision feed on the video's clock. house-arcade
 * (~/house/arcade) records each session and serves it on its read API with a reader
 * token; it applies no sharing rules. This plugin does, per viewer, before anything
 * leaves the server (sharing.ts): the session's meta, its feed, its frames, its video
 * and its live screen all follow the same rule.
 *
 *   ARCADE_URL                 the arcade's read API (default http://127.0.0.1:8096)
 *   ARCADE_READER_TOKEN_FILE   its reader token (default ~/.config/house-arcade/readers/babelr)
 *
 * Who is Kohl, who is the house: the panel plugin's config (~/.config/house-panel).
 */

export function arcadeUrl(): string {
  return (process.env.ARCADE_URL ?? 'http://127.0.0.1:8096').replace(/\/+$/, '');
}

/** Read on every call, so a rotated token takes without a restart. */
export function readerToken(): string | null {
  try {
    const p =
      process.env.ARCADE_READER_TOKEN_FILE ??
      join(homedir(), '.config', 'house-arcade', 'readers', 'babelr');
    return readFileSync(p, 'utf8').trim() || null;
  } catch {
    return null;
  }
}

class ArcadeError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

/** One call to the arcade's read API. */
async function arcade(path: string, headers: Record<string, string> = {}): Promise<Response> {
  const token = readerToken();
  if (!token) throw new ArcadeError('No arcade reader token placed for Babelr yet.', 503);
  try {
    return await fetch(`${arcadeUrl()}${path}`, {
      headers: { ...headers, authorization: `Bearer ${token}` },
    });
  } catch {
    throw new ArcadeError("The arcade didn't answer.", 502);
  }
}

async function arcadeJson<T>(path: string): Promise<T> {
  const res = await arcade(path);
  if (res.status === 404) throw new ArcadeError('No such session', 404);
  if (!res.ok) throw new ArcadeError(`The arcade answered ${res.status}`, 502);
  return (await res.json()) as T;
}

const enc = encodeURIComponent;

type Req = { actor?: { preferredUsername: string; id?: string }; agentScopes?: string[] };
type Reply = {
  status: (n: number) => Reply;
  send: (b?: unknown) => unknown;
  header: (k: string, v: string) => Reply;
  removeHeader: (k: string) => Reply;
  type: (t: string) => Reply;
};

function viewer(request: unknown): Viewer {
  const r = request as Req;
  return viewerOf(r.actor, r.agentScopes !== undefined, loadConfig());
}

function fail(reply: Reply, err: unknown) {
  if (err instanceof ArcadeError) return reply.status(err.status).send({ error: err.message });
  throw err;
}

function checkId(id: string) {
  if (!REC_ID.test(id)) throw new ArcadeError('Not a session id', 400);
}

/** A recorded session's meta, if this viewer may see it; a miss and a locked one look alike. */
async function recMeta(id: string, v: Viewer): Promise<ArcadeMeta> {
  checkId(id);
  const meta = await arcadeJson<ArcadeMeta>(`/rec/${enc(id)}`);
  if (!mayWatch(meta, v)) throw new ArcadeError('No such session', 404);
  return meta;
}

/** An open session's meta, from the arcade's live list. */
async function liveMeta(id: string, v: Viewer): Promise<ArcadeMeta> {
  checkId(id);
  const { sessions } = await arcadeJson<{ sessions: ArcadeMeta[] }>('/live');
  const meta = (sessions ?? []).find((s) => s.id === id);
  if (!meta || !mayWatch(meta, v)) throw new ArcadeError('No such session', 404);
  return meta;
}

/** Headers that may pass from the arcade's file answer to the browser. */
const PASS = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'last-modified'];

/** Stream a file the arcade serves (video, screen jpeg), Range passed through for seeking. */
async function pipeFile(
  path: string,
  range: string | undefined,
  reply: Reply,
  fallbackType: string,
): Promise<unknown> {
  const res = await arcade(path, range ? { range } : {});
  if (res.status === 404) throw new ArcadeError('Nothing to show', 404);
  if (res.status === 416) {
    reply.status(416);
    const cr = res.headers.get('content-range');
    if (cr) reply.header('content-range', cr);
    return reply.send();
  }
  if (!res.ok || !res.body) throw new ArcadeError(`The arcade answered ${res.status}`, 502);
  reply.status(res.status);
  for (const h of PASS) {
    const val = res.headers.get(h);
    if (val) reply.header(h, val);
  }
  if (!res.headers.get('content-type')) reply.header('content-type', fallbackType);
  return reply.send(Readable.fromWeb(res.body as unknown as WebReadableStream));
}

/** What the client needs beside the meta: who this viewer is to it. */
function withRole(meta: ArcadeMeta, v: Viewer) {
  const role = roleFor(v, meta);
  return {
    ...meta,
    role,
    shareable: shareableToMembers(meta),
    can_share: mayShare(meta, v),
  };
}

const iso = (d: Date | string | null) => (d ? new Date(d).toISOString() : null);
const hashOf = (token: string) => createHash('sha256').update(token).digest('hex');

/** A share link's token: 32 base64url characters (24 random bytes). */
export const SHARE_TOKEN = /^[A-Za-z0-9_-]{32}$/;

export default definePlugin({
  id: 'arcade',
  name: 'Arcade',
  version: '0.1.0',
  description: 'Watch the daemons play, live, and replay past sessions with their decisions.',
  dependencies: { babelr: '^0.1.0' },

  migrations: [
    {
      id: 1,
      name: 'share-links',
      // A share link names one recorded session; only its token's hash is kept.
      up: `
        CREATE TABLE IF NOT EXISTS plugin_arcade_shares (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          token_hash TEXT NOT NULL UNIQUE,
          session_id TEXT NOT NULL,
          created_by TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          revoked_at TIMESTAMPTZ,
          opened INTEGER NOT NULL DEFAULT 0,
          last_opened_at TIMESTAMPTZ
        );
        CREATE INDEX IF NOT EXISTS plugin_arcade_shares_session_idx ON plugin_arcade_shares (session_id);
      `,
    },
  ],

  publicRoutes: [
    'GET /share-player.js',
    'GET /s/:token',
    'GET /s/:token/meta',
    'GET /s/:token/feed',
    'GET /s/:token/frames',
    'GET /s/:token/video.mp4',
  ],

  serverRoutes: async (fastify) => {
    const db = fastify.db;

    fastify.addHook('onRequest', async (_request, reply) => {
      reply.header('Cache-Control', 'no-store');
    });

    // ── recorded sessions ──────────────────────────────────────────────

    fastify.get<{ Querystring: { daemon?: string; game?: string; limit?: string } }>(
      '/sessions',
      async (request, reply) => {
        try {
          const v = viewer(request);
          const q = new URLSearchParams();
          if (request.query.daemon) q.set('daemon', String(request.query.daemon));
          if (request.query.game) q.set('game', String(request.query.game));
          const limit = Math.max(1, Math.min(500, Number(request.query.limit) || 200));
          q.set('limit', String(limit));
          const { sessions } = await arcadeJson<{ sessions: ArcadeMeta[] }>(
            `/rec/sessions?${q.toString()}`,
          );
          return {
            owner: v.kind === 'owner',
            sessions: (sessions ?? []).filter((m) => mayWatch(m, v)).map((m) => withRole(m, v)),
          };
        } catch (err) {
          return fail(reply as unknown as Reply, err);
        }
      },
    );

    fastify.get<{ Params: { id: string } }>('/rec/:id', async (request, reply) => {
      try {
        const v = viewer(request);
        return withRole(await recMeta(request.params.id, v), v);
      } catch (err) {
        return fail(reply as unknown as Reply, err);
      }
    });

    fastify.get<{ Params: { id: string } }>('/rec/:id/feed', async (request, reply) => {
      try {
        const v = viewer(request);
        const meta = await recMeta(request.params.id, v);
        const { events } = await arcadeJson<{ events: ArcadeEvent[] }>(`/rec/${enc(meta.id)}/feed`);
        return { events: visibleEvents(events ?? [], meta, roleFor(v, meta)) };
      } catch (err) {
        return fail(reply as unknown as Reply, err);
      }
    });

    fastify.get<{ Params: { id: string } }>('/rec/:id/frames', async (request, reply) => {
      try {
        const v = viewer(request);
        const meta = await recMeta(request.params.id, v);
        return await arcadeJson<{ frames: unknown[] }>(`/rec/${enc(meta.id)}/frames`);
      } catch (err) {
        return fail(reply as unknown as Reply, err);
      }
    });

    fastify.get<{ Params: { id: string } }>('/rec/:id/video.mp4', async (request, reply) => {
      try {
        const v = viewer(request);
        const meta = await recMeta(request.params.id, v);
        return await pipeFile(
          `/rec/${enc(meta.id)}/video.mp4`,
          request.headers.range,
          reply as unknown as Reply,
          'video/mp4',
        );
      } catch (err) {
        return fail(reply as unknown as Reply, err);
      }
    });

    // ── live ───────────────────────────────────────────────────────────

    fastify.get('/live', async (request, reply) => {
      try {
        const v = viewer(request);
        const { sessions } = await arcadeJson<{ sessions: ArcadeMeta[] }>('/live');
        return {
          sessions: (sessions ?? []).filter((m) => mayWatch(m, v)).map((m) => withRole(m, v)),
        };
      } catch (err) {
        return fail(reply as unknown as Reply, err);
      }
    });

    fastify.get<{ Params: { id: string } }>('/live/:id/screen.jpg', async (request, reply) => {
      try {
        const meta = await liveMeta(request.params.id, viewer(request));
        return await pipeFile(
          `/live/${enc(meta.id)}/screen.jpg`,
          undefined,
          reply as unknown as Reply,
          'image/jpeg',
        );
      } catch (err) {
        return fail(reply as unknown as Reply, err);
      }
    });

    fastify.get<{ Params: { id: string } }>('/live/:id/screen', async (request, reply) => {
      try {
        const meta = await liveMeta(request.params.id, viewer(request));
        return await arcadeJson<{ t: number; screen: string }>(`/live/${enc(meta.id)}/screen`);
      } catch (err) {
        return fail(reply as unknown as Reply, err);
      }
    });

    fastify.get<{ Params: { id: string }; Querystring: { since?: string } }>(
      '/live/:id/feed',
      async (request, reply) => {
        try {
          const v = viewer(request);
          const meta = await liveMeta(request.params.id, v);
          const since = Math.max(0, Math.floor(Number(request.query.since) || 0));
          const body = await arcadeJson<{ events: ArcadeEvent[]; next: number }>(
            `/live/${enc(meta.id)}/feed?since=${since}`,
          );
          // Redaction never drops a line, so the arcade's cursor stays right.
          return {
            events: visibleEvents(body.events ?? [], meta, roleFor(v, meta)),
            next: body.next,
          };
        } catch (err) {
          return fail(reply as unknown as Reply, err);
        }
      },
    );

    // ── share links ────────────────────────────────────────────────────
    // Only for a session already shareable to house members; minted by Kohl or the
    // daemon whose session it is; good until revoked. The token is shown once.

    fastify.post<{ Params: { id: string } }>('/rec/:id/shares', async (request, reply) => {
      try {
        const v = viewer(request);
        const meta = await recMeta(request.params.id, v);
        if (!mayShare(meta, v))
          throw new ArcadeError(
            shareableToMembers(meta)
              ? 'Only Kohl or the daemon who played makes share links'
              : "This session isn't shareable",
            403,
          );
        const token = randomBytes(24).toString('base64url');
        const who = (request as unknown as Req).actor?.id ?? 'unknown';
        const rows = (await db.execute(
          sql`INSERT INTO plugin_arcade_shares (token_hash, session_id, created_by)
              VALUES (${hashOf(token)}, ${meta.id}, ${who})
              RETURNING id::text, created_at`,
        )) as unknown as { id: string; created_at: Date | string }[];
        return reply
          .status(201)
          .send({ id: rows[0].id, path: `/s/${token}`, createdAt: iso(rows[0].created_at) });
      } catch (err) {
        return fail(reply as unknown as Reply, err);
      }
    });

    fastify.get<{ Params: { id: string } }>('/rec/:id/shares', async (request, reply) => {
      try {
        const v = viewer(request);
        const meta = await recMeta(request.params.id, v);
        const role = roleFor(v, meta);
        if (role !== 'owner' && role !== 'self')
          throw new ArcadeError('Only Kohl or the daemon who played sees share links', 403);
        const rows = (await db.execute(
          sql`SELECT id::text, created_at, revoked_at, opened, last_opened_at
              FROM plugin_arcade_shares WHERE session_id = ${meta.id}
              ORDER BY created_at DESC LIMIT 100`,
        )) as unknown as {
          id: string;
          created_at: Date | string;
          revoked_at: Date | string | null;
          opened: number;
          last_opened_at: Date | string | null;
        }[];
        return {
          shares: rows.map((r) => ({
            id: r.id,
            createdAt: iso(r.created_at),
            revokedAt: iso(r.revoked_at),
            opened: r.opened,
            lastOpenedAt: iso(r.last_opened_at),
          })),
        };
      } catch (err) {
        return fail(reply as unknown as Reply, err);
      }
    });

    fastify.post<{ Params: { shareId: string } }>(
      '/shares/:shareId/revoke',
      async (request, reply) => {
        try {
          const v = viewer(request);
          const id = String(request.params.shareId);
          if (!/^[0-9a-f-]{36}$/i.test(id)) throw new ArcadeError('Share not found', 404);
          const rows = (await db.execute(
            sql`SELECT session_id FROM plugin_arcade_shares WHERE id::text = ${id}`,
          )) as unknown as { session_id: string }[];
          if (!rows[0]) throw new ArcadeError('Share not found', 404);
          // Kohl revokes any (even with the arcade down); a daemon, her own sessions' links.
          if (v.kind !== 'owner') {
            let meta: ArcadeMeta | null = null;
            try {
              meta = await recMeta(rows[0].session_id, v);
            } catch {
              meta = null;
            }
            if (!meta || roleFor(v, meta) !== 'self') throw new ArcadeError('Share not found', 404);
          }
          await db.execute(
            sql`UPDATE plugin_arcade_shares SET revoked_at = COALESCE(revoked_at, NOW())
                WHERE id::text = ${id}`,
          );
          return { ok: true };
        } catch (err) {
          return fail(reply as unknown as Reply, err);
        }
      },
    );

    // ── public: what a share link opens ────────────────────────────────

    /** The session a live link names, if it is still shareable to members. */
    async function linked(token: string, countOpen = false): Promise<ArcadeMeta> {
      if (!SHARE_TOKEN.test(token))
        throw new ArcadeError('This link was revoked or never was', 404);
      const rows = (await db.execute(
        countOpen
          ? sql`UPDATE plugin_arcade_shares SET opened = opened + 1, last_opened_at = NOW()
                WHERE token_hash = ${hashOf(token)} AND revoked_at IS NULL
                RETURNING session_id`
          : sql`SELECT session_id FROM plugin_arcade_shares
                WHERE token_hash = ${hashOf(token)} AND revoked_at IS NULL`,
      )) as unknown as { session_id: string }[];
      if (!rows[0]) throw new ArcadeError('This link was revoked or never was', 404);
      // The link sees what a house member sees, checked again on every use.
      return recMeta(rows[0].session_id, { kind: 'link' });
    }

    /** A share page and its parts may be embedded (a blog post), and never leak the token. */
    function publicHeaders(reply: Reply) {
      reply.removeHeader('x-frame-options');
      reply.header('referrer-policy', 'no-referrer');
      reply.header('x-robots-tag', 'noindex');
    }

    fastify.get('/share-player.js', async (_request, reply) => {
      reply.header('content-type', 'text/javascript; charset=utf-8');
      return reply.send(SHARE_PLAYER_JS);
    });

    fastify.get<{ Params: { token: string } }>('/s/:token', async (request, reply) => {
      const r = reply as unknown as Reply;
      try {
        const meta = await linked(request.params.token, true);
        publicHeaders(r);
        r.header(
          'content-security-policy',
          "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; media-src 'self'; connect-src 'self'; img-src 'self'; frame-ancestors *; base-uri 'none'",
        );
        r.type('text/html; charset=utf-8');
        return r.send(sharePage(meta));
      } catch (err) {
        if (err instanceof ArcadeError) {
          r.type('text/html; charset=utf-8');
          return r
            .status(err.status)
            .send(
              '<!doctype html><meta charset="utf-8"><title>Arcade</title><p>This replay link was revoked, or never was.</p>',
            );
        }
        throw err;
      }
    });

    fastify.get<{ Params: { token: string } }>('/s/:token/meta', async (request, reply) => {
      try {
        const meta = await linked(request.params.token);
        publicHeaders(reply as unknown as Reply);
        return {
          id: meta.id,
          game: meta.game,
          daemon: meta.daemon,
          started: meta.started,
          ended: meta.ended,
          video: meta.video,
          frames: meta.frames,
          how_it_ended: meta.how_it_ended,
        };
      } catch (err) {
        return fail(reply as unknown as Reply, err);
      }
    });

    fastify.get<{ Params: { token: string } }>('/s/:token/feed', async (request, reply) => {
      try {
        const meta = await linked(request.params.token);
        publicHeaders(reply as unknown as Reply);
        const { events } = await arcadeJson<{ events: ArcadeEvent[] }>(`/rec/${enc(meta.id)}/feed`);
        return { events: visibleEvents(events ?? [], meta, 'member') };
      } catch (err) {
        return fail(reply as unknown as Reply, err);
      }
    });

    fastify.get<{ Params: { token: string } }>('/s/:token/frames', async (request, reply) => {
      try {
        const meta = await linked(request.params.token);
        publicHeaders(reply as unknown as Reply);
        return await arcadeJson<{ frames: unknown[] }>(`/rec/${enc(meta.id)}/frames`);
      } catch (err) {
        return fail(reply as unknown as Reply, err);
      }
    });

    fastify.get<{ Params: { token: string } }>('/s/:token/video.mp4', async (request, reply) => {
      try {
        const meta = await linked(request.params.token);
        publicHeaders(reply as unknown as Reply);
        return await pipeFile(
          `/rec/${enc(meta.id)}/video.mp4`,
          request.headers.range,
          reply as unknown as Reply,
          'video/mp4',
        );
      } catch (err) {
        return fail(reply as unknown as Reply, err);
      }
    });
  },
});
