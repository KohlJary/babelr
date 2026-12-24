// SPDX-License-Identifier: MIT
import { useEffect, useState } from 'react';
import type { E2EContext } from '../hooks/useE2E';
import { useT } from '../i18n/I18nProvider';
import {
  keyBackupNotice,
  onKeyBackupNotice,
  savedCopyStale,
  setKeyBackupNotice,
} from '../hooks/keyBackupNotice';
import * as api from '../api';
import { KeyBackupRewrapPrompt } from './KeyBackupRewrapPrompt';
import { OpenSavedCopy } from './OpenSavedCopy';

/**
 * Shown when this device can't open the account's DMs: the key is on another
 * device ('missing'), or another device replaced it ('mismatch'). Offers the
 * two ways out: bring the key here from a backup, or make this device's key
 * the account's, which costs the older DMs here and the newer ones there.
 *
 * It also says, once, what happened to the DM key saved with the password when that needs
 * saying (hooks/keyBackupNotice.ts): left alone because neither it nor this device's key is the
 * account's, or because it couldn't be read.
 */
export function E2EKeyBanner({ e2e }: { e2e: E2EContext }) {
  const t = useT();
  const [restoring, setRestoring] = useState(false);
  const [line, setLine] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState(keyBackupNotice);
  const [stale, setStale] = useState(savedCopyStale);
  useEffect(
    () =>
      onKeyBackupNotice(() => {
        setNotice(keyBackupNotice());
        setStale(savedCopyStale());
      }),
    [],
  );
  // Whether there's a copy saved with the password to open, on a device without the key.
  const keyless = e2e.keyState === 'missing' || e2e.keyState === 'mismatch';
  const [hasSaved, setHasSaved] = useState(false);
  useEffect(() => {
    if (!keyless) return;
    let live = true;
    api
      .getKeyBackup()
      .then((b) => live && setHasSaved(!!b.blob))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [keyless]);

  // A copy worth opening: one exists, and this tab hasn't found it stale.
  const canOpenSaved = hasSaved && !stale;

  const noticeLine = notice && (
    <div className="verification-banner verification-banner-wrap" role="status">
      <span className="verification-banner-text">{t(notice)}</span>
      <button
        type="button"
        className="verification-banner-btn"
        onClick={() => setKeyBackupNotice(null)}
      >
        {t('keyBackup.dismiss')}
      </button>
    </div>
  );

  if (!keyless) {
    return (
      <>
        <KeyBackupRewrapPrompt />
        {noticeLine}
      </>
    );
  }

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const startOver = () => {
    if (window.confirm(t('e2eKey.startOverConfirm'))) void run(e2e.claimKeyHere);
  };

  return (
    <>
      <KeyBackupRewrapPrompt />
      {noticeLine}
      <div className="verification-banner verification-banner-wrap" role="status">
        <span className="verification-banner-text">
          {t(
            e2e.keyState === 'missing'
              ? canOpenSaved
                ? 'e2eKey.missingSaved'
                : 'e2eKey.missing'
              : canOpenSaved
                ? 'e2eKey.mismatchSaved'
                : 'e2eKey.mismatch',
          )}
        </span>
        {restoring ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void run(() => e2e.restoreBackup(line, passphrase));
            }}
          >
            <input
              type="text"
              value={line}
              onChange={(e) => setLine(e.target.value)}
              placeholder={t('e2eKey.backupPlaceholder')}
              aria-label={t('e2eKey.backupPlaceholder')}
              autoComplete="off"
              spellCheck={false}
            />{' '}
            <input
              type="password"
              value={passphrase}
              onChange={(e) => setPassphrase(e.target.value)}
              placeholder={t('e2eKey.passphrase')}
              aria-label={t('e2eKey.passphrase')}
              autoComplete="off"
            />{' '}
            <button
              type="submit"
              className="verification-banner-btn"
              disabled={busy || !line || !passphrase}
            >
              {t('e2eKey.restore')}
            </button>{' '}
            <button
              type="button"
              className="verification-banner-btn"
              onClick={() => setRestoring(false)}
            >
              {t('common.cancel')}
            </button>
          </form>
        ) : (
          <>
            {canOpenSaved && <OpenSavedCopy buttonClass="verification-banner-btn" />}
            <button
              type="button"
              className="verification-banner-btn"
              onClick={() => setRestoring(true)}
            >
              {t('e2eKey.bringKey')}
            </button>
            <button
              type="button"
              className="verification-banner-btn"
              disabled={busy}
              onClick={startOver}
            >
              {t(e2e.keyState === 'missing' ? 'e2eKey.startOver' : 'e2eKey.useThisDevice')}
            </button>
          </>
        )}
        {error && <span className="verification-banner-text">{error}</span>}
      </div>
    </>
  );
}
