// SPDX-License-Identifier: MIT
import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  byClock,
  bytes,
  chapters,
  clock,
  indexAt,
  lengthOf,
  replayLength,
} from '@babelr/plugin-arcade/sync';
import { EventLine } from '@babelr/plugin-arcade/client';

/** The replay clock: the video's currentTime picks the feed line (and the screen frame). */
describe('arcade feed sync', () => {
  const ev = [
    { t: 0, kind: 'look' },
    { t: 2.5, kind: 'act' },
    { t: 2.5, kind: 'note' },
    { t: 7, kind: 'act' },
    { t: 20, kind: 'end' },
  ];

  it('is the last line at or before the time', () => {
    expect(indexAt(ev, -1)).toBe(-1);
    expect(indexAt(ev, 0)).toBe(0);
    expect(indexAt(ev, 2.49)).toBe(0);
    expect(indexAt(ev, 2.5)).toBe(2);
    expect(indexAt(ev, 6.99)).toBe(2);
    expect(indexAt(ev, 7)).toBe(3);
    expect(indexAt(ev, 19)).toBe(3);
    expect(indexAt(ev, 20)).toBe(4);
    expect(indexAt(ev, 1e9)).toBe(4);
    expect(indexAt(ev, NaN)).toBe(-1);
    expect(indexAt([], 5)).toBe(-1);
    expect(indexAt([{ t: 3 }], 2)).toBe(-1);
  });

  it('agrees with a linear scan at every tenth of a second', () => {
    const many = Array.from({ length: 200 }, (_, i) => ({ t: Math.floor(i * 1.37 * 10) / 10 }));
    for (let t = -1; t < 300; t += 0.1) {
      let want = -1;
      many.forEach((x, i) => {
        if (x.t <= t) want = i;
      });
      expect(indexAt(many, t)).toBe(want);
    }
  });

  it('puts lines in clock order, keeping ties in order', () => {
    const out = byClock([
      { t: 5, n: 'a' },
      { t: 1, n: 'b' },
      { t: 5, n: 'c' },
      { t: 0, n: 'd' },
    ]);
    expect(out.map((x) => x.n)).toEqual(['d', 'b', 'a', 'c']);
  });

  it('marks each decision and the end as chapters', () => {
    expect(chapters(ev)).toEqual([
      { t: 2.5, index: 1, kind: 'act' },
      { t: 7, index: 3, kind: 'act' },
      { t: 20, index: 4, kind: 'end' },
    ]);
  });

  it('runs as long as the video, or as the last thing in it', () => {
    expect(replayLength(30, ev)).toBe(30);
    expect(replayLength(NaN, ev, [{ t: 25 }])).toBe(25);
    expect(replayLength(null, [], [])).toBe(0);
  });

  it('reads times and sizes plainly', () => {
    expect(clock(0)).toBe('0:00');
    expect(clock(75.4)).toBe('1:15');
    expect(clock(3725)).toBe('1:02:05');
    expect(lengthOf('2026-12-24T10:00:00', '2026-12-24T10:20:30')).toBe(1230);
    expect(lengthOf('2026-12-24T10:00:00', null)).toBeNull();
    expect(bytes(512)).toBe('512 B');
    expect(bytes(1536)).toBe('1.5 KB');
    expect(bytes(50 * 1024 * 1024)).toBe('50 MB');
  });
});

describe('arcade feed lines', () => {
  const line = (e: object, owner = false, share_ok: boolean | null = null) =>
    renderToStaticMarkup(
      createElement(EventLine as never, { e: { t: 3, ...e }, meta: { share_ok }, owner }),
    );

  it('shows a private note as a flag', () => {
    const h = line({ kind: 'note', private: true });
    expect(h).toContain('private note');
    expect(h).toContain('arc-note');
  });

  it('marks pending words for Kohl, by her answer', () => {
    expect(line({ kind: 'note', text: 'hm', pending_yes: true }, true)).toContain(
      'Not shareable until she says yes',
    );
    expect(line({ kind: 'note', text: 'hm', pending_yes: true }, true, false)).toContain(
      'She said no',
    );
    expect(line({ kind: 'note', text: 'hm' }, true)).not.toContain('shareable');
  });

  it('styles each kind distinctly', () => {
    for (const k of ['look', 'act', 'note', 'end']) expect(line({ kind: k })).toContain(`arc-${k}`);
    expect(line({ kind: 'act', action: { action: 'keys', keys: 'd', why: 'dig' } })).toContain(
      'dig',
    );
  });
});
