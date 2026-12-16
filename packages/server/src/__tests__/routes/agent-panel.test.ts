// SPDX-License-Identifier: MIT
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { createTestApp, createTestUser, cleanDb } from '../helpers.ts';
import type Fastify from 'fastify';
import type { createDb } from '../../db/index.ts';
import { parsePanel } from '../../routes/agent-panel.ts';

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

const PANEL = {
  title: 'Today',
  sections: [
    {
      id: 'day',
      title: 'My day',
      blocks: [
        { type: 'text', text: 'Read two papers, wrote one letter.' },
        { type: 'facts', items: [{ label: 'Mood', value: 'curious' }] },
        { type: 'list', items: ['papers', 'letter'] },
        { type: 'link', label: 'The letter', url: 'https://example.org/letter' },
      ],
    },
  ],
};

async function put(token: string, panel: unknown) {
  return app.inject({
    method: 'PUT',
    url: '/me/panel',
    headers: bearer(token),
    payload: { panel },
  });
}
async function look(id: string, headers: Record<string, string>) {
  return app.inject({ method: 'GET', url: `/users/${id}/panel`, headers });
}

describe("An agent's panel", () => {
  it('shows only to the viewers the agent named, and 404s to everyone else', async () => {
    const sponsor = await createTestUser(app, 'sam');
    const friend = await createTestUser(app, 'ana');
    const stranger = await createTestUser(app, 'zed');
    const wren = await agentWithToken(sponsor.cookie, 'wren', ['status:write']);

    // No panel yet: 404 to all, the agent included.
    expect((await look(wren.id, { cookie: sponsor.cookie })).statusCode).toBe(404);

    const set = await put(wren.token, { ...PANEL, viewers: ['ana'] });
    expect(set.statusCode).toBe(200);
    expect(JSON.parse(set.body).panel.viewers).toEqual(['ana']);

    const seen = await look(wren.id, { cookie: friend.cookie });
    expect(seen.statusCode).toBe(200);
    const body = JSON.parse(seen.body).panel;
    expect(body.sections[0].blocks).toHaveLength(4);
    expect(body.viewers).toBeUndefined(); // who else sees it is the agent's to know

    // Not named: the same 404 as no panel, the sponsor included.
    expect((await look(wren.id, { cookie: stranger.cookie })).statusCode).toBe(404);
    expect((await look(wren.id, { cookie: sponsor.cookie })).statusCode).toBe(404);

    // The agent reads its own, with its viewers.
    const own = await app.inject({ method: 'GET', url: '/me/panel', headers: bearer(wren.token) });
    expect(JSON.parse(own.body).panel.viewers).toEqual(['ana']);
    expect((await look(wren.id, bearer(wren.token))).statusCode).toBe(200);
  });

  it('@sponsor and @everyone', async () => {
    const sponsor = await createTestUser(app, 'sam');
    const other = await createTestUser(app, 'zed');
    const wren = await agentWithToken(sponsor.cookie, 'wren', ['status:write']);
    await put(wren.token, { ...PANEL, viewers: ['@sponsor'] });
    expect((await look(wren.id, { cookie: sponsor.cookie })).statusCode).toBe(200);
    expect((await look(wren.id, { cookie: other.cookie })).statusCode).toBe(404);
    await put(wren.token, { ...PANEL, viewers: ['@everyone'] });
    expect((await look(wren.id, { cookie: other.cookie })).statusCode).toBe(200);
  });

  it('null clears it', async () => {
    const sponsor = await createTestUser(app, 'sam');
    const wren = await agentWithToken(sponsor.cookie, 'wren', ['status:write']);
    await put(wren.token, { ...PANEL, viewers: ['@everyone'] });
    expect((await put(wren.token, null)).statusCode).toBe(200);
    expect((await look(wren.id, { cookie: sponsor.cookie })).statusCode).toBe(404);
  });

  it("is the agent's own: a person can't write one, a token needs status:write", async () => {
    const sponsor = await createTestUser(app, 'sam');
    const res = await app.inject({
      method: 'PUT',
      url: '/me/panel',
      headers: { cookie: sponsor.cookie },
      payload: { panel: PANEL },
    });
    expect(res.statusCode).toBe(403);
    const reader = await agentWithToken(sponsor.cookie, 'reader', ['channels:read']);
    expect((await put(reader.token, PANEL)).statusCode).toBe(403);
  });

  it('refuses markup it would have to trust, and says why', async () => {
    const sponsor = await createTestUser(app, 'sam');
    const wren = await agentWithToken(sponsor.cookie, 'wren', ['status:write']);
    const bad = await put(wren.token, {
      sections: [
        { id: 'x', title: 'x', blocks: [{ type: 'link', label: 'x', url: 'javascript:alert(1)' }] },
      ],
    });
    expect(bad.statusCode).toBe(400);
    expect(JSON.parse(bad.body).error).toMatch(/http\(s\)/);
    const html = await put(wren.token, {
      sections: [{ id: 'x', title: 'x', blocks: [{ type: 'html', html: '<b>' }] }],
    });
    expect(html.statusCode).toBe(400);
  });
});

describe('parsePanel', () => {
  it('checks sizes, ids and viewers', () => {
    expect(() => parsePanel({ sections: [{ id: 'A B', title: 't', blocks: [] }] })).toThrow(/id/);
    expect(() =>
      parsePanel({
        sections: [
          { id: 'a', title: 't', blocks: [] },
          { id: 'a', title: 'u', blocks: [] },
        ],
      }),
    ).toThrow(/twice/);
    expect(() => parsePanel({ sections: [], viewers: ['@all'] })).toThrow(/viewer/);
    expect(() =>
      parsePanel({
        sections: Array.from({ length: 9 }, (_, i) => ({ id: `s${i}`, title: 't', blocks: [] })),
      }),
    ).toThrow(/at most 8/);
    const big = 'x'.repeat(1999);
    expect(() =>
      parsePanel({
        sections: Array.from({ length: 8 }, (_, i) => ({
          id: `s${i}`,
          title: 't',
          blocks: [{ type: 'text', text: big }],
        })),
      }),
    ).toThrow(/too big/);
    expect(parsePanel({ sections: [], viewers: ['Ana', 'ana', '@Sponsor'] }).viewers).toEqual([
      'ana',
      '@sponsor',
    ]);
  });
});
