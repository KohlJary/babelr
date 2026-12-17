// SPDX-License-Identifier: MIT

/**
 * The threads she started (Plans 2c1a26fb): her wakes, drawn across days. Each is one
 * "she asked to come back to this, and did": where she asked (a session), why in her
 * words, for when, and the session she came back in. A wake asked from a session that
 * was itself a wake carries the thread on, so they're strung together here.
 */

export interface Thread {
  id?: string;
  from?: 'wake_me' | 'conversation' | 'goal' | string;
  asked_at: string;
  asked_in?: string | null;
  why?: string | null;
  activity?: string | null;
  focus?: string | null;
  for?: string | null;
  status?: string | null;
  came_back_at?: string | null;
  came_back_in?: string | null;
  matched_by?: string | null;
  ended?: string | null;
  found?: string | null;
  result?: string | null;
}

/** Threads strung together: a wake asked in the session another wake came back in follows it. */
export function strands(threads: Thread[]): Thread[][] {
  const byBack = new Map<string, Thread[]>();
  const out: Thread[][] = [];
  for (const t of [...threads].sort((a, b) => a.asked_at.localeCompare(b.asked_at))) {
    const prev = t.asked_in ? byBack.get(t.asked_in) : undefined;
    const strand = prev ?? [];
    if (!prev) out.push(strand);
    strand.push(t);
    if (t.came_back_in) byBack.set(t.came_back_in, strand);
  }
  return out;
}

const when = (at?: string | null) => {
  if (!at) return '';
  const d = new Date(at);
  if (!Number.isFinite(d.getTime())) return at;
  return d.toLocaleString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
};

const ACT = (a?: string | null) => (a ? a.replace(/_/g, ' ') : 'a');

/** The two halves of a thread, in words: the asking, and the coming back. */
export function threadWords(t: Thread): { asked: string; back: string; done: boolean } {
  const asked =
    t.from === 'goal'
      ? `${when(t.asked_at)}: her goals put a ${ACT(t.activity)} session in front of her`
      : t.from === 'conversation'
        ? `${when(t.asked_at)}: mid-conversation, she started a ${ACT(t.activity)} session`
        : `${when(t.asked_at)}: she asked to come back for a ${ACT(t.activity)} session${
            t.for ? `, ${when(t.for)}` : ''
          }`;
  let back: string;
  let done = false;
  if (t.status === 'done') {
    done = true;
    back = `She came back${t.came_back_at ? ` ${when(t.came_back_at)}` : ''}${
      t.ended && t.ended !== 'completed' ? ` (${t.ended.replace(/_/g, ' ')})` : ''
    }.`;
  } else if (t.status === 'failed') {
    back = `It didn't happen${t.result ? `: ${t.result}` : '.'}`;
  } else if (t.status === 'cancelled') {
    back = 'She let it go.';
  } else if (t.status === 'started') {
    back = 'She’s in it now.';
  } else {
    back = `Waiting${t.for ? ` for ${when(t.for)}` : ''}.`;
  }
  return { asked, back, done };
}
