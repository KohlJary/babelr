// SPDX-License-Identifier: MIT
import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { LINK_SHOW_MS, loadKeyPair, makeLink } from '../crypto';
import { fetchLinkBase } from '../crypto/link';
import { useT } from '../i18n/I18nProvider';
import { DM_KEY_CHANGED } from '../hooks/useE2E';
import './DMKeyLink.css';

/** Settings › Messages › DM key: a QR the phone's camera opens, and the code to type there
 *  (crypto/link.ts). Drawn here, never sent anywhere; both hide after LINK_SHOW_MS. */
export function DMKeyLink() {
  const t = useT();
  const [shown, setShown] = useState<{ qr: string; code: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Nothing to link from a device without the key; shown again when one arrives.
  const [keyHere, setKeyHere] = useState(false);
  useEffect(() => {
    const load = () =>
      loadKeyPair()
        .then((p) => setKeyHere(!!p))
        .catch(() => setKeyHere(false));
    void load();
    window.addEventListener(DM_KEY_CHANGED, load);
    return () => window.removeEventListener(DM_KEY_CHANGED, load);
  }, []);

  useEffect(() => {
    if (!shown) return;
    const timer = window.setTimeout(() => setShown(null), LINK_SHOW_MS);
    return () => window.clearTimeout(timer);
  }, [shown]);

  const show = async () => {
    setBusy(true);
    setError(null);
    try {
      const pair = await loadKeyPair();
      if (!pair) {
        setError(t('e2eKey.noKeyHere'));
        return;
      }
      const { url, code } = await makeLink(pair, await fetchLinkBase());
      const qr = await QRCode.toDataURL(url, { errorCorrectionLevel: 'L', margin: 2, width: 320 });
      setShown({ qr, code });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  if (!keyHere) return null;

  return (
    <div className="dm-key-link">
      <h4>{t('e2eKey.linkTitle')}</h4>
      <p className="settings-hint">{t('e2eKey.linkHint')}</p>
      {shown ? (
        <div className="dm-key-link-shown">
          <img src={shown.qr} alt={t('e2eKey.linkTitle')} width={320} height={320} />
          <div className="dm-key-link-code" aria-label={t('e2eKey.linkCodeLabel')}>
            {shown.code}
          </div>
          <button type="button" className="agents-unsuspend" onClick={() => setShown(null)}>
            {t('e2eKey.linkHide')}
          </button>
        </div>
      ) : (
        <button
          type="button"
          className="agents-unsuspend"
          disabled={busy}
          onClick={() => void show()}
        >
          {t('e2eKey.linkButton')}
        </button>
      )}
      {error && (
        <p className="agents-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
