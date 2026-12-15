// SPDX-License-Identifier: MIT
import { useState } from 'react';
import QRCode from 'qrcode';
import { useT } from '../i18n/I18nProvider';

/**
 * An invite as a QR code, for joining from a phone in the same room (Plans
 * f8da1bc5): scan, sign up, and the house asks "let the house get to know
 * you" (and, for a guest card's invite, the consent screen with their own
 * link). Hidden until asked for.
 */
export function InviteQR({ url }: { url: string }) {
  const t = useT();
  const [img, setImg] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const toggle = async () => {
    if (img) return setImg(null);
    try {
      setImg(await QRCode.toDataURL(url, { errorCorrectionLevel: 'M', margin: 2, width: 240 }));
    } catch {
      setFailed(true);
    }
  };
  return (
    <span className="invite-qr">
      <button type="button" className="discover-join-btn" onClick={() => void toggle()}>
        {img ? t('invite.hideQr') : t('invite.showQr')}
      </button>
      {img && <img src={img} alt={t('invite.qrAlt')} width={240} height={240} />}
      {failed && <span className="settings-hint">{t('invite.qrFailed')}</span>}
    </span>
  );
}
