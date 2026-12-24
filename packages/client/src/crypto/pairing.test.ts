// SPDX-License-Identifier: MIT
import { describe, it, expect, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { UI_STRINGS } from '@babelr/shared';
import type { PairingRequestView, PublicEcJwk, SealedKey } from '@babelr/shared';
import {
  PairingError,
  capturePairLink,
  openPairing,
  pairFromHash,
  pairThisDevice,
  pairingCode,
  pairingUrl,
  sealForPairing,
  startPairing,
  wantedPairing,
  clearWantedPairing,
} from './pairing';
import type { RelayDeps } from './pairing';
import { linkBase } from './link';
import { adoptPair, settleKey, startFresh } from './device-key';
import type { DeviceKeyDeps } from './device-key';
import { generateKeyPair, exportPublicKeyJWK, deriveSharedKey } from './keys';
import { encryptMessage } from './encrypt';
import { decryptMessage } from './decrypt';
import { NewDeviceKey } from '../components/NewDeviceKey';
import type { E2EContext } from '../hooks/useE2E';

/** A stand-in for the server's relay, with its semantics: single use, gone once taken. */
function memoryRelay() {
  const held = new Map<string, { request: PairingRequestView; sealed: SealedKey | null }>();
  let n = 0;
  const seen: string[] = []; // every body the "server" was handed
  return {
    held,
    seen,
    create: async (publicKey: PublicEcJwk, code: string) => {
      seen.push(JSON.stringify({ publicKey, code }));
      const id = `req-${++n}`;
      const now = Date.now();
      const request = {
        id,
        code,
        publicKey,
        createdAt: new Date(now).toISOString(),
        expiresAt: new Date(now + 300_000).toISOString(),
      };
      held.set(id, { request, sealed: null });
      return request;
    },
    approve: async (id: string, sealed: SealedKey) => {
      seen.push(JSON.stringify({ sealed }));
      const r = held.get(id);
      if (!r || r.sealed) throw new Error('409');
      r.sealed = sealed;
    },
    take: async (id: string) => {
      const r = held.get(id);
      if (!r) throw new Error('404');
      if (!r.sealed) return { status: 'waiting' as const };
      held.delete(id);
      return { status: 'approved' as const, sealed: r.sealed };
    },
  };
}

function keyDeps(over: Partial<DeviceKeyDeps> = {}) {
  let saved: CryptoKeyPair | null = null;
  let published: JsonWebKey | null = null;
  const deps = {
    loadKeyPair: vi.fn(async () => saved),
    saveKeyPair: vi.fn(async (p: CryptoKeyPair) => {
      saved = p;
    }),
    generateKeyPair: vi.fn(generateKeyPair),
    exportJwk: exportPublicKeyJWK,
    getMe: async () => ({ id: 'me' }),
    getUserPublicKey: vi.fn(async () => ({ publicKey: published })),
    setPublicKey: vi.fn(async (j: JsonWebKey) => {
      published = j;
    }),
    ...over,
  };
  return {
    deps,
    saved: () => saved,
    published: () => published,
    publish: (j: JsonWebKey | null) => {
      published = j;
    },
  };
}

describe('pairing a new device', () => {
  it('approve on the old device: the new one gets the key, untyped, and an old DM opens there', async () => {
    // The account's key on the old device, and a DM a friend sent to it long ago.
    const accountKey = await generateKeyPair();
    const friend = await generateKeyPair();
    const old = await encryptMessage(
      'the spare key is under the fern',
      await deriveSharedKey(friend.privateKey, accountKey.publicKey),
    );

    const relay = memoryRelay();
    // The old device approves the first time the new one waits.
    let approvedOnce = false;
    const deps: RelayDeps = {
      create: relay.create,
      take: relay.take,
      wait: async (id) => {
        if (approvedOnce) return;
        approvedOnce = true;
        const request = relay.held.get(id)!.request;
        await relay.approve(id, await sealForPairing(accountKey, request));
      },
    };
    const handle = await pairThisDevice(deps);
    expect(handle.code).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}$/);
    const arrived = await handle.key;

    // The new device makes it its own (the account already has this key, so nothing republished).
    const kd = keyDeps();
    kd.publish(await exportPublicKeyJWK(accountKey.publicKey));
    await adoptPair(arrived, kd.deps);
    expect(kd.deps.setPublicKey).not.toHaveBeenCalled();
    expect(await exportPublicKeyJWK(kd.saved()!.publicKey)).toEqual(
      await exportPublicKeyJWK(accountKey.publicKey),
    );

    // The old DM opens with the key that arrived.
    const shared = await deriveSharedKey(kd.saved()!.privateKey, friend.publicKey);
    expect(await decryptMessage(old.ciphertext, old.iv, shared)).toBe(
      'the spare key is under the fern',
    );

    // The relay never saw the private key, and holds nothing once it was taken.
    const priv = await crypto.subtle.exportKey('jwk', accountKey.privateKey);
    for (const body of relay.seen) expect(body).not.toContain(priv.d!);
    expect(relay.held.size).toBe(0);
  });

  it('the old device refuses a request whose code is not its key (a swapped key)', async () => {
    const accountKey = await generateKeyPair();
    const real = await startPairing();
    const swapped = await startPairing();
    await expect(
      sealForPairing(accountKey, { id: 'r', code: real.code, publicKey: swapped.publicKey }),
    ).rejects.toMatchObject({ reason: 'code' });
    expect(await pairingCode(real.publicKey)).toBe(real.code);
  });

  it('a sealed key opens only with its own throwaway key and request id', async () => {
    const accountKey = await generateKeyPair();
    const dev = await startPairing();
    const sealed = await sealForPairing(accountKey, { id: 'r1', ...dev });
    await expect(openPairing(sealed, dev.ephemeral.privateKey, 'r2')).rejects.toBeInstanceOf(
      PairingError,
    );
    const thief = await startPairing();
    await expect(openPairing(sealed, thief.ephemeral.privateKey, 'r1')).rejects.toBeInstanceOf(
      PairingError,
    );
    const opened = await openPairing(sealed, dev.ephemeral.privateKey, 'r1');
    expect(await exportPublicKeyJWK(opened.publicKey)).toEqual(
      await exportPublicKeyJWK(accountKey.publicKey),
    );
  });

  it('the QR URL carries the request and its code, and is taken out of the address bar', () => {
    const url = pairingUrl('https://babelr.example', 'abc-123', 'ABCD-EFGH');
    const u = new URL(url);
    expect(pairFromHash(u.hash)).toEqual({ id: 'abc-123', code: 'ABCD-EFGH' });
    const replaceState = vi.fn();
    expect(capturePairLink({ hash: u.hash, pathname: '/', search: '' }, { replaceState })).toEqual({
      id: 'abc-123',
      code: 'ABCD-EFGH',
    });
    expect(replaceState).toHaveBeenCalledWith(null, '', '/');
    expect(wantedPairing()).toEqual({ id: 'abc-123', code: 'ABCD-EFGH' });
    clearWantedPairing();
    expect(pairFromHash('#link-key=x')).toBeNull();
    // Built on the server's public URL (fetchLinkBase), never a localhost page origin.
    expect(pairingUrl(linkBase('https://chat.example/', 'http://localhost:5173'), 'r', 'C')).toBe(
      'https://chat.example/#pair=r.C',
    );
  });
});

describe('first sign-in on a device', () => {
  it('an account with no key anywhere gets one quietly, with nothing to choose', async () => {
    const kd = keyDeps();
    const settled = await settleKey(kd.deps);
    expect(settled).toMatchObject({ state: 'ready', generated: true });
    expect(kd.deps.generateKeyPair).toHaveBeenCalledOnce();
    expect(kd.published()).toEqual(await exportPublicKeyJWK(kd.saved()!.publicKey));
  });

  it('an account whose key is elsewhere is asked (missing), and nothing is generated', async () => {
    const elsewhere = await generateKeyPair();
    const kd = keyDeps();
    kd.publish(await exportPublicKeyJWK(elsewhere.publicKey));
    expect(await settleKey(kd.deps)).toEqual({ state: 'missing' });
    expect(kd.deps.generateKeyPair).not.toHaveBeenCalled();
    expect(kd.deps.setPublicKey).not.toHaveBeenCalled();
  });

  it('start fresh makes a new key, publishes it, and says older DMs will not open', async () => {
    const elsewhere = await generateKeyPair();
    const kd = keyDeps();
    const before = await exportPublicKeyJWK(elsewhere.publicKey);
    kd.publish(before);
    const pair = await startFresh(kd.deps);
    expect(kd.deps.generateKeyPair).toHaveBeenCalledOnce();
    const mine = await exportPublicKeyJWK(pair.publicKey);
    expect(kd.published()).toEqual(mine);
    expect(mine.x).not.toBe(before.x);

    // What the screen says, on the button and once it's done.
    expect(UI_STRINGS['newDevice.freshHint']).toMatch(
      /Older direct messages won't open on this device/,
    );
    expect(UI_STRINGS['newDevice.freshDone']).toMatch(
      /Older direct messages won't open on this device/,
    );
    const e2e = { keyState: 'missing' } as E2EContext;
    const html = renderToStaticMarkup(createElement(NewDeviceKey, { e2e, onDismiss: () => {} }));
    expect(html).toContain('This is a new device. Bring your messages over?');
    expect(html).toContain('I have Babelr open on another device');
    expect(html).toContain('Start fresh on this device');
    expect(html).toContain('Older direct messages won&#x27;t open on this device');
    expect(html).toContain('Restore from a backup line');
  });
});
