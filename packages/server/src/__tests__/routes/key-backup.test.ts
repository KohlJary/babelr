// SPDX-License-Identifier: MIT
// The DM key backup (docs/dm-key-login-backup.md): one password-wrapped line per person, which
// the server stores without reading, and which changes together with the password.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import type Fastify from 'fastify';
import { eq, sql } from 'drizzle-orm';
import { createTestApp, createTestUser, cleanDb } from '../helpers.ts';
import type { createDb } from '../../db/index.ts';
import { dmKeyBackups } from '../../db/schema/dm-key-backups.ts';
import { AGENT_SCOPES } from '../../agent-scopes.ts';

/** client/src/crypto/backup.ts's format (PBKDF2-SHA-256, AES-GCM), restated here because the
 *  server build can't import client code. The client's own tests cover its side. */
async function wrapKey(password: string, salt: Uint8Array<ArrayBuffer>, iterations: number) {
  const base = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}
const b64 = (b: ArrayBuffer | Uint8Array) => Buffer.from(b as ArrayBuffer).toString('base64');
async function exportKeyBackup(pair: CryptoKeyPair, password: string, iterations: number) {
  const payload = JSON.stringify({
    publicKey: await crypto.subtle.exportKey('jwk', pair.publicKey),
    privateKey: await crypto.subtle.exportKey('jwk', pair.privateKey),
  });
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    await wrapKey(password, salt, iterations),
    new TextEncoder().encode(payload),
  );
  const inner = JSON.stringify({ i: iterations, s: b64(salt), v: b64(iv), c: b64(ct) });
  return 'babelr-dm-key-v1:' + Buffer.from(inner).toString('base64');
}
/** The private key's `d` from a line, or a throw if `password` doesn't open it. */
async function openD(line: string, password: string): Promise<string> {
  const p = JSON.parse(Buffer.from(line.slice('babelr-dm-key-v1:'.length), 'base64').toString());
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: Buffer.from(p.v, 'base64') },
    await wrapKey(password, new Uint8Array(Buffer.from(p.s, 'base64')), p.i),
    Buffer.from(p.c, 'base64'),
  );
  return JSON.parse(new TextDecoder().decode(plain)).privateKey.d;
}

const FAST = 1000; // PBKDF2 iterations: the real 600,000 is slow on purpose
const PASSWORD = 'test-password-12chars'; // createTestUser's
const NEW_PASSWORD = 'a-brand-new-password-99';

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

const ECDH = { name: 'ECDH', namedCurve: 'P-256' } as const;
const newPair = () =>
  crypto.subtle.generateKey(ECDH, true, ['deriveKey']) as Promise<CryptoKeyPair>;
const wrap = async (pair: CryptoKeyPair, password: string) => exportKeyBackup(pair, password, FAST);
const privateD = async (pair: CryptoKeyPair) =>
  (await crypto.subtle.exportKey('jwk', pair.privateKey)).d!;

const getBackup = (headers: Record<string, string>) =>
  app.inject({ method: 'GET', url: '/auth/key-backup', headers });
const putBackup = (headers: Record<string, string>, blob: unknown) =>
  app.inject({ method: 'PUT', url: '/auth/key-backup', headers, payload: { blob } });
const deleteBackup = (headers: Record<string, string>) =>
  app.inject({ method: 'DELETE', url: '/auth/key-backup', headers });
const changePassword = (cookie: string, body: Record<string, unknown>) =>
  app.inject({ method: 'PUT', url: '/auth/password', headers: { cookie }, payload: body });
const login = (email: string, password: string) =>
  app.inject({ method: 'POST', url: '/auth/login', payload: { email, password } });

async function row(actorId: string) {
  const [r] = await db.select().from(dmKeyBackups).where(eq(dmKeyBackups.actorId, actorId));
  return r ?? null;
}

async function agentToken(cookie: string) {
  const a = await app.inject({
    method: 'POST',
    url: '/agents',
    headers: { cookie },
    payload: { username: 'robo', kind: 'agent', displayName: 'robo' },
  });
  expect(a.statusCode).toBe(201);
  const t = await app.inject({
    method: 'POST',
    url: `/agents/${JSON.parse(a.body).id}/tokens`,
    headers: { cookie },
    payload: { name: 'test', scopes: [...AGENT_SCOPES] },
  });
  expect(t.statusCode).toBe(201);
  return JSON.parse(t.body).token as string;
}

describe('GET/PUT/DELETE /auth/key-backup', () => {
  it('stores the line and hands it back to its owner; 404 before there is one', async () => {
    const pat = await createTestUser(app, 'pat');
    expect((await getBackup({ cookie: pat.cookie })).statusCode).toBe(404);

    const blob = await wrap(await newPair(), PASSWORD);
    expect((await putBackup({ cookie: pat.cookie }, blob)).statusCode).toBe(200);
    const got = await getBackup({ cookie: pat.cookie });
    expect(got.statusCode).toBe(200);
    expect(JSON.parse(got.body)).toEqual({ blob });
  });

  it('stores only babelr-dm-key-v1: ciphertext: no JWK fields, and never the key d', async () => {
    const pat = await createTestUser(app, 'pat');
    const pair = await newPair();
    const blob = await wrap(pair, PASSWORD);
    const d = await privateD(pair);
    expect(blob).not.toContain(d);
    expect((await putBackup({ cookie: pat.cookie }, blob)).statusCode).toBe(200);

    const stored = (await row(pat.body.id))!.blob;
    expect(stored.startsWith('babelr-dm-key-v1:')).toBe(true);
    expect(stored).not.toContain(d);
    expect(stored).not.toMatch(/"(kty|crv|x|y|d)"/);
    // Decoded, it's still only the wrap: iterations, salt, iv, ciphertext.
    const inner = Buffer.from(stored.slice('babelr-dm-key-v1:'.length), 'base64').toString();
    expect(Object.keys(JSON.parse(inner)).sort()).toEqual(['c', 'i', 's', 'v']);
    expect(inner).not.toContain(d);
  });

  it('refuses anything that is not the line: a JWK after the prefix, no prefix, over 8 KB', async () => {
    const pat = await createTestUser(app, 'pat');
    const pair = await newPair();
    const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
    const refused = [
      `babelr-dm-key-v1:${JSON.stringify(jwk)}`,
      JSON.stringify(jwk),
      Buffer.from(JSON.stringify(jwk)).toString('base64'),
      jwk,
      `babelr-dm-key-v1:${'A'.repeat(8 * 1024)}`,
      'babelr-dm-key-v1:',
      null,
    ];
    for (const blob of refused) {
      expect((await putBackup({ cookie: pat.cookie }, blob)).statusCode).toBe(400);
    }
    expect(await row(pat.body.id)).toBeNull();
  });

  it('checks currentPassword when one is sent (Settings turning it on)', async () => {
    const pat = await createTestUser(app, 'pat');
    const blob = await wrap(await newPair(), PASSWORD);
    const wrong = await app.inject({
      method: 'PUT',
      url: '/auth/key-backup',
      headers: { cookie: pat.cookie },
      payload: { blob, currentPassword: 'not-the-password-at-all' },
    });
    expect(wrong.statusCode).toBe(403);
    expect(await row(pat.body.id)).toBeNull();
    const right = await app.inject({
      method: 'PUT',
      url: '/auth/key-backup',
      headers: { cookie: pat.cookie },
      payload: { blob, currentPassword: PASSWORD },
    });
    expect(right.statusCode).toBe(200);
    expect((await row(pat.body.id))!.blob).toBe(blob);
  });

  it('another account gets nothing and changes nothing', async () => {
    const pat = await createTestUser(app, 'pat');
    const sam = await createTestUser(app, 'sam');
    const blob = await wrap(await newPair(), PASSWORD);
    await putBackup({ cookie: pat.cookie }, blob);

    expect((await getBackup({ cookie: sam.cookie })).statusCode).toBe(404);
    const samBlob = await wrap(await newPair(), PASSWORD);
    await putBackup({ cookie: sam.cookie }, samBlob);
    await deleteBackup({ cookie: sam.cookie });
    expect((await row(pat.body.id))!.blob).toBe(blob);
    expect(JSON.parse((await getBackup({ cookie: pat.cookie })).body)).toEqual({ blob });
    // And signed out, nothing at all.
    expect((await getBackup({})).statusCode).toBe(401);
  });

  it('agent tokens get 403 on all three, even with every scope', async () => {
    const pat = await createTestUser(app, 'pat');
    const blob = await wrap(await newPair(), PASSWORD);
    await putBackup({ cookie: pat.cookie }, blob);
    const token = await agentToken(pat.cookie);
    const bearer = { authorization: `Bearer ${token}` };

    expect((await getBackup(bearer)).statusCode).toBe(403);
    expect((await putBackup(bearer, await wrap(await newPair(), PASSWORD))).statusCode).toBe(403);
    expect((await deleteBackup(bearer)).statusCode).toBe(403);
    expect((await row(pat.body.id))!.blob).toBe(blob);
  });

  it('turning it off deletes the row, and says off until a backup is stored again', async () => {
    const pat = await createTestUser(app, 'pat');
    await putBackup({ cookie: pat.cookie }, await wrap(await newPair(), PASSWORD));
    expect(JSON.parse((await getBackup({ cookie: pat.cookie })).body).off).toBeUndefined();

    expect((await deleteBackup({ cookie: pat.cookie })).statusCode).toBe(200);
    expect(await row(pat.body.id)).toBeNull();
    const off = await getBackup({ cookie: pat.cookie });
    expect(off.statusCode).toBe(404);
    expect(JSON.parse(off.body).off).toBe(true);

    // Before it was ever on, it isn't "off".
    const sam = await createTestUser(app, 'sam');
    expect(JSON.parse((await getBackup({ cookie: sam.cookie })).body).off).toBe(false);

    // Turning it back on clears the mark.
    const pair = await newPair();
    await putBackup({ cookie: pat.cookie }, await wrap(pair, PASSWORD));
    expect((await getBackup({ cookie: pat.cookie })).statusCode).toBe(200);
    // ...so a password change re-wraps it again.
    const changed = await changePassword(pat.cookie, {
      currentPassword: PASSWORD,
      newPassword: NEW_PASSWORD,
      keyBackup: await wrap(pair, NEW_PASSWORD),
    });
    expect(JSON.parse(changed.body).keyBackupStored).toBe(true);
  });
});

describe('PUT /auth/password with keyBackup', () => {
  it('re-wraps: the old password no longer opens the stored line, and the new one does', async () => {
    const pat = await createTestUser(app, 'pat');
    const pair = await newPair();
    await putBackup({ cookie: pat.cookie }, await wrap(pair, PASSWORD));

    const res = await changePassword(pat.cookie, {
      currentPassword: PASSWORD,
      newPassword: NEW_PASSWORD,
      keyBackup: await wrap(pair, NEW_PASSWORD),
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).keyBackupStored).toBe(true);

    const stored = (await row(pat.body.id))!.blob;
    await expect(openD(stored, PASSWORD)).rejects.toThrow();
    expect(await openD(stored, NEW_PASSWORD)).toBe(await privateD(pair));
    expect((await login('pat@test.babelr.local', NEW_PASSWORD)).statusCode).toBe(200);
  });

  it('the change and the new blob land together, or neither does', async () => {
    const pat = await createTestUser(app, 'pat');
    const pair = await newPair();
    const before = await wrap(pair, PASSWORD);
    await putBackup({ cookie: pat.cookie }, before);

    // A bad blob: refused before anything changes.
    const bad = await changePassword(pat.cookie, {
      currentPassword: PASSWORD,
      newPassword: NEW_PASSWORD,
      keyBackup: 'not a backup',
    });
    expect(bad.statusCode).toBe(400);
    expect((await login('pat@test.babelr.local', PASSWORD)).statusCode).toBe(200);
    expect((await row(pat.body.id))!.blob).toBe(before);

    // The blob's write fails after the hash's: the hash rolls back with it.
    await db.execute(sql`
      CREATE OR REPLACE FUNCTION fail_key_backup() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'backup write failed'; END $$ LANGUAGE plpgsql`);
    await db.execute(sql`
      CREATE TRIGGER fail_key_backup BEFORE INSERT OR UPDATE ON dm_key_backups
      FOR EACH ROW EXECUTE FUNCTION fail_key_backup()`);
    try {
      const failed = await changePassword(pat.cookie, {
        currentPassword: PASSWORD,
        newPassword: NEW_PASSWORD,
        keyBackup: await wrap(pair, NEW_PASSWORD),
      });
      expect(failed.statusCode).toBe(500);
    } finally {
      await db.execute(sql`DROP TRIGGER IF EXISTS fail_key_backup ON dm_key_backups`);
      await db.execute(sql`DROP FUNCTION IF EXISTS fail_key_backup()`);
    }
    expect((await login('pat@test.babelr.local', PASSWORD)).statusCode).toBe(200);
    expect((await login('pat@test.babelr.local', NEW_PASSWORD)).statusCode).toBe(401);
    expect((await row(pat.body.id))!.blob).toBe(before);

    // And the wrong current password changes neither.
    const wrong = await changePassword(pat.cookie, {
      currentPassword: 'not-the-password-at-all',
      newPassword: NEW_PASSWORD,
      keyBackup: await wrap(pair, NEW_PASSWORD),
    });
    expect(wrong.statusCode).toBe(403);
    expect((await row(pat.body.id))!.blob).toBe(before);
  });

  it('without keyBackup the password changes and the backup is left as it is', async () => {
    const pat = await createTestUser(app, 'pat');
    const before = await wrap(await newPair(), PASSWORD);
    await putBackup({ cookie: pat.cookie }, before);
    const res = await changePassword(pat.cookie, {
      currentPassword: PASSWORD,
      newPassword: NEW_PASSWORD,
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).keyBackupStored).toBe(false);
    expect((await row(pat.body.id))!.blob).toBe(before);
  });

  it('a person who turned the backup off keeps it off, whatever the client sends', async () => {
    const pat = await createTestUser(app, 'pat');
    await deleteBackup({ cookie: pat.cookie });
    const res = await changePassword(pat.cookie, {
      currentPassword: PASSWORD,
      newPassword: NEW_PASSWORD,
      keyBackup: await wrap(await newPair(), NEW_PASSWORD),
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).keyBackupStored).toBe(false);
    expect(await row(pat.body.id)).toBeNull();
  });
});

describe('POST /auth/password/check', () => {
  const check = (headers: Record<string, string>, password: unknown) =>
    app.inject({ method: 'POST', url: '/auth/password/check', headers, payload: { password } });

  it('says whether it is the current password, and writes nothing', async () => {
    const pat = await createTestUser(app, 'pat');
    const blob = await wrap(await newPair(), PASSWORD);
    await putBackup({ cookie: pat.cookie }, blob);

    expect((await check({ cookie: pat.cookie }, PASSWORD)).statusCode).toBe(200);
    const wrong = await check({ cookie: pat.cookie }, 'test-password-12charz');
    expect(wrong.statusCode).toBe(403);
    expect(JSON.parse(wrong.body).error).toBe('That password is incorrect');
    expect((await check({ cookie: pat.cookie }, '')).statusCode).toBe(400);

    expect((await row(pat.body.id))!.blob).toBe(blob);
    expect((await login('pat@test.babelr.local', PASSWORD)).statusCode).toBe(200);
  });

  it('checks the caller only: signed out 401, agent tokens 403', async () => {
    const pat = await createTestUser(app, 'pat');
    expect((await check({}, PASSWORD)).statusCode).toBe(401);
    const token = await agentToken(pat.cookie);
    const byToken = await check({ authorization: `Bearer ${token}` }, PASSWORD);
    expect(byToken.statusCode).toBe(403);
    // Refused as a token, not merely because the agent has no password to match.
    expect(JSON.parse(byToken.body).error).not.toBe('That password is incorrect');
    // Another account's password is not this one's.
    const sam = await createTestUser(app, 'sam');
    await changePassword(sam.cookie, { currentPassword: PASSWORD, newPassword: NEW_PASSWORD });
    expect((await check({ cookie: pat.cookie }, NEW_PASSWORD)).statusCode).toBe(403);
  });
});
