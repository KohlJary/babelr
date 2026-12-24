// SPDX-License-Identifier: MIT
/**
 * A plain line about the password-saved DM key, said once after sign-in or a password change
 * (crypto/login-backup.ts) and shown by E2EKeyBanner until dismissed. Kept in memory only.
 */
import type { UIStringKey } from '@babelr/shared';

const EVENT = 'babelr:key-backup-notice';
let current: UIStringKey | null = null;

export function setKeyBackupNotice(key: UIStringKey | null): void {
  current = key;
  window.dispatchEvent(new Event(EVENT));
}

export function keyBackupNotice(): UIStringKey | null {
  return current;
}

export function onKeyBackupNotice(listener: () => void): () => void {
  window.addEventListener(EVENT, listener);
  return () => window.removeEventListener(EVENT, listener);
}
