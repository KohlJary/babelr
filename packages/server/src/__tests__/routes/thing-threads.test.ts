// SPDX-License-Identifier: MIT
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { createTestApp, createTestUser, cleanDb } from '../helpers.ts';
import { actors } from '../../db/schema/actors.ts';
import { collectionItems } from '../../db/schema/collections.ts';

/** A thread on any thing (Plans 649fc75f): one per thing, members only, not a channel. */

type App = Awaited<ReturnType<typeof createTestApp>>['app'];
type Db = Awaited<ReturnType<typeof createTestApp>>['db'];
let app: App;
let db: Db;

beforeAll(async () => {
  ({ app, db } = await createTestApp());
});
afterAll(async () => {
  await app.close();
});
beforeEach(async () => {
  await cleanDb(db);
});

async function inject(method: 'GET' | 'POST', url: string, cookie: string, payload?: object) {
  const res = await app.inject({
    method,
    url,
    headers: { cookie },
    ...(payload ? { payload } : {}),
  });
  return { status: res.statusCode, json: () => JSON.parse(res.body) };
}

async function house() {
  const kohl = await createTestUser(app, 'kohl');
  const robin = await createTestUser(app, 'robin');
  const mallory = await createTestUser(app, 'mallory');
  const s = await inject('POST', '/servers', kohl.cookie, { name: 'House' });
  const serverId = s.json().id as string;
  const [server] = await db.select().from(actors).where(eq(actors.id, serverId)).limit(1);
  const me = (await inject('GET', '/auth/me', robin.cookie)).json();
  await db.insert(collectionItems).values({
    collectionUri: server!.followersUri!,
    collectionId: null,
    itemUri: me.uri,
    itemId: me.id,
    properties: { role: 'member' },
  });
  return { kohl, robin, mallory, serverId };
}

describe('thing threads', () => {
  it('gives every member the same thread for a thing, and a different one per thing', async () => {
    const { kohl, robin, serverId } = await house();
    const a = await inject(
      'POST',
      `/servers/${serverId}/things/plan/a-stranger-can-run-a-daemon/thread`,
      kohl.cookie,
    );
    expect(a.status).toBe(200);
    const again = await inject(
      'POST',
      `/servers/${serverId}/things/plan/a-stranger-can-run-a-daemon/thread`,
      robin.cookie,
    );
    expect(again.json().chatId).toBe(a.json().chatId);
    const poll = await inject(
      'POST',
      `/servers/${serverId}/things/poll/a-stranger-can-run-a-daemon/thread`,
      kohl.cookie,
    );
    expect(poll.json().chatId).not.toBe(a.json().chatId);
  });

  it('works as a channel for members: post, then read back', async () => {
    const { robin, kohl, serverId } = await house();
    const { chatId } = (
      await inject('POST', `/servers/${serverId}/things/poll/lunch/thread`, robin.cookie)
    ).json();
    const sent = await inject('POST', `/channels/${chatId}/messages`, robin.cookie, {
      content: 'tacos',
    });
    expect(sent.status).toBeLessThan(300);
    const read = await inject('GET', `/channels/${chatId}/messages`, kohl.cookie);
    expect(JSON.stringify(read.json())).toContain('tacos');
  });

  it('refuses people outside the server, to open or to post', async () => {
    const { robin, mallory, serverId } = await house();
    expect(
      (await inject('POST', `/servers/${serverId}/things/plan/x/thread`, mallory.cookie)).status,
    ).toBe(403);
    const { chatId } = (
      await inject('POST', `/servers/${serverId}/things/plan/x/thread`, robin.cookie)
    ).json();
    expect(
      (await inject('POST', `/channels/${chatId}/messages`, mallory.cookie, { content: 'hi' }))
        .status,
    ).toBe(403);
    expect((await inject('GET', `/channels/${chatId}/messages`, mallory.cookie)).status).toBe(403);
  });

  it("isn't listed as a channel", async () => {
    const { kohl, serverId } = await house();
    await inject('POST', `/servers/${serverId}/things/event/standup/thread`, kohl.cookie);
    const list = await inject('GET', `/servers/${serverId}/channels`, kohl.cookie);
    expect(JSON.stringify(list.json())).not.toContain('standup');
  });

  it('refuses a bad kind or slug', async () => {
    const { kohl, serverId } = await house();
    expect(
      (await inject('POST', `/servers/${serverId}/things/PLAN/x/thread`, kohl.cookie)).status,
    ).toBe(400);
    expect(
      (await inject('POST', `/servers/${serverId}/things/plan/-leading-dash/thread`, kohl.cookie))
        .status,
    ).toBe(400);
  });
});

describe('mentions in thing threads', () => {
  it('/mentions?since= returns new mentions oldest first, tagged with their thing', async () => {
    const { kohl, robin, serverId } = await house();
    const before = new Date(Date.now() - 1000).toISOString();
    const { chatId } = (
      await inject('POST', `/servers/${serverId}/things/plan/my-plan/thread`, robin.cookie)
    ).json();
    await inject('POST', `/channels/${chatId}/messages`, robin.cookie, { content: '@kohl first' });
    await inject('POST', `/channels/${chatId}/messages`, robin.cookie, { content: '@kohl second' });
    const got = (
      await inject('GET', `/mentions?since=${encodeURIComponent(before)}`, kohl.cookie)
    ).json();
    expect(got.messages.map((m: { message: { content: string } }) => m.message.content)).toEqual([
      '@kohl first',
      '@kohl second',
    ]);
    expect(got.messages[0].thing).toEqual({ kind: 'plan', slug: 'my-plan', serverId });
    const later = got.messages[1].message.createdAt ?? got.messages[1].message.published;
    const none = (
      await inject('GET', `/mentions?since=${encodeURIComponent(later)}`, kohl.cookie)
    ).json();
    expect(none.messages).toEqual([]);
  });

  it('refuses a since that is not a time', async () => {
    const { kohl } = await house();
    expect((await inject('GET', '/mentions?since=yesterday', kohl.cookie)).status).toBe(400);
  });
});
