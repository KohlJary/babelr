// SPDX-License-Identifier: MIT
import { useState } from 'react';
import { openSavedCopy } from '../crypto/login-backup';
import type { StrandedRecovery } from '../crypto/login-backup';
import { DM_KEY_CHANGED, loginBackupDeps } from '../hooks/useE2E';
import { tellKeyBackupOutcome } from '../hooks/keyBackupNotice';
import { useT } from '../i18n/I18nProvider';
import { KeyBackupRecovery } from './KeyBackupRecovery';

/**
 * "Open my saved copy", for a device that's signed in without the key (the keyless banner,
 * Settings). Asks for the current password, which the server confirms first; then the previous
 * one only if the copy was made with it. The way back after "Not now" on the sign-in screen, and
 * the way in for a device that was signed in before the backup existed. What happened is said
 * through keyBackupNotice, because this component unmounts as soon as the key arrives.
 */
export function OpenSavedCopy({ buttonClass }: { buttonClass: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stranded, setStranded] = useState<StrandedRecovery | null>(null);

  if (stranded) {
    return (
      <KeyBackupRecovery
        recovery={stranded}
        inline
        onDone={() => {
          setStranded(null);
          setOpen(false);
        }}
      />
    );
  }

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const outcome = await openSavedCopy(password, loginBackupDeps);
      if (outcome.kind === 'wrong-password') {
        setError(t('keyBackup.wrongCurrent')); // stays on this step
        return;
      }
      setPassword('');
      if (outcome.kind === 'stranded') {
        setStranded(outcome.recovery);
        return;
      }
      setOpen(false);
      tellKeyBackupOutcome(outcome, true);
      window.dispatchEvent(new Event(DM_KEY_CHANGED));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  if (!open) {
    return (
      <button type="button" className={buttonClass} onClick={() => setOpen(true)}>
        {t('keyBackup.openSaved')}
      </button>
    );
  }

  return (
    <div className="key-backup-inline" role="group">
      <span className="verification-banner-text">{t('keyBackup.openSavedHint')}</span>
      <form
        className="key-backup-inline-form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <input
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder={t('keyBackup.passwordPrompt')}
          aria-label={t('keyBackup.passwordPrompt')}
          autoComplete="current-password"
          autoFocus
        />
        <button type="submit" className={buttonClass} disabled={busy || !password}>
          {t('keyBackup.open')}
        </button>
        <button type="button" className={buttonClass} onClick={() => setOpen(false)}>
          {t('common.cancel')}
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
