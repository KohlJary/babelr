// SPDX-License-Identifier: MIT
/**
 * Pairing a new device: the shapes the client and the server both check.
 *
 * The new device makes a throwaway ECDH key and asks the server to hold a
 * pairing request: that key's public half and a short code. The code is a
 * fingerprint of the public key, so the device that approves can work it out
 * from the key it was handed and show it; if the server swapped in a key of
 * its own, the code on the old screen wouldn't match the new one.
 *
 * The old device seals the DM keypair to that public key (ECDH with a
 * throwaway key of its own, AES-GCM) and hands the server a SealedKey. The
 * server checks the shape and nothing else; it never holds a private key.
 */

/** How long a pairing request lives on the server. */
export const PAIRING_TTL_MS = 5 * 60 * 1000;

/** Crockford base32: no I, L, O or U, so a code read off a screen can't be misread. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const PAIRING_CODE = /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/;

export interface PublicEcJwk {
  kty: 'EC';
  crv: 'P-256';
  x: string;
  y: string;
}

/** A pairing request as the server shows it to the account's own devices. */
export interface PairingRequestView {
  id: string;
  code: string;
  publicKey: PublicEcJwk;
  createdAt: string;
  expiresAt: string;
}

/** The DM keypair sealed to a new device's pairing key: ciphertext and the sender's throwaway public key. */
export interface SealedKey {
  v: 1;
  /** The approving device's throwaway ECDH public key. */
  epk: PublicEcJwk;
  /** AES-GCM nonce, base64 (12 bytes). */
  iv: string;
  /** AES-GCM ciphertext and tag, base64. */
  ct: string;
}

const B64URL_32 = /^[A-Za-z0-9_-]{43}$/;
const B64 = /^[A-Za-z0-9+/]+={0,2}$/;
/** A sealed keypair is a few hundred bytes; anything far bigger isn't one. */
const MAX_CT = 8192;

/** A P-256 public JWK and nothing more: a JWK with `d` is a private key. */
export function isPublicEcJwk(k: unknown): k is PublicEcJwk {
  if (!k || typeof k !== 'object' || Array.isArray(k)) return false;
  const j = k as Record<string, unknown>;
  return (
    j.kty === 'EC' &&
    j.crv === 'P-256' &&
    typeof j.x === 'string' &&
    B64URL_32.test(j.x) &&
    typeof j.y === 'string' &&
    B64URL_32.test(j.y) &&
    !('d' in j)
  );
}

/** Just the public coordinates, whatever else a browser's export carried. */
export function publicCoords(k: PublicEcJwk): PublicEcJwk {
  return { kty: 'EC', crv: 'P-256', x: k.x, y: k.y };
}

/** Exactly { v: 1, epk, iv, ct }, with a public epk and base64 iv and ct. */
export function isSealedKey(blob: unknown): blob is SealedKey {
  if (!blob || typeof blob !== 'object' || Array.isArray(blob)) return false;
  const b = blob as Record<string, unknown>;
  const keys = Object.keys(b).sort().join(',');
  if (keys !== 'ct,epk,iv,v') return false;
  return (
    b.v === 1 &&
    isPublicEcJwk(b.epk) &&
    Object.keys(b.epk as object).length === 4 &&
    typeof b.iv === 'string' &&
    b.iv.length === 16 &&
    B64.test(b.iv) &&
    typeof b.ct === 'string' &&
    b.ct.length >= 24 &&
    b.ct.length <= MAX_CT &&
    B64.test(b.ct)
  );
}

/** What the code fingerprints: the public key's coordinates. */
export function pairingFingerprintInput(k: PublicEcJwk): string {
  return `babelr-pair-v1:P-256:${k.x}:${k.y}`;
}

/** The code from SHA-256(pairingFingerprintInput(key)): 8 characters, 40 bits, shown "ABCD-EFGH". */
export function pairingCodeFromDigest(digest: Uint8Array): string {
  let out = '';
  for (let i = 0; i < 8; i++) out += ALPHABET[digest[i] & 31];
  return out.slice(0, 4) + '-' + out.slice(4);
}

/** The additional data a sealed key is bound to, so it opens only for its own request. */
export function pairingAad(requestId: string): string {
  return `babelr-pair-v1:${requestId}`;
}
