// SPDX-License-Identifier: MIT
import { useState, useEffect, useRef, useCallback } from 'react';
import type { MessageWithAuthor } from '@babelr/shared';
import {
  generateKeyPair,
  exportPublicKeyJWK,
  importPublicKeyJWK,
  deriveSharedKey,
  encryptMessage,
  decryptMessage,
  saveKeyPair,
  loadKeyPair,
  importKeyBackup,
} from '../crypto';
import { settleKey } from '../crypto/device-key';
import { adoptBrought, claimFresh } from '../crypto/login-backup';
import { setKeyBackupRewrap } from './keyBackupRewrap';
import type { DeviceKeyDeps } from '../crypto/device-key';
import type { LoginBackupDeps } from '../crypto/login-backup';
import * as api from '../api';

/** The real dependencies of crypto/device-key.ts: IndexedDB and the server. */
export const deviceKeyDeps: DeviceKeyDeps = {
  loadKeyPair,
  saveKeyPair,
  generateKeyPair,
  exportJwk: exportPublicKeyJWK,
  getMe: api.getMe,
  getUserPublicKey: api.getUserPublicKey,
  setPublicKey: api.setPublicKey,
};

/** The same, plus the server's password-wrapped copy (crypto/login-backup.ts). */
export const loginBackupDeps: LoginBackupDeps = {
  ...deviceKeyDeps,
  getKeyBackup: api.getKeyBackup,
  putKeyBackup: api.putKeyBackup,
  deleteKeyBackup: api.deleteKeyBackup,
  checkPassword: api.checkPassword,
};

/** Fired on window when something outside this hook (Settings › Messages › DM key › pairing)
 *  brought a key to this device: the hook settles again and DMs open without a reload. */
export const DM_KEY_CHANGED = 'babelr:dm-key-changed';

export interface E2EContext {
  ready: boolean;
  encrypt: (plaintext: string, recipientId: string) => Promise<{ ciphertext: string; iv: string }>;
  /** Decrypt one ciphertext shared with `partnerId`; throws on failure. */
  decrypt: (ciphertext: string, iv: string, partnerId: string) => Promise<string>;
  /** `partnerId` is the other side of a 1:1 DM. The key is shared
   *  with them whoever wrote the message, so it's what decrypts our
   *  own messages too. Without it, the author's key is used. */
  decryptMsg: (msg: MessageWithAuthor, partnerId?: string) => Promise<MessageWithAuthor>;
  decryptMsgs: (msgs: MessageWithAuthor[], partnerId?: string) => Promise<MessageWithAuthor[]>;
  /** 'missing': the account's key is on another device. 'mismatch': this device
   *  holds an older key than the account's. Either way, DMs won't all open here. */
  keyState: 'loading' | 'ready' | 'missing' | 'mismatch' | 'failed';
  /** Bring the account's key here from a backup line made on the other device. */
  restoreBackup: (line: string, passphrase: string) => Promise<void>;
  /** Bring a keypair here that another device sent (pairing) or a link opened. */
  restoreKeyPair: (pair: CryptoKeyPair) => Promise<void>;
  /** Make this device's key the account's (a new one if it has none). Older DMs
   *  won't open here, and the device that held the old key stops opening new ones. */
  claimKeyHere: () => Promise<void>;
}

/** What a DM that won't decrypt shows instead of its text. */
export const UNDECRYPTABLE =
  "[Can't open this message on this device: it was encrypted for a DM key this device doesn't have]";

const KEY_TTL_MS = 5 * 60 * 1000;

function sameKey(a: JsonWebKey, b: JsonWebKey): boolean {
  return a.x === b.x && a.y === b.y && a.crv === b.crv;
}

export function useE2E(): E2EContext {
  const [ready, setReady] = useState(false);
  const privateKeyRef = useRef<CryptoKey | null>(null);
  // A partner's key can change (republished after drift), so a cached one is good for KEY_TTL_MS at most,
  // sending always re-checks it, and a message that won't decrypt retries once with a fresh fetch. Caching
  // forever left an open tab encrypting to a stale key until reload: undecryptable DMs for weeks.
  const sharedKeyCache = useRef<Map<string, { key: CryptoKey; jwk: JsonWebKey; at: number }>>(
    new Map(),
  );

  const [keyState, setKeyState] = useState<E2EContext['keyState']>('loading');

  const adopt = useCallback((pair: CryptoKeyPair) => {
    privateKeyRef.current = pair.privateKey;
    sharedKeyCache.current.clear();
    setKeyState('ready');
    setReady(true);
  }, []);

  // On mount: decide what to do with this device's key (crypto/device-key.ts).
  // The account's key is never replaced without asking.
  useEffect(() => {
    const settle = async () => {
      try {
        const settled = await settleKey(deviceKeyDeps);
        if (settled.state === 'ready') {
          adopt(settled.pair);
        } else if (settled.state === 'mismatch') {
          // Keep reading with what we have (older DMs may open), but say so.
          privateKeyRef.current = settled.pair.privateKey;
          sharedKeyCache.current.clear();
          setReady(true);
          setKeyState('mismatch');
        } else {
          setKeyState('missing');
        }
      } catch (err) {
        console.error('E2E initialization failed:', err);
        setKeyState('failed');
      }
    };
    void settle();
    const onChanged = () => void settle();
    window.addEventListener(DM_KEY_CHANGED, onChanged);
    return () => window.removeEventListener(DM_KEY_CHANGED, onChanged);
  }, [adopt]);

  const restoreKeyPair = useCallback(
    async (pair: CryptoKeyPair) => {
      const { backupNeedsPassword } = await adoptBrought(pair, loginBackupDeps);
      adopt(pair);
      if (backupNeedsPassword) setKeyBackupRewrap(true);
    },
    [adopt],
  );

  const restoreBackup = useCallback(
    async (line: string, passphrase: string) => {
      await restoreKeyPair(await importKeyBackup(line, passphrase));
    },
    [restoreKeyPair],
  );

  const claimKeyHere = useCallback(async () => {
    const { pair, backupNeedsPassword } = await claimFresh(loginBackupDeps);
    adopt(pair);
    if (backupNeedsPassword) setKeyBackupRewrap(true);
  }, [adopt]);

  const getSharedKey = useCallback(
    async (partnerId: string, fresh = false): Promise<CryptoKey | null> => {
      const cached = sharedKeyCache.current.get(partnerId);
      if (cached && !fresh && Date.now() - cached.at < KEY_TTL_MS) return cached.key;
      if (!privateKeyRef.current) return null;

      const res = await api.getUserPublicKey(partnerId);
      if (!res.publicKey) return null;
      const jwk = res.publicKey;
      if (cached && sameKey(cached.jwk, jwk)) {
        cached.at = Date.now();
        return cached.key;
      }
      const shared = await deriveSharedKey(privateKeyRef.current, await importPublicKeyJWK(jwk));
      sharedKeyCache.current.set(partnerId, { key: shared, jwk, at: Date.now() });
      return shared;
    },
    [],
  );

  const encrypt = useCallback(
    async (plaintext: string, recipientId: string) => {
      const sharedKey = await getSharedKey(recipientId, true); // always the key the server has now
      if (!sharedKey) throw new Error('Cannot encrypt: recipient has no public key');
      return encryptMessage(plaintext, sharedKey);
    },
    [getSharedKey],
  );

  const decrypt = useCallback(
    async (ciphertext: string, iv: string, partnerId: string) => {
      const sharedKey = await getSharedKey(partnerId);
      if (!sharedKey) throw new Error('Cannot decrypt: key unavailable');
      return decryptMessage(ciphertext, iv, sharedKey);
    },
    [getSharedKey],
  );

  const decryptMsg = useCallback(
    async (msg: MessageWithAuthor, partnerId?: string): Promise<MessageWithAuthor> => {
      if (!msg.message.properties?.encrypted) return msg;

      const partner = partnerId || msg.message.authorId;
      try {
        const sharedKey = await getSharedKey(partner);
        if (!sharedKey) {
          return {
            ...msg,
            message: { ...msg.message, content: '[Encrypted — key unavailable]' },
          };
        }

        let plaintext: string;
        try {
          plaintext = await decryptMessage(
            msg.message.content,
            msg.message.properties.iv as string,
            sharedKey,
          );
        } catch {
          // Maybe the partner's key changed since we cached it: once more with the server's current key.
          const freshKey = await getSharedKey(partner, true);
          if (!freshKey || freshKey === sharedKey) throw new Error('undecryptable');
          plaintext = await decryptMessage(
            msg.message.content,
            msg.message.properties.iv as string,
            freshKey,
          );
        }

        return {
          ...msg,
          message: { ...msg.message, content: plaintext },
        };
      } catch {
        return {
          ...msg,
          message: { ...msg.message, content: UNDECRYPTABLE },
        };
      }
    },
    [getSharedKey],
  );

  const decryptMsgs = useCallback(
    async (msgs: MessageWithAuthor[], partnerId?: string): Promise<MessageWithAuthor[]> => {
      return Promise.all(msgs.map((m) => decryptMsg(m, partnerId)));
    },
    [decryptMsg],
  );

  return {
    ready,
    encrypt,
    decrypt,
    decryptMsg,
    decryptMsgs,
    keyState,
    restoreBackup,
    restoreKeyPair,
    claimKeyHere,
  };
}
