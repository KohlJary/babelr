// SPDX-License-Identifier: MIT
/**
 * What a device does with its DM key, as plain functions over their dependencies, so the
 * decisions are testable without IndexedDB or a server (useE2E wires in the real ones).
 *
 * - `settleKey`: on startup. An account with no key anywhere gets one quietly (no question to
 *   answer: there's nothing older to lose). An account whose key is on another device gets
 *   'missing', and the existing E2EKeyBanner says so (a backup line, a QR link, or pairing in
 *   Settings › Messages › DM key bring it over).
 * - `adoptPair`: a keypair brought here (pairing, a backup line, a QR link) becomes this
 *   device's, and the account's again if a newer key had replaced it.
 * - `startFresh`: a new key here, published as the account's (useE2E.claimKeyHere).
 */
import { keySetup } from './setup';

export interface DeviceKeyDeps {
  loadKeyPair: () => Promise<CryptoKeyPair | null>;
  saveKeyPair: (pair: CryptoKeyPair) => Promise<void>;
  generateKeyPair: () => Promise<CryptoKeyPair>;
  exportJwk: (key: CryptoKey) => Promise<JsonWebKey>;
  getMe: () => Promise<{ id: string }>;
  getUserPublicKey: (id: string) => Promise<{ publicKey: JsonWebKey | null }>;
  setPublicKey: (jwk: JsonWebKey) => Promise<void>;
}

export type Settled =
  | { state: 'ready'; pair: CryptoKeyPair; generated: boolean }
  | { state: 'mismatch'; pair: CryptoKeyPair }
  | { state: 'missing' };

export async function settleKey(deps: DeviceKeyDeps): Promise<Settled> {
  const local = await deps.loadKeyPair();
  const me = await deps.getMe();
  const { publicKey: onServer } = await deps.getUserPublicKey(me.id);
  const setup = keySetup(local ? await deps.exportJwk(local.publicKey) : null, onServer ?? null);
  if (setup === 'generate') {
    const pair = await deps.generateKeyPair();
    await deps.saveKeyPair(pair);
    await deps.setPublicKey(await deps.exportJwk(pair.publicKey));
    return { state: 'ready', pair, generated: true };
  }
  if (setup === 'publish' && local) {
    await deps.setPublicKey(await deps.exportJwk(local.publicKey));
    return { state: 'ready', pair: local, generated: false };
  }
  if (setup === 'ready' && local) return { state: 'ready', pair: local, generated: false };
  if (setup === 'mismatch' && local) return { state: 'mismatch', pair: local };
  return { state: 'missing' };
}

/** Returns whether the account's published key changed (a saved copy may now be stale). */
export async function adoptPair(pair: CryptoKeyPair, deps: DeviceKeyDeps): Promise<boolean> {
  await deps.saveKeyPair(pair);
  const jwk = await deps.exportJwk(pair.publicKey);
  const me = await deps.getMe();
  const { publicKey: onServer } = await deps.getUserPublicKey(me.id);
  // The brought key is the account's unless it's older than a replacement: then it becomes it again.
  if (keySetup(jwk, onServer ?? null) === 'ready') return false;
  await deps.setPublicKey(jwk);
  return true;
}

export async function startFresh(deps: DeviceKeyDeps): Promise<CryptoKeyPair> {
  const pair = (await deps.loadKeyPair()) ?? (await deps.generateKeyPair());
  await deps.saveKeyPair(pair);
  await deps.setPublicKey(await deps.exportJwk(pair.publicKey));
  return pair;
}
