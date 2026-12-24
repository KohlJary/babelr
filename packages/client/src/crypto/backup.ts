// SPDX-License-Identifier: MIT
/**
 * Moving your DM key to another device.
 *
 * The ECDH keypair lives in one browser's IndexedDB. A second device (or a
 * cleared browser) has none, and every DM encrypted to the old key fails
 * there. A backup is the keypair as JWKs, encrypted with a key derived from
 * a passphrase (PBKDF2-SHA-256, AES-GCM), as one copyable line. The server
 * never sees it, so the passphrase is the only thing protecting it.
 */

const PREFIX = 'babelr-dm-key-v1:';
const ITERATIONS = 600_000;
const ECDH_PARAMS: EcKeyImportParams = { name: 'ECDH', namedCurve: 'P-256' };
export const MIN_PASSPHRASE = 8;

export class BackupError extends Error {
  constructor(
    public readonly reason: 'format' | 'passphrase' | 'short',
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

async function wrappingKey(
  passphrase: string,
  salt: Uint8Array<ArrayBuffer>,
  iterations: number,
): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(passphrase),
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

/**
 * Wraps keypairs with `passphrase` under one fresh salt: the PBKDF2 work is done once, here.
 * What it holds is a non-extractable AES key, not the passphrase, so sign-in can keep one for a
 * moment (a stranded backup waiting for the previous password) without keeping the password.
 * Each wrap still gets its own IV.
 */
export async function keyWrapper(
  passphrase: string,
  iterations = ITERATIONS,
): Promise<(keyPair: CryptoKeyPair) => Promise<string>> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await wrappingKey(passphrase, salt, iterations);
  return async (keyPair) => {
    const payload = JSON.stringify({
      publicKey: await crypto.subtle.exportKey('jwk', keyPair.publicKey),
      privateKey: await crypto.subtle.exportKey('jwk', keyPair.privateKey),
    });
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      key,
      new TextEncoder().encode(payload),
    );
    return (
      PREFIX +
      b64(
        new TextEncoder().encode(
          JSON.stringify({ i: iterations, s: b64(salt), v: b64(iv), c: b64(ct) }),
        ),
      )
    );
  };
}

/** The keypair as one line, encrypted with `passphrase`. */
export async function exportKeyBackup(
  keyPair: CryptoKeyPair,
  passphrase: string,
  iterations = ITERATIONS,
): Promise<string> {
  if (passphrase.length < MIN_PASSPHRASE) {
    throw new BackupError('short', `Use a passphrase of at least ${MIN_PASSPHRASE} characters.`);
  }
  return (await keyWrapper(passphrase, iterations))(keyPair);
}

/** The keypair from a backup line. Throws BackupError on a bad line or passphrase. */
export async function importKeyBackup(text: string, passphrase: string): Promise<CryptoKeyPair> {
  const line = text.trim();
  if (!line.startsWith(PREFIX))
    throw new BackupError('format', "That isn't a Babelr DM key backup.");
  let parts: { i: number; s: string; v: string; c: string };
  try {
    parts = JSON.parse(new TextDecoder().decode(unb64(line.slice(PREFIX.length))));
  } catch {
    throw new BackupError(
      'format',
      'That backup is incomplete or damaged. Copy the whole line again.',
    );
  }
  // The count comes from the line, which may now come from the server: bound it, so a line can't
  // make this tab run PBKDF2 for minutes.
  if (!Number.isInteger(parts.i) || parts.i < 1000 || parts.i > 10_000_000) {
    throw new BackupError(
      'format',
      'That backup is incomplete or damaged. Copy the whole line again.',
    );
  }
  const key = await wrappingKey(passphrase, unb64(parts.s), parts.i);
  let plain: ArrayBuffer;
  try {
    plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: unb64(parts.v) },
      key,
      unb64(parts.c),
    );
  } catch {
    throw new BackupError('passphrase', "That passphrase doesn't open this backup.");
  }
  const { publicKey, privateKey } = JSON.parse(new TextDecoder().decode(plain));
  return {
    publicKey: await crypto.subtle.importKey('jwk', publicKey, ECDH_PARAMS, true, []),
    privateKey: await crypto.subtle.importKey('jwk', privateKey, ECDH_PARAMS, true, ['deriveKey']),
  };
}
