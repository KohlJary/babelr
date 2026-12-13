// SPDX-License-Identifier: MIT
/**
 * Pitches: a Daedalus session at a decision point asks Kohl to pick, by
 * voice in the car or on a screen (Plans "The house in Kohl's car",
 * phase 3, item 11cc688f).
 *
 * A pitch is short enough to hear: a question, two or three options of one
 * line each, and the recommendation said out loud, about 20 seconds spoken
 * at most. Kohl answers with a pick, "later", or (after the read-back) yes
 * or no. The session acts only on a confirmed pick, and the confirmation is
 * an event in the plan's record that Kohl can reverse on a screen.
 *
 * Everything here is pure: the routes in manifest.ts hold the state.
 */

export type PitchState = 'queued' | 'asked' | 'picked' | 'confirmed' | 'reversed' | 'withdrawn';
export type PitchWhen = 'drive' | 'now';

export interface PitchCore {
  question: string;
  options: string[];
  /** 1-based. */
  recommend: number;
  from: string;
}

/** Speaking rate for the limit: about 150 words a minute, a careful pace. */
export const WORDS_PER_SECOND = 2.5;
export const MAX_SECONDS = 20;
export const MAX_OPTIONS = 3;
export const MAX_OPTION_CHARS = 120;
export const MAX_QUESTION_CHARS = 240;
/** Pitches delivered in one drive, at most. */
export const PER_DRIVE = 3;

const NUMBER_WORDS = ['one', 'two', 'three'];

const words = (s: string) => s.split(/\s+/).filter(Boolean).length;

/** The pitch as it's spoken, the first time. */
export function speak(p: PitchCore): string {
  const opts = p.options.map((o, i) => `${cap(NUMBER_WORDS[i])}: ${stripDot(o)}.`).join(' ');
  return `${p.from} asks: ${p.question.trim()} ${opts} I'd go with ${NUMBER_WORDS[p.recommend - 1]}. ${prompt(p)}`;
}

/** What to say back to choose. */
export function prompt(p: PitchCore): string {
  const n = p.options.map((_, i) => NUMBER_WORDS[i]);
  const list =
    n.length === 2 ? `${n[0]} or ${n[1]}` : `${n.slice(0, -1).join(', ')}, or ${n[n.length - 1]}`;
  return `Say ${list}, or later.`;
}

const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
const stripDot = (s: string) => s.trim().replace(/[.!?]+$/, '');

/** Seconds the part that's the pitch itself takes to say (not the fixed "Say one, two..."). */
export function spokenSeconds(p: PitchCore): number {
  const body = [p.question, ...p.options, `I'd go with ${NUMBER_WORDS[p.recommend - 1]}`].join(' ');
  return words(body) / WORDS_PER_SECOND;
}

/** Null when the pitch can be asked, else what's wrong with it. */
export function problem(p: {
  question: unknown;
  options: unknown;
  recommend: unknown;
}): string | null {
  if (typeof p.question !== 'string' || !p.question.trim()) return 'question is required';
  if (p.question.length > MAX_QUESTION_CHARS || /\n/.test(p.question.trim()))
    return `question must be one line, up to ${MAX_QUESTION_CHARS} chars`;
  if (!Array.isArray(p.options) || p.options.length < 2 || p.options.length > MAX_OPTIONS)
    return `options must be 2 to ${MAX_OPTIONS} lines`;
  for (const o of p.options) {
    if (typeof o !== 'string' || !o.trim() || /\n/.test(o.trim()) || o.length > MAX_OPTION_CHARS)
      return `each option must be one line, up to ${MAX_OPTION_CHARS} chars`;
  }
  if (
    !Number.isInteger(p.recommend) ||
    (p.recommend as number) < 1 ||
    (p.recommend as number) > p.options.length
  )
    return 'recommend must be the number of one of the options (1-based)';
  const secs = spokenSeconds({
    question: p.question,
    options: p.options as string[],
    recommend: p.recommend as number,
    from: '',
  });
  if (secs > MAX_SECONDS)
    return `too long to hear: about ${Math.round(secs)} seconds spoken, ${MAX_SECONDS} at most. Shorten the question or options.`;
  return null;
}

export type Answer =
  | { kind: 'pick'; n: number }
  | { kind: 'later' }
  | { kind: 'yes' }
  | { kind: 'no' }
  | { kind: 'unclear' };

const STOP = new Set([
  'the',
  'and',
  'with',
  'that',
  'this',
  'for',
  'from',
  'into',
  'onto',
  'then',
  'than',
  'your',
  'yours',
  'just',
  'only',
  'first',
  'second',
  'third',
  'option',
  'go',
  'one',
  'two',
  'three',
  'do',
  'it',
  'its',
  'own',
  'not',
  'all',
  'any',
  'but',
  'are',
  'was',
  'can',
  'use',
  'via',
  'per',
  'new',
  'say',
  'yes',
  'now',
  'pick',
  'like',
  'please',
  'number',
]);

/** What a spoken or typed answer means. Dictation is loose, so this is forgiving and the read-back catches mistakes. */
export function parse(text: string, options: string[], recommend: number): Answer {
  const t = ` ${text
    .toLowerCase()
    .replace(/[^a-z0-9' ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()} `;
  if (/ (later|not now|another time|skip|ask me later) /.test(t)) return { kind: 'later' };
  const picks = new Set<number>();
  let onlyBareOne = false;
  const forms: string[][] = [
    ['1', 'one', 'first', 'won', 'a'],
    ['2', 'two', 'second', 'to', 'too', 'b'],
    ['3', 'three', 'third', 'c'],
  ];
  // "option two", "number two", "the second", a bare "two"; "a/b/c", "to", "won" only after "option"/"number"
  forms.forEach((f, i) => {
    if (i >= options.length) return;
    const bare = f.filter((w) => !['a', 'b', 'c', 'to', 'too', 'won'].includes(w));
    if (bare.some((w) => t.includes(` ${w} `))) picks.add(i + 1);
    if (f.some((w) => t.includes(` option ${w} `) || t.includes(` number ${w} `))) picks.add(i + 1);
  });
  const saidOne = / (1|first|option (one|won|a)|number (one|won)) /.test(t);
  // "one" may just be "the sqlite one" or "the second one"
  if (picks.has(1) && !saidOne) {
    if (picks.size > 1 && / (second|third|other|that|this) one /.test(t)) picks.delete(1);
    else if (picks.size === 1) onlyBareOne = true;
  }
  if (
    / (your (pick|recommendation|call|choice|one)|what you (said|recommend|suggested)|recommended|go with yours|you recommend) /.test(
      t,
    )
  ) {
    picks.clear();
    onlyBareOne = false;
    picks.add(recommend);
  }
  // A word only one option has ("the sqlite one").
  const sig = (s: string) =>
    new Set(
      s
        .toLowerCase()
        .replace(/[^a-z0-9 ]+/g, ' ')
        .split(/\s+/)
        .filter((w) => w.length >= 3 && !STOP.has(w)),
    );
  const said = sig(text);
  const hits = options
    .map((o, i) => ({
      i,
      own: [...sig(o)].filter((w) => !options.some((other, j) => j !== i && sig(other).has(w))),
    }))
    .filter(({ own }) => own.some((w) => said.has(w)));
  const wordHit = hits.length === 1 ? hits[0].i + 1 : null;
  if (onlyBareOne && wordHit) return { kind: 'pick', n: wordHit };
  if (picks.size === 1) return { kind: 'pick', n: [...picks][0] };
  if (picks.size > 1) return { kind: 'unclear' };
  if (
    / (yes|yeah|yep|yup|correct|confirm|confirmed|do it|go ahead|go for it|sure|affirmative|ok|okay) /.test(
      t,
    )
  )
    return { kind: 'yes' };
  if (/ (no|nope|nah|wrong|cancel|negative|not that) /.test(t)) return { kind: 'no' };
  if (wordHit) return { kind: 'pick', n: wordHit };
  return { kind: 'unclear' };
}

export interface Step {
  state: PitchState;
  pick: number | null;
  /** What the car (or screen) says back. */
  say: string;
}

/** One answer applied to an asked or picked pitch. */
export function step(p: PitchCore & { state: PitchState; pick: number | null }, a: Answer): Step {
  const option = (n: number) => stripDot(p.options[n - 1]);
  const readBack = (n: number) =>
    `You picked ${NUMBER_WORDS[n - 1]}: ${option(n)}. Say yes to go ahead, or no.`;
  if (p.state !== 'asked' && p.state !== 'picked') {
    return { state: p.state, pick: p.pick, say: `That pitch is already ${p.state}.` };
  }
  if (a.kind === 'later')
    return { state: 'queued', pick: null, say: "Okay, later. It's back in the queue." };
  if (a.kind === 'pick') return { state: 'picked', pick: a.n, say: readBack(a.n) };
  if (p.state === 'picked' && p.pick) {
    if (a.kind === 'yes')
      return {
        state: 'confirmed',
        pick: p.pick,
        say: `Done: ${option(p.pick)}. It's in Plans if you want to reverse it.`,
      };
    if (a.kind === 'no')
      return { state: 'asked', pick: null, say: `Okay. ${p.question.trim()} ${prompt(p)}` };
    return { state: 'picked', pick: p.pick, say: readBack(p.pick) };
  }
  return { state: 'asked', pick: null, say: `I didn't catch a pick. ${prompt(p)}` };
}

export interface Queued {
  id: string;
  state: PitchState;
  when: PitchWhen;
  createdAt: string;
  askedDrive: string | null;
  laterDrive: string | null;
}

/**
 * What the car should be asking now: the pitch already in progress, else
 * the oldest one that may be asked. `drive` is the current drive's start
 * (null when not driving). A "drive" pitch waits for a drive; a pitch put
 * off with "later" waits for the next drive; at most PER_DRIVE per drive.
 */
export function next<T extends Queued>(pitches: T[], drive: string | null): T | null {
  const open = pitches.find((p) => p.state === 'asked' || p.state === 'picked');
  if (open) return open;
  const askedThisDrive = drive ? pitches.filter((p) => p.askedDrive === drive).length : 0;
  const queued = pitches
    .filter((p) => p.state === 'queued')
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  for (const p of queued) {
    if (p.when === 'now' && !drive) return p;
    if (!drive) continue;
    if (askedThisDrive >= PER_DRIVE) return null;
    if (p.laterDrive === drive) continue;
    return p;
  }
  return null;
}
