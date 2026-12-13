// SPDX-License-Identifier: MIT
/**
 * Location sharing: off by default; fixes only over Tailscale and only while
 * on; stored at the chosen precision; seen by the person and the members they
 * chose; off hides it at once; deleting history is its own action.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { createTestApp, createTestUser, cleanDb } from '../helpers.ts';
import type Fastify from 'fastify';
import type { createDb } from '../../db/index.ts';
import { coarsen, viaAllowedNetwork } from '../../routes/location.ts';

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

const TAILNET = '100.101.102.103';
type H = Record<string, string>;
const as = (cookie: string): H => ({ cookie });
const req = (
  method: 'GET' | 'PUT' | 'POST' | 'DELETE',
  url: string,
  headers: H,
  payload?: object,
  from = '127.0.0.1',
) => app.inject({ method, url, headers, payload, remoteAddress: from });

async function agentOf(cookie: string, username: string) {
  const a = await app.inject({
    method: 'POST',
    url: '/agents',
    headers: { cookie },
    payload: { username, kind: 'agent', displayName: username },
  });
  const agent = JSON.parse(a.body) as { id: string };
  const t = await app.inject({
    method: 'POST',
    url: `/agents/${agent.id}/tokens`,
    headers: { cookie },
    payload: { name: 'test', scopes: ['dms:read'] },
  });
  return { id: agent.id, auth: { authorization: `Bearer ${JSON.parse(t.body).token}` } };
}

const FIX = { lat: 42.123456, lon: -71.654321, accuracy: 8, state: 'driving' };

describe('location sharing', () => {
  it('is off by default, and a fix is refused while off', async () => {
    const kohl = await createTestUser(app, 'kohl');
    const s = JSON.parse((await req('GET', '/me/location/sharing', as(kohl.cookie))).body);
    expect(s).toMatchObject({ on: false, members: [], history: 0 });
    const r = await req('POST', '/me/location', as(kohl.cookie), FIX, TAILNET);
    expect(r.statusCode).toBe(409);
  });

  it('takes fixes over Tailscale only, rounded to the precision chosen', async () => {
    const kohl = await createTestUser(app, 'kohl');
    await req('PUT', '/me/location/sharing', as(kohl.cookie), { on: true, precision: 'street' });
    expect((await req('POST', '/me/location', as(kohl.cookie), FIX)).statusCode).toBe(403); // loopback: the tunnel
    expect(
      (await req('POST', '/me/location', as(kohl.cookie), FIX, '203.0.113.9')).statusCode,
    ).toBe(403);
    expect((await req('POST', '/me/location', as(kohl.cookie), FIX, TAILNET)).statusCode).toBe(201);
    const mine = JSON.parse(
      (await req('GET', `/users/${kohl.body.id}/location`, as(kohl.cookie))).body,
    );
    expect(mine.location).toMatchObject({
      lat: 42.123,
      lon: -71.654,
      precision: 'street',
      state: 'driving',
    });
  });

  it('only the members chosen see it, and off hides it at once', async () => {
    const kohl = await createTestUser(app, 'kohl');
    const carol = await createTestUser(app, 'carol');
    const cass = await agentOf(kohl.cookie, 'cass');
    const robo = await agentOf(kohl.cookie, 'robo');
    const id = kohl.body.id as string;
    await req('PUT', '/me/location/sharing', as(kohl.cookie), {
      on: true,
      precision: 'city',
      members: [cass.id],
    });
    await req('POST', '/me/location', as(kohl.cookie), FIX, TAILNET);

    const seen = JSON.parse((await req('GET', `/users/${id}/location`, cass.auth)).body);
    expect(seen.location).toMatchObject({ lat: 42.1, lon: -71.7, precision: 'city' });
    expect((await req('GET', `/users/${id}/location`, robo.auth)).statusCode).toBe(404);
    expect((await req('GET', `/users/${id}/location`, as(carol.cookie))).statusCode).toBe(404);

    await req('PUT', '/me/location/sharing', as(kohl.cookie), { on: false });
    expect(JSON.parse((await req('GET', `/users/${id}/location`, cass.auth)).body)).toEqual({
      sharing: false,
    });
    // Off doesn't delete: history stays until it's deleted on purpose.
    expect(
      JSON.parse((await req('GET', '/me/location/sharing', as(kohl.cookie))).body).history,
    ).toBe(1);
  });

  it('a coarser precision applies to fixes stored finer', async () => {
    const kohl = await createTestUser(app, 'kohl');
    const id = kohl.body.id as string;
    await req('PUT', '/me/location/sharing', as(kohl.cookie), { on: true, precision: 'exact' });
    await req('POST', '/me/location', as(kohl.cookie), FIX, TAILNET);
    await req('PUT', '/me/location/sharing', as(kohl.cookie), {
      on: true,
      precision: 'neighborhood',
    });
    const r = JSON.parse((await req('GET', `/users/${id}/location`, as(kohl.cookie))).body);
    expect(r.location).toMatchObject({ lat: 42.12, lon: -71.65, precision: 'neighborhood' });
  });

  it('deleting history is its own action, and agents can do none of this', async () => {
    const kohl = await createTestUser(app, 'kohl');
    const cass = await agentOf(kohl.cookie, 'cass');
    await req('PUT', '/me/location/sharing', as(kohl.cookie), { on: true });
    await req('POST', '/me/location', as(kohl.cookie), FIX, TAILNET);
    await req('POST', '/me/location', as(kohl.cookie), FIX, TAILNET);
    expect((await req('PUT', '/me/location/sharing', cass.auth, { on: true })).statusCode).toBe(
      403,
    );
    expect((await req('DELETE', '/me/location/history', cass.auth)).statusCode).toBe(403);
    const del = await req('DELETE', '/me/location/history', as(kohl.cookie));
    expect(JSON.parse(del.body)).toEqual({ deleted: 2 });
    expect(
      JSON.parse((await req('GET', '/me/location/sharing', as(kohl.cookie))).body),
    ).toMatchObject({
      on: true,
      history: 0,
    });
  });

  it('refuses nonsense', async () => {
    const kohl = await createTestUser(app, 'kohl');
    expect(
      (await req('PUT', '/me/location/sharing', as(kohl.cookie), { on: 'yes' })).statusCode,
    ).toBe(400);
    expect(
      (await req('PUT', '/me/location/sharing', as(kohl.cookie), { on: true, precision: 'mm' }))
        .statusCode,
    ).toBe(400);
    await req('PUT', '/me/location/sharing', as(kohl.cookie), { on: true });
    expect(
      (await req('POST', '/me/location', as(kohl.cookie), { lat: 91, lon: 0 }, TAILNET)).statusCode,
    ).toBe(400);
    expect(
      (await req('POST', '/me/location', as(kohl.cookie), { ...FIX, state: 'flying' }, TAILNET))
        .statusCode,
    ).toBe(400);
  });
});

describe('location helpers', () => {
  it('knows Tailscale addresses, and nothing else by default', () => {
    expect(viaAllowedNetwork('100.64.0.1', undefined)).toBe(true);
    expect(viaAllowedNetwork('100.127.255.254', undefined)).toBe(true);
    expect(viaAllowedNetwork('::ffff:100.100.1.1', undefined)).toBe(true);
    expect(viaAllowedNetwork('fd7a:115c:a1e0::1', undefined)).toBe(true);
    expect(viaAllowedNetwork('100.128.0.1', undefined)).toBe(false);
    expect(viaAllowedNetwork('127.0.0.1', undefined)).toBe(false);
    expect(viaAllowedNetwork('192.168.1.5', undefined)).toBe(false);
    expect(viaAllowedNetwork(undefined, undefined)).toBe(false);
  });
  it('rounds', () => {
    expect(coarsen(42.123456, 'exact')).toBe(42.12346);
    expect(coarsen(42.123456, 'city')).toBe(42.1);
  });
});
