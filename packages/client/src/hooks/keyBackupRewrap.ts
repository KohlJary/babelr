// SPDX-License-Identifier: MIT
/**
 * Set when a key was made or brought here while the backup is on: the saved copy holds the old
 * key and needs the password to catch up (crypto/login-backup.ts, backupNeedsRewrap).
 * KeyBackupRewrapPrompt shows it wherever it's mounted (the chat banner, Settings).
 */
const EVENT = 'babelr:key-backup-rewrap';
let pending = false;

export function setKeyBackupRewrap(on: boolean): void {
  pending = on;
  window.dispatchEvent(new Event(EVENT));
}

export function keyBackupRewrapPending(): boolean {
  return pending;
}

export function onKeyBackupRewrap(listener: () => void): () => void {
  window.addEventListener(EVENT, listener);
  return () => window.removeEventListener(EVENT, listener);
}
