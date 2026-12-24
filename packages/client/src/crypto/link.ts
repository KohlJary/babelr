// SPDX-License-Identifier: MIT
/**
 * "Scan this QR code": moving the DM key to a phone without typing a backup line.
 *
 * The laptop makes the usual backup line (backup.ts: PBKDF2 600k, AES-GCM) with a random
 * 8-character code as its passphrase, and shows a QR of `<origin>/#link-key=<line>` with the
 * code beside it. The phone's own camera opens the URL. A fragment never reaches the server; the
 * client takes it out of the address bar before anything else runs (captureLinkKey, from
 * main.tsx), keeps it in this tab's sessionStorage until it's used, and asks for the code.
 *
 * The code isn't in the QR, so a photo of the QR alone isn't the key. A photo of the whole screen
 * (QR and code) is, so the panel hides both after LINK_SHOW_MS.
 */
import { exportKeyBackup, importKeyBackup, BackupError } from './backup';

export const LINK_PARAM = 'link-key';
export const LINK_SHOW_MS = 120_000;
const STORE_KEY = 'babelr-link-key';
// Crockford base32: no I, L, O or U, so a code read off a screen can't be misread.
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const CODE_LENGTH = 8;

/** A random code, shown as "ABCD-EFGH". 40 bits, behind 600k PBKDF2 rounds. */
export function newLinkCode(
  rand: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n)),
): string {
  const bytes = rand(CODE_LENGTH);
  let out = '';
  for (const b of bytes) out += ALPHABET[b & 31];
  return out.slice(0, 4) + '-' + out.slice(4);
}

/** What someone typed, as the passphrase: case, spaces and dashes don't matter, and the
 *  letters Crockford maps (O to 0, I and L to 1) are read as it does. */
export function normalizeCode(typed: string): string {
  return typed.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
}

/** The origin a link for another device should use: the server's public URL (PUBLIC_URL) when
 *  it has one, else this page's origin. A laptop on localhost:3000 can't send a phone to localhost
 *  (Kohl, 2026-12-24). */
export function linkBase(publicUrl: string | null | undefined, pageOrigin: string): string {
  const pub = (publicUrl ?? '').trim().replace(/\/+$/, '');
  if (pub && /^https?:\/\//.test(pub)) return pub;
  return pageOrigin.replace(/\/+$/, '');
}

/** linkBase, asking the server for its public URL (GET /auth/link-base). */
export async function fetchLinkBase(
  pageOrigin: string = window.location.origin,
  get: (url: string) => Promise<Response> = (url) => fetch(url, { credentials: 'same-origin' }),
): Promise<string> {
  try {
    const res = await get('/api/auth/link-base');
    if (res.ok) {
      const body = (await res.json()) as { publicUrl?: string | null };
      return linkBase(body.publicUrl, pageOrigin);
    }
  } catch {
    // an older server, or offline: this page's origin
  }
  return linkBase(null, pageOrigin);
}

/** The URL for the QR, and the code to show beside it. */
export async function makeLink(
  keyPair: CryptoKeyPair,
  origin: string,
  code: string = newLinkCode(),
  iterations?: number,
): Promise<{ url: string; code: string }> {
  const line = await exportKeyBackup(keyPair, normalizeCode(code), iterations);
  return { url: `${origin}/#${LINK_PARAM}=${encodeURIComponent(line)}`, code };
}

/** The backup line in a `#link-key=` fragment, or null. */
export function lineFromHash(hash: string): string | null {
  const h = hash.startsWith('#') ? hash.slice(1) : hash;
  if (!h.startsWith(LINK_PARAM + '=')) return null;
  try {
    return decodeURIComponent(h.slice(LINK_PARAM.length + 1)) || null;
  } catch {
    return null;
  }
}

/**
 * Run first, before any network request: if the address has a `#link-key=` fragment, take it
 * out of the address bar (history.replaceState) and keep the line in this tab's sessionStorage,
 * so a sign-in in between doesn't lose it. Returns the line, or null.
 */
export function captureLinkKey(
  loc: Pick<Location, 'hash' | 'pathname' | 'search'> = window.location,
  history: Pick<History, 'replaceState'> = window.history,
  store: Pick<Storage, 'setItem'> = window.sessionStorage,
): string | null {
  const line = lineFromHash(loc.hash);
  if (!line) return null;
  history.replaceState(null, '', loc.pathname + loc.search);
  try {
    store.setItem(STORE_KEY, line);
  } catch {
    // Storage off: the prompt still gets it from pendingLink below for this page load.
  }
  pending = line;
  return line;
}

let pending: string | null = null;

/** A captured line waiting for its code, or null. */
export function pendingLink(
  store: Pick<Storage, 'getItem'> = window.sessionStorage,
): string | null {
  if (pending) return pending;
  try {
    return store.getItem(STORE_KEY);
  } catch {
    return null;
  }
}

export function clearPendingLink(store: Pick<Storage, 'removeItem'> = window.sessionStorage): void {
  pending = null;
  try {
    store.removeItem(STORE_KEY);
  } catch {
    /* nothing kept */
  }
}

/** The keypair from a link line and the code. Throws BackupError (reason 'passphrase')
 *  on a wrong code, as importKeyBackup does. */
export async function openLink(line: string, typedCode: string): Promise<CryptoKeyPair> {
  const code = normalizeCode(typedCode);
  if (code.length !== CODE_LENGTH) {
    throw new BackupError('passphrase', `The code is ${CODE_LENGTH} characters, like ABCD-EFGH.`);
  }
  return importKeyBackup(line, code);
}
