// SPDX-License-Identifier: MIT
import { useEffect, useState } from 'react';
import * as api from '../api';
import { turnBackupOn } from '../crypto/login-backup';
import { loginBackupDeps } from '../hooks/useE2E';
import { useT } from '../i18n/I18nProvider';
import { loadKeyPair } from '../crypto';
import { onKeyBackupRewrap } from '../hooks/keyBackupRewrap';
import {
  keyBackupNotice,
  onKeyBackupNotice,
  savedCopyStale,
  setSavedCopyStale,
} from '../hooks/keyBackupNotice';
import { DM_KEY_CHANGED } from '../hooks/useE2E';
import { KeyBackupRewrapPrompt } from './KeyBackupRewrapPrompt';
import { OpenSavedCopy } from './OpenSavedCopy';

/**
 * Settings › Messages › DM key: "Saved with your password", on or off, with what that does and
 * doesn't protect against (docs/dm-key-login-backup.md). Off deletes the server's copy and keeps
 * sign-in from making another; on takes the account password, which the server checks.
 */
export function DMKeyLoginBackup() {
  const t = useT();
  const [saved, setSaved] = useState<boolean | null>(null);
  const [password, setPassword] = useState('');
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [keyHere, setKeyHere] = useState(true);
  // What the last open, sign-in or key change came to, said here too: the banner is behind
  // Settings, and the "Open my saved copy" button unmounts once the key arrives.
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

  // Again whenever the key or the saved copy changes elsewhere (a new key, pairing, the prompt).
  useEffect(() => {
    const load = () => {
      api
        .getKeyBackup()
        .then((b) => setSaved(!!b.blob))
        .catch(() => setError(t('keyBackup.loadFailed')));
      loadKeyPair()
        .then((p) => setKeyHere(!!p))
        .catch(() => {});
    };
    load();
    window.addEventListener(DM_KEY_CHANGED, load);
    const offRewrap = onKeyBackupRewrap(load);
    return () => {
      window.removeEventListener(DM_KEY_CHANGED, load);
      offRewrap();
    };
  }, [t]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const turnOn = () =>
    run(async () => {
      await turnBackupOn(password, loginBackupDeps);
      setSavedCopyStale(false);
      setPassword('');
      setAsking(false);
      setSaved(true);
      setStatus(t('keyBackup.saved'));
    });

  const turnOff = () => {
    if (!window.confirm(t('keyBackup.turnOffConfirm'))) return;
    void run(async () => {
      await api.deleteKeyBackup();
      setSaved(false);
      setStatus(t('keyBackup.deleted'));
    });
  };

  return (
    <>
      <h4>{t('keyBackup.title')}</h4>
      {saved !== null && (
        <p className="settings-hint">{t(saved ? 'keyBackup.on' : 'keyBackup.offState')}</p>
      )}
      <p className="settings-hint">{t('keyBackup.threat')}</p>
      <KeyBackupRewrapPrompt />
      {notice && <p className="settings-hint">{t(notice)}</p>}
      {saved === true && !keyHere && !stale && (
        <OpenSavedCopy buttonClass="agents-unsuspend" />
      )}{' '}
      {saved === true && (
        <button type="button" className="agents-unsuspend" disabled={busy} onClick={turnOff}>
          {t('keyBackup.turnOff')}
        </button>
      )}
      {saved === false &&
        (asking ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void turnOn();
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
            <button type="submit" className="agents-unsuspend" disabled={busy || !password}>
              {t('keyBackup.turnOn')}
            </button>{' '}
            <button type="button" className="agents-unsuspend" onClick={() => setAsking(false)}>
              {t('common.cancel')}
            </button>
          </form>
        ) : (
          <button
            type="button"
            className="agents-unsuspend"
            onClick={() => {
              setStatus(null);
              setAsking(true);
            }}
          >
            {t('keyBackup.turnOn')}
          </button>
        ))}
      {status && <p className="settings-hint">{status}</p>}
      {error && (
        <p className="agents-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
