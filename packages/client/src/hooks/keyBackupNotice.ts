// SPDX-License-Identifier: MIT
/**
 * A plain line about the password-saved DM key, said once after sign-in, opening the saved copy,
 * or a key change (crypto/login-backup.ts), and shown by E2EKeyBanner (and Settings) until
 * dismissed. It lives outside the components because the banner that asked unmounts the moment
 * the key arrives. Kept in memory only.
 *
 * Also remembers, for this tab, that the saved copy was found stale, so "Open my saved copy"
 * stops being offered until the copy is saved again.
 */
import type { UIStringKey } from '@babelr/shared';
import type { SignInOutcome } from '../crypto/login-backup';

const EVENT = 'babelr:key-backup-notice';
let current: UIStringKey | null = null;
let stale = false;

export function setKeyBackupNotice(key: UIStringKey | null): void {
  current = key;
  window.dispatchEvent(new Event(EVENT));
}

export function keyBackupNotice(): UIStringKey | null {
  return current;
}

export function savedCopyStale(): boolean {
  return stale;
}

export function setSavedCopyStale(on: boolean): void {
  stale = on;
  window.dispatchEvent(new Event(EVENT));
}

export function onKeyBackupNotice(listener: () => void): () => void {
  window.addEventListener(EVENT, listener);
  return () => window.removeEventListener(EVENT, listener);
}

/** What to say about an outcome. `opened`: the person asked (Open my saved copy), so a key
 *  arriving is worth saying; at sign-in it just works and says nothing. */
export function noticeFor(outcome: SignInOutcome, opened: boolean): UIStringKey | null {
  switch (outcome.kind) {
    case 'restored':
    case 'replaced-local':
    case 'kept':
    case 'rewrapped':
    case 'saved':
      return opened ? 'keyBackup.opened' : null;
    case 'stale-backup':
      return 'keyBackup.staleBackup';
    case 'conflict':
      return 'keyBackup.conflict';
    case 'unreadable':
      return 'keyBackup.unreadable';
    case 'none':
    case 'off':
      return opened ? 'keyBackup.nothingSaved' : null;
    default:
      return null;
  }
}

/** Say it, and remember a stale copy. */
export function tellKeyBackupOutcome(outcome: SignInOutcome, opened: boolean): void {
  if (outcome.kind === 'stale-backup') setSavedCopyStale(true);
  const line = noticeFor(outcome, opened);
  if (line) setKeyBackupNotice(line);
}
