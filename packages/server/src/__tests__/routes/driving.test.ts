// SPDX-License-Identifier: MIT
/**
 * Driving: the house car app says when the phone is connected to the car.
 * The person sets it with their session; they and the agents they sponsor
 * read it; nobody else does. Stale reports count as not driving.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { createTestApp, createTestUser, cleanDb } from '../helpers.ts';
import type Fastify from 'fastify';
import type { createDb } from '../../db/index.ts';
import { drivingView, DRIVING_TTL_MS } from '../../routes/auth.ts';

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

async function agentOf(cookie: string, username: string) {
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
    payload: { name: 'test', scopes: ['dms:read'] },
  });
  expect(t.statusCode).toBe(201);
  return { id: agent.id, auth: { authorization: `Bearer ${JSON.parse(t.body).token}` } };
}

const put = (cookie: string, payload: object) =>
  app.inject({ method: 'PUT', url: '/auth/driving', headers: { cookie }, payload });
const get = (headers: Record<string, string>, userId: string) =>
  app.inject({ method: 'GET', url: `/users/${userId}/driving`, headers });

describe('driving', () => {
  it('the person sets it and reads it back; since holds across refreshes', async () => {
    const kohl = await createTestUser(app, 'kohl');
    const id = kohl.body.id as string;
    expect(JSON.parse((await get({ cookie: kohl.cookie }, id)).body).driving).toBe(false);
    const on = await put(kohl.cookie, { driving: true });
    expect(on.statusCode).toBe(200);
    const since = JSON.parse(on.body).since;
    await put(kohl.cookie, { driving: true }); // the app's refresh
    const read = JSON.parse((await get({ cookie: kohl.cookie }, id)).body);
    expect(read).toMatchObject({ driving: true, since });
    await put(kohl.cookie, { driving: false });
    expect(JSON.parse((await get({ cookie: kohl.cookie }, id)).body).driving).toBe(false);
  });

  it('refuses anything but a boolean', async () => {
    const kohl = await createTestUser(app, 'kohl');
    expect((await put(kohl.cookie, { driving: 'yes' })).statusCode).toBe(400);
    expect((await put(kohl.cookie, {})).statusCode).toBe(400);
  });

  it("their agents read it; someone else's agent and other people don't", async () => {
    const kohl = await createTestUser(app, 'kohl');
    const other = await createTestUser(app, 'other');
    const robo = await agentOf(kohl.cookie, 'robo');
    const stranger = await agentOf(other.cookie, 'stranger');
    const id = kohl.body.id as string;
    await put(kohl.cookie, { driving: true });
    const mine = await get(robo.auth, id);
    expect(mine.statusCode).toBe(200);
    expect(JSON.parse(mine.body).driving).toBe(true);
    expect((await get(stranger.auth, id)).statusCode).toBe(404);
    expect((await get({ cookie: other.cookie }, id)).statusCode).toBe(404);
  });

  it('an agent token cannot set it', async () => {
    const kohl = await createTestUser(app, 'kohl');
    const robo = await agentOf(kohl.cookie, 'robo');
    const res = await app.inject({
      method: 'PUT',
      url: '/auth/driving',
      headers: robo.auth,
      payload: { driving: true },
    });
    expect(res.statusCode).toBe(403);
  });

  it('a report older than the TTL counts as not driving', () => {
    const at = new Date(0).toISOString();
    expect(drivingView({ on: true, since: at, at }, DRIVING_TTL_MS - 1).driving).toBe(true);
    expect(drivingView({ on: true, since: at, at }, DRIVING_TTL_MS + 1)).toMatchObject({
      driving: false,
      stale: true,
    });
    expect(drivingView(undefined).driving).toBe(false);
  });
});
