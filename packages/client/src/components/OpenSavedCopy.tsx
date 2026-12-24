// SPDX-License-Identifier: MIT
import { useState } from 'react';
import { openSavedCopy } from '../crypto/login-backup';
import type { SignInOutcome, StrandedRecovery } from '../crypto/login-backup';
import { DM_KEY_CHANGED, loginBackupDeps } from '../hooks/useE2E';
import { useT } from '../i18n/I18nProvider';
import type { UIStringKey } from '@babelr/shared';
import { KeyBackupRecovery } from './KeyBackupRecovery';

/** What to tell the person after the saved copy was opened (or wasn't). */
export function outcomeLine(outcome: SignInOutcome): UIStringKey | null {
  switch (outcome.kind) {
    case 'restored':
    case 'replaced-local':
    case 'kept':
    case 'rewrapped':
    case 'saved':
      return 'keyBackup.opened';
    case 'stale-backup':
      return 'keyBackup.staleBackup';
    case 'conflict':
      return 'keyBackup.conflict';
    case 'unreadable':
      return 'keyBackup.unreadable';
    case 'none':
    case 'off':
      return 'keyBackup.nothingSaved';
    default:
      return null;
  }
}

/**
 * "Open my saved copy", for a device that's signed in without the key (the keyless banner,
 * Settings). Asks for the current password, then the previous one if the copy was made with it:
 * the way back after "Not now" on the sign-in screen, and the way in for a device that was
 * signed in before the backup existed.
 */
export function OpenSavedCopy({ buttonClass }: { buttonClass: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState<UIStringKey | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stranded, setStranded] = useState<StrandedRecovery | null>(null);

  const finish = (outcome: SignInOutcome) => {
    setStranded(null);
    setOpen(false);
    setPassword('');
    setLine(outcomeLine(outcome));
    window.dispatchEvent(new Event(DM_KEY_CHANGED));
  };

  if (stranded) {
    return (
      <KeyBackupRecovery
        recovery={stranded}
        onDone={() => setStranded(null)}
        onOutcome={finish}
        inline
      />
    );
  }

  return (
    <>
      {open ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setBusy(true);
            setError(null);
            openSavedCopy(password, loginBackupDeps)
              .then((outcome) => {
                if (outcome.kind === 'stranded') setStranded(outcome.recovery);
                else finish(outcome);
              })
              .catch((err) => setError(err instanceof Error ? err.message : String(err)))
              .finally(() => setBusy(false));
          }}
        >
          <span className="verification-banner-text">{t('keyBackup.openSavedHint')}</span>{' '}
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={t('keyBackup.passwordPrompt')}
            aria-label={t('keyBackup.passwordPrompt')}
            autoComplete="current-password"
          />{' '}
          <button type="submit" className={buttonClass} disabled={busy || !password}>
            {t('keyBackup.open')}
          </button>{' '}
          <button type="button" className={buttonClass} onClick={() => setOpen(false)}>
            {t('common.cancel')}
          </button>
        </form>
      ) : (
        <button
          type="button"
          className={buttonClass}
          onClick={() => {
            setLine(null);
            setOpen(true);
          }}
        >
          {t('keyBackup.openSaved')}
        </button>
      )}
      {line && <span className="verification-banner-text">{t(line)}</span>}
      {error && <span className="verification-banner-text">{error}</span>}
    </>
  );
}
