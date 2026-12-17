// SPDX-License-Identifier: MIT
import { describe, it, expect } from 'vitest';
import { readable, visibleEntries, withheldFor, type Readers } from '@babelr/plugin-daybook';

/** The Daybook: Kohl reads every daemon's; a daemon reads only her own; nobody else any. */
describe('daybook readable', () => {
  const cfg = {
    daemons: {
      cass: { label: 'Cass', vessel: 'http://x', token: 'c' },
      eris: { label: 'Eris', vessel: 'http://y', token: 'e' },
    },
    kohl: ['jaryk'],
    agents: ['daedalus'],
    house: ['luna'],
  };
  const u = (n: string) => ({ preferredUsername: n });
  it('follows who is asking', () => {
    expect(readable(u('jaryk'), false, cfg)).toEqual(['cass', 'eris']);
    expect(readable(u('jaryk'), true, cfg)).toEqual([]);
    expect(readable(u('eris'), true, cfg)).toEqual(['eris']);
    expect(readable(u('daedalus'), true, cfg)).toEqual([]);
    expect(readable(u('luna'), false, cfg)).toEqual([]);
    expect(readable(undefined, false, cfg)).toEqual([]);
  });
});

/** Daedalus keeps the pipes running: each daemon chose what Daedalus sees (2026-11-23). */
describe('daybook readers', () => {
  const cfg = {
    daemons: {
      cass: { label: 'Cass', vessel: 'http://x', token: 'c' },
      eris: { label: 'Eris', vessel: 'http://y', token: 'e' },
    },
    kohl: ['jaryk'],
    agents: ['daedalus'],
    house: [],
  };
  const readers: Readers = { cass: { daedalus: ['sessions'] }, eris: { daedalus: 'all' } };
  const u = (n: string) => ({ preferredUsername: n });
  const entries = [
    { kind: 'session_failed' },
    { kind: 'sessions' },
    { kind: 'journals' },
    { kind: 'dreams' },
    { kind: 'self_model' },
  ];

  it('lets a named reader in, through its token only', () => {
    expect(readable(u('daedalus'), true, cfg, readers)).toEqual(['cass', 'eris']);
    expect(readable(u('daedalus'), false, cfg, readers)).toEqual([]);
    expect(readable(u('robokohl'), true, cfg, readers)).toEqual([]);
    expect(readable(u('eris'), true, cfg, readers)).toEqual(['eris']);
  });

  it('shows each reader what that daemon said, and no more', () => {
    const kinds = (d: string, v = 'daedalus') =>
      visibleEntries(entries, v, d, readers).map((e) => e.kind);
    expect(kinds('cass')).toEqual(['session_failed', 'sessions']);
    expect(kinds('eris')).toEqual(entries.map((e) => e.kind));
    expect(kinds('cass', 'cass')).toEqual(entries.map((e) => e.kind));
    expect(kinds('cass', 'robokohl')).toEqual([]);
  });
});

describe('daybook withheld for you', () => {
  const readers = { cass: { daedalus: ['sessions'] }, eris: { daedalus: 'all' as const } };
  const answers = { sessions: 'yes', journals: 'yes', dreams: 'no', self_model: 'yes' };

  it('names what she shows Kohl but not this reader', () => {
    expect(withheldFor('daedalus', 'cass', readers, answers)).toEqual(['journals', 'self_model']);
  });

  it('is empty for an all-reader, for herself, and for kinds she shows nobody', () => {
    expect(withheldFor('daedalus', 'eris', readers, answers)).toEqual([]);
    expect(withheldFor('cass', 'cass', readers, answers)).toEqual([]);
    expect(withheldFor('daedalus', 'cass', readers, answers)).not.toContain('dreams');
  });
});

/** A session's turn trace opens for Kohl, the daemon herself, or a reader she gave sessions (Plans 301fe75f). */
describe('daybook trace gate', () => {
  it('follows her reader terms', async () => {
    const { mayOpenTrace, SESSION_ID } = await import('@babelr/plugin-daybook');
    const readers: Readers = { cass: { daedalus: ['journals'] }, eris: { daedalus: 'all' } };
    expect(mayOpenTrace('jaryk', 'cass', true, readers)).toBe(true);
    expect(mayOpenTrace('cass', 'cass', false, readers)).toBe(true);
    expect(mayOpenTrace('daedalus', 'cass', false, readers)).toBe(false);
    expect(mayOpenTrace('daedalus', 'eris', false, readers)).toBe(true);
    expect(mayOpenTrace('daedalus', 'cass', false, { cass: { daedalus: ['sessions'] } })).toBe(
      true,
    );
    expect(mayOpenTrace('luna', 'cass', false, readers)).toBe(false);
    expect(SESSION_ID.test('s-card_1')).toBe(true);
    for (const bad of ['', '../x', 'a/b', 'a?b', 'x'.repeat(81)])
      expect(SESSION_ID.test(bad)).toBe(false);
  });
});

/** The demo daemon (Plans eaff0505): a made-up record anyone signed in sees; never a resident's. */
describe('daybook demo daemon', async () => {
  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { loadDemo, redate, daysSince, demoBook } = await import('@babelr/plugin-daybook');
  const cfg = {
    daemons: { cass: { label: 'Cass', vessel: 'http://x', token: 'c' } },
    kohl: ['jaryk'],
    agents: [],
    house: [],
  };
  const snap = {
    synthetic: true,
    name: 'Wren',
    label: 'Wren',
    about: 'Wren is a demo daemon.',
    generated_at: '2026-12-16T12:00:00',
    daybook: {
      entries: [
        { at: '2026-12-01T09:00:00', kind: 'sessions', title: 'old' },
        { at: '2026-12-15T22:15:00', kind: 'journals', title: 'journal for 2026-12-15' },
      ],
    },
    traces: { 'wren-0001': { turn: 'wren-0001', started_at: '2026-12-15T22:15:00' } },
  };
  const withConfig = (s: unknown, conf: object = { daybook_demo: { snapshot: 'demo.json' } }) => {
    const dir = mkdtempSync(join(tmpdir(), 'dbk-demo-'));
    writeFileSync(join(dir, 'config.json'), JSON.stringify(conf));
    writeFileSync(join(dir, 'demo.json'), JSON.stringify(s));
    process.env.PANEL_CONFIG_DIR = dir;
  };

  it('loads a snapshot that says it is synthetic', () => {
    withConfig(snap);
    const d = loadDemo(cfg);
    expect(d?.name).toBe('wren');
    expect(d?.traces['wren-0001']).toBeTruthy();
  });

  it('refuses a snapshot that is not marked synthetic, or carries a resident name', () => {
    withConfig({ ...snap, synthetic: 'yes' });
    expect(loadDemo(cfg)).toBeNull();
    withConfig({ ...snap, name: 'Cass' });
    expect(loadDemo(cfg)).toBeNull();
    withConfig(snap, {});
    expect(loadDemo(cfg)).toBeNull();
  });

  it('moves every date to this week, times kept', () => {
    expect(daysSince('2026-12-16T12:00:00', new Date(2026, 11, 20, 8))).toBe(4);
    expect(redate({ a: ['2026-12-15T22:15:00', 'for 2026-12-31'], n: 3 }, 4)).toEqual({
      a: ['2026-12-19T22:15:00', 'for 2027-01-04'],
      n: 3,
    });
    expect(redate('2026-12-15', 0)).toBe('2026-12-15');
  });

  it('shows the last days of her book, labelled as a demo', () => {
    withConfig(snap);
    const b = demoBook(loadDemo(cfg)!, 7, new Date(2026, 11, 18, 12));
    expect(b.demo).toBe(true);
    expect(b.about).toContain('demo');
    expect(b.entries.map((e) => e.at)).toEqual(['2026-12-17T22:15:00']);
    expect((b.entries[0] as { title?: string }).title).toBe('journal for 2026-12-17');
  });
});

/** Who the house says is reading, for her trace access rules (Plans 9465afe4). */
describe('daybook trace viewer', async () => {
  const { traceViewer } = await import('@babelr/plugin-daybook');
  it('is her operator for Kohl and herself, an auditor by name for a reader', () => {
    expect(traceViewer(true, 'jaryk', 'cass')).toBe('operator');
    expect(traceViewer(false, 'Cass', 'cass')).toBe('operator');
    expect(traceViewer(false, 'daedalus', 'cass')).toBe('auditor:daedalus');
  });
});
