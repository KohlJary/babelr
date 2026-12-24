// SPDX-License-Identifier: MIT
/**
 * Pairing a new device: the DM key from a device that has it, with nothing typed.
 *
 * New device: `startPairing()` makes a throwaway ECDH key (it never leaves this tab) and the
 * code that fingerprints its public half (shared/pairing.ts). The public key and the code go to
 * the server; the screen shows the code.
 *
 * Old device: `sealForPairing()` takes the request the server relayed, works the code out again
 * from the public key it was given, and refuses if it isn't the code the server claimed. The
 * person checks that code against the new screen, so a server that swapped in its own key would
 * show a code that doesn't match. On approve it makes a throwaway key of its own, derives
 * ECDH(own throwaway, new device's key) as an AES-GCM key, and seals the keypair's JWKs, bound
 * to the request id. The blob carries its own public half, which is all the new device needs.
 *
 * New device: `openPairing()` derives the same AES key from its throwaway private key and the
 * blob's public key, and opens the keypair. The server only ever relays ciphertext.
 */
import {
  pairingAad,
  pairingCodeFromDigest,
  pairingFingerprintInput,
  publicCoords,
} from '@babelr/shared';
import type { PairingRequestView, PublicEcJwk, SealedKey } from '@babelr/shared';
import { deriveSharedKey, exportPublicKeyJWK, generateKeyPair, importPublicKeyJWK } from './keys';

const ECDH_PARAMS: EcKeyImportParams = { name: 'ECDH', namedCurve: 'P-256' };
export const PAIR_PARAM = 'pair';

export class PairingError extends Error {
  constructor(
    public readonly reason: 'code' | 'open',
    message: string,
  ) {
    super(message);
  }
}

function b64(bytes: ArrayBuffer | Uint8Array): string {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (const b of arr) s += String.fromCharCode(b);
  return btoa(s);
}

function unb64(text: string): Uint8Array<ArrayBuffer> {
  const s = atob(text);
  const out = new Uint8Array(new ArrayBuffer(s.length));
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/** The code for a pairing public key: "ABCD-EFGH". */
export async function pairingCode(publicKey: PublicEcJwk): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(pairingFingerprintInput(publicKey)),
  );
  return pairingCodeFromDigest(new Uint8Array(digest));
}

export interface PairingStart {
  /** The throwaway key: its private half stays in this tab's memory. */
  ephemeral: CryptoKeyPair;
  publicKey: PublicEcJwk;
  code: string;
}

export async function startPairing(): Promise<PairingStart> {
  const ephemeral = await crypto.subtle.generateKey(ECDH_PARAMS, false, ['deriveKey']);
  const publicKey = publicCoords((await exportPublicKeyJWK(ephemeral.publicKey)) as PublicEcJwk);
  return { ephemeral, publicKey, code: await pairingCode(publicKey) };
}

/** On the device that has the key: the keypair sealed to the new device's pairing key.
 *  Throws PairingError('code') if the request's code isn't its key's fingerprint. */
export async function sealForPairing(
  keyPair: CryptoKeyPair,
  request: Pick<PairingRequestView, 'id' | 'code' | 'publicKey'>,
): Promise<SealedKey> {
  if ((await pairingCode(request.publicKey)) !== request.code) {
    throw new PairingError('code', "This request's code doesn't match its key. Don't approve it.");
  }
  const mine = await generateKeyPair();
  const aes = await deriveSharedKey(mine.privateKey, await importPublicKeyJWK(request.publicKey));
  const payload = JSON.stringify({
    publicKey: await crypto.subtle.exportKey('jwk', keyPair.publicKey),
    privateKey: await crypto.subtle.exportKey('jwk', keyPair.privateKey),
  });
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(pairingAad(request.id)) },
    aes,
    new TextEncoder().encode(payload),
  );
  return {
    v: 1,
    epk: publicCoords((await exportPublicKeyJWK(mine.publicKey)) as PublicEcJwk),
    iv: b64(iv),
    ct: b64(ct),
  };
}

/** On the new device: the keypair from a sealed blob. Throws PairingError('open') if it won't open. */
export async function openPairing(
  sealed: SealedKey,
  ephemeralPrivate: CryptoKey,
  requestId: string,
): Promise<CryptoKeyPair> {
  let plain: ArrayBuffer;
  try {
    const aes = await deriveSharedKey(ephemeralPrivate, await importPublicKeyJWK(sealed.epk));
    plain = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: unb64(sealed.iv),
        additionalData: new TextEncoder().encode(pairingAad(requestId)),
      },
      aes,
      unb64(sealed.ct),
    );
  } catch {
    throw new PairingError('open', "The key from your other device didn't open here. Try again.");
  }
  const { publicKey, privateKey } = JSON.parse(new TextDecoder().decode(plain));
  return {
    publicKey: await crypto.subtle.importKey('jwk', publicKey, ECDH_PARAMS, true, []),
    privateKey: await crypto.subtle.importKey('jwk', privateKey, ECDH_PARAMS, true, ['deriveKey']),
  };
}

/** The URL in the new device's QR: the old device's camera opens it there, and it goes straight
 *  to the approval for this request. No key in it, just which request and its code. */
export function pairingUrl(origin: string, id: string, code: string): string {
  return `${origin}/#${PAIR_PARAM}=${encodeURIComponent(id)}.${encodeURIComponent(code)}`;
}

/** { id, code } from a `#pair=` fragment, or null. */
export function pairFromHash(hash: string): { id: string; code: string } | null {
  const h = hash.startsWith('#') ? hash.slice(1) : hash;
  if (!h.startsWith(PAIR_PARAM + '=')) return null;
  const [id, code] = h.slice(PAIR_PARAM.length + 1).split('.');
  if (!id || !code) return null;
  try {
    return { id: decodeURIComponent(id), code: decodeURIComponent(code) };
  } catch {
    return null;
  }
}

let wanted: { id: string; code: string } | null = null;

/** Run first (link-capture.ts): a `#pair=` fragment comes out of the address bar and is kept
 *  for this page load, so the approval banner can open on that request. */
export function capturePairLink(
  loc: Pick<Location, 'hash' | 'pathname' | 'search'> = window.location,
  history: Pick<History, 'replaceState'> = window.history,
): { id: string; code: string } | null {
  const found = pairFromHash(loc.hash);
  if (!found) return null;
  history.replaceState(null, '', loc.pathname + loc.search);
  wanted = found;
  return found;
}

/** The request a scanned QR asked for, if any. */
export function wantedPairing(): { id: string; code: string } | null {
  return wanted;
}

export function clearWantedPairing(): void {
  wanted = null;
}

export interface RelayDeps {
  create: (publicKey: PublicEcJwk, code: string) => Promise<Pick<PairingRequestView, 'id'>>;
  take: (id: string) => Promise<{ status: 'waiting' } | { status: 'approved'; sealed: SealedKey }>;
  /** Resolves after a poll interval, or sooner when the socket says this request was approved. */
  wait: (id: string) => Promise<void>;
}

export interface PairingHandle {
  id: string;
  code: string;
  /** The keypair once another device approves; rejects if the request runs out or is closed. */
  key: Promise<CryptoKeyPair>;
  /** Stop waiting. */
  stop: () => void;
}

/**
 * The new device's side, start to finish: a pairing request, then wait for the sealed key and
 * open it. Taking the key off the server deletes the request there, so this checks until it
 * has it or the server says the request is gone (404/410 come back as a rejection from take).
 */
export async function pairThisDevice(deps: RelayDeps): Promise<PairingHandle> {
  const start = await startPairing();
  const { id } = await deps.create(start.publicKey, start.code);
  let stopped = false;
  const key = (async () => {
    for (;;) {
      if (stopped) throw new PairingError('open', 'Stopped.');
      const res = await deps.take(id);
      if (res.status === 'approved') return openPairing(res.sealed, start.ephemeral.privateKey, id);
      await deps.wait(id);
    }
  })();
  return {
    id,
    code: start.code,
    key,
    stop: () => {
      stopped = true;
    },
  };
}
