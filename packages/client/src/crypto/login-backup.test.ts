// SPDX-License-Identifier: MIT
// Login brings your DMs (docs/dm-key-login-backup.md): every row of the doc's table, over an
// in-memory server and devices, with the real wrap format and real keys.
import { describe, it, expect } from 'vitest';
import {
  adoptBrought,
  changePasswordWithBackup,
  claimFresh,
  dropStaleBackup,
  fingerprint,
  openSavedCopy,
  rewrapAfterKeyChange,
  signInBackup,
  turnBackupOn,
  type LoginBackupDeps,
} from './login-backup';
import { importKeyBackup, keyWrapper } from './backup';
import { generateKeyPair, exportPublicKeyJWK, deriveSharedKey } from './keys';
import { encryptMessage } from './encrypt';
import { decryptMessage } from './decrypt';

const FAST = 1000; // PBKDF2 iterations: the real default is slow on purpose
const PW = 'correct horse battery staple';
const NEW_PW = 'a whole new password here';

/** One account on a server: its published key, its saved copy, and what was sent to it. */
function account() {
  const server = {
    published: null as JsonWebKey | null,
    backup: null as string | null,
    off: false,
    puts: [] as Array<{ blob: string; currentPassword?: string }>,
    publishes: 0,
    deletes: 0,
    password: PW,
    passwordChecks: 0,
    passwordChanges: [] as Array<{ current: string; next: string; keyBackup?: string }>,
  };
  function device(initial: CryptoKeyPair | null = null) {
    const here = { key: initial };
    const deps: LoginBackupDeps & {
      changePassword: (c: string, n: string, b?: string) => Promise<void>;
    } = {
      loadKeyPair: async () => here.key,
      saveKeyPair: async (p) => {
        here.key = p;
      },
      generateKeyPair,
      exportJwk: exportPublicKeyJWK,
      getMe: async () => ({ id: 'me' }),
      getUserPublicKey: async () => ({ publicKey: server.published }),
      setPublicKey: async (jwk) => {
        server.publishes++;
        server.published = jwk;
      },
      getKeyBackup: async () => ({ blob: server.backup, off: server.off }),
      checkPassword: async (pw) => {
        server.passwordChecks++;
        return pw === server.password;
      },
      putKeyBackup: async (blob, currentPassword) => {
        // As the server does: a currentPassword that isn't the current one writes nothing.
        if (currentPassword !== undefined && currentPassword !== server.password) {
          throw new Error('That password is incorrect');
        }
        server.puts.push({ blob, currentPassword });
        server.backup = blob;
      },
      deleteKeyBackup: async () => {
        server.deletes++;
        server.backup = null;
        server.off = true;
      },
      changePassword: async (current, next, keyBackup) => {
        server.passwordChanges.push({ current, next, keyBackup });
        server.password = next;
        if (keyBackup) server.backup = keyBackup;
      },
      iterations: FAST,
    };
    return { here, deps };
  }
  return { server, device };
}

const fp = async (pair: CryptoKeyPair) => fingerprint(await exportPublicKeyJWK(pair.publicKey));
const d = async (pair: CryptoKeyPair) => (await crypto.subtle.exportKey('jwk', pair.privateKey)).d!;
/** What the saved copy opens to with `pw`, as a fingerprint. */
const savedFp = async (blob: string | null, pw: string) => fp(await importKeyBackup(blob!, pw));
const savedWith = async (pair: CryptoKeyPair, pw: string) => (await keyWrapper(pw, FAST))(pair);

describe('sign-in with a password', () => {
  it('a new device signs in and opens an old DM, with no prompt', async () => {
    const { server, device } = account();
    // The first device: registration makes the key and saves it with the password.
    const first = device();
    expect((await signInBackup(PW, first.deps)).kind).toBe('saved');
    const partner = await generateKeyPair();
    const old = await encryptMessage(
      'the old DM',
      await deriveSharedKey(partner.privateKey, first.here.key!.publicKey),
    );

    // A new device, nothing on it: signing in is all it takes.
    const phone = device();
    expect((await signInBackup(PW, phone.deps)).kind).toBe('restored');
    expect(server.publishes).toBe(1); // only the first device's; the new one published nothing
    const shared = await deriveSharedKey(
      phone.here.key!.privateKey,
      await crypto.subtle.importKey(
        'jwk',
        await exportPublicKeyJWK(partner.publicKey),
        { name: 'ECDH', namedCurve: 'P-256' },
        true,
        [],
      ),
    );
    expect(await decryptMessage(old.ciphertext, old.iv, shared)).toBe('the old DM');
  });

  it('has a key, no backup: wraps it with the password and PUTs', async () => {
    const { server, device } = account();
    const key = await generateKeyPair();
    server.published = await exportPublicKeyJWK(key.publicKey);
    const dev = device(key);
    expect((await signInBackup(PW, dev.deps)).kind).toBe('saved');
    expect(await savedFp(server.backup, PW)).toBe(await fp(key));
  });

  it('no key, no backup, nothing published: the quiet path makes a key, then wraps and PUTs', async () => {
    const { server, device } = account();
    const dev = device();
    expect((await signInBackup(PW, dev.deps)).kind).toBe('saved');
    expect(dev.here.key).not.toBeNull();
    expect(server.published).toEqual(await exportPublicKeyJWK(dev.here.key!.publicKey));
    expect(await savedFp(server.backup, PW)).toBe(await fp(dev.here.key!));
  });

  it('no key, no backup, the key on another device: nothing made, nothing saved', async () => {
    const { server, device } = account();
    server.published = await exportPublicKeyJWK((await generateKeyPair()).publicKey);
    const dev = device();
    expect((await signInBackup(PW, dev.deps)).kind).toBe('none');
    expect(dev.here.key).toBeNull();
    expect(server.puts).toHaveLength(0);
    expect(server.publishes).toBe(0);
  });

  it('both hold the published key: nothing', async () => {
    const { server, device } = account();
    const key = await generateKeyPair();
    server.published = await exportPublicKeyJWK(key.publicKey);
    server.backup = await savedWith(key, PW);
    const dev = device(key);
    expect((await signInBackup(PW, dev.deps)).kind).toBe('kept');
    expect(server.puts).toHaveLength(0);
  });

  it('a stale backup is replaced by this device key (the published one)', async () => {
    const { server, device } = account();
    const current = await generateKeyPair();
    const older = await generateKeyPair();
    server.published = await exportPublicKeyJWK(current.publicKey);
    server.backup = await savedWith(older, PW);
    const dev = device(current);
    expect((await signInBackup(PW, dev.deps)).kind).toBe('rewrapped');
    expect(await savedFp(server.backup, PW)).toBe(await fp(current));
    expect(await fp(dev.here.key!)).toBe(await fp(current));
    expect(server.publishes).toBe(0);
  });

  it('a stale local key is replaced by the backup key (the published one)', async () => {
    const { server, device } = account();
    const current = await generateKeyPair();
    const older = await generateKeyPair();
    server.published = await exportPublicKeyJWK(current.publicKey);
    const saved = await savedWith(current, PW);
    server.backup = saved;
    const dev = device(older);
    expect((await signInBackup(PW, dev.deps)).kind).toBe('replaced-local');
    expect(await fp(dev.here.key!)).toBe(await fp(current));
    expect(server.backup).toBe(saved);
    expect(server.puts).toHaveLength(0);
    expect(server.publishes).toBe(0);
  });

  it('neither matching touches nothing', async () => {
    const { server, device } = account();
    const published = await generateKeyPair();
    const local = await generateKeyPair();
    const inBackup = await generateKeyPair();
    server.published = await exportPublicKeyJWK(published.publicKey);
    const saved = await savedWith(inBackup, PW);
    server.backup = saved;
    const dev = device(local);
    expect((await signInBackup(PW, dev.deps)).kind).toBe('conflict');
    expect(await fp(dev.here.key!)).toBe(await fp(local));
    expect(server.backup).toBe(saved);
    expect(server.puts).toHaveLength(0);
    expect(server.publishes).toBe(0);
  });

  it('the wrong password fails cleanly, and the backup is left as it is', async () => {
    const { server, device } = account();
    const key = await generateKeyPair();
    server.published = await exportPublicKeyJWK(key.publicKey);
    const saved = await savedWith(key, 'the password it was made with');
    server.backup = saved;
    const dev = device();
    const out = await signInBackup(PW, dev.deps);
    expect(out.kind).toBe('stranded');
    expect(dev.here.key).toBeNull();
    expect(server.backup).toBe(saved);
    expect(server.puts).toHaveLength(0);
    // A wrong "previous password" changes nothing either.
    if (out.kind !== 'stranded') throw new Error('unreachable');
    await expect(out.recovery.withPreviousPassword('not that one')).rejects.toMatchObject({
      reason: 'passphrase',
    });
    expect(server.backup).toBe(saved);
    expect(dev.here.key).toBeNull();
    // No key here, so "save this device's key" isn't on offer.
    expect(out.recovery.localIsPublished).toBe(false);
    await expect(out.recovery.saveThisDevicesKey()).rejects.toThrow();
    expect(server.backup).toBe(saved);
  });

  it('turned off: nothing read past that, nothing saved, even with a key here', async () => {
    const { server, device } = account();
    server.off = true;
    const dev = device(await generateKeyPair());
    expect((await signInBackup(PW, dev.deps)).kind).toBe('off');
    expect(server.puts).toHaveLength(0);
  });

  it('sends only babelr-dm-key-v1: ciphertext: the key d is never in a request', async () => {
    const { server, device } = account();
    const dev = device();
    await signInBackup(PW, dev.deps);
    await changePasswordWithBackup(PW, NEW_PW, dev.deps);
    const sent = [
      ...server.puts.map((p) => p.blob),
      ...server.passwordChanges.map((c) => c.keyBackup!),
    ];
    expect(sent).toHaveLength(2);
    const secret = await d(dev.here.key!);
    for (const blob of sent) {
      expect(blob.startsWith('babelr-dm-key-v1:')).toBe(true);
      expect(blob).not.toContain(secret);
      expect(atob(blob.slice('babelr-dm-key-v1:'.length))).not.toContain(secret);
      expect(blob).not.toMatch(/"(kty|crv|d)"/);
    }
  });
});

describe('password change', () => {
  it('with this device key: the new blob goes in the same request, under the new password', async () => {
    const { server, device } = account();
    const dev = device();
    await signInBackup(PW, dev.deps);
    expect((await changePasswordWithBackup(PW, NEW_PW, dev.deps)).kind).toBe('rewrapped');
    expect(server.passwordChanges).toHaveLength(1);
    const blob = server.passwordChanges[0].keyBackup!;
    await expect(importKeyBackup(blob, PW)).rejects.toMatchObject({ reason: 'passphrase' });
    expect(await savedFp(blob, NEW_PW)).toBe(await fp(dev.here.key!));
    expect(server.puts).toHaveLength(1); // the sign-in's; the change made no separate PUT
  });

  it('with no key here: goes through, says the saved key is still under the old password', async () => {
    const { server, device } = account();
    await signInBackup(PW, device().deps);
    const saved = server.backup;
    const phone = device(); // the key is on the other device
    expect((await changePasswordWithBackup(PW, NEW_PW, phone.deps)).kind).toBe('stale');
    expect(server.passwordChanges[0].keyBackup).toBeUndefined();
    expect(server.backup).toBe(saved);
  });

  it('turned off: the change sends no blob', async () => {
    const { server, device } = account();
    const dev = device();
    await signInBackup(PW, dev.deps);
    server.off = true;
    expect((await changePasswordWithBackup(PW, NEW_PW, dev.deps)).kind).toBe('changed');
    expect(server.passwordChanges[0].keyBackup).toBeUndefined();
  });

  it('a stranded backup opens with the previous password and is re-wrapped with the current one', async () => {
    const { server, device } = account();
    const laptop = device();
    await signInBackup(PW, laptop.deps);
    const key = laptop.here.key!;
    // The password changes on a device without the key: the saved copy is stranded.
    await changePasswordWithBackup(PW, NEW_PW, device().deps);

    const phone = device();
    const out = await signInBackup(NEW_PW, phone.deps);
    expect(out.kind).toBe('stranded');
    if (out.kind !== 'stranded') throw new Error('unreachable');
    expect(server.puts).toHaveLength(1); // still only the first save

    expect((await out.recovery.withPreviousPassword(PW)).kind).toBe('restored');
    expect(await fp(phone.here.key!)).toBe(await fp(key));
    await expect(importKeyBackup(server.backup!, PW)).rejects.toMatchObject({
      reason: 'passphrase',
    });
    expect(await savedFp(server.backup, NEW_PW)).toBe(await fp(key));
    expect(server.publishes).toBe(1);
    // And the next sign-in anywhere just works.
    expect((await signInBackup(NEW_PW, device().deps)).kind).toBe('restored');
  });

  it("a stranded backup on a device with the key: saving this device's key is the person's choice", async () => {
    const { server, device } = account();
    const key = await generateKeyPair();
    server.published = await exportPublicKeyJWK(key.publicKey);
    server.backup = await savedWith(await generateKeyPair(), 'some forgotten password');
    const dev = device(key);
    const out = await signInBackup(PW, dev.deps);
    if (out.kind !== 'stranded') throw new Error(`expected stranded, got ${out.kind}`);
    expect(out.recovery.localIsPublished).toBe(true);
    expect(server.puts).toHaveLength(0); // not on its own
    await out.recovery.saveThisDevicesKey();
    expect(await savedFp(server.backup, PW)).toBe(await fp(key));
  });
});

describe('Settings: turning it on', () => {
  it("sends the password for the server to check, and refuses a key that isn't the account's", async () => {
    const { server, device } = account();
    const key = await generateKeyPair();
    server.published = await exportPublicKeyJWK(key.publicKey);
    await turnBackupOn(PW, device(key).deps);
    expect(server.puts[0].currentPassword).toBe(PW);
    expect(await savedFp(server.backup, PW)).toBe(await fp(key));

    await expect(turnBackupOn(PW, device(await generateKeyPair()).deps)).rejects.toThrow();
    await expect(turnBackupOn(PW, device().deps)).rejects.toThrow();
    expect(server.puts).toHaveLength(1);
  });
});

describe('a key made or brought here while the backup is on', () => {
  it('a fresh device never restores a saved copy older than the published key', async () => {
    // The reported repro: backup on, a keyless device presses "Start a new key here", the copy
    // isn't updated, and a fresh device signs in.
    const { server, device } = account();
    const first = device();
    await signInBackup(PW, first.deps);
    const saved = server.backup;
    const keyless = device();
    const { pair } = await claimFresh(keyless.deps); // the prompt ignored
    const phone = device();
    expect((await signInBackup(PW, phone.deps)).kind).toBe('stale-backup');
    expect(phone.here.key).toBeNull();
    expect(server.backup).toBe(saved);
    expect(server.puts).toHaveLength(1);
    expect(server.published).toEqual(await exportPublicKeyJWK(pair.publicKey));
  });

  it('a stale copy opened with the previous password is left as it is', async () => {
    const { server, device } = account();
    const published = await generateKeyPair();
    server.published = await exportPublicKeyJWK(published.publicKey);
    const saved = await savedWith(await generateKeyPair(), 'the old password');
    server.backup = saved;
    const dev = device();
    const out = await signInBackup(PW, dev.deps);
    if (out.kind !== 'stranded') throw new Error(`expected stranded, got ${out.kind}`);
    expect((await out.recovery.withPreviousPassword('the old password')).kind).toBe('stale-backup');
    expect(dev.here.key).toBeNull();
    expect(server.backup).toBe(saved);
    expect(server.puts).toHaveLength(0);
  });

  it('"Start a new key here": asks for the password, then the copy holds the new key', async () => {
    const { server, device } = account();
    await signInBackup(PW, device().deps);
    const keyless = device();
    const { pair, backupNeedsPassword } = await claimFresh(keyless.deps);
    expect(backupNeedsPassword).toBe(true);
    await rewrapAfterKeyChange(PW, keyless.deps);
    expect(server.puts.at(-1)!.currentPassword).toBe(PW); // the server checks it
    expect(await savedFp(server.backup, PW)).toBe(await fp(pair));
    const phone = device();
    expect((await signInBackup(PW, phone.deps)).kind).toBe('restored');
    expect(await fp(phone.here.key!)).toBe(await fp(pair));
  });

  it('"Use this device\'s key" (an older key made current again) asks too', async () => {
    const { server, device } = account();
    const old = await generateKeyPair();
    const current = await generateKeyPair();
    server.published = await exportPublicKeyJWK(current.publicKey);
    server.backup = await savedWith(current, PW);
    const dev = device(old);
    const { backupNeedsPassword } = await claimFresh(dev.deps);
    expect(backupNeedsPassword).toBe(true);
    expect(server.published).toEqual(await exportPublicKeyJWK(old.publicKey));
  });

  it('declining deletes the stale copy, and nothing old is restored afterwards', async () => {
    const { server, device } = account();
    await signInBackup(PW, device().deps);
    const keyless = device();
    await claimFresh(keyless.deps);
    await dropStaleBackup(keyless.deps);
    expect(server.deletes).toBe(1);
    expect(server.backup).toBeNull();
    const phone = device();
    expect((await signInBackup(PW, phone.deps)).kind).toBe('off');
    expect(phone.here.key).toBeNull();
  });

  it('with no saved copy (or it turned off), a new key asks for nothing', async () => {
    const { server, device } = account();
    server.published = await exportPublicKeyJWK((await generateKeyPair()).publicKey);
    expect((await claimFresh(device().deps)).backupNeedsPassword).toBe(false);
    server.backup = 'babelr-dm-key-v1:AAAA';
    server.off = true;
    expect((await claimFresh(device().deps)).backupNeedsPassword).toBe(false);
  });

  it('pairing, a QR link or a key line: only a key that changes the published one asks', async () => {
    const { server, device } = account();
    const first = device();
    await signInBackup(PW, first.deps);
    // Bringing the account's own key (the usual pairing): the copy is still right.
    expect((await adoptBrought(first.here.key!, device().deps)).backupNeedsPassword).toBe(false);
    // Bringing an older key, which becomes the account's again: the copy is now stale.
    const older = await generateKeyPair();
    expect((await adoptBrought(older, device().deps)).backupNeedsPassword).toBe(true);
    expect(server.published).toEqual(await exportPublicKeyJWK(older.publicKey));
  });
});

describe('"Open my saved copy" on a signed-in device without the key', () => {
  it('brings the key with the current password', async () => {
    const { server, device } = account();
    const first = device();
    await signInBackup(PW, first.deps);
    const tab = device();
    expect((await openSavedCopy(PW, tab.deps)).kind).toBe('restored');
    expect(await fp(tab.here.key!)).toBe(await fp(first.here.key!));
    expect(server.puts).toHaveLength(1);
  });

  it('a typo in the current password says so, and is never taken for an older password', async () => {
    const { server, device } = account();
    const first = device();
    await signInBackup(PW, first.deps);
    const saved = server.backup;
    const tab = device();
    expect((await openSavedCopy('correct horse battery stapel', tab.deps)).kind).toBe(
      'wrong-password',
    );
    expect(tab.here.key).toBeNull();
    expect(server.backup).toBe(saved);
    // The right one then opens it directly: no previous-password step.
    expect((await openSavedCopy(PW, tab.deps)).kind).toBe('restored');
    expect(server.passwordChecks).toBe(2);
  });

  it('after "Not now": the previous password, and the re-wrap is checked against the current one', async () => {
    const { server, device } = account();
    const first = device();
    await signInBackup(PW, first.deps);
    await changePasswordWithBackup(PW, NEW_PW, device().deps); // stranded
    const tab = device();
    const out = await openSavedCopy(NEW_PW, tab.deps);
    if (out.kind !== 'stranded') throw new Error(`expected stranded, got ${out.kind}`);
    expect((await out.recovery.withPreviousPassword(PW)).kind).toBe('restored');
    expect(server.puts.at(-1)!.currentPassword).toBe(NEW_PW);
    expect(await savedFp(server.backup, NEW_PW)).toBe(await fp(first.here.key!));
  });
});
