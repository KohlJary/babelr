// SPDX-License-Identifier: MIT
/**
 * Agent tokens on the WebSocket: `events:read` lets one in, and the socket
 * sees no more than the token could read over REST. Real plugin and route,
 * real sockets.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import fp from 'fastify-plugin';
import WebSocket from 'ws';
import { createDb } from '../db/index.ts';
import authPlugin from '../plugins/auth.ts';
import wsPlugin from '../plugins/ws.ts';
import wsRoutes from '../routes/ws.ts';
import authRoutes from '../routes/auth.ts';
import dmRoutes from '../routes/dms.ts';
import dmConsentRoutes from '../routes/dm-consent.ts';
import agentRoutes from '../routes/agents.ts';
import { testConfig } from './federation/helpers.ts';
import { cleanDb } from './helpers.ts';
import { enc } from './e2e-fixtures.ts';

let app: FastifyInstance;
let db: ReturnType<typeof createDb>;
let port: number;
const sockets: WebSocket[] = [];

beforeAll(async () => {
  db = createDb(testConfig.databaseUrl);
  app = Fastify({ logger: false });
  app.register(
    fp(
      async (f) => {
        f.decorate('db', db);
        f.decorate('config', testConfig);
      },
      { name: 'db' },
    ),
  );
  app.register(fp(async () => {}, { name: 'config-plugin' }));
  await app.register(cookie);
  await app.register(authPlugin);
  await app.register(wsPlugin);
  await app.register(wsRoutes);
  await app.register(authRoutes);
  await app.register(dmRoutes);
  await app.register(dmConsentRoutes);
  await app.register(agentRoutes);
  await app.listen({ port: 0, host: '127.0.0.1' });
  port = (app.server.address() as { port: number }).port;
});

afterAll(async () => {
  // terminate, not close: a socket refused at the handshake never finishes a close
  for (const s of sockets) s.terminate();
  await app.close();
});

beforeEach(async () => {
  await cleanDb(db);
});

async function register(username: string) {
  const res = await app.inject({
    method: 'POST',
    url: '/auth/register',
    payload: { username, email: `${username}@t.local`, password: 'test-password-12chars' },
  });
  const raw = res.headers['set-cookie'];
  const c = (Array.isArray(raw) ? raw[0] : (raw as string)).split(';')[0];
  return { id: JSON.parse(res.body).id as string, cookie: c };
}

async function call(auth: Record<string, string>, method: string, url: string, payload?: object) {
  const res = await app.inject({ method: method as 'GET', url, headers: auth, ...(payload ? { payload } : {}) });
  return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
}

/** A sponsor, its agent, and a DM the agent opened with the sponsor. */
async function house() {
  const kohl = await register('kohl');
  const made = await call({ cookie: kohl.cookie }, 'POST', '/agents', { username: 'imp', kind: 'agent' });
  expect(made.status).toBe(201);
  const agentId = made.body.id as string;
  const mint = async (scopes: string[]) => {
    const r = await call({ cookie: kohl.cookie }, 'POST', `/agents/${agentId}/tokens`, { name: 't', scopes });
    expect(r.status).toBe(201);
    return r.body.token as string;
  };
  const opener = await mint(['dms:open']);
  const dm = await call({ authorization: `Bearer ${opener}` }, 'POST', '/dms', { participantId: kohl.id });
  expect(dm.status, JSON.stringify(dm.body)).toBeLessThan(300);
  return { kohl, agentId, mint, dmId: dm.body.id as string };
}

type Got = Array<{ type: string; payload: Record<string, unknown> }>;

function open(token: string): Promise<{ ws: WebSocket; got: Got; status?: number }> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { authorization: `Bearer ${token}` } });
  sockets.push(ws);
  const got: Got = [];
  ws.on('message', (raw) => got.push(JSON.parse(raw.toString())));
  return new Promise((resolve) => {
    ws.once('unexpected-response', (req, res) => {
      // Handling this ourselves means the refused request stays open until we drop it.
      res.resume();
      req.destroy();
      resolve({ ws, got, status: res.statusCode });
    });
    ws.once('error', () => resolve({ ws, got, status: -1 }));
    const check = () => (got.some((m) => m.type === 'connected') ? resolve({ ws, got }) : setTimeout(check, 10));
    check();
  });
}

const settle = () => new Promise((r) => setTimeout(r, 150));

/** Does this socket get what's broadcast to the channel? (Only if its subscribe was let through.) */
async function hears(s: { got: Got }, channelId: string) {
  const mark = `probe-${channelId}`;
  app.broadcastToChannel(channelId, { type: 'message:deleted', payload: { messageId: mark, channelId } } as never);
  await settle();
  return s.got.some((m) => m.type === 'message:deleted' && m.payload.messageId === mark);
}
const newMessages = (got: Got) => got.filter((m) => m.type === 'message:new').length;

describe('agent tokens on the WebSocket', () => {
  it('needs events:read to connect at all', async () => {
    const h = await house();
    // inject, not a real socket: the auth hook refuses before any upgrade
    // (a real refused handshake leaves the test server unable to close).
    const res = await app.inject({
      method: 'GET',
      url: '/ws',
      headers: { authorization: `Bearer ${await h.mint(['dms:read'])}` },
    });
    expect(res.statusCode).toBe(403);
    expect(JSON.parse(res.body).error).toBe('Token scope does not allow this');
  });

  it('with dms:read, follows its DMs live and gets its actor events', async () => {
    const h = await house();
    const s = await open(await h.mint(['events:read', 'dms:read']));
    expect(s.status).toBeUndefined();
    s.ws.send(JSON.stringify({ type: 'channel:subscribe', payload: { channelId: h.dmId } }));
    await settle();
    const r = await call({ cookie: h.kohl.cookie }, 'POST', `/dms/${h.dmId}/messages`, { content: 'hi', properties: enc() });
    expect(r.status).toBe(201);
    await settle();
    expect(newMessages(s.got)).toBe(1);
    app.broadcastToActor(h.agentId, { type: 'dm:read', payload: { dmId: h.dmId } } as never);
    await settle();
    expect(s.got.some((m) => m.type === 'dm:read')).toBe(true);
  });

  it('a narrowed dms:read follows only that DM, and gets no actor events', async () => {
    const h = await house();
    const other = await register('other');
    const opener = await h.mint(['dms:open']);
    const dm2 = await call({ authorization: `Bearer ${opener}` }, 'POST', '/dms', { participantId: other.id });
    const s = await open(await h.mint(['events:read', `dms:read:${h.dmId}`]));
    for (const id of [h.dmId, dm2.body.id]) {
      s.ws.send(JSON.stringify({ type: 'channel:subscribe', payload: { channelId: id } }));
    }
    await settle();
    expect(await hears(s, h.dmId)).toBe(true);
    expect(await hears(s, dm2.body.id)).toBe(false);
    app.broadcastToActor(h.agentId, { type: 'dm:read', payload: { dmId: h.dmId } } as never);
    await settle();
    expect(s.got.some((m) => m.type === 'dm:read')).toBe(false);
  });

  it('events:read alone follows nothing', async () => {
    const h = await house();
    const s = await open(await h.mint(['events:read']));
    s.ws.send(JSON.stringify({ type: 'channel:subscribe', payload: { channelId: h.dmId } }));
    await settle();
    expect(await hears(s, h.dmId)).toBe(false);
  });

  it("a person's cookie socket is unchanged", async () => {
    const h = await house();
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { cookie: h.kohl.cookie } });
    sockets.push(ws);
    const got: Got = [];
    ws.on('message', (raw) => got.push(JSON.parse(raw.toString())));
    await new Promise<void>((res) => {
      const check = () => (got.some((m) => m.type === 'connected') ? res() : setTimeout(check, 10));
      check();
    });
    app.broadcastToActor(h.kohl.id, { type: 'dm:read', payload: { dmId: h.dmId } } as never);
    await settle();
    expect(got.some((m) => m.type === 'dm:read')).toBe(true);
  });
});
