// SPDX-License-Identifier: MIT
import { useCallback, useEffect, useState } from 'react';
import type { PairingRequestView, WsServerMessage } from '@babelr/shared';
import type { E2EContext } from '../hooks/useE2E';
import { useWebSocket } from '../hooks/useWebSocket';
import { loadKeyPair } from '../crypto';
import { clearWantedPairing, pairingCode, sealForPairing, wantedPairing } from '../crypto/pairing';
import * as api from '../api';
import { useT } from '../i18n/I18nProvider';
import './NewDeviceKey.css';

/** A request with the code worked out here from its key, not the one the server claims. */
interface Shown {
  request: PairingRequestView;
  code: string;
  matches: boolean;
}

/**
 * On a device that holds the account's DM key: "A new device wants your DM key: [code].
 * Approve?" Requests arrive on the socket (`pairing:request`) and are listed once on mount and on
 * reconnect, in case one was made while this tab was closed. Approving seals the keypair to the
 * new device's throwaway key (crypto/pairing.ts); the server relays only that ciphertext.
 *
 * The code shown is computed here from the request's public key. If it isn't the code the
 * server sent with it, the request isn't offered for approval at all.
 */
export function PairingApproval({ e2e }: { e2e: E2EContext }) {
  const t = useT();
  const [shown, setShown] = useState<Shown | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const active = e2e.keyState === 'ready';

  const consider = useCallback(async (requests: PairingRequestView[]) => {
    const wanted = wantedPairing();
    const live = requests.filter((r) => Date.parse(r.expiresAt) > Date.now());
    const pick = (wanted && live.find((r) => r.id === wanted.id)) || live[live.length - 1];
    if (!pick) return;
    const code = await pairingCode(pick.publicKey);
    const matches =
      code === pick.code && (!wanted || wanted.id !== pick.id || wanted.code === code);
    setSent(false);
    setError(
      matches ? null : wanted?.id === pick.id && wanted.code !== code ? 'scanned' : 'badCode',
    );
    setShown({ request: pick, code, matches });
  }, []);

  const refresh = useCallback(() => {
    void api
      .getPendingPairings()
      .then((r) => consider(r.requests))
      .catch(() => {});
  }, [consider]);

  useEffect(() => {
    if (active) refresh();
  }, [active, refresh]);

  const onWs = useCallback(
    (msg: WsServerMessage) => {
      if (msg.type === 'pairing:request') void consider([msg.payload.request]);
      // Taken, cancelled or denied elsewhere. (Not 'approved': that may be this tab's own, and
      // its "Sent" should stay up.)
      else if (msg.type === 'pairing:closed') {
        setShown((s) => (s && s.request.id === msg.payload.id && !sent ? null : s));
      }
    },
    [consider, sent],
  );
  const { connected } = useWebSocket(active, onWs);
  useEffect(() => {
    if (active && connected) refresh();
  }, [active, connected, refresh]);

  // A request lives five minutes; so does its banner.
  useEffect(() => {
    if (!shown || sent) return;
    const left = Date.parse(shown.request.expiresAt) - Date.now();
    const timer = window.setTimeout(() => setShown(null), Math.max(0, left));
    return () => window.clearTimeout(timer);
  }, [shown, sent]);

  if (!active || !shown) return null;

  const close = () => {
    clearWantedPairing();
    setShown(null);
    setSent(false);
    setError(null);
  };

  const approve = async () => {
    setBusy(true);
    setError(null);
    try {
      const pair = await loadKeyPair();
      if (!pair) throw new Error(t('e2eKey.noKeyHere'));
      const sealed = await sealForPairing(pair, shown.request);
      await api.approvePairing(shown.request.id, sealed);
      clearWantedPairing();
      setSent(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const deny = () => {
    void api.cancelPairing(shown.request.id).catch(() => {});
    close();
  };

  if (sent) {
    return (
      <div className="verification-banner" role="status">
        <span className="verification-banner-text">{t('pairing.approved')}</span>{' '}
        <button type="button" className="verification-banner-btn" onClick={close}>
          {t('common.close')}
        </button>
      </div>
    );
  }

  const message =
    error === 'badCode'
      ? t('pairing.badCode')
      : error === 'scanned'
        ? t('pairing.scannedMismatch')
        : error;

  return (
    <div className="verification-banner" role="alertdialog" aria-live="assertive">
      <span className="verification-banner-text">
        {t('pairing.ask', { code: shown.code })}{' '}
        <span className="settings-hint">{t('pairing.askHint')}</span>
      </span>
      {shown.matches && (
        <button
          type="button"
          className="verification-banner-btn"
          disabled={busy}
          onClick={() => void approve()}
        >
          {t('pairing.approve')}
        </button>
      )}
      <button type="button" className="verification-banner-btn" disabled={busy} onClick={deny}>
        {t('pairing.deny')}
      </button>
      {message && (
        <span className="agents-error" role="alert">
          {message}
        </span>
      )}
    </div>
  );
}
