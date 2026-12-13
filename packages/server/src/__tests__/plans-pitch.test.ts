// SPDX-License-Identifier: MIT
/** Pitches' pure logic (plugins/plans/pitch.ts): what fits, what an answer means, the read-back, delivery. */
import { describe, it, expect } from 'vitest';
import {
  pitchProblem as problem,
  speakPitch as speak,
  parsePitchAnswer as parse,
  stepPitch as step,
  nextPitch as next,
  pitchSeconds as spokenSeconds,
  PER_DRIVE,
} from '@babelr/plugin-plans';
import type { QueuedPitch as Queued } from '@babelr/plugin-plans';

const P = {
  question: 'Where should driving state live?',
  options: ['On the actor, like DND', 'A table of its own', 'Only in the car app'],
  recommend: 1,
  from: 'Daedalus',
};

describe('what fits in a pitch', () => {
  it('accepts a short pitch', () => {
    expect(problem(P)).toBeNull();
    expect(spokenSeconds(P)).toBeLessThan(20);
  });

  it('refuses too many options, multi-line options, a bad recommendation, or too long to hear', () => {
    expect(problem({ ...P, options: ['a', 'b', 'c', 'd'] })).toMatch(/2 to 3/);
    expect(problem({ ...P, options: ['only one'] })).toMatch(/2 to 3/);
    expect(problem({ ...P, options: ['one\nline two', 'b'] })).toMatch(/one line/);
    expect(problem({ ...P, recommend: 4 })).toMatch(/recommend/);
    expect(problem({ ...P, recommend: 0 })).toMatch(/recommend/);
    const long = 'word '.repeat(45).trim();
    expect(problem({ ...P, question: long })).toMatch(/too long to hear/);
  });

  it('says the recommendation out loud', () => {
    const s = speak(P);
    expect(s).toContain('Daedalus asks: Where should driving state live?');
    expect(s).toContain('One: On the actor, like DND.');
    expect(s).toContain("I'd go with one.");
    expect(s).toContain('Say one, two, or three, or later.');
  });
});

describe('what an answer means', () => {
  const opts = P.options;
  it.each([
    ['two', 2],
    ['Option 3', 3],
    ['the second one', 2],
    ['number two please', 2],
    ['1', 1],
    ['go with your recommendation', 1],
    ['the table one', 2], // a word only that option has beats a bare "one"
    ['car app', 3],
  ])('%s -> pick %i', (text, n) => {
    expect(parse(text, opts, 1)).toEqual({ kind: 'pick', n });
  });

  it("later, yes, no, and what it can't tell", () => {
    expect(parse('ask me later', opts, 1).kind).toBe('later');
    expect(parse('not now', opts, 1).kind).toBe('later');
    expect(parse('yes', opts, 1).kind).toBe('yes');
    expect(parse('yeah go ahead', opts, 1).kind).toBe('yes');
    expect(parse('no', opts, 1).kind).toBe('no');
    expect(parse('one or two', opts, 1).kind).toBe('unclear');
    expect(parse('hmm', opts, 1).kind).toBe('unclear');
  });

  it('only reads three when there are three options', () => {
    expect(parse('three', ['a thing', 'b thing'], 1).kind).toBe('unclear');
  });
});

describe('read-back before anything is acted on', () => {
  const asked = { ...P, state: 'asked' as const, pick: null };

  it('a pick is read back, and only yes confirms it', () => {
    const picked = step(asked, { kind: 'pick', n: 2 });
    expect(picked).toMatchObject({ state: 'picked', pick: 2 });
    expect(picked.say).toBe('You picked two: A table of its own. Say yes to go ahead, or no.');
    const done = step({ ...P, ...picked }, { kind: 'yes' });
    expect(done).toMatchObject({ state: 'confirmed', pick: 2 });
    expect(done.say).toContain('reverse');
  });

  it('yes before a pick confirms nothing', () => {
    expect(step(asked, { kind: 'yes' })).toMatchObject({ state: 'asked', pick: null });
  });

  it('no goes back to the question; a different pick is read back instead', () => {
    const picked = { ...P, state: 'picked' as const, pick: 2 };
    expect(step(picked, { kind: 'no' })).toMatchObject({ state: 'asked', pick: null });
    expect(step(picked, { kind: 'pick', n: 3 })).toMatchObject({ state: 'picked', pick: 3 });
    expect(step(picked, { kind: 'unclear' })).toMatchObject({ state: 'picked', pick: 2 });
  });

  it('later always works and puts it back', () => {
    expect(step(asked, { kind: 'later' })).toMatchObject({ state: 'queued', pick: null });
    expect(step({ ...P, state: 'picked', pick: 1 }, { kind: 'later' })).toMatchObject({
      state: 'queued',
    });
  });

  it('a confirmed pitch takes no more answers', () => {
    expect(step({ ...P, state: 'confirmed', pick: 1 }, { kind: 'pick', n: 2 })).toMatchObject({
      state: 'confirmed',
      pick: 1,
    });
  });
});

describe('when a pitch is asked', () => {
  const q = (id: string, extra: Partial<Queued> = {}): Queued => ({
    id,
    state: 'queued',
    when: 'drive',
    createdAt: `2026-12-13T10:0${id}:00Z`,
    askedDrive: null,
    laterDrive: null,
    ...extra,
  });
  const DRIVE = '2026-12-13T12:00:00Z';

  it('drive pitches wait for a drive; now pitches go out anyway', () => {
    expect(next([q('1')], null)).toBeNull();
    expect(next([q('1')], DRIVE)?.id).toBe('1');
    expect(next([q('1'), q('2', { when: 'now' })], null)?.id).toBe('2');
  });

  it('the one in progress comes first, then the oldest', () => {
    expect(next([q('1'), q('2', { state: 'picked' })], DRIVE)?.id).toBe('2');
    expect(next([q('3'), q('1')], DRIVE)?.id).toBe('1');
  });

  it('a pitch put off this drive waits for the next one', () => {
    expect(next([q('1', { laterDrive: DRIVE })], DRIVE)).toBeNull();
    expect(next([q('1', { laterDrive: 'an earlier drive' })], DRIVE)?.id).toBe('1');
  });

  it(`${PER_DRIVE} per drive at most`, () => {
    const done = Array.from({ length: PER_DRIVE }, (_, i) =>
      q(String(i + 1), { state: 'confirmed', askedDrive: DRIVE }),
    );
    expect(next([...done, q('9')], DRIVE)).toBeNull();
    expect(next([...done, q('9')], 'the next drive')?.id).toBe('9');
  });
});
