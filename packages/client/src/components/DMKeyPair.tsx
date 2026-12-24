// SPDX-License-Identifier: MIT
import { useCallback, useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import type { WsServerMessage } from '@babelr/shared';
import { useWebSocket } from '../hooks/useWebSocket';
import { DM_KEY_CHANGED, loginBackupDeps } from '../hooks/useE2E';
import { adoptBrought } from '../crypto/login-backup';
import { setKeyBackupRewrap } from '../hooks/keyBackupRewrap';
import { fetchLinkBase } from '../crypto/link';
import { pairThisDevice, pairingUrl } from '../crypto/pairing';
import type { PairingHandle } from '../crypto/pairing';
import * as api from '../api';
import { useT } from '../i18n/I18nProvider';
import './DMKeyPair.css';

/** How often the waiting device checks between socket nudges. */
const POLL_MS = 3000;

type View =
  | { kind: 'idle' }
  | { kind: 'waiting'; code: string; qr: string | null }
  | { kind: 'expired' }
  | { kind: 'done' };

/**
 * Settings › Messages › DM key › Pair from another device: on a device that doesn't have the
 * DM key, ask a signed-in device of the same account for it (crypto/pairing.ts). This screen
 * shows a code and a QR and waits; the other device shows "A new device wants your DM key"
 * (PairingApproval) and, on approve, sends the key sealed to this tab's throwaway key. The
 * server relays only ciphertext. Nothing to type here.
 *
 * A Settings option, not an onboarding step: it needs two devices at hand.
 */
export function DMKeyPair() {
  const t = useT();
  const [view, setView] = useState<View>({ kind: 'idle' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const handle = useRef<PairingHandle | null>(null);
  const nudge = useRef<{ id: string; wake: () => void } | null>(null);

  // The socket says when this request was approved, so the key shows up without waiting a poll.
  const onWs = useCallback((msg: WsServerMessage) => {
    if (
      (msg.type === 'pairing:approved' || msg.type === 'pairing:closed') &&
      nudge.current?.id === msg.payload.id
    ) {
      nudge.current.wake();
    }
  }, []);
  useWebSocket(view.kind === 'waiting', onWs);

  const stop = useCallback(() => {
    const h = handle.current;
    handle.current = null;
    nudge.current?.wake();
    nudge.current = null;
    if (h) {
      h.stop();
      void api.cancelPairing(h.id).catch(() => {});
    }
  }, []);

  useEffect(() => stop, [stop]);

  const pair = async () => {
    setBusy(true);
    setError(null);
    try {
      stop();
      const h = await pairThisDevice({
        create: api.createPairing,
        take: api.takePairing,
        wait: (id) =>
          new Promise<void>((resolve) => {
            const timer = window.setTimeout(resolve, POLL_MS);
            nudge.current = {
              id,
              wake: () => {
                window.clearTimeout(timer);
                resolve();
              },
            };
          }),
      });
      handle.current = h;
      // The server's public URL, never this page's origin: a laptop on localhost mustn't hand
      // a phone a localhost link (crypto/link.ts).
      const base = await fetchLinkBase();
      const qr = await QRCode.toDataURL(pairingUrl(base, h.id, h.code), {
        errorCorrectionLevel: 'M',
        margin: 2,
        width: 240,
      }).catch(() => null);
      setView({ kind: 'waiting', code: h.code, qr });
      h.key.then(
        async (arrived) => {
          if (handle.current !== h) return;
          handle.current = null;
          try {
            const { backupNeedsPassword } = await adoptBrought(arrived, loginBackupDeps);
            window.dispatchEvent(new Event(DM_KEY_CHANGED));
            if (backupNeedsPassword) setKeyBackupRewrap(true);
            setView({ kind: 'done' });
          } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
            setView({ kind: 'idle' });
          }
        },
        (err) => {
          if (handle.current !== h) return; // stopped on purpose
          handle.current = null;
          const status = err instanceof api.ApiError ? err.status : 0;
          if (status === 404 || status === 410) {
            setView({ kind: 'expired' });
          } else {
            setError(err instanceof Error ? err.message : String(err));
            setView({ kind: 'idle' });
          }
        },
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const cancel = () => {
    stop();
    setError(null);
    setView({ kind: 'idle' });
  };

  return (
    <div className="dm-key-pair">
      <h4>{t('pairing.settingsTitle')}</h4>
      <p className="settings-hint">{t('pairing.settingsHint')}</p>
      {view.kind === 'idle' && (
        <button
          type="button"
          className="agents-unsuspend"
          disabled={busy}
          onClick={() => void pair()}
        >
          {t('pairing.start')}
        </button>
      )}
      {view.kind === 'waiting' && (
        <div className="dm-key-pair-waiting">
          <p className="settings-hint">{t('pairing.waiting')}</p>
          <div className="dm-key-pair-code" aria-label={t('e2eKey.linkCodeLabel')}>
            {view.code}
          </div>
          {view.qr && (
            <>
              <img src={view.qr} alt="" width={240} height={240} className="dm-key-pair-qr" />
              <p className="settings-hint">{t('pairing.qrHint')}</p>
            </>
          )}
          <button type="button" className="agents-unsuspend" onClick={cancel}>
            {t('common.cancel')}
          </button>
        </div>
      )}
      {view.kind === 'expired' && (
        <>
          <p className="settings-hint">{t('pairing.expired')}</p>
          <button
            type="button"
            className="agents-unsuspend"
            disabled={busy}
            onClick={() => void pair()}
          >
            {t('pairing.again')}
          </button>
        </>
      )}
      {view.kind === 'done' && <p className="settings-hint">{t('pairing.done')}</p>}
      {error && (
        <p className="agents-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
