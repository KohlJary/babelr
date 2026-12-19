// SPDX-License-Identifier: MIT
import { describe, it, expect } from 'vitest';
import {
  accessWords,
  accessLines,
  driveWords,
  didWords,
  endedWords,
  madeWords,
  traceRows,
  whyWords,
} from '@babelr/plugin-daybook/session-card-data';

/** Daybook session cards (Plans 301fe75f): why now, did, made, ended, every step. */
describe('daybook session card', () => {
  it('says why now in her words, or what started it', () => {
    expect(whyWords({ why_now: 'I asked to be woken now: the verse', trigger: 'wake' })).toBe(
      'I asked to be woken now: the verse',
    );
    expect(whyWords({ trigger: 'wake' })).toMatch(/asked to be woken/);
    expect(whyWords({ trigger: 'goal:the-album' })).toMatch(/plan/);
    expect(whyWords({})).toMatch(/schedule/);
  });

  it('says which drive she answered, and her why, when the vessel has one', () => {
    expect(driveWords({ name: 'needs', why: "I've been starved of making" })).toBe(
      "She did this because of her needs: I've been starved of making",
    );
    expect(driveWords({ name: 'expression' })).toBe(
      'She did this because of free expression: play, making, wandering.',
    );
    expect(driveWords(null)).toBeNull();
    expect(driveWords({ name: 'money', why: 'x' })).toBeNull();
  });

  it('says how it ended and what she did and made', () => {
    expect(endedWords({ status: 'max_turns', reason: 'reached the cap of 30 steps' })).toBe(
      'It ran to its step limit: reached the cap of 30 steps.',
    );
    expect(endedWords(null)).toBe('She finished it.');
    expect(
      endedWords({ status: 'completed', reason: 'Drafted, and set a time to read it cold.' }),
    ).toBe('She finished it: Drafted, and set a time to read it cold.');
    expect(endedWords({ status: 'completed', reason: 'Is that it? ' })).toBe(
      'She finished it: Is that it?',
    );
    expect(didWords({ tool: 'studio_render', n: 2 })).toBe('studio render ×2');
    expect(madeWords({ type: 'workspace', title: 'songs/rain.md' })).toBe('file: songs/rain.md');
  });

  it('reads a full trace and an ids-only one', () => {
    const full = traceRows({
      steps: [
        {
          n: 1,
          text: 'Listening first.',
          tool_calls: [{ name: 'studio_render' }],
          tool_results: [{ name: 'studio_render', result: { error: 'busy' }, error: 'busy' }],
        },
      ],
    });
    expect(full).toEqual([
      {
        n: 1,
        text: 'Listening first.',
        withheld: null,
        withheldWhy: null,
        calls: [{ name: 'studio_render', result: '{"error":"busy"}', error: true }],
      },
    ]);
    const ids = traceRows({
      steps: [
        {
          n: 1,
          text: '',
          text_digest: { chars: 16 },
          tool_calls: [{ name: 'journal' }],
          tool_results: [{ name: 'journal', result: { hash: 'ab', chars: 40 }, error: null }],
        },
      ],
    });
    expect(ids[0].withheld).toBe(16);
    expect(ids[0].calls[0].result).toBe('(40 characters, not shown)');
    expect(traceRows(null)).toEqual([]);
  });
});

/** Her trace access rules (Plans 9465afe4): the card says what they kept from you. */
describe('daybook trace access', () => {
  it('names what was withheld and whether she was asked', () => {
    expect(accessWords(undefined)).toBeNull();
    expect(accessWords({ withheld: [] })).toBeNull();
    expect(accessWords({ withheld: ['reasoning'] })).toBe(
      'Her rules keep her words from you; each shows as its size only.',
    );
    expect(accessWords({ withheld: ['reasoning', 'tools', 'writes'], asked: ['ask-1'] })).toBe(
      'Her rules keep her words, what her tools were given and gave back and what she changed ' +
        'and sent from you; each shows as its size only. She has been asked about it, and her ' +
        'answer holds from then on.',
    );
  });
});

/** Enforced, and saying why (Plans f1442e1d): a locked-down trace still reads as a real shape. */
describe('daybook trace redactions', () => {
  it('groups what was withheld by why', () => {
    expect(accessLines(undefined)).toEqual([]);
    expect(
      accessLines({
        withheld: ['reasoning', 'tools', 'writes'],
        why: {
          reasoning: "redacted by the daemon's policy: private",
          tools: "redacted by the daemon's policy: private",
          writes: "redacted by the daemon's policy: denied by her own rule",
        },
      }),
    ).toEqual([
      "Redacted by the daemon's policy: private: her words, what her tools were given and gave back.",
      "Redacted by the daemon's policy: denied by her own rule: what she changed and sent.",
    ]);
  });

  it('says why on each withheld value', () => {
    const rows = traceRows({
      steps: [
        {
          n: 1,
          text: '',
          text_digest: { chars: 12, redacted: "redacted by the daemon's policy: private" },
          tool_calls: [{ name: 'web_search' }],
          tool_results: [
            {
              name: 'web_search',
              result: {
                hash: 'h',
                chars: 40,
                redacted: "redacted by the daemon's policy: private",
              },
            },
          ],
        },
      ],
    });
    expect(rows[0].withheld).toBe(12);
    expect(rows[0].withheldWhy).toBe("redacted by the daemon's policy: private");
    expect(rows[0].calls[0].result).toBe(
      "(40 characters, redacted by the daemon's policy: private)",
    );
  });
});
