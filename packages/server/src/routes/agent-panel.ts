// SPDX-License-Identifier: MIT
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import '../types.ts';
import { actors } from '../db/schema/actors.ts';
import { isSponsoredKind } from '../actor-kind.ts';
import type { AgentPanel, PanelBlock, PanelSection } from '@babelr/shared';

/**
 * An agent's panel (Plans 45ef447c): what it shows beside its DM, to the
 * viewers it chose. Babelr never knows what the agent is: it stores the
 * panel, checks who may see it, and shows plain text, facts, lists and links.
 *
 * PUT /me/panel     the agent writes its own panel (scope status:write, like
 *                   its now line). `{panel: null}` clears it.
 * GET /me/panel     its own panel, with its viewers.
 * GET /users/:id/panel
 *                   the panel, to the agent itself and its viewers. Anyone
 *                   else gets 404, the same as no panel: whether an agent has
 *                   one is its to share too.
 *
 * Nobody writes another account's panel, the sponsor included.
 */

type Actor = typeof actors.$inferSelect;

export const PANEL_LIMITS = {
  title: 80,
  sections: 8,
  sectionId: 40,
  blocks: 20,
  text: 2000,
  items: 30,
  label: 60,
  value: 300,
  url: 500,
  viewers: 50,
  /** The whole panel, serialized. */
  bytes: 16_000,
} as const;

const L = PANEL_LIMITS;
const SECTION_ID = /^[a-z0-9][a-z0-9_-]*$/;
const USERNAME = /^[A-Za-z0-9_.-]{1,64}$/;
const WORDS = new Set(['@sponsor', '@everyone']);

class PanelError extends Error {}

function str(v: unknown, max: number, what: string, allowEmpty = false): string {
  if (typeof v !== 'string') throw new PanelError(`${what} must be text`);
  const s = v.trim();
  if (!s && !allowEmpty) throw new PanelError(`${what} is empty`);
  if (s.length > max) throw new PanelError(`${what}: at most ${max} characters`);
  return s;
}

function arr(v: unknown, max: number, what: string): unknown[] {
  if (!Array.isArray(v)) throw new PanelError(`${what} must be a list`);
  if (v.length > max) throw new PanelError(`${what}: at most ${max}`);
  return v;
}

function block(b: unknown, where: string): PanelBlock {
  const o = (b ?? {}) as Record<string, unknown>;
  switch (o.type) {
    case 'text':
      return { type: 'text', text: str(o.text, L.text, `${where} text`) };
    case 'facts':
      return {
        type: 'facts',
        items: arr(o.items, L.items, `${where} items`).map((it, i) => {
          const f = (it ?? {}) as Record<string, unknown>;
          return {
            label: str(f.label, L.label, `${where} item ${i + 1} label`),
            value: str(f.value, L.value, `${where} item ${i + 1} value`, true),
          };
        }),
      };
    case 'list':
      return {
        type: 'list',
        items: arr(o.items, L.items, `${where} items`).map((it, i) =>
          str(it, L.value, `${where} item ${i + 1}`),
        ),
      };
    case 'link': {
      const url = str(o.url, L.url, `${where} url`);
      let ok = false;
      try {
        const u = new URL(url);
        ok = u.protocol === 'https:' || u.protocol === 'http:';
      } catch {
        ok = false;
      }
      if (!ok) throw new PanelError(`${where} url must be an http(s) address`);
      return { type: 'link', label: str(o.label, L.label, `${where} label`), url };
    }
    default:
      throw new PanelError(`${where}: type must be text, facts, list or link`);
  }
}

/** A panel as the agent sent it, checked and trimmed; throws PanelError. */
export function parsePanel(raw: unknown): {
  title: string | null;
  sections: PanelSection[];
  viewers: string[];
} {
  const o = (raw ?? {}) as Record<string, unknown>;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
    throw new PanelError('panel must be an object');
  const title = o.title == null ? null : str(o.title, L.title, 'title', true) || null;
  const seen = new Set<string>();
  const sections = arr(o.sections, L.sections, 'sections').map((s, i) => {
    const so = (s ?? {}) as Record<string, unknown>;
    const id = str(so.id, L.sectionId, `section ${i + 1} id`).toLowerCase();
    if (!SECTION_ID.test(id))
      throw new PanelError(`section ${i + 1} id: lowercase letters, digits, - and _`);
    if (seen.has(id)) throw new PanelError(`section id ${id} is used twice`);
    seen.add(id);
    return {
      id,
      title: str(so.title, L.title, `section ${id} title`),
      blocks: arr(so.blocks, L.blocks, `section ${id} blocks`).map((b, j) =>
        block(b, `section ${id} block ${j + 1}`),
      ),
    };
  });
  const viewers = [
    ...new Set(
      arr(o.viewers ?? [], L.viewers, 'viewers').map((v) => {
        if (typeof v !== 'string') throw new PanelError('viewers must be usernames');
        const n = v.trim().toLowerCase();
        if (!WORDS.has(n) && !USERNAME.test(n))
          throw new PanelError(`viewer ${v}: a username, @sponsor or @everyone`);
        return n;
      }),
    ),
  ];
  if (JSON.stringify({ title, sections }).length > L.bytes)
    throw new PanelError(`the panel is too big (at most ${L.bytes} characters in all)`);
  return { title, sections, viewers };
}

interface Stored {
  title: string | null;
  sections: PanelSection[];
  viewers: string[];
  updatedAt: string;
}

function storedOf(a: Actor): Stored | null {
  const p = ((a.properties as Record<string, unknown> | null) ?? {}).panel as Stored | undefined;
  return p && Array.isArray(p.sections) ? p : null;
}

/** Whether `viewer` may see `owner`'s panel. Viewers named by username are
 *  local accounts only: a remote account with the same name isn't them. */
export function mayViewPanel(
  owner: Pick<Actor, 'id' | 'sponsorId'>,
  viewers: readonly string[],
  viewer: Pick<Actor, 'id' | 'preferredUsername' | 'local'>,
): boolean {
  if (viewer.id === owner.id) return true;
  if (viewers.includes('@everyone')) return true;
  if (viewers.includes('@sponsor') && owner.sponsorId && viewer.id === owner.sponsorId) return true;
  return viewer.local && viewers.includes(viewer.preferredUsername.toLowerCase());
}

function view(p: Stored, own: boolean): AgentPanel {
  return {
    title: p.title,
    sections: p.sections,
    updatedAt: p.updatedAt,
    ...(own ? { viewers: p.viewers } : {}),
  };
}

export default async function agentPanelRoutes(fastify: FastifyInstance) {
  const { db } = fastify;

  fastify.put<{ Body: { panel?: unknown } }>('/me/panel', async (request, reply) => {
    const me = request.actor;
    if (!me) return reply.status(401).send({ error: 'Not authenticated' });
    if (!isSponsoredKind(me.kind)) {
      return reply.status(403).send({ error: 'Only an agent or service has a panel' });
    }
    const props = (me.properties as Record<string, unknown> | null) ?? {};
    if (request.body?.panel === null) {
      const rest = { ...props };
      delete rest.panel;
      await db.update(actors).set({ properties: rest }).where(eq(actors.id, me.id));
      return { panel: null };
    }
    let parsed;
    try {
      parsed = parsePanel(request.body?.panel);
    } catch (err) {
      if (err instanceof PanelError) return reply.status(400).send({ error: err.message });
      throw err;
    }
    const stored: Stored = { ...parsed, updatedAt: new Date().toISOString() };
    await db
      .update(actors)
      .set({ properties: { ...props, panel: stored } })
      .where(eq(actors.id, me.id));
    return { panel: view(stored, true) };
  });

  fastify.get('/me/panel', async (request, reply) => {
    const me = request.actor;
    if (!me) return reply.status(401).send({ error: 'Not authenticated' });
    const p = storedOf(me);
    return { panel: p ? view(p, true) : null };
  });

  fastify.get<{ Params: { userId: string } }>('/users/:userId/panel', async (request, reply) => {
    const me = request.actor;
    if (!me) return reply.status(401).send({ error: 'Not authenticated' });
    const { userId } = request.params;
    if (!/^[0-9a-f-]{36}$/i.test(userId)) return reply.status(404).send({ error: 'Not found' });
    const [owner] = await db.select().from(actors).where(eq(actors.id, userId)).limit(1);
    const p = owner ? storedOf(owner) : null;
    if (!owner || !p || !mayViewPanel(owner, p.viewers, me)) {
      return reply.status(404).send({ error: 'Not found' });
    }
    return { panel: view(p, owner.id === me.id) };
  });
}
