// SPDX-License-Identifier: MIT
import { useState } from 'react';
import { useT } from '../i18n/I18nProvider';
import { BackupError } from '../crypto';
import type { StrandedRecovery } from '../crypto/login-backup';
import { DM_KEY_CHANGED } from '../hooks/useE2E';
import { tellKeyBackupOutcome } from '../hooks/keyBackupNotice';

/**
 * When the DM key saved with the password won't open with the current one (the password was
 * changed on a device without the key). Asks for the previous password first; the saved copy is
 * never replaced unless the person chooses to. A screen of its own right after sign-in, or
 * `inline` inside the banner and Settings (OpenSavedCopy).
 */
export function KeyBackupRecovery({
  recovery,
  onDone,
  inline = false,
}: {
  recovery: StrandedRecovery;
  /** Closed: opened, saved, or "Not now". */
  onDone: () => void;
  inline?: boolean;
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
      // Settle again whatever happened: a key may have been stored before a later step failed,
      // and the page should show it without a reload.
      window.dispatchEvent(new Event(DM_KEY_CHANGED));
      setBusy(false);
    }
  };

  const openIt = () =>
    run(async () => {
      tellKeyBackupOutcome(await recovery.withPreviousPassword(previous), inline);
    });

  const input = (
    <input
      type="password"
      value={previous}
      onChange={(e) => setPrevious(e.target.value)}
      placeholder={t('keyBackup.previousPassword')}
      aria-label={t('keyBackup.previousPassword')}
      autoComplete="off"
      autoFocus
    />
  );

  if (inline) {
    return (
      <div className="key-backup-inline" role="group">
        <span className="verification-banner-text">
          {t('keyBackup.strandedTitle')} {t('keyBackup.strandedBody')}
        </span>
        <form
          className="key-backup-inline-form"
          onSubmit={(e) => {
            e.preventDefault();
            void openIt();
          }}
        >
          {input}
          <button type="submit" className="verification-banner-btn" disabled={busy || !previous}>
            {t('keyBackup.open')}
          </button>
          {recovery.localIsPublished && (
            <button
              type="button"
              className="verification-banner-btn"
              disabled={busy}
              onClick={() => void run(recovery.saveThisDevicesKey)}
            >
              {t('keyBackup.useThisDevice')}
            </button>
          )}
          <button
            type="button"
            className="verification-banner-btn"
            disabled={busy}
            onClick={onDone}
          >
            {t('keyBackup.notNow')}
          </button>
        </form>
        {error && (
          <span className="verification-banner-text" role="alert">
            {error}
          </span>
        )}
      </div>
    );
  }

  return (
    <div className="auth-container">
      <h1>{t('keyBackup.strandedTitle')}</h1>
      <p className="auth-subtitle">{t('keyBackup.strandedBody')}</p>
      <form
        className="auth-form"
        onSubmit={(e) => {
          e.preventDefault();
          void openIt();
        }}
      >
        {input}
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
