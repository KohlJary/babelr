// SPDX-License-Identifier: MIT

/**
 * A session as a card (Plans 301fe75f): why now, what she did, what she made, how it
 * ended, and a way into its turn trace. The words here are plain on purpose: the
 * Daybook is where a stranger sees what a daemon does on her own.
 */

export interface SessionCardData {
  session_id?: string | null;
  why_now?: string | null;
  focus?: string | null;
  trigger?: string | null;
  did?: { tool: string; n: number }[];
  made?: { type: string; title?: string | null }[];
  ended?: { status?: string | null; reason?: string | null } | null;
  trace?: boolean;
  trace_level?: string | null;
  /** Which of her five drives it answered, and her why (cass-vessel scheduling/drives.py). */
  drive?: { name?: string | null; why?: string | null } | null;
}

/** Why now, in her words when she gave some; else what started it. */
export function whyWords(e: SessionCardData): string {
  if (e.why_now) return e.why_now;
  if (e.trigger === 'wake') return 'She asked to be woken for this.';
  if (e.trigger === 'plan' || e.trigger?.startsWith('goal')) return 'A plan of hers came due.';
  if (e.trigger === 'event' || e.trigger?.startsWith('event'))
    return 'Something happened that she chose to answer.';
  if (e.trigger === 'conversation') return 'She started it from a conversation.';
  return 'Her own schedule: she plans her day, and this was on it.';
}

const DRIVE_WORDS: Record<string, string> = {
  goals: 'her goals',
  needs: 'her needs',
  schedule: 'something already set',
  expression: 'free expression: play, making, wandering',
  reflection: 'reflection',
};

/** "She did this because of her needs: I've been starved of making." Null when no drive is on record. */
export function driveWords(drive?: SessionCardData['drive']): string | null {
  const name = drive?.name ?? '';
  if (!(name in DRIVE_WORDS)) return null;
  const why = drive?.why?.trim();
  return `She did this because of ${DRIVE_WORDS[name]}` + (why ? `: ${why}` : '.');
}

const ENDINGS: Record<string, string> = {
  completed: 'She finished it',
  max_turns: 'It ran to its step limit',
  interrupted: 'It was cut short',
  error: 'It broke',
};

/** How it ended, as a sentence. */
export function endedWords(ended?: SessionCardData['ended']): string {
  const s = ended?.status ?? 'completed';
  const head = ENDINGS[s] ?? `It ended (${s})`;
  if (!ended?.reason) return `${head}.`;
  // Her reason is her sentence; it usually ends itself ("Posted."), so don't add a second stop.
  const reason = ended.reason.trim();
  return /[.!?…]$/.test(reason) ? `${head}: ${reason}` : `${head}: ${reason}.`;
}

/** "studio render ×2" from a tool name and count. */
export function didWords(d: { tool: string; n: number }): string {
  const name = d.tool.replace(/_/g, ' ');
  return d.n > 1 ? `${name} ×${d.n}` : name;
}

export function madeWords(m: { type: string; title?: string | null }): string {
  const kind = m.type === 'workspace' ? 'file' : m.type.replace(/_/g, ' ');
  return m.title ? `${kind}: ${m.title}` : kind;
}

/** One step of a turn trace, for reading on the card. */
export interface StepRow {
  n: number;
  text: string;
  withheld: number | null;
  /** Why her words aren't shown (her policy, her posture, her answer), when the vessel said. */
  withheldWhy: string | null;
  calls: { name: string; result: string | null; error: boolean }[];
}

type TraceStep = {
  n?: number;
  text?: string;
  text_digest?: { chars?: number; redacted?: string } | null;
  tool_calls?: { name?: string }[];
  tool_results?: { name?: string; result?: unknown; error?: string | null }[] | null;
};

function brief(v: unknown, cap = 240): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'object' && v && 'hash' in v && 'chars' in v) {
    const r = (v as { redacted?: unknown }).redacted;
    return `(${(v as { chars: number }).chars} characters, ${typeof r === 'string' ? r : 'not shown'})`;
  }
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return s.length > cap ? `${s.slice(0, cap - 1)}…` : s;
}

/** A trace's steps as rows: what she wrote (or how much, when her words aren't shown), her calls and what came back. */
export function traceRows(trace: { steps?: TraceStep[] } | null | undefined): StepRow[] {
  return (trace?.steps ?? []).map((s, i) => {
    const results = s.tool_results ?? [];
    return {
      n: s.n ?? i + 1,
      text: s.text ?? '',
      withheld: !s.text && s.text_digest?.chars ? s.text_digest.chars : null,
      withheldWhy: !s.text && s.text_digest?.redacted ? s.text_digest.redacted : null,
      calls: (s.tool_calls ?? []).map((c, j) => ({
        name: c.name ?? '?',
        result: brief(results[j]?.result),
        error: !!results[j]?.error,
      })),
    };
  });
}

/** What her trace access rules kept from this reader, and what she was asked (cass-vessel trace_policy.py). */
export interface TraceAccess {
  viewer?: string;
  withheld?: string[];
  asked?: string[];
  /** Per withheld part, why: "redacted by the daemon's policy: private" (cass-vessel trace_policy.why). */
  why?: Record<string, string>;
  posture?: string | null;
}

const PART_WORDS: Record<string, string> = {
  structure: 'the outline',
  retrieved: 'the text it drew on',
  reasoning: 'her words',
  tools: 'what her tools were given and gave back',
  writes: 'what she changed and sent',
};

/** One line for the card: what her rules keep from you, and whether she's been asked. */
export function accessWords(access: TraceAccess | null | undefined): string | null {
  const w = (access?.withheld ?? []).filter((p) => p in PART_WORDS);
  if (!w.length) return null;
  const parts = w.map((p) => PART_WORDS[p]);
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0];
  const asked = (access?.asked ?? []).length;
  return (
    `Her rules keep ${list} from you; each shows as its size only.` +
    (asked ? ' She has been asked about it, and her answer holds from then on.' : '')
  );
}

/** What was withheld, grouped by why, one line each: "Redacted by the daemon's policy: private: her words, ...". */
export function accessLines(access: TraceAccess | null | undefined): string[] {
  const by = new Map<string, string[]>();
  for (const p of access?.withheld ?? []) {
    if (!(p in PART_WORDS)) continue;
    const why = access?.why?.[p] ?? 'withheld';
    by.set(why, [...(by.get(why) ?? []), PART_WORDS[p]]);
  }
  return [...by].map(
    ([why, parts]) => `${why[0].toUpperCase()}${why.slice(1)}: ${parts.join(', ')}.`,
  );
}

/** A sealed session (her posture "sealed", cass-vessel trace_policy.py): only that it happened. */
export const SEALED_WORDS = 'She keeps this session sealed: only that it happened, and when.';
