// SPDX-License-Identifier: MIT
import { useState } from 'react';
import { useT } from '../i18n/I18nProvider';
import { BackupError } from '../crypto';
import type { StrandedRecovery } from '../crypto/login-backup';
import { DM_KEY_CHANGED } from '../hooks/useE2E';
import { setKeyBackupNotice } from '../hooks/keyBackupNotice';

/**
 * Right after sign-in, when the DM key saved with the password won't open with this one (the
 * password was changed on a device without the key). Asks for the previous password first;
 * the saved copy is never replaced unless the person chooses to.
 */
export function KeyBackupRecovery({
  recovery,
  onDone,
}: {
  recovery: StrandedRecovery;
  onDone: () => void;
}) {
  const t = useT();
  const [previous, setPrevious] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      window.dispatchEvent(new Event(DM_KEY_CHANGED));
      onDone();
    } catch (err) {
      setError(
        err instanceof BackupError && err.reason === 'passphrase'
          ? t('keyBackup.wrongPrevious')
          : err instanceof Error
            ? err.message
            : String(err),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-container">
      <h1>{t('keyBackup.strandedTitle')}</h1>
      <p className="auth-subtitle">{t('keyBackup.strandedBody')}</p>
      <form
        className="auth-form"
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            const outcome = await recovery.withPreviousPassword(previous);
            if (outcome.kind === 'conflict') setKeyBackupNotice('keyBackup.conflict');
          });
        }}
      >
        <input
          type="password"
          value={previous}
          onChange={(e) => setPrevious(e.target.value)}
          placeholder={t('keyBackup.previousPassword')}
          aria-label={t('keyBackup.previousPassword')}
          autoComplete="off"
          autoFocus
        />
        {error && <div className="auth-error">{error}</div>}
        <button type="submit" className="auth-submit" disabled={busy || !previous}>
          {t('keyBackup.open')}
        </button>
        {recovery.localIsPublished && (
          <button
            type="button"
            className="auth-submit auth-sso-btn"
            disabled={busy}
            onClick={() => void run(recovery.saveThisDevicesKey)}
          >
            {t('keyBackup.useThisDevice')}
          </button>
        )}
        <button type="button" className="auth-tab" disabled={busy} onClick={onDone}>
          {t('keyBackup.notNow')}
        </button>
        <p className="auth-hint">{t('keyBackup.notNowHint')}</p>
      </form>
    </div>
  );
}
