// SPDX-License-Identifier: MIT
import { useEffect, useState } from 'react';
import { exportKeyBackup, loadKeyPair } from '../crypto';
import { useT } from '../i18n/I18nProvider';
import { DM_KEY_CHANGED } from '../hooks/useE2E';

/** Settings › Messages › DM key: back up this browser's DM key for another device. */
export function DMKeyBackup() {
  const t = useT();
  const [passphrase, setPassphrase] = useState('');
  const [line, setLine] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [keyHere, setKeyHere] = useState<boolean | null>(null);
  // Again when a key arrives (pairing, a QR link, the saved copy), so the form shows up then.
  useEffect(() => {
    const load = () =>
      loadKeyPair()
        .then((p) => setKeyHere(!!p))
        .catch(() => setKeyHere(false));
    void load();
    window.addEventListener(DM_KEY_CHANGED, load);
    return () => window.removeEventListener(DM_KEY_CHANGED, load);
  }, []);

  const make = async () => {
    setBusy(true);
    setError(null);
    setLine(null);
    try {
      const pair = await loadKeyPair();
      if (!pair) {
        setError(t('e2eKey.noKeyHere'));
        return;
      }
      setLine(await exportKeyBackup(pair, passphrase));
      setPassphrase('');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <h4>{t('e2eKey.sectionTitle')}</h4>
      <p className="settings-hint">{t('e2eKey.sectionBody')}</p>
      {keyHere === false && <p className="settings-hint">{t('e2eKey.noKeyToBackUp')}</p>}
      {keyHere && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void make();
          }}
        >
          <input
            type="password"
            value={passphrase}
            onChange={(e) => setPassphrase(e.target.value)}
            placeholder={t('e2eKey.passphrase')}
            aria-label={t('e2eKey.passphrase')}
            autoComplete="new-password"
          />{' '}
          <button type="submit" className="agents-unsuspend" disabled={busy || !passphrase}>
            {t('e2eKey.makeBackup')}
          </button>
        </form>
      )}
      {error && (
        <p className="agents-error" role="alert">
          {error}
        </p>
      )}
      {line && (
        <>
          <p className="settings-hint">{t('e2eKey.backupReady')}</p>
          <textarea
            readOnly
            value={line}
            rows={3}
            style={{ width: '100%' }}
            onFocus={(e) => e.target.select()}
          />
        </>
      )}
    </>
  );
}
