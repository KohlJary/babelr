// SPDX-License-Identifier: MIT
// What gets said after the saved copy was opened, at sign-in or on request (keyBackupNotice.ts).
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';

beforeAll(() => {
  // The notices tell listeners through window events; node has no window.
  (globalThis as { window?: EventTarget }).window ??= new EventTarget();
});

const load = () => import('./keyBackupNotice');

describe('key backup notices', () => {
  beforeEach(async () => {
    const m = await load();
    m.setKeyBackupNotice(null);
    m.setSavedCopyStale(false);
  });

  it('says the key is here when the person asked, and nothing at sign-in', async () => {
    const m = await load();
    m.tellKeyBackupOutcome({ kind: 'restored' }, true);
    expect(m.keyBackupNotice()).toBe('keyBackup.opened');
    m.setKeyBackupNotice(null);
    m.tellKeyBackupOutcome({ kind: 'restored' }, false);
    expect(m.keyBackupNotice()).toBeNull();
  });

  it('a stale copy is said, and remembered so "Open my saved copy" stops being offered', async () => {
    const m = await load();
    let heard = 0;
    const off = m.onKeyBackupNotice(() => heard++);
    m.tellKeyBackupOutcome({ kind: 'stale-backup' }, false);
    off();
    expect(m.keyBackupNotice()).toBe('keyBackup.staleBackup');
    expect(m.savedCopyStale()).toBe(true);
    expect(heard).toBeGreaterThan(0);
  });

  it('nothing saved is said only when asked', async () => {
    const m = await load();
    expect(m.noticeFor({ kind: 'none' }, true)).toBe('keyBackup.nothingSaved');
    expect(m.noticeFor({ kind: 'none' }, false)).toBeNull();
    expect(m.noticeFor({ kind: 'conflict' }, false)).toBe('keyBackup.conflict');
  });
});
