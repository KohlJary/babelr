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
import { adoptPair, settleKey, startFresh } from './device-key';
import type { DeviceKeyDeps } from './device-key';

export interface LoginBackupDeps extends DeviceKeyDeps {
  /** The server copy: `blob` null when there is none; `off` when the person turned it off. */
  getKeyBackup: () => Promise<{ blob: string | null; off: boolean }>;
  /** `currentPassword`, when given, is checked by the server first (Settings' turn-on). */
  putKeyBackup: (blob: string, currentPassword?: string) => Promise<void>;
  /** Whether this is the account's current password (the server checks; nothing is written). */
  checkPassword: (password: string) => Promise<boolean>;
  /** Turn the backup off: the server deletes its copy and remembers the choice. */
  deleteKeyBackup: () => Promise<void>;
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
  /** This device had no key, and the backup holds an older key than the published one (a key
   *  was made or brought somewhere without updating it). Nothing stored, nothing touched. */
  | { kind: 'stale-backup' }
  /** The backup won't open with this password. Nothing touched; `recovery` asks first. */
  | { kind: 'stranded'; recovery: StrandedRecovery }
  /** The backup isn't a readable line at all. Nothing touched. */
  | { kind: 'unreadable' }
  /** Nothing to save: the key is on another device and there's no backup. */
  | { kind: 'none' }
  /** "Open my saved copy" only: that isn't the current password. Nothing read or written. */
  | { kind: 'wrong-password' };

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
  const fpB = await fpOf(opened.publicKey, deps);
  // An account with no published key has no truth to measure against: only agreement counts.
  const fpP = published ? await fingerprint(published) : null;
  if (!local) {
    // An older key than the account's would open old DMs and none of the new ones, and the
    // banner would call it "replaced": store nothing, and leave the copy for the person to decide.
    if (fpP && fpB !== fpP) return { outcome: { kind: 'stale-backup' }, backupHolds: opened };
    // Publish nothing: the account's public key is already published.
    await deps.saveKeyPair(opened);
    return { outcome: { kind: 'restored' }, backupHolds: opened };
  }
  const fpL = await fpOf(local.publicKey, deps);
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
      // When it holds the account's key, it ends up under the current password. A stale or
      // conflicting copy is left exactly as it is: rewrapping it would only make it look current.
      if (
        outcome.kind === 'restored' ||
        outcome.kind === 'kept' ||
        outcome.kind === 'replaced-local'
      ) {
        await deps.putKeyBackup(await current(backupHolds));
      }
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

/**
 * After a key is made or brought here and published as the account's (a fresh key, "use this
 * device's key", pairing, a QR link, a backup line), the saved copy holds the old key. None of
 * those paths has the password, so the caller asks for it: `rewrapAfterKeyChange` with it, or
 * `dropStaleBackup` if the person declines.
 */
export async function backupNeedsRewrap(deps: LoginBackupDeps): Promise<boolean> {
  const backup = await deps.getKeyBackup();
  return !backup.off && !!backup.blob;
}

/** A new key here (useE2E.claimKeyHere), and whether the saved copy now needs the password. */
export async function claimFresh(
  deps: LoginBackupDeps,
): Promise<{ pair: CryptoKeyPair; backupNeedsPassword: boolean }> {
  const pair = await startFresh(deps);
  return { pair, backupNeedsPassword: await backupNeedsRewrap(deps) };
}

/** A key brought here (pairing, a QR link, a backup line). The saved copy only needs the
 *  password if this changed the published key; bringing the account's own key changes nothing. */
export async function adoptBrought(
  pair: CryptoKeyPair,
  deps: LoginBackupDeps,
): Promise<{ backupNeedsPassword: boolean }> {
  const published = await adoptPair(pair, deps);
  return { backupNeedsPassword: published && (await backupNeedsRewrap(deps)) };
}

/** The person gave their password: the saved copy now holds this device's (the account's) key. */
export async function rewrapAfterKeyChange(password: string, deps: LoginBackupDeps): Promise<void> {
  await turnBackupOn(password, deps);
}

/** The person declined: a copy of the old key is worse than none, so it goes, and the backup is
 *  off until they turn it on again. */
export async function dropStaleBackup(deps: LoginBackupDeps): Promise<void> {
  await deps.deleteKeyBackup();
}

/**
 * Settings and the keyless banner, once signed in: "Open my saved copy". The person types their
 * current password, and the server confirms it first: only then is a copy that won't open one
 * made with an older password ('stranded', with the previous-password step). Without that check
 * a typo looked like a password change: the person was sent to the previous-password step, and
 * the re-save was refused after the key had already been stored. Every write is checked too.
 */
export async function openSavedCopy(
  password: string,
  deps: LoginBackupDeps,
): Promise<SignInOutcome> {
  if (!(await deps.checkPassword(password))) return { kind: 'wrong-password' };
  return signInBackup(password, {
    ...deps,
    putKeyBackup: (blob) => deps.putKeyBackup(blob, password),
  });
}
