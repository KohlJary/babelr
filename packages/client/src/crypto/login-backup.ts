// SPDX-License-Identifier: MIT
/**
 * Login brings your DMs (docs/dm-key-login-backup.md). The server keeps one copy of the DM
 * keypair, wrapped in this browser with the account password (crypto/backup.ts's line), so a
 * new device that signs in with the password has the key with nothing asked.
 *
 * The account's published public key is the truth. On sign-in this compares fingerprints of the
 * published key, this device's key and the backup's key once unwrapped, and moves a key only
 * toward the published one. A backup is never overwritten on its own when it won't open: the
 * person is asked for their previous password (or chooses this device's key) first.
 *
 * Plain functions over their dependencies, like device-key.ts, so every row of the doc's table
 * is testable without IndexedDB or a server. useAuth wires in the real ones.
 */
import { BackupError, importKeyBackup, keyWrapper } from './backup';
import { settleKey } from './device-key';
import type { DeviceKeyDeps } from './device-key';

export interface LoginBackupDeps extends DeviceKeyDeps {
  /** The server copy: `blob` null when there is none; `off` when the person turned it off. */
  getKeyBackup: () => Promise<{ blob: string | null; off: boolean }>;
  /** `currentPassword`, when given, is checked by the server first (Settings' turn-on). */
  putKeyBackup: (blob: string, currentPassword?: string) => Promise<void>;
  /** PBKDF2 iterations for new wraps; tests make it small. Default: backup.ts's 600,000. */
  iterations?: number;
}

type Wrap = (pair: CryptoKeyPair) => Promise<string>;

/** RFC 7638 thumbprint: SHA-256 over the public JWK's required members, in order. */
export async function fingerprint(jwk: JsonWebKey): Promise<string> {
  const canonical = JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y });
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export type SignInOutcome =
  /** The person turned the backup off: nothing read, nothing written. */
  | { kind: 'off' }
  /** No backup before; this device's key (made now if it was the first) is wrapped and stored. */
  | { kind: 'saved' }
  /** The backup and this device both hold the published key. */
  | { kind: 'kept' }
  /** The backup held an older key; this device's (the published one) replaced it. */
  | { kind: 'rewrapped' }
  /** This device held an older key; the backup's (the published one) replaced it. */
  | { kind: 'replaced-local' }
  /** This device had no key; the backup's is stored here. Nothing published. */
  | { kind: 'restored' }
  /** Neither this device's key nor the backup's is the published one. Nothing touched. */
  | { kind: 'conflict' }
  /** The backup won't open with this password. Nothing touched; `recovery` asks first. */
  | { kind: 'stranded'; recovery: StrandedRecovery }
  /** The backup isn't a readable line at all. Nothing touched. */
  | { kind: 'unreadable' }
  /** Nothing to save: the key is on another device and there's no backup. */
  | { kind: 'none' };

export interface StrandedRecovery {
  /** This device holds the published key, so "save this device's key instead" is a real choice. */
  localIsPublished: boolean;
  /** Open the backup with the password it was made with, then re-wrap it with the current one.
   *  Throws BackupError('passphrase') if that isn't it either; nothing changes then. */
  withPreviousPassword: (previous: string) => Promise<SignInOutcome>;
  /** The person chose this device's key over the stranded copy: wrap it with the current
   *  password and replace the backup. Only when `localIsPublished`. */
  saveThisDevicesKey: () => Promise<void>;
}

interface KeysHere {
  local: CryptoKeyPair | null;
  published: JsonWebKey | null;
}

async function keysHere(deps: LoginBackupDeps): Promise<KeysHere> {
  const local = await deps.loadKeyPair();
  const me = await deps.getMe();
  const { publicKey } = await deps.getUserPublicKey(me.id);
  return { local, published: publicKey ?? null };
}

async function fpOf(key: CryptoKey, deps: LoginBackupDeps): Promise<string> {
  return fingerprint(await deps.exportJwk(key));
}

/**
 * What the backup's key and this device's key should become, measured against the published
 * key. Returns which key the backup should hold afterwards (for a stranded backup's re-wrap).
 */
async function reconcile(
  opened: CryptoKeyPair,
  here: KeysHere,
  wrap: () => Promise<Wrap>,
  deps: LoginBackupDeps,
): Promise<{ outcome: SignInOutcome; backupHolds: CryptoKeyPair }> {
  const { local, published } = here;
  if (!local) {
    // Publish nothing: the account's public key is already published.
    await deps.saveKeyPair(opened);
    return { outcome: { kind: 'restored' }, backupHolds: opened };
  }
  const fpB = await fpOf(opened.publicKey, deps);
  const fpL = await fpOf(local.publicKey, deps);
  // An account with no published key has no truth to measure against: only agreement counts.
  const fpP = published ? await fingerprint(published) : null;
  const localOk = fpP ? fpL === fpP : fpL === fpB;
  const backupOk = fpP ? fpB === fpP : fpL === fpB;
  if (localOk && backupOk) return { outcome: { kind: 'kept' }, backupHolds: opened };
  if (localOk) {
    await deps.putKeyBackup(await (await wrap())(local));
    return { outcome: { kind: 'rewrapped' }, backupHolds: local };
  }
  if (backupOk) {
    await deps.saveKeyPair(opened);
    return { outcome: { kind: 'replaced-local' }, backupHolds: opened };
  }
  return { outcome: { kind: 'conflict' }, backupHolds: opened };
}

/** Run once per derivation, and only if something needs wrapping. */
function lazyWrapper(password: string, iterations: number | undefined): () => Promise<Wrap> {
  let made: Promise<Wrap> | null = null;
  return () => (made ??= keyWrapper(password, iterations));
}

/**
 * On sign-in with a password (after any 2FA step), with the password still in memory. Never
 * throws for a backup that won't open: that's an outcome. Network and storage errors do throw,
 * and the caller carries on signing in without the backup.
 */
export async function signInBackup(
  password: string,
  deps: LoginBackupDeps,
): Promise<SignInOutcome> {
  const backup = await deps.getKeyBackup();
  if (backup.off) return { kind: 'off' };
  const wrap = lazyWrapper(password, deps.iterations);
  const here = await keysHere(deps);

  if (!backup.blob) {
    // The existing quiet path: a first device makes a key, a device with one publishes it, and
    // a device without the account's key (it lives on another device) gets nothing to save.
    const settled = await settleKey(deps);
    if (settled.state !== 'ready') return { kind: 'none' };
    await deps.putKeyBackup(await (await wrap())(settled.pair));
    return { kind: 'saved' };
  }

  let opened: CryptoKeyPair;
  try {
    opened = await importKeyBackup(backup.blob, password);
  } catch (err) {
    if (!(err instanceof BackupError)) throw err;
    if (err.reason !== 'passphrase') return { kind: 'unreadable' };
    // Hold the current password's wrapping key (not the password) for the recovery step.
    const current = await wrap();
    return {
      kind: 'stranded',
      recovery: await strandedRecovery(backup.blob, here, current, deps),
    };
  }
  return (await reconcile(opened, here, wrap, deps)).outcome;
}

async function strandedRecovery(
  blob: string,
  here: KeysHere,
  current: Wrap,
  deps: LoginBackupDeps,
): Promise<StrandedRecovery> {
  const localIsPublished =
    !!here.local &&
    !!here.published &&
    (await fpOf(here.local.publicKey, deps)) === (await fingerprint(here.published));
  return {
    localIsPublished,
    withPreviousPassword: async (previous) => {
      const opened = await importKeyBackup(blob, previous); // throws on the wrong one
      // Look again: the device may have changed while the prompt was up.
      const now = await keysHere(deps);
      const { outcome, backupHolds } = await reconcile(opened, now, async () => current, deps);
      // Whatever it settled on, the backup ends up under the current password.
      if (outcome.kind !== 'rewrapped') await deps.putKeyBackup(await current(backupHolds));
      return outcome;
    },
    saveThisDevicesKey: async () => {
      if (!localIsPublished || !here.local) {
        throw new Error("This device's key isn't the account's, so it can't replace the backup.");
      }
      await deps.putKeyBackup(await current(here.local));
    },
  };
}

export type PasswordChangeOutcome =
  /** The new password wraps this device's key, stored with the change in one request. */
  | { kind: 'rewrapped' }
  /** Changed, but the saved key still uses the old password (no matching key on this device). */
  | { kind: 'stale' }
  /** Changed; there's no backup to think about (none, or turned off). */
  | { kind: 'changed' };

/**
 * PUT /auth/password, with this device's key wrapped under the new password in the same request
 * when this device holds the account's key. The server swaps both in one transaction.
 */
export async function changePasswordWithBackup(
  currentPassword: string,
  newPassword: string,
  deps: LoginBackupDeps & {
    changePassword: (current: string, next: string, keyBackup?: string) => Promise<void>;
  },
): Promise<PasswordChangeOutcome> {
  const backup = await deps.getKeyBackup();
  if (backup.off) {
    await deps.changePassword(currentPassword, newPassword);
    return { kind: 'changed' };
  }
  const { local, published } = await keysHere(deps);
  const localIsPublished =
    !!local &&
    !!published &&
    (await fpOf(local.publicKey, deps)) === (await fingerprint(published));
  if (local && localIsPublished) {
    const blob = await (await keyWrapper(newPassword, deps.iterations))(local);
    await deps.changePassword(currentPassword, newPassword, blob);
    return { kind: 'rewrapped' };
  }
  await deps.changePassword(currentPassword, newPassword);
  return backup.blob ? { kind: 'stale' } : { kind: 'changed' };
}

/** Settings: turn the backup on, with the account password, from this device's key. The
 *  server checks the password, so a typo can't leave a backup nobody can open. */
export async function turnBackupOn(password: string, deps: LoginBackupDeps): Promise<void> {
  const { local, published } = await keysHere(deps);
  if (!local) throw new BackupError('format', 'This device has no DM key to save.');
  if (published && (await fpOf(local.publicKey, deps)) !== (await fingerprint(published))) {
    throw new BackupError('format', "This device's DM key isn't your account's current key.");
  }
  await deps.putKeyBackup(await (await keyWrapper(password, deps.iterations))(local), password);
}
