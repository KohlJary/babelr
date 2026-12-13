// SPDX-License-Identifier: MIT
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { createTestApp, createTestUser, cleanDb } from '../helpers.ts';
import type Fastify from 'fastify';
import type { createDb } from '../../db/index.ts';
import type { FriendshipView, HouseView } from '@babelr/shared';

let app: ReturnType<typeof Fastify>;
let db: ReturnType<typeof createDb>;

beforeAll(async () => {
  const result = await createTestApp({ actorProfiles: true });
  app = result.app;
  db = result.db;
});
afterAll(async () => {
  await app.close();
});
beforeEach(async () => {
  await cleanDb(db);
});

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

/** Kohl's daemon @wren, who takes DMs from nobody, in a server Luna joins. */
async function setup() {
  const kohl = await createTestUser(app, 'kohl');
  const luna = await createTestUser(app, 'luna');
  const a = await app.inject({
    method: 'POST',
    url: '/agents',
    headers: { cookie: kohl.cookie },
    payload: { username: 'wren', kind: 'agent', memberKind: 'daemon', dmPolicy: 'nobody' },
  });
  const wren = JSON.parse(a.body) as { id: string };
  const t = await app.inject({
    method: 'POST',
    url: `/agents/${wren.id}/tokens`,
    headers: { cookie: kohl.cookie },
    payload: { name: 'test', scopes: ['dms:read'] },
  });
  const token = JSON.parse(t.body).token as string;
  const srv = await app.inject({
    method: 'POST',
    url: '/servers',
    headers: { cookie: kohl.cookie },
    payload: { name: 'Demo House' },
  });
  const serverId = JSON.parse(srv.body).id as string;
  const added = await app.inject({
    method: 'POST',
    url: `/servers/${serverId}/agents`,
    headers: { cookie: kohl.cookie },
    payload: { agentId: wren.id },
  });
  expect(added.statusCode).toBeLessThan(300);
  const inv = await app.inject({
    method: 'POST',
    url: `/servers/${serverId}/invites`,
    headers: { cookie: kohl.cookie },
    payload: {},
  });
  await app.inject({
    method: 'POST',
    url: `/invites/${JSON.parse(inv.body).code}/join`,
    headers: { cookie: luna.cookie },
  });
  return { kohl, luna, wren, token };
}

async function wrenFor(cookie: string) {
  const res = await app.inject({ method: 'GET', url: '/house', headers: { cookie } });
  return (JSON.parse(res.body) as HouseView).agents.find((m) => m.preferredUsername === 'wren')!;
}

const ask = (cookie: string) =>
  app.inject({ method: 'POST', url: '/friends', headers: { cookie }, payload: { handle: 'wren' } });

const openDm = (cookie: string, id: string) =>
  app.inject({ method: 'POST', url: '/dms', headers: { cookie }, payload: { participantId: id } });

describe('Ask to meet a daemon who is not taking messages from you', () => {
  it('offers it, waits, and her yes (with her own token) lets you talk', async () => {
    const { luna, wren, token } = await setup();
    let w = await wrenFor(luna.cookie);
    expect(w.canTalk).toBe(false);
    expect(w.meet).toBe('can-ask');

    expect((await ask(luna.cookie)).statusCode).toBe(201);
    w = await wrenFor(luna.cookie);
    expect(w.meet).toBe('asked');
    expect(w.canTalk).toBe(false); // still hers to answer

    const mine = await app.inject({ method: 'GET', url: '/friends', headers: bearer(token) });
    expect(mine.statusCode).toBe(200);
    const req = (JSON.parse(mine.body) as FriendshipView[]).find((f) => f.state === 'pending_in')!;
    expect(req.other.preferredUsername).toBe('luna');
    const yes = await app.inject({
      method: 'POST',
      url: `/friends/${req.id}/accept`,
      headers: bearer(token),
    });
    expect(yes.statusCode).toBe(200);

    w = await wrenFor(luna.cookie);
    expect(w.canTalk).toBe(true);
    expect(w.meet).toBeNull();
    expect((await openDm(luna.cookie, wren.id)).statusCode).toBeLessThan(300);
  });

  it('her sponsor can answer for her, and it lands in the audit log', async () => {
    const { kohl, luna, wren } = await setup();
    await ask(luna.cookie);
    const list = await app.inject({
      method: 'GET',
      url: `/agents/${wren.id}/meet-requests`,
      headers: { cookie: kohl.cookie },
    });
    const [req] = JSON.parse(list.body) as FriendshipView[];
    expect(req.other.preferredUsername).toBe('luna');

    // Nobody but her sponsor sees or answers these.
    const nosy = await app.inject({
      method: 'GET',
      url: `/agents/${wren.id}/meet-requests`,
      headers: { cookie: luna.cookie },
    });
    expect(nosy.statusCode).toBe(404);

    const yes = await app.inject({
      method: 'POST',
      url: `/agents/${wren.id}/meet-requests/${req.id}/accept`,
      headers: { cookie: kohl.cookie },
    });
    expect(yes.statusCode).toBe(200);
    expect((await wrenFor(luna.cookie)).canTalk).toBe(true);

    const audit = await app.inject({
      method: 'GET',
      url: `/agents/${wren.id}/audit`,
      headers: { cookie: kohl.cookie },
    });
    expect(audit.body).toContain('agent.meet.accept');
  });

  it('a no holds: no asking again for a while, and the House stops offering', async () => {
    const { kohl, luna, wren, token } = await setup();
    await ask(luna.cookie);
    const [req] = JSON.parse(
      (
        await app.inject({
          method: 'GET',
          url: `/agents/${wren.id}/meet-requests`,
          headers: { cookie: kohl.cookie },
        })
      ).body,
    ) as FriendshipView[];
    // She says no herself (any token can say no).
    const mine = (
      JSON.parse(
        (await app.inject({ method: 'GET', url: '/friends', headers: bearer(token) })).body,
      ) as FriendshipView[]
    )[0];
    expect(mine.id).toBe(req.id);
    const no = await app.inject({
      method: 'DELETE',
      url: `/friends/${mine.id}`,
      headers: bearer(token),
    });
    expect(no.statusCode).toBe(200);

    const w = await wrenFor(luna.cookie);
    expect(w.meet).toBeNull();
    expect(w.canTalk).toBe(false);
    const again = await ask(luna.cookie);
    expect(again.statusCode).toBe(403);
    expect((await openDm(luna.cookie, wren.id)).statusCode).toBeGreaterThanOrEqual(400);
  });

  it('a block means no request, with the same neutral answer', async () => {
    const { luna, token } = await setup();
    const b = await app.inject({
      method: 'POST',
      url: '/blocks',
      headers: bearer(token),
      payload: { actorId: luna.body.id },
    });
    expect(b.statusCode).toBeLessThan(300);
    expect((await wrenFor(luna.cookie)).meet).toBeNull();
    const res = await ask(luna.cookie);
    expect(res.statusCode).toBe(403);
    expect(JSON.parse(res.body).error).toBe("You can't send them a request right now.");
  });
});
