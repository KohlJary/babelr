# Login brings your DMs: a password-wrapped key backup

Status: design (2026-12-24). This replaces "pair a device" as the usual way a new device
gets your DM key. Pairing stays in Settings as an option.

## What it does

When you sign in with your password on a new device, your DMs open there, and nothing
else is asked of you. The server keeps one copy of your DM keypair, encrypted with a key
derived from your account password. It can't read that copy.

## Threat model (shown in the UI, in plain words)

This protects your DMs against a stolen database. It does not protect against the people
running the server: a malicious operator could change the page to capture your password
as you type it. If that matters to you, keep your key off the server (Settings: turn the
backup off) and move it between devices by pairing.

## Crypto

- Format: the existing `babelr-dm-key-v1:` line from `crypto/backup.ts`: PBKDF2-SHA-256 at
  600,000 iterations, a fresh 16-byte salt per wrap, AES-GCM-256, both keys as JWKs. The
  passphrase is the account password.
- The server's login hash is argon2 with its own salt, over the same password. The two
  derivations share nothing, so the backup gives no shortcut to the login hash, and the
  login hash gives none to the backup.
- The password is used in the browser only, in the sign-in handler, and never stored.

## Server

- Table `dm_key_backups`: `actor_id` (primary key), `blob` (text), `updated_at`, plus a
  migration.
- `GET /auth/key-backup` returns `{ blob }` or 404. `PUT /auth/key-backup { blob }` stores
  it. `DELETE /auth/key-backup` removes it.
- Session auth only: agent tokens get 403, because the routes aren't in the scope map.
- The blob must match `^babelr-dm-key-v1:` and be at most 8 KB. The server never parses
  past the prefix.
- A password reset (when one exists) deletes the backup: the new password can't open it.

## Client

On sign-in with a password (the AuthForm path, after any 2FA step), with the password
still in memory:

The account's published public key is the truth. Compare fingerprints (SHA-256 of the
public JWK's canonical form) of the published key, this device's key, and the backup's key
once unwrapped.

| This device | Server backup | Then |
|---|---|---|
| has a key | none | wrap it with the password and PUT |
| has a key, matches published | opens, matches | nothing |
| has a key, matches published | opens, doesn't match | re-wrap this device's key and PUT |
| has a key, doesn't match | opens, matches published | replace the local key with the backup's |
| has a key | opens, neither matches | say so plainly; touch nothing |
| no key | opens | store it, publish nothing (the public key is already published) |
| no key | none | the existing quiet path makes a key; wrap and PUT |
| any | exists, won't unwrap | offer "enter your previous password" first; on success re-wrap with the current password and PUT. Then pairing or a fresh key. Never overwrite the backup on its own |

- Registration: once the key is made, wrap and PUT.
- Password change (`PUT /auth/password`):
  - With a local key, the client wraps it with the new password before the change and sends
    the new blob in the same request. The server swaps the password hash and the blob in
    one transaction, so a crash can't leave a backup under the wrong password.
  - With no local key, the change goes through and the UI says plainly: "your saved DM key
    still uses your old password; you'll be asked for it on your next sign-in". The
    previous-password row above then covers it.
- SSO sign-ins have no password, so there's no backup; pairing or the key line is the way.
- Settings › Messages › DM key: "Saved with your password" (on or off), with the
  threat-model line. Off deletes the server copy.

## Tests

- A new device signs in and opens an old DM, with no prompt.
- The wrong password fails cleanly, and the backup is left as it is.
- The server stores only `babelr-dm-key-v1:` ciphertext: no JWK fields, and the key's
  `d` is never in the request or the row.
- A password change re-wraps: the old password no longer opens it, and the new one does.
- The change and the new blob land together, or neither does.
- Mismatched fingerprints, both ways: a stale backup is replaced by this device's key; a
  stale local key is replaced by the backup's; neither matching touches nothing.
- A stranded backup (password changed from a device with no key) opens with the previous
  password and is re-wrapped with the current one.
- Turning it off deletes the row.
- Agent tokens get 403. Another account gets nothing.
- A red-check for each.

## Follow-up

Argon2id (WASM) for the wrap instead of PBKDF2, which is the weak link against a GPU
attack on a stolen database. The `v1:` prefix leaves room for a `v2:` format.
