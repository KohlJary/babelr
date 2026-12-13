// SPDX-License-Identifier: MIT
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { createTestApp, createTestUser, cleanDb } from '../helpers.ts';
import type Fastify from 'fastify';
import type { createDb } from '../../db/index.ts';
import type { PluginCatalog, ServerPluginSettings } from '@babelr/shared';

let app: ReturnType<typeof Fastify>;
let db: ReturnType<typeof createDb>;

beforeAll(async () => {
  const result = await createTestApp();
  app = result.app;
  db = result.db;
});
afterAll(async () => {
  await app.close();
});
beforeEach(async () => {
  await cleanDb(db);
});

/** Kohl owns a server; Luna is a member of it; Sol isn't. */
async function setup() {
  const kohl = await createTestUser(app, 'kohl');
  const luna = await createTestUser(app, 'luna');
  const sol = await createTestUser(app, 'sol');
  const srv = await app.inject({
    method: 'POST',
    url: '/servers',
    headers: { cookie: kohl.cookie },
    payload: { name: 'Plugin House' },
  });
  const serverId = JSON.parse(srv.body).id as string;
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
  return { kohl, luna, sol, serverId };
}

const catalog = async (cookie: string) =>
  JSON.parse(
    (await app.inject({ method: 'GET', url: '/plugin-catalog', headers: { cookie } })).body,
  ) as PluginCatalog;

describe('plugin catalog', () => {
  it('describes every installed plugin from its manifest, all on by default', async () => {
    const { luna } = await setup();
    const { plugins } = await catalog(luna.cookie);
    const plans = plugins.find((p) => p.id === 'plans');
    expect(plans).toMatchObject({ name: 'Plans', on: true });
    expect(plans?.description).toBeTruthy();
    expect(plugins.every((p) => p.on)).toBe(true);
  });

  it('needs a session', async () => {
    const res = await app.inject({ method: 'GET', url: '/plugin-catalog' });
    expect(res.statusCode).toBe(401);
  });

  it('lets a person turn a plugin off for themselves only', async () => {
    const { luna, kohl } = await setup();
    const put = await app.inject({
      method: 'PUT',
      url: '/me/plugins/polls',
      headers: { cookie: luna.cookie },
      payload: { enabled: false },
    });
    expect(put.statusCode).toBe(200);
    expect((await catalog(luna.cookie)).plugins.find((p) => p.id === 'polls')?.on).toBe(false);
    expect((await catalog(kohl.cookie)).plugins.find((p) => p.id === 'polls')?.on).toBe(true);
    // And back on.
    await app.inject({
      method: 'PUT',
      url: '/me/plugins/polls',
      headers: { cookie: luna.cookie },
      payload: { enabled: true },
    });
    expect((await catalog(luna.cookie)).plugins.find((p) => p.id === 'polls')?.on).toBe(true);
  });

  it('refuses unknown plugins and non-boolean values', async () => {
    const { luna } = await setup();
    const bad = await app.inject({
      method: 'PUT',
      url: '/me/plugins/nope',
      headers: { cookie: luna.cookie },
      payload: { enabled: false },
    });
    expect(bad.statusCode).toBe(404);
    const odd = await app.inject({
      method: 'PUT',
      url: '/me/plugins/polls',
      headers: { cookie: luna.cookie },
      payload: { enabled: 'no' },
    });
    expect(odd.statusCode).toBe(400);
  });
});

describe('per-server plugins', () => {
  const get = (cookie: string, serverId: string) =>
    app.inject({ method: 'GET', url: `/servers/${serverId}/plugins`, headers: { cookie } });
  const put = (cookie: string, serverId: string, id: string, enabled: boolean) =>
    app.inject({
      method: 'PUT',
      url: `/servers/${serverId}/plugins/${id}`,
      headers: { cookie },
      payload: { enabled },
    });

  it('an admin turns one off for the server, audited; members see it', async () => {
    const { kohl, luna, serverId } = await setup();
    expect((await put(kohl.cookie, serverId, 'deck', false)).statusCode).toBe(200);
    const mine = JSON.parse((await get(kohl.cookie, serverId)).body) as ServerPluginSettings;
    expect(mine).toEqual({ off: ['deck'], canManage: true });
    const hers = JSON.parse((await get(luna.cookie, serverId)).body) as ServerPluginSettings;
    expect(hers).toEqual({ off: ['deck'], canManage: false });
    const audit = await app.inject({
      method: 'GET',
      url: `/servers/${serverId}/audit-log`,
      headers: { cookie: kohl.cookie },
    });
    expect(audit.body).toContain('plugin.disable');
  });

  it("a member can't change it, and a stranger can't see it", async () => {
    const { luna, sol, serverId } = await setup();
    expect((await put(luna.cookie, serverId, 'deck', false)).statusCode).toBe(403);
    expect((await get(sol.cookie, serverId)).statusCode).toBe(404);
    expect((await put(sol.cookie, serverId, 'deck', false)).statusCode).toBe(404);
  });
});
