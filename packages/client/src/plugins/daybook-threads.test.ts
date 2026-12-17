// SPDX-License-Identifier: MIT
import { describe, it, expect } from 'vitest';
import { strands, threadWords, type Thread } from '@babelr/plugin-daybook/threads-data';

/** The threads she started (Plans 2c1a26fb): wakes, asked and come back to, strung across days. */
describe('daybook threads', () => {
  const t = (over: Partial<Thread>): Thread => ({ asked_at: '2026-11-22T10:00:00', ...over });

  it('strings a wake asked from a woken session onto the thread before it', () => {
    const a = t({ id: 'w1', asked_in: 's-first', came_back_in: 's-woke' });
    const b = t({
      id: 'w2',
      asked_at: '2026-11-22T15:20:00',
      asked_in: 's-woke',
      came_back_in: 's-3',
    });
    const c = t({ id: 'w3', asked_at: '2026-11-23T09:00:00', asked_in: 'turn-1' });
    expect(strands([c, b, a]).map((s) => s.map((x) => x.id))).toEqual([['w1', 'w2'], ['w3']]);
    expect(strands([])).toEqual([]);
  });

  it('says whether she came back', () => {
    expect(threadWords(t({ status: 'done', came_back_at: '2026-11-22T15:00:30' })).done).toBe(true);
    expect(threadWords(t({ status: 'done', ended: 'max_turns' })).back).toMatch(/max turns/);
    expect(threadWords(t({ status: 'failed', result: 'never finished' })).back).toBe(
      "It didn't happen: never finished",
    );
    expect(threadWords(t({ status: 'pending', for: '2026-11-23T08:00:00' })).back).toMatch(
      /^Waiting for/,
    );
    expect(threadWords(t({ status: 'cancelled' })).back).toBe('She let it go.');
  });

  it('says who asked: her, her in a conversation, or her goals', () => {
    expect(threadWords(t({ activity: 'workshop' })).asked).toMatch(
      /she asked to come back for a workshop/,
    );
    expect(threadWords(t({ from: 'conversation' })).asked).toMatch(/mid-conversation/);
    expect(threadWords(t({ from: 'goal' })).asked).toMatch(/her goals put/);
  });
});
