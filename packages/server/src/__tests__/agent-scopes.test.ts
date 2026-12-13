// SPDX-License-Identifier: MIT
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type Fastify from 'fastify';
import { createTestApp, createTestUser, cleanDb } from './helpers.ts';
import type { createDb } from '../db/index.ts';
import {
  AGENT_SCOPES,
  NARROW_ONLY_SCOPES,
  ROUTE_SCOPES,
  checkScopes,
  isValidScope,
  ruleForRoute,
  socketGetsActorEvents,
  socketMayFollow,
} from '../agent-scopes.ts';
import { isActorLike } from '../actor-kind.ts';

const CH = '11111111-1111-1111-1111-111111111111';
const OTHER = '22222222-2222-2222-2222-222222222222';

describe('agent scope map', () => {
  it('denies an unmapped route even with every scope', () => {
    const d = checkScopes('DELETE', '/servers/:serverId', { serverId: CH }, [...AGENT_SCOPES]);
    expect(d).toMatchObject({ allowed: false, reason: 'route_not_mapped' });
    expect(checkScopes('GET', undefined, {}, [...AGENT_SCOPES]).allowed).toBe(false);
  });

  it('requires the mapped scope', () => {
    const url = '/channels/:channelId/messages';
    expect(checkScopes('POST', url, { channelId: CH }, ['channels:read']).allowed).toBe(false);
    expect(checkScopes('POST', url, { channelId: CH }, ['channels:post']).allowed).toBe(true);
    expect(checkScopes('GET', url, { channelId: CH }, ['channels:read']).allowed).toBe(true);
  });

  it('treats HEAD as GET', () => {
    expect(ruleForRoute('HEAD', '/channels/:channelId/messages')?.scope).toBe('channels:read');
  });

  it('matches a narrowed scope only against its own resource', () => {
    const url = '/channels/:channelId/messages';
    const scopes = [`channels:post:${CH}`];
    expect(checkScopes('POST', url, { channelId: CH }, scopes)).toMatchObject({
      allowed: true,
      grantedBy: `channels:post:${CH}`,
    });
    expect(checkScopes('POST', url, { channelId: OTHER }, scopes).allowed).toBe(false);
    // A narrowed scope never grants a route without that param.
    expect(checkScopes('GET', '/servers', {}, [`channels:read:${CH}`]).allowed).toBe(false);
  });

  it('maps plugin routes by prefix: GET reads, everything else writes', () => {
    expect(ruleForRoute('GET', '/plugins/polls/polls/:slug')?.scope).toBe('plugins:read');
    expect(ruleForRoute('POST', '/plugins/polls/polls/:slug/vote')?.scope).toBe('plugins:write');
    expect(ruleForRoute('PATCH', '/plugins/project-management/work-items/:slug')?.scope).toBe(
      'plugins:write',
    );
  });

  it('agent and token management needs agents:manage, and nothing else reaches it', () => {
    for (const key of [
      'GET /agents',
      'POST /agents',
      'POST /agents/:agentId/tokens',
      'DELETE /agents/:agentId/tokens/:tokenId',
      'POST /agents/:agentId/suspend',
      'PUT /agents/:agentId/profile',
    ]) {
      const [m, u] = key.split(' ');
      expect(ruleForRoute(m, u)?.scope, key).toBe('agents:manage');
    }
    expect(ruleForRoute('GET', '/agent-invites')?.scope).not.toBe('agents:manage');
  });

  it('never maps admin or account routes', () => {
    for (const key of [
      'GET /servers/:serverId/audit-log',
      'PUT /servers/:serverId',
      'POST /servers/:serverId/roles',
      'PUT /auth/profile',
      'PUT /auth/password',
      'POST /auth/login',
    ]) {
      const [m, u] = key.split(' ');
      expect(ruleForRoute(m, u), key).toBeNull();
    }
  });

  it('uploading a file needs its own scope, files:upload', () => {
    expect(ruleForRoute('POST', '/upload')?.scope).toBe('files:upload');
  });

  it('opening a DM needs dms:open; saying no and leaving need no scope at all', () => {
    expect(ruleForRoute('POST', '/dms')?.scope).toBe('dms:open');
    for (const key of [
      'POST /dms/:dmId/leave',
      'POST /dms/:dmId/request/decline',
      'POST /servers/:serverId/leave',
      'GET /auth/dm-settings',
      'PUT /auth/dm-settings',
      'POST /auth/dm-allowlist',
      'DELETE /auth/dm-allowlist/:actorId',
      'GET /blocks',
      'POST /blocks',
      'DELETE /blocks/:actorId',
    ]) {
      const [m, u] = key.split(' ');
      expect(checkScopes(m, u, {}, []), key).toMatchObject({ allowed: true });
    }
  });

  it('validates mintable scopes', () => {
    expect(isValidScope('channels:read')).toBe(true);
    expect(isValidScope(`dms:post:${CH}`)).toBe(true);
    expect(isValidScope(`servers:join:${CH}`)).toBe(true);
    expect(isValidScope('admin')).toBe(false);
    expect(isValidScope(`plugins:write:${CH}`)).toBe(false);
    expect(isValidScope('channels:read:general')).toBe(false);
    expect(isValidScope(42)).toBe(false);
  });

  it('isActorLike accepts Person and Service, not Group', () => {
    expect(isActorLike('Person')).toBe(true);
    expect(isActorLike('Service')).toBe(true);
    expect(isActorLike('Group')).toBe(false);
    expect(isActorLike(undefined)).toBe(false);
  });
});

describe('every mounted route, walked with an all-scopes token', () => {
  let app: ReturnType<typeof Fastify>;
  let db: ReturnType<typeof createDb>;
  let routes: Array<{ method: string; url: string }>;

  beforeAll(async () => {
    const r = await createTestApp({ plugins: true, actorProfiles: true });
    app = r.app;
    db = r.db;
    routes = r.routes;
    await cleanDb(db);
  });

  afterAll(async () => {
    await app.close();
  });

  const fill = (url: string) =>
    url.replace(/:(\w+)/g, (_m, name: string) =>
      name.toLowerCase().includes('slug') || name === 'code' || name === 'username'
        ? 'x'
        : '33333333-3333-3333-3333-333333333333',
    );

  it('an unmapped route gives a token 403 before the route runs; a mapped one is let through', async () => {
    const kohl = await createTestUser(app, 'kohl');
    const a = await app.inject({
      method: 'POST',
      url: '/agents',
      headers: { cookie: kohl.cookie },
      payload: { username: 'walker', kind: 'agent' },
    });
    const agentId = JSON.parse(a.body).id;
    const t = await app.inject({
      method: 'POST',
      url: `/agents/${agentId}/tokens`,
      headers: { cookie: kohl.cookie },
      payload: { name: 'walk', scopes: [...AGENT_SCOPES] },
    });
    const token = JSON.parse(t.body).token as string;

    const seen = new Set<string>();
    let unmapped = 0;
    let mapped = 0;
    for (const r of routes) {
      // HEAD has no body to read; it maps exactly as GET (tested above).
      if (r.method === 'OPTIONS' || r.method === 'HEAD' || r.url === '*') continue;
      const key = `${r.method} ${r.url}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const res = await app.inject({
        method: r.method as 'GET',
        url: fill(r.url),
        headers: { authorization: `Bearer ${token}` },
        payload: ['POST', 'PUT', 'PATCH'].includes(r.method) ? {} : undefined,
      });
      if (ruleForRoute(r.method, r.url)) {
        mapped += 1;
        // Let through by the hook; the route itself answers (it may
        // still refuse: not a member, not found, bad input).
        expect(res.statusCode, key).not.toBe(401);
        // Narrow-only scopes (servers:join) need an id-specific grant
        // that an all-bare-scopes token can't hold, so those are denied.
        const narrowOnly = (NARROW_ONLY_SCOPES as readonly string[]).includes(
          ruleForRoute(r.method, r.url)!.scope ?? '',
        );
        if (res.statusCode === 403 && !narrowOnly) {
          expect(JSON.parse(res.body).error, key).not.toBe('Token scope does not allow this');
        }
      } else {
        unmapped += 1;
        expect(res.statusCode, key).toBe(403);
        expect(JSON.parse(res.body).error, key).toBe('Token scope does not allow this');
      }
    }
    expect(unmapped).toBeGreaterThan(50);
    expect(mapped).toBeGreaterThan(15);
    // Every exact entry in the map names a route that exists.
    for (const key of Object.keys(ROUTE_SCOPES)) {
      // The socket route isn't mounted in this app; ws-agent-token.test.ts
      // walks it with real sockets.
      if (key === 'GET /ws') continue;
      expect(seen.has(key), key).toBe(true);
    }
  });

  it('the socket needs events:read, and follows only what REST reads would allow', () => {
    expect(ruleForRoute('GET', '/ws')?.scope).toBe('events:read');
    const dm = '11111111-1111-1111-1111-111111111111';
    const ch = '22222222-2222-2222-2222-222222222222';
    expect(socketMayFollow(['events:read', 'dms:read'], dm, true)).toBe(true);
    expect(socketMayFollow(['events:read', 'dms:read'], ch, false)).toBe(false);
    expect(socketMayFollow(['events:read', `dms:read:${dm}`], dm, true)).toBe(true);
    expect(socketMayFollow(['events:read', `dms:read:${dm}`], '33333333-3333-3333-3333-333333333333', true)).toBe(false);
    expect(socketMayFollow(['events:read', 'channels:read'], dm, true)).toBe(false);
    expect(socketMayFollow(['events:read', `channels:read:${ch}`], ch, false)).toBe(true);
    expect(socketGetsActorEvents(['events:read', 'dms:read'])).toBe(true);
    expect(socketGetsActorEvents(['events:read', `dms:read:${dm}`])).toBe(false);
  });
});
