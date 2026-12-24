// SPDX-License-Identifier: MIT
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  makeLink,
  openLink,
  lineFromHash,
  captureLinkKey,
  pendingLink,
  clearPendingLink,
  newLinkCode,
  normalizeCode,
  CODE_LENGTH,
} from './link';
import { exportKeyBackup, importKeyBackup, BackupError } from './backup';
import { generateKeyPair, exportPublicKeyJWK, deriveSharedKey } from './keys';
import { encryptMessage } from './encrypt';
import { decryptMessage } from './decrypt';

const FAST = 1000; // PBKDF2 iterations: the real default is slow on purpose

function memoryStore() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  };
}

afterEach(() => clearPendingLink(memoryStore()));

describe('DM key by QR link', () => {
  it('round-trips: the link URL and the code bring the key to the phone, and it opens old DMs', async () => {
    const mine = await generateKeyPair();
    const partner = await generateKeyPair();
    const sent = await encryptMessage(
      'see you at eight',
      await deriveSharedKey(partner.privateKey, mine.publicKey),
    );
    const { url, code } = await makeLink(mine, 'https://babelr.example', undefined, FAST);
    expect(url.startsWith('https://babelr.example/#link-key=babelr-dm-key-v1%3A')).toBe(true);
    expect(code).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}$/);
    expect(url).not.toContain(code.replace('-', '')); // the code isn't in the QR

    const line = lineFromHash(new URL(url).hash)!;
    const restored = await openLink(line, code.toLowerCase().replace('-', ' ')); // as typed on a phone
    expect(await exportPublicKeyJWK(restored.publicKey)).toEqual(
      await exportPublicKeyJWK(mine.publicKey),
    );
    const key = await deriveSharedKey(restored.privateKey, partner.publicKey);
    expect(await decryptMessage(sent.ciphertext, sent.iv, key)).toBe('see you at eight');
  });

  it('a wrong code fails cleanly, and so does a short one', async () => {
    const { url } = await makeLink(await generateKeyPair(), 'https://b.example', 'AAAA-AAAA', FAST);
    const line = lineFromHash(new URL(url).hash)!;
    await expect(openLink(line, 'AAAA-AAAB')).rejects.toMatchObject({ reason: 'passphrase' });
    await expect(openLink(line, 'AAA')).rejects.toBeInstanceOf(BackupError);
    await expect(openLink(line, 'aaaa aaaa')).resolves.toBeTruthy();
  });

  it('the fragment leaves the address bar before any network request', async () => {
    const { url } = await makeLink(await generateKeyPair(), 'https://b.example', undefined, FAST);
    const u = new URL(url);
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const order: string[] = [];
    const history = { replaceState: vi.fn((_s, _t, path) => order.push(`replace ${path}`)) };
    const store = memoryStore();
    const line = captureLinkKey({ hash: u.hash, pathname: '/', search: '?x=1' }, history, store);
    expect(line).toBe(lineFromHash(u.hash));
    expect(order).toEqual(['replace /?x=1']);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(pendingLink(store)).toBe(line); // kept for this tab until it's used
    clearPendingLink(store);
    expect(pendingLink(store)).toBeNull();
    vi.unstubAllGlobals();
  });

  it('main.tsx imports the capture first, before any module that could fetch', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const src = fs.readFileSync(path.resolve(__dirname, '../main.tsx'), 'utf8');
    const imports = src.split('\n').filter((l) => l.startsWith('import '));
    expect(imports[0]).toBe("import './crypto/link-capture';");
  });

  it('an address without a link is left alone', () => {
    const history = { replaceState: vi.fn() };
    expect(
      captureLinkKey({ hash: '#/dm/abc', pathname: '/', search: '' }, history, memoryStore()),
    ).toBeNull();
    expect(history.replaceState).not.toHaveBeenCalled();
    expect(lineFromHash('#link-key=')).toBeNull();
  });

  it('codes are 8 Crockford base32 characters, and misreadable letters map', () => {
    const c = newLinkCode();
    expect(normalizeCode(c)).toHaveLength(CODE_LENGTH);
    expect(normalizeCode(c)).toMatch(/^[0-9A-HJKMNP-TV-Z]{8}$/);
    expect(normalizeCode('o1il-ABCD')).toBe('0111ABCD');
  });

  it('the passphrase backup still works as before', async () => {
    const mine = await generateKeyPair();
    const line = await exportKeyBackup(mine, 'correct horse battery', FAST);
    const restored = await importKeyBackup(line, 'correct horse battery');
    expect(await exportPublicKeyJWK(restored.publicKey)).toEqual(
      await exportPublicKeyJWK(mine.publicKey),
    );
  });
});

describe('the link base for another device', () => {
  it('a localhost or 127.* page with a public URL configured links to the public URL', async () => {
    const { linkBase, fetchLinkBase } = await import('./link');
    for (const origin of ['http://localhost:3000', 'http://127.0.0.1:3000']) {
      expect(linkBase('https://babelr.example.org/', origin)).toBe('https://babelr.example.org');
      const get = async () =>
        new Response(JSON.stringify({ publicUrl: 'https://babelr.example.org' }));
      expect(await fetchLinkBase(origin, get)).toBe('https://babelr.example.org');
    }
    const pair = await generateKeyPair();
    const { url } = await makeLink(
      pair,
      await fetchLinkBase(
        'http://localhost:3000',
        async () => new Response(JSON.stringify({ publicUrl: 'https://babelr.example.org' })),
      ),
      undefined,
      FAST,
    );
    expect(url.startsWith('https://babelr.example.org/#link-key=')).toBe(true);
  });

  it('with no public URL, or no answer, it falls back to the page origin', async () => {
    const { linkBase, fetchLinkBase } = await import('./link');
    expect(linkBase(null, 'https://chat.example.com')).toBe('https://chat.example.com');
    expect(linkBase('not a url', 'http://localhost:3000')).toBe('http://localhost:3000');
    expect(
      await fetchLinkBase('http://localhost:3000', async () => new Response('', { status: 404 })),
    ).toBe('http://localhost:3000');
    expect(
      await fetchLinkBase('http://localhost:3000', async () => {
        throw new Error('offline');
      }),
    ).toBe('http://localhost:3000');
  });
});
