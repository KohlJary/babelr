// SPDX-License-Identifier: MIT
import { useEffect, useState } from 'react';
import { dropStaleBackup, rewrapAfterKeyChange } from '../crypto/login-backup';
import { loginBackupDeps } from '../hooks/useE2E';
import {
  keyBackupRewrapPending,
  onKeyBackupRewrap,
  setKeyBackupRewrap,
} from '../hooks/keyBackupRewrap';
import { setKeyBackupNotice, setSavedCopyStale } from '../hooks/keyBackupNotice';
import { useT } from '../i18n/I18nProvider';

/**
 * A key was made or brought here while the backup is on, so the saved copy holds the old key.
 * Asks for the password to save the new one; declining deletes the stale copy and says so.
 */
export function KeyBackupRewrapPrompt() {
  const t = useT();
  const [pending, setPending] = useState(keyBackupRewrapPending);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => onKeyBackupRewrap(() => setPending(keyBackupRewrapPending())), []);

  if (!pending) return null;

  const run = async (fn: () => Promise<void>, notice: Parameters<typeof setKeyBackupNotice>[0]) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      setPassword('');
      setKeyBackupRewrap(false);
      setKeyBackupNotice(notice);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="verification-banner verification-banner-wrap" role="alertdialog">
      <span className="verification-banner-text">{t('keyBackup.rewrapTitle')}</span>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            await rewrapAfterKeyChange(password, loginBackupDeps);
            setSavedCopyStale(false);
          }, 'keyBackup.rewrapDone');
        }}
      >
        <input
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder={t('keyBackup.passwordPrompt')}
          aria-label={t('keyBackup.passwordPrompt')}
          autoComplete="current-password"
        />{' '}
        <button type="submit" className="verification-banner-btn" disabled={busy || !password}>
          {t('keyBackup.rewrapSave')}
        </button>{' '}
        <button
          type="button"
          className="verification-banner-btn"
          disabled={busy}
          onClick={() => void run(() => dropStaleBackup(loginBackupDeps), 'keyBackup.removedStale')}
        >
          {t('keyBackup.rewrapDecline')}
        </button>
      </form>
      {error && <span className="verification-banner-text">{error}</span>}
    </div>
  );
}
