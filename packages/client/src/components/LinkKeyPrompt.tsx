// SPDX-License-Identifier: MIT
import { useState } from 'react';
import type { E2EContext } from '../hooks/useE2E';
import { BackupError, clearPendingLink, normalizeCode, pendingLink } from '../crypto';
import { CODE_LENGTH } from '../crypto/link';
import { useT } from '../i18n/I18nProvider';

/** On the phone, after its camera opened a DM key link (crypto/link.ts): ask for the code shown
 *  on the other screen, and bring the key here with the existing restore. */
export function LinkKeyPrompt({ e2e }: { e2e: E2EContext }) {
  const t = useT();
  const [line, setLine] = useState<string | null>(() => pendingLink());
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  if (done) {
    return (
      <div className="verification-banner" role="status">
        <span className="verification-banner-text">{t('e2eKey.linkDone')}</span>{' '}
        <button type="button" className="verification-banner-btn" onClick={() => setDone(false)}>
          OK
        </button>
      </div>
    );
  }
  if (!line) return null;

  const unlock = async () => {
    setBusy(true);
    setError(null);
    try {
      const typed = normalizeCode(code);
      if (typed.length !== CODE_LENGTH)
        throw new BackupError('passphrase', t('e2eKey.linkWrongCode'));
      await e2e.restoreBackup(line, typed);
      clearPendingLink();
      setLine(null);
      setDone(true);
    } catch (err) {
      setError(
        err instanceof BackupError && err.reason === 'passphrase'
          ? t('e2eKey.linkWrongCode')
          : err instanceof Error
            ? err.message
            : String(err),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="verification-banner" role="status">
      <span className="verification-banner-text">{t('e2eKey.linkPrompt')}</span>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void unlock();
        }}
      >
        <input
          type="text"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          placeholder={t('e2eKey.linkCodePlaceholder')}
          aria-label={t('e2eKey.linkCodeLabel')}
          autoComplete="one-time-code"
          autoCapitalize="characters"
          spellCheck={false}
        />{' '}
        <button type="submit" className="verification-banner-btn" disabled={busy || !code}>
          {t('e2eKey.linkUnlock')}
        </button>{' '}
        <button
          type="button"
          className="verification-banner-btn"
          onClick={() => {
            clearPendingLink();
            setLine(null);
          }}
        >
          {t('common.cancel')}
        </button>
      </form>
      {error && (
        <p className="agents-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
