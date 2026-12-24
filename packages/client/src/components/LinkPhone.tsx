// SPDX-License-Identifier: MIT
import { useState } from 'react';
import QRCode from 'qrcode';
import type { ActorProfile } from '@babelr/shared';
import { loadKeyPair } from '../crypto';
import { useT } from '../i18n/I18nProvider';

interface LinkPhoneProps {
  actor: ActorProfile;
}

/**
 * The payload the house phone app scans. Version 1:
 * { babelr: "dm-key", v: 1, server, userId, username, kty, crv, x, y, d }
 * `server` is this page's origin; the app calls `${server}/api/...`.
 */
export async function linkPayload(
  actor: ActorProfile,
): Promise<string | 'no-key' | 'not-extractable'> {
  const pair = await loadKeyPair();
  if (!pair) return 'no-key';
  let jwk: JsonWebKey;
  try {
    jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  } catch {
    return 'not-extractable';
  }
  if (!jwk.d || !jwk.x || !jwk.y) return 'not-extractable';
  return JSON.stringify({
    babelr: 'dm-key',
    v: 1,
    server: window.location.origin,
    userId: actor.id,
    username: actor.preferredUsername,
    kty: 'EC',
    crv: 'P-256',
    x: jwk.x,
    y: jwk.y,
    d: jwk.d,
  });
}

/** Settings › Account › Pair the house app: show this browser's DM key as a QR code for the
 *  house phone app. Drawn here, never sent anywhere; hidden again on click. */
export function LinkPhone({ actor }: LinkPhoneProps) {
  const t = useT();
  const [qr, setQr] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const show = async () => {
    setError(null);
    const payload = await linkPayload(actor);
    if (payload === 'no-key') return setError(t('linkPhone.noKey'));
    if (payload === 'not-extractable') return setError(t('linkPhone.notExtractable'));
    setQr(await QRCode.toDataURL(payload, { errorCorrectionLevel: 'M', margin: 2, width: 280 }));
  };

  return (
    <div className="settings-field link-phone">
      <label>{t('linkPhone.title')}</label>
      <p className="settings-hint">{t('linkPhone.subtitle')}</p>
      {qr ? (
        <>
          <p className="settings-hint error">{t('linkPhone.warning')}</p>
          <img src={qr} alt={t('linkPhone.title')} className="tfa-qr" />
          <button type="button" className="auth-submit" onClick={() => setQr(null)}>
            {t('linkPhone.hide')}
          </button>
        </>
      ) : (
        <button type="button" className="auth-submit" onClick={show}>
          {t('linkPhone.show')}
        </button>
      )}
      {error && <p className="settings-hint error">{error}</p>}
    </div>
  );
}
