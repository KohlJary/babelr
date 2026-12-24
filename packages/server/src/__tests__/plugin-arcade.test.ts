// SPDX-License-Identifier: MIT
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { createServer, type Server, type IncomingMessage } from 'node:http';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { createTestApp, createTestUser, cleanDb } from './helpers.ts';
import {
  mayShare,
  mayWatch,
  roleFor,
  viewerOf,
  visibleEvents,
  REC_ID,
  type ArcadeEvent,
  type ArcadeMeta,
  type Viewer,
} from '@babelr/plugin-arcade';

/**
 * The Arcade's sharing rules (docs/arcade-plugin.md, section 4), first as pure
 * functions over every cell (sharing × who's asking), then through the real plugin
 * loader against a fake arcade serving the recordings contract.
 */

const meta = (id: string, daemon: string, sharing: string, share_ok: boolean | null) =>
  ({
    id,
    game: 'df',
    daemon,
    started: '2026-12-24T10:00:00',
    ended: '2026-12-24T10:20:00',
    sharing,
    share_ok,
    video: true,
    frames: false,
    bytes: 1234,
    how_it_ended: 'released',
  }) satisfies ArcadeMeta;

const SECRET = 'SECRET-PRIVATE-WORDS';
const PENDING = 'PENDING-WORDS';

/** A feed with a private note that (against the contract) carries text, to prove it never leaves. */
const feedFor = (sharing: string): ArcadeEvent[] => [
  { t: 0, kind: 'look', seen: 'the map' },
  { t: 2, kind: 'act', action: { action: 'keys', keys: 'd', why: 'dig' } },
  { t: 3, kind: 'note', private: true, text: SECRET },
  sharing === 'ask'
    ? { t: 4, kind: 'note', text: PENDING, pending_yes: true }
    : { t: 4, kind: 'note', text: 'open words' },
  { t: 9, kind: 'end', summary: 'dug a hall', share_ok: null },
];

describe('arcade sharing rules, cell by cell', () => {
  const cfg = {
    daemons: { cass: {}, eris: {} },
    kohl: ['kohl'],
    agents: ['daedalus'],
    house: ['luna'],
  };
  const u = (n: string) => ({ preferredUsername: n });
  const viewers: Record<string, Viewer> = {
    owner: viewerOf(u('Kohl'), false, cfg),
    self: viewerOf(u('cass'), true, cfg),
    member: viewerOf(u('luna'), false, cfg),
    agent: viewerOf(u('daedalus'), true, cfg),
    otherDaemon: viewerOf(u('eris'), true, cfg),
    anonymous: viewerOf(undefined, false, cfg),
    stranger: viewerOf(u('stranger'), false, cfg),
    link: { kind: 'link' },
  };
  // Every session here is Cass's.
  const sessions: Record<string, ArcadeMeta> = {
    yes: meta('y', 'cass', 'yes', null),
    askPending: meta('ap', 'cass', 'ask', null),
    askYes: meta('ay', 'cass', 'ask', true),
    askNo: meta('an', 'cass', 'ask', false),
    no: meta('n', 'cass', 'no', null),
    unknown: meta('u', 'cass', 'maybe', true),
  };
  //                 owner self  member agent otherD anon  strngr link
  const table: Record<string, boolean[]> = {
    yes: [true, true, true, true, true, false, false, true],
    askPending: [true, true, false, false, false, false, false, false],
    askYes: [true, true, true, true, true, false, false, true],
    askNo: [true, true, false, false, false, false, false, false],
    no: [true, true, false, false, false, false, false, false],
    unknown: [true, true, false, false, false, false, false, false],
  };
  const order = Object.keys(viewers);

  it('knows who is asking', () => {
    expect(viewers.owner).toEqual({ kind: 'owner', name: 'kohl' });
    expect(viewerOf(u('kohl'), true, cfg)).toEqual({ kind: 'member', name: 'kohl' });
    expect(viewers.self).toEqual({ kind: 'daemon', name: 'cass' });
    expect(viewers.member.kind).toBe('member');
    expect(viewers.agent.kind).toBe('member');
    expect(viewers.anonymous.kind).toBe('none');
    expect(viewers.stranger.kind).toBe('none');
    expect(roleFor(viewers.self, sessions.yes)).toBe('self');
    expect(roleFor(viewers.otherDaemon, sessions.yes)).toBe('member');
    expect(roleFor(viewers.link, sessions.yes)).toBe('member');
  });

  for (const [s, row] of Object.entries(table)) {
    it(`${s}: who may watch`, () => {
      expect(order.map((v) => mayWatch(sessions[s], viewers[v]))).toEqual(row);
    });
  }

  it('lets only Kohl and the daemon mint links, and only for a session members may see', () => {
    for (const [s, m] of Object.entries(sessions)) {
      const shareable = s === 'yes' || s === 'askYes';
      expect(mayShare(m, viewers.owner)).toBe(shareable);
      expect(mayShare(m, viewers.self)).toBe(shareable);
      for (const v of ['member', 'agent', 'otherDaemon', 'anonymous', 'stranger', 'link'])
        expect(mayShare(m, viewers[v])).toBe(false);
    }
  });

  it('never lets a private note’s text leave, for anyone', () => {
    for (const m of Object.values(sessions))
      for (const v of Object.values(viewers)) {
        const out = visibleEvents(feedFor(m.sharing), m, roleFor(v, m));
        expect(JSON.stringify(out)).not.toContain(SECRET);
        const priv = out.find((e) => e.t === 3);
        if (priv) expect(priv).toEqual({ t: 3, at: undefined, kind: 'note', private: true });
      }
  });

  it('shows pending_yes words, marked, only to Kohl and the daemon herself', () => {
    const m = sessions.askPending;
    const f = feedFor('ask');
    for (const role of ['owner', 'self'] as const) {
      const note = visibleEvents(f, m, role).find((e) => e.t === 4);
      expect(note).toMatchObject({ text: PENDING, pending_yes: true });
    }
    const member = visibleEvents(f, m, 'member');
    expect(JSON.stringify(member)).not.toContain(PENDING);
    expect(JSON.stringify(member)).not.toContain('pending_yes');
    expect(member.find((e) => e.t === 4)).toEqual({
      t: 4,
      at: undefined,
      kind: 'note',
      withheld: true,
    });
    expect(member.find((e) => e.kind === 'end')).not.toHaveProperty('summary');
    expect(visibleEvents(f, m, 'none')).toEqual([]);
  });

  it('after her yes, members get the words with no mark, and Kohl’s mark goes', () => {
    const m = sessions.askYes;
    const f = feedFor('ask');
    expect(visibleEvents(f, m, 'member').find((e) => e.t === 4)).toEqual({
      t: 4,
      kind: 'note',
      text: PENDING,
    });
    expect(visibleEvents(f, m, 'owner').find((e) => e.t === 4)).not.toHaveProperty('pending_yes');
  });

  it('after her no, Kohl still sees the words marked; nobody else sees the session', () => {
    const m = sessions.askNo;
    expect(visibleEvents(feedFor('ask'), m, 'owner').find((e) => e.t === 4)).toMatchObject({
      pending_yes: true,
    });
    expect(mayWatch(m, viewers.member)).toBe(false);
  });

  it('withholds words a member was never offered, even in a session it can see', () => {
    // A pending note in a yes session was never put to her for a yes.
    const odd = [{ t: 1, kind: 'note', text: PENDING, pending_yes: true }];
    expect(visibleEvents(odd, sessions.yes, 'member')).toEqual([
      { t: 1, at: undefined, kind: 'note', withheld: true },
    ]);
    // Redaction never drops a line, so a live cursor stays right.
    for (const m of Object.values(sessions))
      expect(visibleEvents(feedFor(m.sharing), m, 'member')).toHaveLength(5);
  });

  it('takes only ids for session ids', () => {
    for (const ok of ['a1b2c3d4e5f6', '20261224T100000-eris-df', 'x.y:z'])
      expect(REC_ID.test(ok)).toBe(true);
    for (const bad of ['', '..', 'a/../b', 'a/b', '.hidden', 'a?b', 'a b', 'x'.repeat(121)])
      expect(REC_ID.test(bad)).toBe(false);
  });
});

// ── through the real plugin loader, against a fake arcade ──────────────────

type App = Awaited<ReturnType<typeof createTestApp>>['app'];
type Db = Awaited<ReturnType<typeof createTestApp>>['db'];
let app: App;
let db: Db;
let arcade: Server;
let dir: string;
const seen: { url: string; range?: string; auth?: string }[] = [];

const VIDEO = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 256));
const recs: Record<string, ArcadeMeta> = {};
const feeds: Record<string, ArcadeEvent[]> = {};
const live: string[] = [];

function reset() {
  for (const k of Object.keys(recs)) delete recs[k];
  for (const k of Object.keys(feeds)) delete feeds[k];
  const add = (m: ArcadeMeta, term = false) => {
    recs[m.id] = term ? { ...m, video: false, frames: true } : m;
    feeds[m.id] = feedFor(m.sharing);
  };
  add(meta('eris-yes', 'eris', 'yes', null));
  add(meta('cass-ask', 'cass', 'ask', null), true);
  add(meta('cass-askyes', 'cass', 'ask', true));
  add(meta('cass-no', 'cass', 'no', null));
  live.length = 0;
  live.push('eris-live', 'cass-live');
  recs['eris-live'] = { ...meta('eris-live', 'eris', 'yes', null), ended: null };
  recs['cass-live'] = {
    ...meta('cass-live', 'cass', 'ask', null),
    ended: null,
    video: false,
    frames: true,
  };
  feeds['eris-live'] = feedFor('yes');
  feeds['cass-live'] = feedFor('ask');
}

function json(res: import('node:http').ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
}

function fakeArcade(req: IncomingMessage, res: import('node:http').ServerResponse) {
  const url = new URL(req.url ?? '/', 'http://x');
  seen.push({ url: req.url ?? '', range: req.headers.range, auth: req.headers.authorization });
  if (req.headers.authorization !== 'Bearer READER') return json(res, 401, { error: 'no' });
  const p = url.pathname.split('/').map(decodeURIComponent);
  if (url.pathname === '/rec/sessions')
    return json(res, 200, {
      sessions: Object.values(recs).filter((m) => m.ended && !live.includes(m.id)),
    });
  if (url.pathname === '/live')
    return json(res, 200, { sessions: live.map((id) => recs[id]).filter(Boolean) });
  const m = recs[p[2]];
  if (!m) return json(res, 404, { error: 'none' });
  if (p[1] === 'rec' && p.length === 3) return json(res, 200, m);
  if (p[1] === 'rec' && p[3] === 'feed') return json(res, 200, { events: feeds[m.id] });
  if (p[1] === 'rec' && p[3] === 'frames')
    return json(res, 200, { frames: [{ t: 0, screen: '@ the dungeon' }] });
  if (p[1] === 'rec' && p[3] === 'video.mp4') {
    const r = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
    if (r) {
      const a = Number(r[1]);
      const b = r[2] ? Number(r[2]) : VIDEO.length - 1;
      if (a >= VIDEO.length) {
        res.writeHead(416, { 'content-range': `bytes */${VIDEO.length}` }).end();
        return;
      }
      res
        .writeHead(206, {
          'content-type': 'video/mp4',
          'content-length': String(b - a + 1),
          'content-range': `bytes ${a}-${b}/${VIDEO.length}`,
          'accept-ranges': 'bytes',
        })
        .end(VIDEO.subarray(a, b + 1));
      return;
    }
    res
      .writeHead(200, {
        'content-type': 'video/mp4',
        'content-length': String(VIDEO.length),
        'accept-ranges': 'bytes',
      })
      .end(VIDEO);
    return;
  }
  if (p[1] === 'live' && live.includes(m.id)) {
    if (p[3] === 'screen.jpg') {
      if (m.frames) return json(res, 404, { error: 'term' });
      res.writeHead(200, { 'content-type': 'image/jpeg' }).end(Buffer.from([0xff, 0xd8, 0xff]));
      return;
    }
    if (p[3] === 'screen') return json(res, 200, { t: 5, screen: '@ live' });
    if (p[3] === 'feed') {
      const since = Number(url.searchParams.get('since') ?? 0);
      return json(res, 200, { events: feeds[m.id].slice(since), next: feeds[m.id].length });
    }
  }
  return json(res, 404, { error: 'none' });
}

beforeAll(async () => {
  reset();
  arcade = createServer(fakeArcade);
  await new Promise<void>((r) => arcade.listen(0, '127.0.0.1', () => r()));
  const port = (arcade.address() as { port: number }).port;
  dir = mkdtempSync(join(tmpdir(), 'arcade-'));
  writeFileSync(
    join(dir, 'config.json'),
    JSON.stringify({
      daemons: {
        cass: { label: 'Cass', vessel: 'http://127.0.0.1:1', token: 'c.token' },
        eris: { label: 'Eris', vessel: 'http://127.0.0.1:1', token: 'e.token' },
      },
      kohl: ['Kohl'],
      agents: ['daedalus'],
      house: ['luna'],
    }),
  );
  writeFileSync(join(dir, 'reader'), 'READER\n');
  process.env.PANEL_CONFIG_DIR = dir;
  process.env.ARCADE_URL = `http://127.0.0.1:${port}/`;
  process.env.ARCADE_READER_TOKEN_FILE = join(dir, 'reader');
  ({ app, db } = await createTestApp({ plugins: true }));
});

afterAll(async () => {
  await app.close();
  arcade.close();
  rmSync(dir, { recursive: true, force: true });
  delete process.env.PANEL_CONFIG_DIR;
  delete process.env.ARCADE_URL;
  delete process.env.ARCADE_READER_TOKEN_FILE;
});

beforeEach(async () => {
  await cleanDb(db);
  await db.execute(sql`TRUNCATE plugin_arcade_shares`);
  reset();
  seen.length = 0;
});

const call = (
  method: 'GET' | 'POST',
  url: string,
  cookie?: string,
  headers: Record<string, string> = {},
) =>
  app.inject({
    method,
    url: `/plugins/arcade${url}`,
    headers: { ...headers, ...(cookie ? { cookie } : {}) },
  });

async function users() {
  const [kohl, cass, eris, luna, stranger] = await Promise.all(
    ['kohl', 'cass', 'eris', 'luna', 'stranger'].map((n) => createTestUser(app, n)),
  );
  return {
    kohl: kohl.cookie,
    cass: cass.cookie,
    eris: eris.cookie,
    luna: luna.cookie,
    stranger: stranger.cookie,
  };
}

const ids = async (url: string, cookie: string) =>
  ((await call('GET', url, cookie)).json().sessions as { id: string }[]).map((s) => s.id).sort();

describe('arcade proxy', () => {
  it('needs a login for everything but a share link', async () => {
    for (const u of ['/sessions', '/live', '/rec/eris-yes', '/rec/eris-yes/video.mp4'])
      expect((await call('GET', u)).statusCode).toBe(401);
  });

  it('lists only the sessions each viewer may see', async () => {
    const c = await users();
    expect(await ids('/sessions', c.kohl)).toEqual([
      'cass-ask',
      'cass-askyes',
      'cass-no',
      'eris-yes',
    ]);
    expect(await ids('/sessions', c.cass)).toEqual([
      'cass-ask',
      'cass-askyes',
      'cass-no',
      'eris-yes',
    ]);
    expect(await ids('/sessions', c.eris)).toEqual(['cass-askyes', 'eris-yes']);
    expect(await ids('/sessions', c.luna)).toEqual(['cass-askyes', 'eris-yes']);
    expect(await ids('/sessions', c.stranger)).toEqual([]);
    expect(seen.every((s) => s.auth === 'Bearer READER')).toBe(true);
  });

  it('serves a session’s meta, feed and video under the same rule (a locked one looks missing)', async () => {
    const c = await users();
    for (const part of ['', '/feed', '/frames', '/video.mp4']) {
      expect((await call('GET', `/rec/cass-ask${part}`, c.luna)).statusCode).toBe(404);
      expect((await call('GET', `/rec/cass-no${part}`, c.eris)).statusCode).toBe(404);
      expect((await call('GET', `/rec/eris-yes${part}`, c.stranger)).statusCode).toBe(404);
    }
    expect((await call('GET', '/rec/cass-no', c.kohl)).json()).toMatchObject({
      role: 'owner',
      shareable: false,
      can_share: false,
    });
    expect((await call('GET', '/rec/eris-yes', c.eris)).json()).toMatchObject({
      role: 'self',
      can_share: true,
    });
    expect((await call('GET', '/rec/eris-yes', c.luna)).json()).toMatchObject({
      role: 'member',
      can_share: false,
    });
    expect((await call('GET', '/rec/nope', c.kohl)).statusCode).toBe(404);
    expect((await call('GET', '/rec/a..b', c.kohl)).statusCode).toBe(400);
  });

  it('redacts the feed per viewer: no private text ever, pending words only to Kohl and her', async () => {
    const c = await users();
    const feed = async (id: string, cookie: string) =>
      (await call('GET', `/rec/${id}/feed`, cookie)).body;
    for (const who of [c.kohl, c.cass, c.eris, c.luna])
      for (const id of ['eris-yes', 'cass-askyes', 'cass-ask', 'cass-no'])
        expect(await feed(id, who)).not.toContain(SECRET);
    expect(await feed('cass-ask', c.kohl)).toContain(PENDING);
    expect(await feed('cass-ask', c.kohl)).toContain('"pending_yes":true');
    expect(await feed('cass-ask', c.cass)).toContain('"pending_yes":true');
    const member = await feed('cass-askyes', c.luna);
    expect(member).toContain(PENDING);
    expect(member).not.toContain('pending_yes');
  });

  it('passes Range through for seeking', async () => {
    const c = await users();
    const res = await call('GET', '/rec/eris-yes/video.mp4', c.luna, { range: 'bytes=100-199' });
    expect(res.statusCode).toBe(206);
    expect(res.headers['content-range']).toBe('bytes 100-199/1000');
    expect(res.headers['content-type']).toBe('video/mp4');
    expect(res.rawPayload.equals(VIDEO.subarray(100, 200))).toBe(true);
    expect(seen.find((s) => s.url.endsWith('/video.mp4'))?.range).toBe('bytes=100-199');
    const whole = await call('GET', '/rec/eris-yes/video.mp4', c.kohl);
    expect(whole.statusCode).toBe(200);
    expect(whole.headers['accept-ranges']).toBe('bytes');
    expect(whole.rawPayload.length).toBe(1000);
    const past = await call('GET', '/rec/eris-yes/video.mp4', c.kohl, { range: 'bytes=5000-' });
    expect(past.statusCode).toBe(416);
  });

  it('shows live sessions, their screens and feeds, under the same rule', async () => {
    const c = await users();
    expect(await ids('/live', c.kohl)).toEqual(['cass-live', 'eris-live']);
    expect(await ids('/live', c.cass)).toEqual(['cass-live', 'eris-live']);
    expect(await ids('/live', c.luna)).toEqual(['eris-live']);
    expect(await ids('/live', c.stranger)).toEqual([]);

    const jpg = await call('GET', '/live/eris-live/screen.jpg', c.luna);
    expect(jpg.statusCode).toBe(200);
    expect(jpg.headers['content-type']).toBe('image/jpeg');
    expect((await call('GET', '/live/cass-live/screen', c.luna)).statusCode).toBe(404);
    expect((await call('GET', '/live/cass-live/screen', c.kohl)).json().screen).toBe('@ live');
    expect((await call('GET', '/live/cass-live/feed', c.eris)).statusCode).toBe(404);
    // A recorded session isn't live.
    expect((await call('GET', '/live/eris-yes/screen.jpg', c.kohl)).statusCode).toBe(404);

    const first = (await call('GET', '/live/cass-live/feed?since=0', c.kohl)).json();
    expect(first.next).toBe(5);
    expect(JSON.stringify(first.events)).not.toContain(SECRET);
    expect(JSON.stringify(first.events)).toContain(PENDING);
    const more = (await call('GET', '/live/cass-live/feed?since=3', c.kohl)).json();
    expect(more.events.map((e: ArcadeEvent) => e.t)).toEqual([4, 9]);
  });

  it('says so when the arcade is down or the token is missing', async () => {
    const c = await users();
    const tokenFile = process.env.ARCADE_READER_TOKEN_FILE;
    process.env.ARCADE_READER_TOKEN_FILE = join(dir, 'missing');
    expect((await call('GET', '/sessions', c.kohl)).statusCode).toBe(503);
    process.env.ARCADE_READER_TOKEN_FILE = tokenFile;
    const url = process.env.ARCADE_URL;
    process.env.ARCADE_URL = 'http://127.0.0.1:1';
    expect((await call('GET', '/sessions', c.kohl)).statusCode).toBe(502);
    process.env.ARCADE_URL = url;
  });
});

describe('arcade share links', () => {
  it('mints a link only for a shareable session, only for Kohl or her', async () => {
    const c = await users();
    expect((await call('POST', '/rec/cass-ask/shares', c.kohl)).statusCode).toBe(403);
    expect((await call('POST', '/rec/cass-no/shares', c.kohl)).statusCode).toBe(403);
    expect((await call('POST', '/rec/eris-yes/shares', c.luna)).statusCode).toBe(403);
    expect((await call('POST', '/rec/eris-yes/shares', c.cass)).statusCode).toBe(403);
    expect((await call('POST', '/rec/cass-ask/shares', c.luna)).statusCode).toBe(404);
    expect((await call('POST', '/rec/eris-yes/shares', c.stranger)).statusCode).toBe(404);
    expect((await call('POST', '/rec/eris-yes/shares', c.eris)).statusCode).toBe(201);
    expect((await call('POST', '/rec/cass-askyes/shares', c.cass)).statusCode).toBe(201);
    const made = await call('POST', '/rec/eris-yes/shares', c.kohl);
    expect(made.statusCode).toBe(201);
    expect(made.json().path).toMatch(/^\/s\/[A-Za-z0-9_-]{32}$/);
    // The token is never stored, only its hash.
    const token = made.json().path.slice(3);
    const rows = (await db.execute(
      sql`SELECT token_hash FROM plugin_arcade_shares`,
    )) as unknown as { token_hash: string }[];
    expect(rows.some((r) => r.token_hash.includes(token))).toBe(false);
  });

  it('opens a read-only replay for anyone holding it, as a member sees it', async () => {
    const c = await users();
    const { path, id } = (await call('POST', '/rec/cass-askyes/shares', c.kohl)).json();
    const page = await call('GET', path);
    expect(page.statusCode).toBe(200);
    expect(page.headers['content-type']).toContain('text/html');
    expect(page.headers['x-frame-options']).toBeUndefined();
    expect(page.headers['referrer-policy']).toBe('no-referrer');
    expect(page.headers['content-security-policy']).toContain("script-src 'self'");
    expect(page.body).toContain('Cass plays Dwarf Fortress');
    expect(page.body).toContain('../share-player.js');
    const player = await call('GET', '/share-player.js');
    expect(player.statusCode).toBe(200);
    expect(player.headers['content-type']).toContain('javascript');

    const feed = (await call('GET', `${path}/feed`)).body;
    expect(feed).not.toContain(SECRET);
    expect(feed).not.toContain('pending_yes');
    expect(feed).toContain(PENDING);
    const m = (await call('GET', `${path}/meta`)).json();
    expect(m).toMatchObject({ id: 'cass-askyes', daemon: 'cass', video: true });
    expect(m).not.toHaveProperty('sharing');
    const v = await call('GET', `${path}/video.mp4`, undefined, { range: 'bytes=0-9' });
    expect(v.statusCode).toBe(206);
    expect(v.rawPayload.length).toBe(10);

    // A link opens nothing else: not the app's routes, not another session.
    expect((await call('GET', '/rec/cass-askyes')).statusCode).toBe(401);
    expect((await call('GET', `${path}x`)).statusCode).toBe(404);

    const shares = (await call('GET', '/rec/cass-askyes/shares', c.kohl)).json().shares;
    expect(shares).toEqual([expect.objectContaining({ id, opened: 1, revokedAt: null })]);
    expect((await call('GET', '/rec/cass-askyes/shares', c.luna)).statusCode).toBe(403);
    expect((await call('GET', '/rec/cass-askyes/shares', c.cass)).statusCode).toBe(200);
  });

  it('is revocable, by Kohl or her; nobody else', async () => {
    const c = await users();
    const a = (await call('POST', '/rec/eris-yes/shares', c.kohl)).json();
    expect((await call('POST', `/shares/${a.id}/revoke`, c.luna)).statusCode).toBe(404);
    expect((await call('POST', `/shares/${a.id}/revoke`, c.cass)).statusCode).toBe(404);
    expect((await call('GET', a.path)).statusCode).toBe(200);
    expect((await call('POST', `/shares/${a.id}/revoke`, c.eris)).statusCode).toBe(200);
    for (const part of ['', '/meta', '/feed', '/video.mp4'])
      expect((await call('GET', `${a.path}${part}`)).statusCode).toBe(404);
    const b = (await call('POST', '/rec/eris-yes/shares', c.eris)).json();
    expect((await call('POST', `/shares/${b.id}/revoke`, c.kohl)).statusCode).toBe(200);
    expect((await call('GET', b.path)).statusCode).toBe(404);
    expect((await call('POST', '/shares/not-a-uuid/revoke', c.kohl)).statusCode).toBe(404);
  });

  it('stops working if the session stops being shareable', async () => {
    const c = await users();
    const a = (await call('POST', '/rec/cass-askyes/shares', c.kohl)).json();
    expect((await call('GET', `${a.path}/feed`)).statusCode).toBe(200);
    recs['cass-askyes'] = { ...recs['cass-askyes'], share_ok: false };
    for (const part of ['', '/meta', '/feed', '/frames', '/video.mp4'])
      expect((await call('GET', `${a.path}${part}`)).statusCode).toBe(404);
  });
});
