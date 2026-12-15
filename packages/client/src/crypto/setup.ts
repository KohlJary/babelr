// SPDX-License-Identifier: MIT
/**
 * What a device does with its DM key on startup.
 *
 * The keypair lives in this browser only; the account carries just the
 * public half. Before, a device with no keypair made one and published it
 * over the account's key, silently: the new device couldn't open anything
 * older, and the device that held the old key stopped opening anything new.
 * Now a device never replaces the account's key on its own. It asks.
 */

export type KeySetup =
  /** Nothing anywhere: a first device. Make a key and publish it. */
  | 'generate'
  /** This device has a key and the account has none: publish ours. */
  | 'publish'
  /** This device's key is the account's. */
  | 'ready'
  /** The account has a key this device doesn't hold: bring it here, or start over. */
  | 'missing'
  /** This device holds a key, but the account's is a different one (another device replaced it). */
  | 'mismatch';

function sameKey(a: JsonWebKey, b: JsonWebKey): boolean {
  return a.x === b.x && a.y === b.y && a.crv === b.crv;
}

export function keySetup(local: JsonWebKey | null, onServer: JsonWebKey | null): KeySetup {
  if (!local) return onServer ? 'missing' : 'generate';
  if (!onServer) return 'publish';
  return sameKey(local, onServer) ? 'ready' : 'mismatch';
}
