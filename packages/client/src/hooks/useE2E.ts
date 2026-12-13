// SPDX-License-Identifier: MIT
import { useState, useEffect, useRef, useCallback } from 'react';
import { publishIfMissing } from '@babelr/shared';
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
} from '../crypto';
import * as api from '../api';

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
}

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
  const sharedKeyCache = useRef<Map<string, { key: CryptoKey; jwk: JsonWebKey; at: number }>>(new Map());

  // Initialize keypair on mount
  useEffect(() => {
    (async () => {
      try {
        let keyPair = await loadKeyPair();
        if (!keyPair) {
          keyPair = await generateKeyPair();
          await saveKeyPair(keyPair);
          const publicJwk = await exportPublicKeyJWK(keyPair.publicKey);
          await api.setPublicKey(publicJwk);
        } else {
          // The keypair lives in this browser, not in the account: a second account
          // here, or an account on a re-created server, has no key on the server yet,
          // and nobody (a daemon included) can encrypt a reply to it. Publish ours
          // then. Never replace a key that's there: another device may hold it.
          await publishIfMissing(keyPair.publicKey, {
            getMe: api.getMe,
            getUserPublicKey: api.getUserPublicKey,
            setPublicKey: api.setPublicKey,
            exportJwk: exportPublicKeyJWK,
          });
        }
        privateKeyRef.current = keyPair.privateKey;
        setReady(true);
      } catch (err) {
        console.error('E2E initialization failed:', err);
      }
    })();
  }, []);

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
          plaintext = await decryptMessage(msg.message.content, msg.message.properties.iv as string, sharedKey);
        } catch {
          // Maybe the partner's key changed since we cached it: once more with the server's current key.
          const freshKey = await getSharedKey(partner, true);
          if (!freshKey || freshKey === sharedKey) throw new Error('undecryptable');
          plaintext = await decryptMessage(msg.message.content, msg.message.properties.iv as string, freshKey);
        }

        return {
          ...msg,
          message: { ...msg.message, content: plaintext },
        };
      } catch {
        return {
          ...msg,
          message: { ...msg.message, content: '[Decryption failed]' },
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

  return { ready, encrypt, decrypt, decryptMsg, decryptMsgs };
}
