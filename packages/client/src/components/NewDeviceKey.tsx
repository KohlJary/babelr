// SPDX-License-Identifier: MIT
import { useCallback, useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import type { WsServerMessage } from '@babelr/shared';
import type { E2EContext } from '../hooks/useE2E';
import { useWebSocket } from '../hooks/useWebSocket';
import { pairThisDevice, pairingUrl } from '../crypto/pairing';
import { fetchLinkBase } from '../crypto/link';
import type { PairingHandle } from '../crypto/pairing';
import * as api from '../api';
import { useT } from '../i18n/I18nProvider';
import './NewDeviceKey.css';

/** How often the waiting device checks between socket nudges. */
const POLL_MS = 3000;

type View =
  | { kind: 'choose' }
  | { kind: 'waiting'; code: string; qr: string | null }
  | { kind: 'expired' }
  | { kind: 'restore' }
  | { kind: 'done'; fresh: boolean };

/**
 * First sign-in on a device without the account's DM key (keyState 'missing'): bring it over.
 *
 * - "I have Babelr open on another device": a pairing request (crypto/pairing.ts). This screen
 *   shows a code and a QR, and waits; the other device approves, and the key arrives sealed to
 *   this tab's throwaway key. Nothing to type.
 * - "Start fresh on this device": a new key, and older DMs won't open here (said on the button).
 * - "Restore from a backup line": the passphrase path.
 *
 * An account with no key anywhere never sees this: useE2E makes one quietly (device-key.ts).
 * "Not now" falls back to the slimmer E2EKeyBanner.
 */
export function NewDeviceKey({ e2e, onDismiss }: { e2e: E2EContext; onDismiss: () => void }) {
  const t = useT();
  const [view, setView] = useState<View>({ kind: 'choose' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [line, setLine] = useState('');
  const [passphrase, setPassphrase] = useState('');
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

  const pair = () =>
    run(async () => {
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
        async (pairFromOther) => {
          if (handle.current !== h) return;
          handle.current = null;
          try {
            await e2e.restoreKeyPair(pairFromOther);
            setView({ kind: 'done', fresh: false });
          } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
            setView({ kind: 'choose' });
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
            setView({ kind: 'choose' });
          }
        },
      );
    });

  const fresh = () =>
    run(async () => {
      stop();
      await e2e.claimKeyHere();
      setView({ kind: 'done', fresh: true });
    });

  const back = () => {
    stop();
    setError(null);
    setView({ kind: 'choose' });
  };

  if (view.kind === 'done') {
    return (
      <div className="new-device-key" role="status">
        <p className="new-device-key-done">
          {t(view.fresh ? 'newDevice.freshDone' : 'newDevice.done')}
        </p>
        <button type="button" className="new-device-key-small" onClick={onDismiss}>
          {t('common.close')}
        </button>
      </div>
    );
  }

  return (
    <div className="new-device-key" role="dialog" aria-labelledby="new-device-key-title">
      <h2 id="new-device-key-title">{t('newDevice.title')}</h2>
      {view.kind === 'choose' && (
        <>
          <p className="new-device-key-body">{t('newDevice.body')}</p>
          <div className="new-device-key-choices">
            <button
              type="button"
              className="new-device-key-choice"
              disabled={busy}
              onClick={() => void pair()}
            >
              <strong>{t('newDevice.pair')}</strong>
              <span>{t('newDevice.pairHint')}</span>
            </button>
            <button
              type="button"
              className="new-device-key-choice"
              disabled={busy}
              onClick={() => void fresh()}
            >
              <strong>{t('newDevice.fresh')}</strong>
              <span>{t('newDevice.freshHint')}</span>
            </button>
          </div>
          <div className="new-device-key-links">
            <button
              type="button"
              className="new-device-key-small"
              onClick={() => setView({ kind: 'restore' })}
            >
              {t('newDevice.restoreLink')}
            </button>
            <button type="button" className="new-device-key-small" onClick={onDismiss}>
              {t('newDevice.notNow')}
            </button>
          </div>
        </>
      )}
      {view.kind === 'waiting' && (
        <>
          <p className="new-device-key-body">{t('newDevice.waiting')}</p>
          <div className="new-device-key-code" aria-label={t('e2eKey.linkCodeLabel')}>
            {view.code}
          </div>
          {view.qr && (
            <>
              <img src={view.qr} alt="" width={240} height={240} className="new-device-key-qr" />
              <p className="settings-hint">{t('newDevice.qrHint')}</p>
            </>
          )}
          <p className="settings-hint">{t('newDevice.fallback')}</p>
          <button type="button" className="new-device-key-small" onClick={back}>
            {t('common.cancel')}
          </button>
        </>
      )}
      {view.kind === 'expired' && (
        <>
          <p className="new-device-key-body">{t('newDevice.expired')}</p>
          <div className="new-device-key-links">
            <button
              type="button"
              className="verification-banner-btn"
              disabled={busy}
              onClick={() => void pair()}
            >
              {t('newDevice.again')}
            </button>
            <button type="button" className="new-device-key-small" onClick={back}>
              {t('common.cancel')}
            </button>
          </div>
        </>
      )}
      {view.kind === 'restore' && (
        <form
          className="new-device-key-restore"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              await e2e.restoreBackup(line, passphrase);
              setView({ kind: 'done', fresh: false });
            });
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
          />
          <input
            type="password"
            value={passphrase}
            onChange={(e) => setPassphrase(e.target.value)}
            placeholder={t('e2eKey.passphrase')}
            aria-label={t('e2eKey.passphrase')}
            autoComplete="off"
          />
          <div className="new-device-key-links">
            <button
              type="submit"
              className="verification-banner-btn"
              disabled={busy || !line || !passphrase}
            >
              {t('e2eKey.restore')}
            </button>
            <button type="button" className="new-device-key-small" onClick={back}>
              {t('common.cancel')}
            </button>
          </div>
        </form>
      )}
      {error && (
        <p className="agents-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
