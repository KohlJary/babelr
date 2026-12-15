// SPDX-License-Identifier: MIT
import { describe, it, expect } from 'vitest';
import type { MessageWithAuthor } from '@babelr/shared';
import { foldActivity, folds } from './activityFold';

let n = 0;
function msg(author: string, kind: string, activity?: { run?: string }): MessageWithAuthor {
  n += 1;
  return {
    author: { id: author, kind },
    message: { id: `m${n}`, properties: activity ? { activity } : {} },
  } as unknown as MessageWithAuthor;
}

const shape = (msgs: MessageWithAuthor[]) =>
  foldActivity(msgs).map((s) => (s.kind === 'fold' ? `fold:${s.items.length}` : 'msg'));

describe('activity folds', () => {
  it("one agent's consecutive activity is one fold; speech stays as it is", () => {
    expect(
      shape([
        msg('cass', 'agent', {}),
        msg('cass', 'agent', {}),
        msg('cass', 'agent', {}),
        msg('cass', 'agent'),
        msg('cass', 'agent', {}),
      ]),
    ).toEqual(['fold:3', 'msg', 'fold:1']);
  });

  it('a run id keeps two runs apart, and two agents never share a fold', () => {
    expect(
      shape([
        msg('cass', 'agent', { run: 'a' }),
        msg('cass', 'agent', { run: 'a' }),
        msg('cass', 'agent', { run: 'b' }),
        msg('eris', 'agent', { run: 'b' }),
      ]),
    ).toEqual(['fold:2', 'fold:1', 'fold:1']);
  });

  it("a person's message never folds, whatever it claims", () => {
    expect(shape([msg('kohl', 'person', {}), msg('kohl', 'person', {})])).toEqual(['msg', 'msg']);
  });
});

describe('folds', () => {
  it('is true only for an agent message marked as activity', () => {
    expect(folds(msg('cass', 'agent', {}))).toBe(true);
    expect(folds(msg('cass', 'agent'))).toBe(false);
    expect(folds(msg('kohl', 'person', {}))).toBe(false);
  });
});
