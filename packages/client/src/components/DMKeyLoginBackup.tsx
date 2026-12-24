// SPDX-License-Identifier: MIT
import { useEffect, useState } from 'react';
import * as api from '../api';
import { turnBackupOn } from '../crypto/login-backup';
import { loginBackupDeps } from '../hooks/useE2E';
import { useT } from '../i18n/I18nProvider';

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

  useEffect(() => {
    api
      .getKeyBackup()
      .then((b) => setSaved(!!b.blob))
      .catch(() => setError(t('keyBackup.loadFailed')));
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
      setPassword('');
      setAsking(false);
      setSaved(true);
      setStatus(t('keyBackup.saved'));
    });

  const turnOff = () =>
    run(async () => {
      await api.deleteKeyBackup();
      setSaved(false);
      setStatus(t('keyBackup.deleted'));
    });

  return (
    <>
      <h4>{t('keyBackup.title')}</h4>
      {saved !== null && (
        <p className="settings-hint">{t(saved ? 'keyBackup.on' : 'keyBackup.offState')}</p>
      )}
      <p className="settings-hint">{t('keyBackup.threat')}</p>
      {saved === true && (
        <button
          type="button"
          className="agents-unsuspend"
          disabled={busy}
          onClick={() => void turnOff()}
        >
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
          <button type="button" className="agents-unsuspend" onClick={() => setAsking(true)}>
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
