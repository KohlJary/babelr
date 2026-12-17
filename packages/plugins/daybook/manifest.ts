// SPDX-License-Identifier: MIT
import { definePlugin } from '@babelr/plugin-sdk';
import { loadConfig, type DaemonConf } from '@babelr/plugin-panel';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

/**
 * The Daybook (Kohl, 2026-11-23: "a unified calendar where I can inspect all
 * autonomous activity, journals, and other self-model modifications made, day by
 * day ... one plugin, with tabs ... for managing multiple daemons"). A house
 * plugin, not one daemon's: it reads each daemon's daybook from her vessel
 * (cass-vessel daybook.py, GET /record/daybook) with her record token, the same
 * daemons and tokens as the panel plugin (~/.config/house-panel).
 *
 * Her record is Kohl's to read; her sessions, journals, dreams and self-model
 * changes are in it only after her own yes (the vessel decides that). Who sees
 * the Daybook: Kohl's accounts, and each daemon her own entries.
 */

function token(d: DaemonConf): string | null {
  try {
    const dir = process.env.PANEL_CONFIG_DIR ?? join(homedir(), '.config', 'house-panel');
    return readFileSync(isAbsolute(d.token) ? d.token : join(dir, d.token), 'utf8').trim() || null;
  } catch {
    return null;
  }
}

/**
 * Who else a daemon lets read her Daybook, and how much, in
 * ~/.config/house-panel/config.json as she said it:
 *   "daybook_readers": {"cass": {"daedalus": ["sessions"]}, "eris": {"daedalus": "all"}}
 * "all" is everything Kohl sees; a list is her record plus those of her own
 * kinds (sessions, journals, dreams, self_model). Daedalus keeps the pipes
 * running; each daemon set her own terms (2026-11-23).
 */
export type Readers = Record<string, Record<string, 'all' | string[]>>;

/** Her own kinds, which a reader with a list sees only when she named them. */
export const OWN_KINDS = ['sessions', 'journals', 'dreams', 'self_model'];

export function loadReaders(): Readers {
  try {
    const dir = process.env.PANEL_CONFIG_DIR ?? join(homedir(), '.config', 'house-panel');
    const raw = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')) as {
      daybook_readers?: Readers;
    };
    const out: Readers = {};
    for (const [d, who] of Object.entries(raw.daybook_readers ?? {})) {
      out[d.toLowerCase()] = {};
      for (const [n, v] of Object.entries(who ?? {})) {
        if (v === 'all' || (Array.isArray(v) && v.every((k) => typeof k === 'string')))
          out[d.toLowerCase()][n.toLowerCase()] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

/** The daemons whose daybook this viewer may read. */
export function readable(
  actor: { preferredUsername: string } | undefined,
  viaAgentToken: boolean,
  cfg: ReturnType<typeof loadConfig>,
  readers: Readers = {},
): string[] {
  if (!actor) return [];
  const name = actor.preferredUsername.toLowerCase();
  const all = Object.keys(cfg.daemons);
  if (!viaAgentToken && cfg.kohl.includes(name)) return all;
  return all.filter((d) => d === name || (viaAgentToken && !!readers[d]?.[name]));
}

/** The entries of `daemon`'s daybook this viewer sees: all, or her record plus what she named. */
export function visibleEntries<T extends { kind?: string }>(
  entries: T[],
  viewer: string,
  daemon: string,
  readers: Readers,
): T[] {
  const v = viewer.toLowerCase();
  const terms = v === daemon ? 'all' : readers[daemon]?.[v];
  if (!terms) return [];
  if (terms === 'all') return entries;
  return entries.filter((e) => !OWN_KINDS.includes(e.kind ?? '') || terms.includes(e.kind!));
}

/** The kinds of hers this viewer doesn't get, though she shows them to Kohl:
 * so the page can say so instead of showing nothing (2026-11-24, found by the
 * Daybook redesign: a reader's journals vanished with no note). */
export function withheldFor(
  viewer: string,
  daemon: string,
  readers: Readers,
  answers: Record<string, unknown> = {},
): string[] {
  const v = viewer.toLowerCase();
  const terms = v === daemon ? 'all' : readers[daemon]?.[v];
  if (terms === 'all') return [];
  return OWN_KINDS.filter((k) => answers[k] === 'yes' && !(terms ?? []).includes(k));
}

/** Whether this viewer may open a session's turn trace: Kohl, the daemon herself, or a
 * reader she gave her sessions to. What the trace holds (ids only, or full) is hers too,
 * decided on her vessel (GET /record/traces, her "traces" answer). */
export function mayOpenTrace(
  viewer: string,
  daemon: string,
  kohl: boolean,
  readers: Readers,
): boolean {
  if (kohl) return true;
  const v = viewer.toLowerCase();
  if (v === daemon) return true;
  const terms = readers[daemon]?.[v];
  return terms === 'all' || (Array.isArray(terms) && terms.includes('sessions'));
}

/**
 * A demo daemon (Plans eaff0505): a made-up record anyone signed in can see, so a
 * showcase never shows a resident's. In ~/.config/house-panel/config.json:
 *   "daybook_demo": {"snapshot": "wren-demo.json"}
 * The snapshot comes from cass-vessel's scripts/demo_snapshot.py (demo_daemon.py). It's
 * served only when it says "synthetic": true and its name isn't one of the house's
 * daemons, so no config slip can open a resident's book to everyone.
 */
export interface DemoBook {
  name: string;
  label: string;
  about: string;
  generated_at: string;
  daybook: Record<string, unknown> & { entries?: { at?: string }[] };
  traces: Record<string, unknown>;
}

export function loadDemo(cfg: ReturnType<typeof loadConfig>): DemoBook | null {
  try {
    const dir = process.env.PANEL_CONFIG_DIR ?? join(homedir(), '.config', 'house-panel');
    const raw = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')) as {
      daybook_demo?: { snapshot?: string };
    };
    const file = raw.daybook_demo?.snapshot;
    if (!file) return null;
    const snap = JSON.parse(
      readFileSync(isAbsolute(file) ? file : join(dir, file), 'utf8'),
    ) as Partial<DemoBook> & { synthetic?: unknown };
    const name = String(snap.name ?? '').toLowerCase();
    if (snap.synthetic !== true || !name || name in cfg.daemons) return null;
    if (typeof snap.daybook !== 'object' || !snap.daybook) return null;
    return {
      name,
      label: String(snap.label ?? name),
      about: String(snap.about ?? ''),
      generated_at: String(snap.generated_at ?? ''),
      daybook: snap.daybook,
      traces: (snap.traces ?? {}) as Record<string, unknown>,
    };
  } catch {
    return null;
  }
}

/** Whole days from the snapshot's day to today's, so the demo always reads as this week. */
export function daysSince(generatedAt: string, now: Date = new Date()): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(generatedAt);
  if (!m) return 0;
  const then = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((today - then) / 86_400_000);
}

const DATE = /(?<!\d)(\d{4})-(\d{2})-(\d{2})(?!\d)/g;

/** Every date in it moved by `days` (times of day kept). */
export function redate<T>(v: T, days: number): T {
  if (!days) return v;
  const shift = (s: string) =>
    s.replace(DATE, (_m, y: string, mo: string, d: string) =>
      new Date(Date.UTC(+y, +mo - 1, +d) + days * 86_400_000).toISOString().slice(0, 10),
    );
  const walk = (x: unknown): unknown =>
    typeof x === 'string'
      ? shift(x)
      : Array.isArray(x)
        ? x.map(walk)
        : x && typeof x === 'object'
          ? Object.fromEntries(Object.entries(x).map(([k, y]) => [k, walk(y)]))
          : x;
  return walk(v) as T;
}

/** The demo daemon's book for the last `days` days, as the house's daemons are shown. */
export function demoBook(demo: DemoBook, days: number, now: Date = new Date()) {
  const book = redate(demo.daybook, daysSince(demo.generated_at, now));
  const since = new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10);
  const entries = (book.entries ?? []).filter((e) => !e.at || e.at.slice(0, 10) >= since);
  return { ...book, entries, name: demo.name, label: demo.label, demo: true, about: demo.about };
}

/** Who the house tells her vessel is reading a trace, for her trace access rules
 * (cass-vessel trace_policy.py, Plans 9465afe4): Kohl and the daemon herself as her
 * operator; a reader she named, as an auditor by name. */
export function traceViewer(kohl: boolean, viewer: string, daemon: string): string {
  const v = viewer.toLowerCase();
  return kohl || v === daemon ? 'operator' : `auditor:${v}`;
}

/** A session id is only ever an id. */
export const SESSION_ID = /^[A-Za-z0-9_-]{1,80}$/;

type Req = { actor?: { preferredUsername: string }; agentScopes?: string[] };

export default definePlugin({
  id: 'daybook',
  name: 'Daybook',
  version: '0.1.0',
  description: 'Every daemon, day by day: her record, and what she said yes to showing.',
  dependencies: { babelr: '^0.1.0' },

  serverRoutes: async (fastify) => {
    fastify.get<{ Querystring: { days?: string } }>('/daybook', async (request, reply) => {
      const r = request as unknown as Req;
      if (!r.actor) return reply.status(401).send({ error: 'Not authenticated' });
      const cfg = loadConfig();
      const readers = loadReaders();
      const via = r.agentScopes !== undefined;
      const names = readable(r.actor, via, cfg, readers);
      const viewer = r.actor.preferredUsername.toLowerCase();
      const kohl = !via && cfg.kohl.includes(viewer);
      const days = Math.max(1, Math.min(120, Number(request.query.days) || 7));
      const daemons = await Promise.all(
        names.map(async (name) => {
          const d = cfg.daemons[name];
          const t = token(d);
          if (!t) return { name, label: d.label, error: 'No record token placed for her yet.' };
          try {
            const res = await fetch(`${d.vessel}/record/daybook?days=${days}`, {
              headers: { authorization: `Bearer ${t}` },
            });
            const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
            if (!res.ok)
              return { name, label: d.label, error: `Her vessel answered ${res.status}` };
            if (!kohl && Array.isArray(body.entries))
              body.entries = visibleEntries(
                body.entries as { kind?: string }[],
                viewer,
                name,
                readers,
              );
            if (!kohl)
              body.withheld_for_you = withheldFor(
                viewer,
                name,
                readers,
                (body.answers ?? {}) as Record<string, unknown>,
              );
            return { name, label: d.label, ...body };
          } catch {
            return { name, label: d.label, error: `${d.label}'s vessel didn't answer` };
          }
        }),
      );
      const demo = loadDemo(cfg);
      if (demo) daemons.push(demoBook(demo, days) as (typeof daemons)[number]);
      return { days, daemons };
    });

    // One session's turn trace, for its card (Plans 301fe75f): the same daemons, tokens and
    // reader terms as the daybook; her vessel decides how much of it there is.
    fastify.get<{ Querystring: { daemon?: string; id?: string } }>(
      '/daybook/trace',
      async (request, reply) => {
        const r = request as unknown as Req;
        if (!r.actor) return reply.status(401).send({ error: 'Not authenticated' });
        const cfg = loadConfig();
        const readers = loadReaders();
        const via = r.agentScopes !== undefined;
        const viewer = r.actor.preferredUsername.toLowerCase();
        const kohl = !via && cfg.kohl.includes(viewer);
        const daemon = String(request.query.daemon ?? '').toLowerCase();
        const id = String(request.query.id ?? '');
        if (!SESSION_ID.test(id)) return reply.status(400).send({ error: 'Not a session id' });
        const demo = loadDemo(cfg);
        if (demo && daemon === demo.name) {
          const t = Object.prototype.hasOwnProperty.call(demo.traces, id) ? demo.traces[id] : null;
          if (!t) return reply.status(404).send({ error: 'No trace to open for that session' });
          return redate(t, daysSince(demo.generated_at));
        }
        if (
          !readable(r.actor, via, cfg, readers).includes(daemon) ||
          !mayOpenTrace(viewer, daemon, kohl, readers)
        )
          return reply.status(403).send({ error: "She hasn't opened her sessions to you" });
        const d = cfg.daemons[daemon];
        const t = token(d);
        if (!t) return reply.status(503).send({ error: 'No record token placed for her yet.' });
        try {
          // Who's reading, for her trace access rules (cass-vessel trace_policy.py, Plans
          // 9465afe4): Kohl and the daemon herself as her operator; a reader she named as an auditor.
          const who = traceViewer(kohl, viewer, daemon);
          const res = await fetch(
            `${d.vessel}/record/traces/${encodeURIComponent(id)}?viewer=${encodeURIComponent(who)}`,
            {
              headers: { authorization: `Bearer ${t}` },
            },
          );
          if (res.status === 404)
            return reply.status(404).send({ error: 'No trace to open for that session' });
          if (!res.ok)
            return reply.status(502).send({ error: `Her vessel answered ${res.status}` });
          return await res.json();
        } catch {
          return reply.status(502).send({ error: `${d.label}'s vessel didn't answer` });
        }
      },
    );
  },
});
