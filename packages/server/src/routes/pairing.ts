// SPDX-License-Identifier: MIT
/**
 * Pairing a new device: relaying the DM key from a device that has it.
 *
 * 1. The new device POSTs /auth/pairing with a throwaway ECDH public key and
 *    the code it fingerprints (shared/pairing.ts). It shows the code and waits.
 * 2. Every signed-in device of the same account hears `pairing:request` on its
 *    socket (and can list GET /auth/pairing/pending). The one holding the key
 *    shows the code; on approve it seals the keypair to the new device's key
 *    and POSTs the sealed blob to /auth/pairing/:id/approve.
 * 3. The new device GETs /auth/pairing/:id. Once it has the blob, the request
 *    is gone.
 *
 * Everything lives in memory here, never in the database: a request is at
 * most a public key, a code and, after approval, ciphertext. It expires after
 * PAIRING_TTL_MS, is single use, and is deleted when the new device takes the
 * blob, when it's cancelled or denied, or when it runs out. Only the account
 * that made a request can see, approve or take it (anyone else gets 404, as
 * if it didn't exist). Bodies here are never logged.
 *
 * Agent and service tokens can't reach any of it: these routes aren't in the
 * scope map (agent-scopes.ts), and unmapped routes are refused to tokens.
 */
import { randomUUID, createHash } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import '../types.ts';
import {
  PAIRING_CODE,
  PAIRING_TTL_MS,
  isPublicEcJwk,
  isSealedKey,
  pairingCodeFromDigest,
  pairingFingerprintInput,
  publicCoords,
} from '@babelr/shared';
import type { PairingRequestView, PublicEcJwk, SealedKey } from '@babelr/shared';
import { PAIRING_APPROVE_RATE_LIMIT, PAIRING_CREATE_RATE_LIMIT } from '../rate-limit.ts';

/** A new device asking more than this many times at once loses its oldest ask. */
export const MAX_OPEN_PER_ACCOUNT = 3;

export interface PairingRecord {
  id: string;
  actorId: string;
  code: string;
  publicKey: PublicEcJwk;
  createdAt: number;
  expiresAt: number;
  sealed: SealedKey | null;
}

export type ApproveResult = 'ok' | 'missing' | 'expired' | 'used';
export type TakeResult =
  | { status: 'missing' | 'expired' }
  | { status: 'waiting' }
  | { status: 'approved'; sealed: SealedKey };

export function codeFor(publicKey: PublicEcJwk): string {
  const digest = createHash('sha256').update(pairingFingerprintInput(publicKey)).digest();
  return pairingCodeFromDigest(digest);
}

export class PairingStore {
  private records = new Map<string, PairingRecord>();
  /** Overridable for tests. */
  now: () => number = () => Date.now();

  /** The record if it's this actor's, deleting it if it has run out. */
  private find(id: string, actorId: string): PairingRecord | 'missing' | 'expired' {
    const r = this.records.get(id);
    if (!r || r.actorId !== actorId) return 'missing';
    if (r.expiresAt <= this.now()) {
      this.records.delete(id);
      return 'expired';
    }
    return r;
  }

  create(actorId: string, publicKey: PublicEcJwk, code: string): PairingRecord {
    this.sweep();
    const mine = [...this.records.values()]
      .filter((r) => r.actorId === actorId)
      .sort((a, b) => a.createdAt - b.createdAt);
    while (mine.length >= MAX_OPEN_PER_ACCOUNT) this.records.delete(mine.shift()!.id);
    const now = this.now();
    const record: PairingRecord = {
      id: randomUUID(),
      actorId,
      code,
      publicKey: publicCoords(publicKey),
      createdAt: now,
      expiresAt: now + PAIRING_TTL_MS,
      sealed: null,
    };
    this.records.set(record.id, record);
    return record;
  }

  /** This actor's requests still waiting for an approval. */
  pending(actorId: string): PairingRecord[] {
    this.sweep();
    return [...this.records.values()].filter((r) => r.actorId === actorId && !r.sealed);
  }

  approve(id: string, actorId: string, sealed: SealedKey): ApproveResult {
    const r = this.find(id, actorId);
    if (typeof r === 'string') return r;
    if (r.sealed) return 'used';
    r.sealed = sealed;
    return 'ok';
  }

  /** The sealed key, once: taking it deletes the request. */
  take(id: string, actorId: string): TakeResult {
    const r = this.find(id, actorId);
    if (typeof r === 'string') return { status: r };
    if (!r.sealed) return { status: 'waiting' };
    this.records.delete(id);
    return { status: 'approved', sealed: r.sealed };
  }

  /** Cancelled by the new device, or denied by an old one. */
  remove(id: string, actorId: string): boolean {
    const r = this.records.get(id);
    if (!r || r.actorId !== actorId) return false;
    this.records.delete(id);
    return true;
  }

  sweep(): void {
    const now = this.now();
    for (const [id, r] of this.records) if (r.expiresAt <= now) this.records.delete(id);
  }

  /** Everything held, for tests: what the server knows about pairing at this moment. */
  snapshot(): PairingRecord[] {
    return [...this.records.values()].map((r) => ({ ...r }));
  }

  clear(): void {
    this.records.clear();
  }
}

/** The one store for this process. */
export const pairingStore = new PairingStore();

function view(r: PairingRecord): PairingRequestView {
  return {
    id: r.id,
    code: r.code,
    publicKey: r.publicKey,
    createdAt: new Date(r.createdAt).toISOString(),
    expiresAt: new Date(r.expiresAt).toISOString(),
  };
}

const GONE = 'That pairing request has run out. Start again on the new device.';
const NOT_FOUND = 'No such pairing request.';

export default async function pairingRoutes(fastify: FastifyInstance) {
  const store = pairingStore;
  const sweeper = setInterval(() => store.sweep(), 60_000);
  sweeper.unref();
  fastify.addHook('onClose', async () => clearInterval(sweeper));

  const signedIn = (request: FastifyRequest, reply: FastifyReply) => {
    if (!request.actor) {
      void reply.status(401).send({ error: 'Not authenticated' });
      return null;
    }
    return request.actor;
  };

  fastify.post<{ Body: { publicKey?: unknown; code?: unknown } }>(
    '/auth/pairing',
    { config: { rateLimit: PAIRING_CREATE_RATE_LIMIT } },
    async (request, reply) => {
      const actor = signedIn(request, reply);
      if (!actor) return reply;
      const { publicKey, code } = request.body ?? {};
      if (!isPublicEcJwk(publicKey)) {
        return reply.status(400).send({ error: 'publicKey must be a P-256 public JWK' });
      }
      if (typeof code !== 'string' || !PAIRING_CODE.test(code) || code !== codeFor(publicKey)) {
        return reply.status(400).send({ error: "code must be the public key's pairing code" });
      }
      const record = store.create(actor.id, publicKey, code);
      fastify.broadcastToActor(actor.id, {
        type: 'pairing:request',
        payload: { request: view(record) },
      });
      return reply.status(201).send(view(record));
    },
  );

  fastify.get('/auth/pairing/pending', async (request, reply) => {
    const actor = signedIn(request, reply);
    if (!actor) return reply;
    return { requests: store.pending(actor.id).map(view) };
  });

  fastify.post<{ Params: { id: string }; Body: { sealed?: unknown } }>(
    '/auth/pairing/:id/approve',
    { config: { rateLimit: PAIRING_APPROVE_RATE_LIMIT } },
    async (request, reply) => {
      const actor = signedIn(request, reply);
      if (!actor) return reply;
      const sealed = request.body?.sealed;
      if (!isSealedKey(sealed)) {
        return reply.status(400).send({ error: 'sealed must be { v: 1, epk, iv, ct }' });
      }
      const result = store.approve(request.params.id, actor.id, {
        v: 1,
        epk: publicCoords(sealed.epk),
        iv: sealed.iv,
        ct: sealed.ct,
      });
      if (result === 'missing') return reply.status(404).send({ error: NOT_FOUND });
      if (result === 'expired') return reply.status(410).send({ error: GONE });
      if (result === 'used') {
        return reply.status(409).send({ error: 'That pairing request was already approved.' });
      }
      fastify.broadcastToActor(actor.id, {
        type: 'pairing:approved',
        payload: { id: request.params.id },
      });
      return { ok: true };
    },
  );

  fastify.get<{ Params: { id: string } }>('/auth/pairing/:id', async (request, reply) => {
    const actor = signedIn(request, reply);
    if (!actor) return reply;
    const result = store.take(request.params.id, actor.id);
    if (result.status === 'missing') return reply.status(404).send({ error: NOT_FOUND });
    if (result.status === 'expired') return reply.status(410).send({ error: GONE });
    if (result.status === 'approved') {
      fastify.broadcastToActor(actor.id, {
        type: 'pairing:closed',
        payload: { id: request.params.id },
      });
    }
    return result;
  });

  fastify.delete<{ Params: { id: string } }>('/auth/pairing/:id', async (request, reply) => {
    const actor = signedIn(request, reply);
    if (!actor) return reply;
    if (!store.remove(request.params.id, actor.id)) {
      return reply.status(404).send({ error: NOT_FOUND });
    }
    fastify.broadcastToActor(actor.id, {
      type: 'pairing:closed',
      payload: { id: request.params.id },
    });
    return { ok: true };
  });
}
