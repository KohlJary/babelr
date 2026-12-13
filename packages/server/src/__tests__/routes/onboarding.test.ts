// SPDX-License-Identifier: MIT
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { createTestApp, createTestUser, cleanDb } from '../helpers.ts';
import type Fastify from 'fastify';
import type { createDb } from '../../db/index.ts';

let app: ReturnType<typeof Fastify>;
let db: ReturnType<typeof createDb>;

beforeAll(async () => {
  ({ app, db } = await createTestApp());
});
afterAll(async () => {
  await app.close();
});
beforeEach(async () => {
  await cleanDb(db);
});

const put = (cookie: string, payload: unknown, headers: Record<string, string> = {}) =>
  app.inject({ method: 'PUT', url: '/auth/onboarding', headers: { cookie, ...headers }, payload });
const me = async (cookie: string) =>
  JSON.parse((await app.inject({ method: 'GET', url: '/auth/me', headers: { cookie } })).body);

describe('the setup wizard, resumable', () => {
  it('starts not onboarded, keeps the step, and finishing records when', async () => {
    const sam = await createTestUser(app, 'sam');
    let p = await me(sam.cookie);
    expect(p.onboardedAt).toBeNull();
    expect(p.onboardingStep).toBeNull();

    // A display name alone doesn't finish it any more.
    await app.inject({
      method: 'PUT',
      url: '/auth/profile',
      headers: { cookie: sam.cookie },
      payload: { displayName: 'Sam' },
    });
    expect((await put(sam.cookie, { step: 'server' })).statusCode).toBe(200);
    p = await me(sam.cookie);
    expect(p.displayName).toBe('Sam');
    expect(p.onboardedAt).toBeNull();
    expect(p.onboardingStep).toBe('server');

    const done = await put(sam.cookie, { done: true });
    expect(done.statusCode).toBe(200);
    p = await me(sam.cookie);
    expect(typeof p.onboardedAt).toBe('string');
    expect(p.onboardingStep).toBeNull();
  });

  it('refuses unknown steps and anyone signed out', async () => {
    const sam = await createTestUser(app, 'sam');
    expect((await put(sam.cookie, { step: 'admin' })).statusCode).toBe(400);
    expect((await put(sam.cookie, { done: 'yes' })).statusCode).toBe(400);
    expect((await put('', { done: true })).statusCode).toBe(401);
  });
});
