// SPDX-License-Identifier: MIT
// Pairing a new device (routes/pairing.ts): the server relays a sealed DM key between two
// devices of one account, and holds nothing but a public key, a code and ciphertext meanwhile.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import type Fastify from 'fastify';
import { webcrypto } from 'node:crypto';
import { createTestApp, createTestUser, cleanDb, wsSent } from '../helpers.ts';
import type { createDb } from '../../db/index.ts';
import { pairingStore } from '../../routes/pairing.ts';
import {
  PAIRING_TTL_MS,
  pairingAad,
  pairingCodeFromDigest,
  pairingFingerprintInput,
} from '@babelr/shared';
import type { PublicEcJwk, SealedKey } from '@babelr/shared';

const subtle = webcrypto.subtle;
const ECDH = { name: 'ECDH', namedCurve: 'P-256' } as const;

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
  pairingStore.clear();
  pairingStore.now = () => Date.now();
  wsSent.length = 0;
});

const b64 = (b: ArrayBuffer | Uint8Array) => Buffer.from(b as ArrayBuffer).toString('base64');

async function publicJwk(key: webcrypto.CryptoKey): Promise<PublicEcJwk> {
  const j = await subtle.exportKey('jwk', key);
  return { kty: 'EC', crv: 'P-256', x: j.x!, y: j.y! };
}

async function codeOf(k: PublicEcJwk): Promise<string> {
  const d = await subtle.digest('SHA-256', new TextEncoder().encode(pairingFingerprintInput(k)));
  return pairingCodeFromDigest(new Uint8Array(d));
}

/** A new device's throwaway key and its code. */
async function newDevice() {
  const eph = await subtle.generateKey(ECDH, true, ['deriveKey']);
  const publicKey = await publicJwk(eph.publicKey);
  return { eph, publicKey, code: await codeOf(publicKey) };
}

/** What an old device sends: the DM keypair sealed to the new device's key (as crypto/pairing.ts does). */
async function seal(dmPair: webcrypto.CryptoKeyPair, to: PublicEcJwk, requestId: string) {
  const mine = await subtle.generateKey(ECDH, true, ['deriveKey']);
  const theirs = await subtle.importKey('jwk', to, ECDH, true, []);
  const aes = await subtle.deriveKey(
    { name: 'ECDH', public: theirs },
    mine.privateKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
  const iv = webcrypto.getRandomValues(new Uint8Array(12));
  const plain = JSON.stringify({
    publicKey: await subtle.exportKey('jwk', dmPair.publicKey),
    privateKey: await subtle.exportKey('jwk', dmPair.privateKey),
  });
  const ct = await subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(pairingAad(requestId)) },
    aes,
    new TextEncoder().encode(plain),
  );
  const sealed: SealedKey = {
    v: 1,
    epk: await publicJwk(mine.publicKey),
    iv: b64(iv),
    ct: b64(ct),
  };
  return sealed;
}

async function ask(cookie: string, body: unknown) {
  return app.inject({ method: 'POST', url: '/auth/pairing', headers: { cookie }, payload: body });
}

async function makeRequest(cookie: string) {
  const dev = await newDevice();
  const res = await ask(cookie, { publicKey: dev.publicKey, code: dev.code });
  expect(res.statusCode).toBe(201);
  return { ...dev, id: JSON.parse(res.body).id as string };
}

const approve = (cookie: string, id: string, sealed: unknown) =>
  app.inject({
    method: 'POST',
    url: `/auth/pairing/${id}/approve`,
    headers: { cookie },
    payload: { sealed },
  });
const take = (cookie: string, id: string) =>
  app.inject({ method: 'GET', url: `/auth/pairing/${id}`, headers: { cookie } });
const pending = (cookie: string) =>
  app.inject({ method: 'GET', url: '/auth/pairing/pending', headers: { cookie } });

describe('pairing relay', () => {
  it('relays the sealed key once, then holds nothing', async () => {
    const pat = await createTestUser(app, 'pat');
    const req = await makeRequest(pat.cookie);

    // The account's other devices hear it on the socket, and can list it.
    expect(wsSent).toContainEqual({
      to: pat.body.id,
      message: expect.objectContaining({ type: 'pairing:request' }),
    });
    const list = JSON.parse((await pending(pat.cookie)).body).requests;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: req.id, code: req.code, publicKey: req.publicKey });

    expect(JSON.parse((await take(pat.cookie, req.id)).body)).toEqual({ status: 'waiting' });

    const dm = await subtle.generateKey(ECDH, true, ['deriveKey']);
    const sealed = await seal(dm, req.publicKey, req.id);
    expect((await approve(pat.cookie, req.id, sealed)).statusCode).toBe(200);
    // Approved requests leave the pending list.
    expect(JSON.parse((await pending(pat.cookie)).body).requests).toHaveLength(0);

    const got = await take(pat.cookie, req.id);
    expect(got.statusCode).toBe(200);
    expect(JSON.parse(got.body)).toEqual({ status: 'approved', sealed });

    // Gone once fetched: nothing left server-side, and a second fetch finds nothing.
    expect(pairingStore.snapshot()).toEqual([]);
    expect((await take(pat.cookie, req.id)).statusCode).toBe(404);
  });

  it('a different account cannot see, approve, take or cancel the request', async () => {
    const pat = await createTestUser(app, 'pat');
    const eve = await createTestUser(app, 'eve');
    const req = await makeRequest(pat.cookie);
    const dm = await subtle.generateKey(ECDH, true, ['deriveKey']);

    expect(JSON.parse((await pending(eve.cookie)).body).requests).toEqual([]);
    expect(
      (await approve(eve.cookie, req.id, await seal(dm, req.publicKey, req.id))).statusCode,
    ).toBe(404);
    expect((await take(eve.cookie, req.id)).statusCode).toBe(404);
    const del = await app.inject({
      method: 'DELETE',
      url: `/auth/pairing/${req.id}`,
      headers: { cookie: eve.cookie },
    });
    expect(del.statusCode).toBe(404);
    // The request is untouched, still waiting for its own account.
    expect(pairingStore.snapshot()).toHaveLength(1);
    expect(pairingStore.snapshot()[0].sealed).toBeNull();
    // Nothing about it went to eve's sockets.
    expect(wsSent.filter((w) => w.to === eve.body.id)).toEqual([]);
  });

  it('needs a session', async () => {
    const dev = await newDevice();
    const res = await app.inject({
      method: 'POST',
      url: '/auth/pairing',
      payload: { publicKey: dev.publicKey, code: dev.code },
    });
    expect(res.statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/auth/pairing/pending' })).statusCode).toBe(
      401,
    );
  });

  it('an expired request fails, and is gone', async () => {
    const pat = await createTestUser(app, 'pat');
    const req = await makeRequest(pat.cookie);
    const dm = await subtle.generateKey(ECDH, true, ['deriveKey']);
    const t0 = Date.now();
    pairingStore.now = () => t0 + PAIRING_TTL_MS + 1;

    expect(
      (await approve(pat.cookie, req.id, await seal(dm, req.publicKey, req.id))).statusCode,
    ).toBe(410);
    expect(pairingStore.snapshot()).toEqual([]);
    expect((await take(pat.cookie, req.id)).statusCode).toBe(404);
  });

  it('an approved request that ran out before the new device fetched it is gone too', async () => {
    const pat = await createTestUser(app, 'pat');
    const req = await makeRequest(pat.cookie);
    const dm = await subtle.generateKey(ECDH, true, ['deriveKey']);
    expect(
      (await approve(pat.cookie, req.id, await seal(dm, req.publicKey, req.id))).statusCode,
    ).toBe(200);
    const t0 = Date.now();
    pairingStore.now = () => t0 + PAIRING_TTL_MS + 1;
    expect((await take(pat.cookie, req.id)).statusCode).toBe(410);
    expect(pairingStore.snapshot()).toEqual([]);
  });

  it('a request is single use: a second approval and a second fetch fail', async () => {
    const pat = await createTestUser(app, 'pat');
    const req = await makeRequest(pat.cookie);
    const dm = await subtle.generateKey(ECDH, true, ['deriveKey']);
    const sealed = await seal(dm, req.publicKey, req.id);
    expect((await approve(pat.cookie, req.id, sealed)).statusCode).toBe(200);
    // Already approved: a second approval (say, a swapped blob) is refused.
    const other = await seal(
      await subtle.generateKey(ECDH, true, ['deriveKey']),
      req.publicKey,
      req.id,
    );
    expect((await approve(pat.cookie, req.id, other)).statusCode).toBe(409);
    expect(JSON.parse((await take(pat.cookie, req.id)).body).sealed).toEqual(sealed);
    // Consumed: nothing to fetch or approve any more.
    expect((await take(pat.cookie, req.id)).statusCode).toBe(404);
    expect((await approve(pat.cookie, req.id, sealed)).statusCode).toBe(404);
  });

  it('a denied (cancelled) request is gone', async () => {
    const pat = await createTestUser(app, 'pat');
    const req = await makeRequest(pat.cookie);
    const del = await app.inject({
      method: 'DELETE',
      url: `/auth/pairing/${req.id}`,
      headers: { cookie: pat.cookie },
    });
    expect(del.statusCode).toBe(200);
    expect(pairingStore.snapshot()).toEqual([]);
    expect((await take(pat.cookie, req.id)).statusCode).toBe(404);
  });

  it('refuses a code that is not the key fingerprint, and a private key', async () => {
    const pat = await createTestUser(app, 'pat');
    const dev = await newDevice();
    const other = await newDevice();
    expect((await ask(pat.cookie, { publicKey: dev.publicKey, code: other.code })).statusCode).toBe(
      400,
    );
    const priv = await subtle.exportKey('jwk', dev.eph.privateKey);
    expect((await ask(pat.cookie, { publicKey: priv, code: dev.code })).statusCode).toBe(400);
    expect(pairingStore.snapshot()).toEqual([]);
  });

  it('keeps at most three open requests per account', async () => {
    const pat = await createTestUser(app, 'pat');
    const first = await makeRequest(pat.cookie);
    for (let i = 0; i < 3; i++) await makeRequest(pat.cookie);
    const held = pairingStore.snapshot();
    expect(held).toHaveLength(3);
    expect(held.map((r) => r.id)).not.toContain(first.id);
  });
});

describe('the server never holds plaintext key material', () => {
  it('stores only ciphertext, a public key and a code', async () => {
    const pat = await createTestUser(app, 'pat');
    const req = await makeRequest(pat.cookie);
    const dm = await subtle.generateKey(ECDH, true, ['deriveKey']);
    const dmPrivate = await subtle.exportKey('jwk', dm.privateKey);
    const sealed = await seal(dm, req.publicKey, req.id);
    expect((await approve(pat.cookie, req.id, sealed)).statusCode).toBe(200);

    const [held] = pairingStore.snapshot();
    expect(Object.keys(held).sort()).toEqual(
      ['actorId', 'code', 'createdAt', 'expiresAt', 'id', 'publicKey', 'sealed'].sort(),
    );
    expect(Object.keys(held.publicKey).sort()).toEqual(['crv', 'kty', 'x', 'y']);
    expect(Object.keys(held.sealed!).sort()).toEqual(['ct', 'epk', 'iv', 'v']);
    expect(Object.keys(held.sealed!.epk).sort()).toEqual(['crv', 'kty', 'x', 'y']);
    // The DM key's private scalar is nowhere in what the server holds, in any encoding it'd be in.
    const all = JSON.stringify(held);
    expect(all).not.toContain(dmPrivate.d!);
    expect(all).not.toContain('"d"');
    // The ciphertext is opaque: it isn't the JWK JSON in base64 either.
    expect(Buffer.from(held.sealed!.ct, 'base64').toString('utf8')).not.toContain(dmPrivate.d!);
  });

  it('refuses a blob that is the plaintext keypair, or carries a private key', async () => {
    const pat = await createTestUser(app, 'pat');
    const req = await makeRequest(pat.cookie);
    const dm = await subtle.generateKey(ECDH, true, ['deriveKey']);
    const plaintext = {
      publicKey: await subtle.exportKey('jwk', dm.publicKey),
      privateKey: await subtle.exportKey('jwk', dm.privateKey),
    };
    expect((await approve(pat.cookie, req.id, plaintext)).statusCode).toBe(400);

    const sealed = await seal(dm, req.publicKey, req.id);
    const withD = { ...sealed, epk: { ...sealed.epk, d: plaintext.privateKey.d } };
    expect((await approve(pat.cookie, req.id, withD)).statusCode).toBe(400);
    const extra = { ...sealed, privateKey: plaintext.privateKey };
    expect((await approve(pat.cookie, req.id, extra)).statusCode).toBe(400);
    const notB64 = { ...sealed, ct: JSON.stringify(plaintext) };
    expect((await approve(pat.cookie, req.id, notB64)).statusCode).toBe(400);

    expect(pairingStore.snapshot()[0].sealed).toBeNull();
  });
});

describe('pairing rate limits', () => {
  let limited: ReturnType<typeof Fastify>;

  beforeAll(async () => {
    limited = (await createTestApp({ rateLimit: true })).app;
  });

  afterAll(async () => {
    await limited.close();
  });

  it('trips on creation, per account', async () => {
    const pat = await createTestUser(limited, 'pat');
    const sam = await createTestUser(limited, 'sam');
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) {
      const dev = await newDevice();
      const res = await limited.inject({
        method: 'POST',
        url: '/auth/pairing',
        headers: { cookie: pat.cookie },
        payload: { publicKey: dev.publicKey, code: dev.code },
      });
      codes.push(res.statusCode);
    }
    expect(codes).toEqual([201, 201, 201, 201, 201, 429]);
    // Another account on the same address has its own bucket.
    const dev = await newDevice();
    const res = await limited.inject({
      method: 'POST',
      url: '/auth/pairing',
      headers: { cookie: sam.cookie },
      payload: { publicKey: dev.publicKey, code: dev.code },
    });
    expect(res.statusCode).toBe(201);
  });

  it('trips on approval', async () => {
    const pat = await createTestUser(limited, 'pat2');
    const codes: number[] = [];
    for (let i = 0; i < 11; i++) {
      const res = await limited.inject({
        method: 'POST',
        url: '/auth/pairing/00000000-0000-0000-0000-000000000000/approve',
        headers: { cookie: pat.cookie },
        payload: { sealed: {} },
      });
      codes.push(res.statusCode);
    }
    expect(codes.slice(0, 10).every((c) => c === 400)).toBe(true);
    expect(codes[10]).toBe(429);
  });
});
