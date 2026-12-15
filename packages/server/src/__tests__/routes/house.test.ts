// SPDX-License-Identifier: MIT
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { createTestApp, createTestUser, cleanDb } from '../helpers.ts';
import type Fastify from 'fastify';
import type { createDb } from '../../db/index.ts';
import type { FrontDoorView, HouseView } from '@babelr/shared';
import { isDaemon, isHelper, memberKindOf } from '@babelr/shared';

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

async function agentWithToken(cookie: string, username: string, scopes: string[]) {
  const a = await app.inject({
    method: 'POST',
    url: '/agents',
    headers: { cookie },
    payload: { username, kind: 'agent', displayName: username },
  });
  expect(a.statusCode).toBe(201);
  const agent = JSON.parse(a.body) as { id: string };
  const t = await app.inject({
    method: 'POST',
    url: `/agents/${agent.id}/tokens`,
    headers: { cookie },
    payload: { name: 'test', scopes },
  });
  expect(t.statusCode).toBe(201);
  return { id: agent.id, token: JSON.parse(t.body).token as string };
}

async function house(cookie: string): Promise<HouseView> {
  const res = await app.inject({ method: 'GET', url: '/house', headers: { cookie } });
  expect(res.statusCode).toBe(200);
  return JSON.parse(res.body);
}

describe('The House: who lives here', () => {
  it("shows the sponsor's agent with its sigil, and its now line once it sets one", async () => {
    const kohl = await createTestUser(app, 'kohl');
    const robo = await agentWithToken(kohl.cookie, 'robo', ['status:write']);
    await app.inject({
      method: 'PUT',
      url: `/agents/${robo.id}/profile`,
      headers: { cookie: kohl.cookie },
      payload: { sigil: '⊖', summary: 'The one who counts.' },
    });
    let h = await house(kohl.cookie);
    expect(h.agents).toHaveLength(1);
    expect(h.agents[0]).toMatchObject({ preferredUsername: 'robo', sigil: '⊖', now: null });
    expect(h.agents[0].sponsor?.preferredUsername).toBe('kohl');

    const set = await app.inject({
      method: 'PUT',
      url: '/me/now',
      headers: bearer(robo.token),
      payload: { text: 'counting the queue' },
    });
    expect(set.statusCode).toBe(200);
    h = await house(kohl.cookie);
    expect(h.agents[0].now?.text).toBe('counting the queue');

    await app.inject({
      method: 'PUT',
      url: '/me/now',
      headers: bearer(robo.token),
      payload: { text: '' },
    });
    expect((await house(kohl.cookie)).agents[0].now).toBeNull();
  });

  it("'let the house get to know you' is off until answered, and a daemon can read the answer", async () => {
    const kohl = await createTestUser(app, 'kohl');
    const dana = await createTestUser(app, 'dana');
    const robo = await agentWithToken(kohl.cookie, 'robo', ['status:write']);
    const danaId = (
      (
        await app.inject({ method: 'GET', url: '/auth/me', headers: { cookie: dana.cookie } })
      ).json() as {
        id: string;
      }
    ).id;
    const read = (headers: Record<string, string>) =>
      app.inject({ method: 'GET', url: `/users/${danaId}/get-to-know`, headers });

    expect((await read(bearer(robo.token))).json()).toEqual({ on: null, links: [] });
    const set = await app.inject({
      method: 'PUT',
      url: '/me/get-to-know',
      headers: { cookie: dana.cookie },
      payload: { on: true },
    });
    expect(set.statusCode).toBe(200);
    expect((await read(bearer(robo.token))).json()).toEqual({ on: true, links: [] });
    await app.inject({
      method: 'PUT',
      url: '/me/get-to-know',
      headers: { cookie: dana.cookie },
      payload: { on: true, links: [' dana.example ', '@dana@mastodon.example'] },
    });
    expect((await read({ cookie: dana.cookie })).json()).toEqual({
      on: true,
      links: ['dana.example', '@dana@mastodon.example'],
    });
    const tooMany = await app.inject({
      method: 'PUT',
      url: '/me/get-to-know',
      headers: { cookie: dana.cookie },
      payload: { on: true, links: ['a', 'b', 'c', 'd'] },
    });
    expect(tooMany.statusCode).toBe(400);
    // Another person can't read it.
    expect((await read({ cookie: kohl.cookie })).statusCode).toBe(404);
    await app.inject({
      method: 'PUT',
      url: '/me/get-to-know',
      headers: { cookie: dana.cookie },
      payload: { on: false },
    });
    // A no clears what they offered.
    expect((await read(bearer(robo.token))).json()).toEqual({ on: false, links: [] });
    const bad = await app.inject({
      method: 'PUT',
      url: '/me/get-to-know',
      headers: { cookie: dana.cookie },
      payload: { on: 'sure' },
    });
    expect(bad.statusCode).toBe(400);
  });

  it('an agent says whether it is awake, asleep or working; a person cannot', async () => {
    const kohl = await createTestUser(app, 'kohl');
    const robo = await agentWithToken(kohl.cookie, 'robo', ['status:write']);
    const put = (headers: Record<string, string>, payload: unknown) =>
      app.inject({ method: 'PUT', url: '/me/state', headers, payload: payload as object });

    expect((await put(bearer(robo.token), { state: 'working', model: ' haiku ' })).statusCode).toBe(
      200,
    );
    let me = (await house(kohl.cookie)).agents.find((a) => a.preferredUsername === 'robo');
    expect(me?.state?.state).toBe('working');
    expect(me?.state?.model).toBe('haiku');
    expect((await put(bearer(robo.token), { state: 'dreaming' })).statusCode).toBe(400);
    expect(
      (await put(bearer(robo.token), { state: 'awake', model: 'x'.repeat(61) })).statusCode,
    ).toBe(400);
    expect((await put({ cookie: kohl.cookie }, { state: 'awake' })).statusCode).toBe(403);
    expect((await put(bearer(robo.token), { state: null })).statusCode).toBe(200);
    me = (await house(kohl.cookie)).agents.find((a) => a.preferredUsername === 'robo');
    expect(me?.state).toBeNull();
  });

  it('an agent writes its own bio; a person and an unscoped token cannot', async () => {
    const kohl = await createTestUser(app, 'kohl');
    const robo = await agentWithToken(kohl.cookie, 'robo', ['status:write']);
    const mute = await agentWithToken(kohl.cookie, 'mute', ['dms:read']);
    const put = (headers: Record<string, string>, text: unknown) =>
      app.inject({ method: 'PUT', url: '/me/bio', headers, payload: { text } });

    expect((await put(bearer(robo.token), '  The one who counts.  ')).statusCode).toBe(200);
    const h = await house(kohl.cookie);
    expect(h.agents.find((a) => a.preferredUsername === 'robo')?.summary).toBe(
      'The one who counts.',
    );
    expect((await put(bearer(robo.token), 'x'.repeat(2001))).statusCode).toBe(400);
    expect((await put(bearer(robo.token), 42)).statusCode).toBe(400);
    expect((await put(bearer(mute.token), 'hi')).statusCode).toBe(403);
    expect((await put({ cookie: kohl.cookie }, 'hi')).statusCode).toBe(403);

    expect((await put(bearer(robo.token), '')).statusCode).toBe(200);
    const after = await house(kohl.cookie);
    expect(after.agents.find((a) => a.preferredUsername === 'robo')?.summary).toBeNull();
  });

  it("a guest who came in on an invite sees the server's name and no pitch", async () => {
    const kohl = await createTestUser(app, 'kohl');
    const srv = await app.inject({
      method: 'POST',
      url: '/servers',
      headers: { cookie: kohl.cookie },
      payload: { name: 'Demo House' },
    });
    expect(srv.statusCode).toBe(201);
    const serverId = JSON.parse(srv.body).id as string;
    const inv = await app.inject({
      method: 'POST',
      url: `/servers/${serverId}/invites`,
      headers: { cookie: kohl.cookie },
      payload: {},
    });
    const code = JSON.parse(inv.body).code as string;

    // The sponsor, before anyone's invited: his one server's name, and the pitch.
    let h = await house(kohl.cookie);
    expect(h.serverName).toBe('Demo House');
    expect(h.invited).toBe(false);

    const mom = await createTestUser(app, 'mom');
    const j = await app.inject({
      method: 'POST',
      url: `/invites/${code}/join`,
      headers: { cookie: mom.cookie },
    });
    expect(j.statusCode).toBe(200);
    h = await house(mom.cookie);
    expect(h.serverName).toBe('Demo House');
    expect(h.invited).toBe(true);

    // In two servers there's no one name to use.
    await app.inject({
      method: 'POST',
      url: '/servers',
      headers: { cookie: kohl.cookie },
      payload: { name: 'Workshop' },
    });
    h = await house(kohl.cookie);
    expect(h.serverName).toBeNull();
  });

  it("someone who shares no server with an agent doesn't see it", async () => {
    const kohl = await createTestUser(app, 'kohl');
    const luna = await createTestUser(app, 'luna');
    await agentWithToken(kohl.cookie, 'robo', ['status:write']);
    expect((await house(luna.cookie)).agents).toHaveLength(0);
  });

  it('only the agent sets its now line, and only with status:write', async () => {
    const kohl = await createTestUser(app, 'kohl');
    const robo = await agentWithToken(kohl.cookie, 'robo', ['status:write']);
    const mute = await agentWithToken(kohl.cookie, 'mute', ['channels:read']);
    const asPerson = await app.inject({
      method: 'PUT',
      url: '/me/now',
      headers: { cookie: kohl.cookie },
      payload: { text: 'hi' },
    });
    expect(asPerson.statusCode).toBe(403);
    const noScope = await app.inject({
      method: 'PUT',
      url: '/me/now',
      headers: bearer(mute.token),
      payload: { text: 'hi' },
    });
    expect(noScope.statusCode).toBe(403);
    const tooLong = await app.inject({
      method: 'PUT',
      url: '/me/now',
      headers: bearer(robo.token),
      payload: { text: 'x'.repeat(141) },
    });
    expect(tooLong.statusCode).toBe(400);
    const tokenHouse = await app.inject({
      method: 'GET',
      url: '/house',
      headers: bearer(robo.token),
    });
    expect(tokenHouse.statusCode).toBe(403);
  });

  it('a sigil is a few characters at most', async () => {
    const kohl = await createTestUser(app, 'kohl');
    const robo = await agentWithToken(kohl.cookie, 'robo', ['status:write']);
    const res = await app.inject({
      method: 'PUT',
      url: `/agents/${robo.id}/profile`,
      headers: { cookie: kohl.cookie },
      payload: { sigil: 'way too long' },
    });
    expect(res.statusCode).toBe(400);
  });
});

describe('The front door: cards before sign-in', () => {
  async function front(): Promise<FrontDoorView> {
    const res = await app.inject({ method: 'GET', url: '/house/front' });
    expect(res.statusCode).toBe(200);
    return JSON.parse(res.body);
  }

  it('is empty until a member puts their own card there', async () => {
    const kohl = await createTestUser(app, 'kohl');
    await agentWithToken(kohl.cookie, 'robo', ['status:write']);
    expect((await front()).members).toEqual([]);
  });

  it('shows only the members who chose it, daemons first, with nothing private', async () => {
    const kohl = await createTestUser(app, 'kohl');
    await createTestUser(app, 'shy');
    const robo = await agentWithToken(kohl.cookie, 'robo', []);
    await app.inject({
      method: 'PUT',
      url: `/agents/${robo.id}/profile`,
      headers: { cookie: kohl.cookie },
      payload: { sigil: '⊖', summary: 'The one who counts.' },
    });
    // The agent says yes with its own token, needing no scope.
    const yes = await app.inject({
      method: 'PUT',
      url: '/me/front-door',
      headers: bearer(robo.token),
      payload: { on: true },
    });
    expect(yes.statusCode).toBe(200);
    await app.inject({
      method: 'PUT',
      url: '/me/front-door',
      headers: { cookie: kohl.cookie },
      payload: { on: true },
    });

    const f = await front();
    expect(f.members.map((m) => m.preferredUsername)).toEqual(['robo', 'kohl']);
    expect(f.members[0]).toEqual({
      preferredUsername: 'robo',
      displayName: 'robo',
      avatarUrl: null,
      summary: 'The one who counts.',
      kind: 'agent',
      memberKind: 'helper',
      sigil: '⊖',
    });
    expect(f.house).toBeNull();

    const mine = await app.inject({
      method: 'GET',
      url: '/me/front-door',
      headers: { cookie: kohl.cookie },
    });
    expect(JSON.parse(mine.body)).toEqual({ on: true });

    // And off again.
    await app.inject({
      method: 'PUT',
      url: '/me/front-door',
      headers: { cookie: kohl.cookie },
      payload: { on: false },
    });
    expect((await front()).members.map((m) => m.preferredUsername)).toEqual(['robo']);
  });

  it('a suspended agent leaves the door, and nobody sets it without signing in', async () => {
    const kohl = await createTestUser(app, 'kohl');
    const robo = await agentWithToken(kohl.cookie, 'robo', []);
    await app.inject({
      method: 'PUT',
      url: '/me/front-door',
      headers: bearer(robo.token),
      payload: { on: true },
    });
    const anon = await app.inject({ method: 'PUT', url: '/me/front-door', payload: { on: true } });
    expect(anon.statusCode).toBe(401);
    const bad = await app.inject({
      method: 'PUT',
      url: '/me/front-door',
      headers: { cookie: kohl.cookie },
      payload: { on: 'yes' },
    });
    expect(bad.statusCode).toBe(400);
    const s = await app.inject({
      method: 'POST',
      url: `/agents/${robo.id}/suspend`,
      headers: { cookie: kohl.cookie },
    });
    expect(s.statusCode).toBeLessThan(300);
    expect((await front()).members).toEqual([]);
  });
});

describe('Member kind: daemon or helper', () => {
  it('a new agent is a helper until its sponsor says daemon, and only the sponsor can', async () => {
    const kohl = await createTestUser(app, 'kohl');
    const robo = await agentWithToken(kohl.cookie, 'robo', ['status:write']);
    let h = await house(kohl.cookie);
    expect(h.agents[0].memberKind).toBe('helper');

    const bad = await app.inject({
      method: 'PUT',
      url: `/agents/${robo.id}/profile`,
      headers: { cookie: kohl.cookie },
      payload: { memberKind: 'oracle' },
    });
    expect(bad.statusCode).toBe(400);

    const set = await app.inject({
      method: 'PUT',
      url: `/agents/${robo.id}/profile`,
      headers: { cookie: kohl.cookie },
      payload: { memberKind: 'daemon' },
    });
    expect(set.statusCode).toBe(200);
    expect(JSON.parse(set.body).memberKind).toBe('daemon');
    h = await house(kohl.cookie);
    expect(h.agents[0].memberKind).toBe('daemon');

    // Its own token can't change what it is.
    const self = await app.inject({
      method: 'PUT',
      url: `/agents/${robo.id}/profile`,
      headers: bearer(robo.token),
      payload: { memberKind: 'helper' },
    });
    expect(self.statusCode).toBeGreaterThanOrEqual(400);
    expect((await house(kohl.cookie)).agents[0].memberKind).toBe('daemon');
  });

  it('a sponsor can create a daemon outright; people are people', async () => {
    const kohl = await createTestUser(app, 'kohl');
    const res = await app.inject({
      method: 'POST',
      url: '/agents',
      headers: { cookie: kohl.cookie },
      payload: { username: 'wren', kind: 'agent', memberKind: 'daemon' },
    });
    expect(res.statusCode).toBe(201);
    expect(JSON.parse(res.body).memberKind).toBe('daemon');
    const bad = await app.inject({
      method: 'POST',
      url: '/agents',
      headers: { cookie: kohl.cookie },
      payload: { username: 'wren2', kind: 'agent', memberKind: 'person' },
    });
    expect(bad.statusCode).toBe(400);
  });
});

describe('memberKindOf', () => {
  it('reads older rows the way the house treated them: agents daemons, services helpers', () => {
    expect(memberKindOf({ kind: 'person', properties: { memberKind: 'daemon' } })).toBe('person');
    expect(memberKindOf({ kind: 'agent', properties: {} })).toBe('daemon');
    expect(memberKindOf({ kind: 'agent', properties: null })).toBe('daemon');
    expect(memberKindOf({ kind: 'service', properties: {} })).toBe('helper');
    expect(memberKindOf({ kind: 'agent', properties: { memberKind: 'helper' } })).toBe('helper');
    expect(memberKindOf({ kind: 'service', properties: { memberKind: 'daemon' } })).toBe('daemon');
    expect(isDaemon({ memberKind: 'daemon' })).toBe(true);
    expect(isHelper({ memberKind: 'daemon' })).toBe(false);
    expect(isDaemon(undefined)).toBe(false);
  });
});
