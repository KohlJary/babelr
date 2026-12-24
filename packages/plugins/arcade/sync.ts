// SPDX-License-Identifier: MIT

/**
 * The replay clock: which feed line (or screen frame) belongs to a moment of the
 * video. Pure, so the player and the share page agree, and so it can be tested.
 */

/** The index of the last item whose t is at or before `time`; -1 before the first. */
export function indexAt(items: { t: number }[], time: number): number {
  if (!items.length || !(time >= items[0].t)) return -1;
  let lo = 0;
  let hi = items.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (items[mid].t <= time) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** Feed lines in clock order (a stable sort: lines at the same second keep their order). */
export function byClock<T extends { t: number }>(items: T[]): T[] {
  return items
    .map((x, i) => ({ x, i, t: Number.isFinite(x.t) ? x.t : 0 }))
    .sort((a, b) => a.t - b.t || a.i - b.i)
    .map((r) => r.x);
}

/** Decision points, as chapter marks: each act, and the end. */
export function chapters(
  events: { t: number; kind: string }[],
): { t: number; index: number; kind: string }[] {
  const out: { t: number; index: number; kind: string }[] = [];
  events.forEach((e, index) => {
    if (e.kind === 'act' || e.kind === 'end') out.push({ t: e.t, index, kind: e.kind });
  });
  return out;
}

/** How long a replay runs: the video's own duration when known, else the last thing in it. */
export function replayLength(
  videoDuration: number | null | undefined,
  ...lists: { t: number }[][]
): number {
  if (videoDuration && Number.isFinite(videoDuration) && videoDuration > 0) return videoDuration;
  let end = 0;
  for (const l of lists) for (const x of l) if (x.t > end) end = x.t;
  return end;
}

/** 75.4 → "1:15"; 3725 → "1:02:05". */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** Seconds between two ISO times, or null while still open. */
export function lengthOf(started: string, ended: string | null): number | null {
  if (!ended) return null;
  const d = (Date.parse(ended) - Date.parse(started)) / 1000;
  return Number.isFinite(d) && d >= 0 ? d : null;
}

/** 1536 → "1.5 KB". */
export function bytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '—';
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB'];
  let v = n / 1024;
  let u = 0;
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024;
    u++;
  }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[u]}`;
}
