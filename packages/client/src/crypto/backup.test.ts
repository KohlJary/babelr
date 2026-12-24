// SPDX-License-Identifier: MIT
import { describe, it, expect } from 'vitest';
import { exportKeyBackup, importKeyBackup, BackupError } from './backup';
import { keySetup } from './setup';
import { generateKeyPair, exportPublicKeyJWK, deriveSharedKey } from './keys';
import { encryptMessage } from './encrypt';
import { decryptMessage } from './decrypt';

const FAST = 1000; // PBKDF2 iterations: the real default is slow on purpose

describe('DM key backup', () => {
  it('a backup opened on another device decrypts what was sent to the original key', async () => {
    const mine = await generateKeyPair();
    const partner = await generateKeyPair();
    const sent = await encryptMessage(
      'see you at eight',
      await deriveSharedKey(partner.privateKey, mine.publicKey),
    );

    const line = await exportKeyBackup(mine, 'correct horse battery', FAST);
    const restored = await importKeyBackup(line, 'correct horse battery');

    expect(await exportPublicKeyJWK(restored.publicKey)).toEqual(
      await exportPublicKeyJWK(mine.publicKey),
    );
    const key = await deriveSharedKey(restored.privateKey, partner.publicKey);
    expect(await decryptMessage(sent.ciphertext, sent.iv, key)).toBe('see you at eight');
  });

  it('a restored key can be backed up again (it stays extractable)', async () => {
    const restored = await importKeyBackup(
      await exportKeyBackup(await generateKeyPair(), 'passphrase1', FAST),
      'passphrase1',
    );
    await expect(exportKeyBackup(restored, 'passphrase2', FAST)).resolves.toMatch(
      /^babelr-dm-key-v1:/,
    );
  });

  it('a wrong passphrase, a damaged line and a short passphrase each say what went wrong', async () => {
    const line = await exportKeyBackup(await generateKeyPair(), 'the right one', FAST);
    await expect(importKeyBackup(line, 'the wrong one')).rejects.toMatchObject({
      reason: 'passphrase',
    });
    await expect(importKeyBackup('hello', 'x')).rejects.toMatchObject({ reason: 'format' });
    await expect(importKeyBackup(line.slice(0, 40), 'the right one')).rejects.toBeInstanceOf(
      BackupError,
    );
    await expect(exportKeyBackup(await generateKeyPair(), 'short', FAST)).rejects.toMatchObject({
      reason: 'short',
    });
  });

  it("the backup doesn't carry the private key in the clear", async () => {
    const pair = await generateKeyPair();
    const d = (await crypto.subtle.exportKey('jwk', pair.privateKey)).d as string;
    const line = await exportKeyBackup(pair, 'passphrase', FAST);
    expect(atob(line.slice('babelr-dm-key-v1:'.length))).not.toContain(d);
  });
});

describe('keySetup: a device never replaces the account key on its own', () => {
  const a = { kty: 'EC', crv: 'P-256', x: 'ax', y: 'ay' };
  const b = { kty: 'EC', crv: 'P-256', x: 'bx', y: 'by' };
  it('decides', () => {
    expect(keySetup(null, null)).toBe('generate');
    expect(keySetup(null, a)).toBe('missing');
    expect(keySetup(a, null)).toBe('publish');
    expect(keySetup(a, { ...a })).toBe('ready');
    expect(keySetup(a, b)).toBe('mismatch');
  });
});

describe('a backup line from the server', () => {
  it("can't set an iteration count that would hang the tab", async () => {
    const line = await exportKeyBackup(await generateKeyPair(), 'correct horse battery', FAST);
    const parts = JSON.parse(atob(line.slice('babelr-dm-key-v1:'.length)));
    const forged = 'babelr-dm-key-v1:' + btoa(JSON.stringify({ ...parts, i: 1e12 }));
    await expect(importKeyBackup(forged, 'correct horse battery')).rejects.toMatchObject({
      reason: 'format',
    });
  });
});
