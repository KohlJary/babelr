// SPDX-License-Identifier: MIT
/**
 * The house work ledger, read-only: what each familiar session spent on
 * each Plans item. Chapter-House's `work-ledger` writes it from hooks and
 * a transcript scan into ~/.local/state/work-ledger (WORK_LEDGER_DIR
 * overrides); Plans only reads it.
 *
 * What leaves this module is numbers, models, tool counts and commit
 * hashes. Never the commands run, the files written, the transcript, the
 * session or the working folder: those can hold private content, and the
 * export is meant to be handed to someone. Strings that do go out are
 * passed through the same secret patterns `work-ledger export` uses.
 */
import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';

export interface WorkTokens {
  input: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
  thinking: number;
}

export interface WorkSpan {
  /** The item id (or its 8-character prefix) the ledger recorded. */
  item: string;
  agent: string | null;
  outcome: string;
  startedAt: string | null;
  endedAt: string | null;
  /** True when no `plans-work start` was seen: the start is inferred. */
  startInferred: boolean;
  wallSeconds: number | null;
  activeSeconds: number;
  turns: number;
  subagents: number;
  tokens: WorkTokens;
  tokensTotal: number;
  models: Record<string, number>;
  tools: Record<string, number>;
  commits: string[];
  /** The repository's folder name, when the span knew where it ran. */
  repo: string | null;
  /** Items closed together share one span: count it once. */
  batch: string | null;
  source: 'hook' | 'scan';
}

export interface WorkTotals {
  spans: number;
  wallSeconds: number;
  activeSeconds: number;
  tokens: WorkTokens;
  tokensTotal: number;
  models: Record<string, number>;
  commits: string[];
  agents: string[];
}

const SECRET_RE =
  /(sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|xox[abp]-[A-Za-z0-9-]{10,}|(?:api[_-]?key|token|secret|password|bearer)\s*[=:]\s*\S+|Bearer\s+[A-Za-z0-9._-]{16,})/gi;

export function redact(s: string): string {
  return s.replace(SECRET_RE, '[redacted]');
}

export function ledgerDir(): string {
  return process.env.WORK_LEDGER_DIR || join(homedir(), '.local/state/work-ledger');
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
const counts = (v: unknown): Record<string, number> => {
  const out: Record<string, number> = {};
  if (v && typeof v === 'object') {
    for (const [k, n] of Object.entries(v as Record<string, unknown>)) {
      if (typeof n === 'number') out[redact(k)] = n;
    }
  }
  return out;
};

function slim(r: Record<string, unknown>, source: 'hook' | 'scan'): WorkSpan | null {
  const item = str(r.item)?.toLowerCase();
  if (!item) return null;
  const t = (r.tokens ?? {}) as Record<string, unknown>;
  const cwd = str(r.cwd);
  return {
    item,
    agent: str(r.agent),
    outcome: str(r.outcome) ?? 'unknown',
    startedAt: str(r.start_ts),
    endedAt: str(r.end_ts),
    startInferred: r.start_inferred === true,
    wallSeconds: typeof r.wall_s === 'number' ? r.wall_s : null,
    activeSeconds: num(r.active_s),
    turns: num(r.turns),
    subagents: num(r.subagents),
    tokens: {
      input: num(t.input),
      cacheWrite: num(t.cache_write),
      cacheRead: num(t.cache_read),
      output: num(t.output),
      thinking: num(t.thinking),
    },
    tokensTotal: num(r.tokens_total),
    models: counts(r.models),
    tools: counts(r.tools),
    commits: Array.isArray(r.commits)
      ? r.commits.filter((c): c is string => typeof c === 'string' && /^[0-9a-f]{7,40}$/.test(c))
      : [],
    repo: cwd ? redact(basename(cwd)) : null,
    batch: str(r.batch),
    source,
  };
}

type Row = { session: string; span: WorkSpan };
const cache = new Map<string, { mtime: number; size: number; rows: Row[] }>();

function readSpans(name: string, source: 'hook' | 'scan'): Row[] {
  const p = join(ledgerDir(), name);
  let st;
  try {
    st = statSync(p);
  } catch {
    return [];
  }
  const hit = cache.get(p);
  if (hit && hit.mtime === st.mtimeMs && hit.size === st.size) return hit.rows;
  const rows: Row[] = [];
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line) as Record<string, unknown>;
      const span = slim(r, source);
      if (span) rows.push({ session: str(r.session) ?? '', span });
    } catch {
      // a torn line while the hook appends: skip it
    }
  }
  cache.set(p, { mtime: st.mtimeMs, size: st.size, rows });
  return rows;
}

/** Hook spans, plus scanned spans the hooks didn't see (as `work-ledger` reads it). */
export function allSpans(): WorkSpan[] {
  const hooked = readSpans('spans.jsonl', 'hook');
  // The session is used here to match the two, and never leaves this module.
  const keys = new Set(hooked.map((r) => `${r.session}|${r.span.item.slice(0, 8)}`));
  const scanned = readSpans('spans-scanned.jsonl', 'scan').filter(
    (r) => !keys.has(`${r.session}|${r.span.item.slice(0, 8)}`),
  );
  return [...hooked, ...scanned].map((r) => r.span);
}

const matches = (span: string, id: string) => id.startsWith(span) || span.startsWith(id);

/** Spans per item id, for the ids asked about. */
export function spansFor(itemIds: string[]): Map<string, WorkSpan[]> {
  const out = new Map<string, WorkSpan[]>(itemIds.map((id) => [id, []]));
  const byPrefix = new Map<string, string[]>();
  for (const id of itemIds) {
    const k = id.toLowerCase().slice(0, 8);
    byPrefix.set(k, [...(byPrefix.get(k) ?? []), id]);
  }
  for (const s of allSpans()) {
    for (const id of byPrefix.get(s.item.slice(0, 8)) ?? []) {
      if (matches(s.item, id.toLowerCase())) out.get(id)!.push(s);
    }
  }
  for (const list of out.values()) {
    list.sort((a, b) =>
      (a.startedAt ?? a.endedAt ?? '').localeCompare(b.startedAt ?? b.endedAt ?? ''),
    );
  }
  return out;
}

export function totals(spans: WorkSpan[]): WorkTotals {
  const t: WorkTotals = {
    spans: spans.length,
    wallSeconds: 0,
    activeSeconds: 0,
    tokens: { input: 0, cacheWrite: 0, cacheRead: 0, output: 0, thinking: 0 },
    tokensTotal: 0,
    models: {},
    commits: [],
    agents: [],
  };
  const batches = new Set<string>();
  const commits = new Set<string>();
  const agents = new Set<string>();
  for (const s of spans) {
    for (const c of s.commits) commits.add(c);
    if (s.agent) agents.add(s.agent);
    if (s.batch) {
      if (batches.has(s.batch)) continue;
      batches.add(s.batch);
    }
    t.wallSeconds += s.wallSeconds ?? 0;
    t.activeSeconds += s.activeSeconds;
    t.tokensTotal += s.tokensTotal;
    for (const k of Object.keys(t.tokens) as (keyof WorkTokens)[]) t.tokens[k] += s.tokens[k];
    for (const [m, n] of Object.entries(s.models)) t.models[m] = (t.models[m] ?? 0) + n;
  }
  t.commits = [...commits];
  t.agents = [...agents].sort();
  return t;
}

export function fmtDur(s: number | null): string {
  if (s === null) return '?';
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h
    ? `${h}h${String(m).padStart(2, '0')}m`
    : `${m}m${String(Math.round(s % 60)).padStart(2, '0')}s`;
}

export function fmtTok(n: number): string {
  return n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n);
}

export interface ExportIssue {
  key: string | null;
  title: string;
  plan: string;
  status: string;
  spans: WorkSpan[];
}

export interface WorkExport {
  scope: 'item' | 'plan' | 'goal';
  title: string;
  generatedAt: string;
  note: string;
  totals: WorkTotals;
  issues: (ExportIssue & { totals: WorkTotals })[];
}

const NOTE =
  'Measured by the house work ledger from the session transcripts (hooks, not self-report), ' +
  'redacted to numbers, models, tool counts and commit hashes. Times are UTC. Active time ' +
  "doesn't count gaps over 5 minutes. Items closed together share one span, counted once in totals.";

export function buildExport(
  scope: WorkExport['scope'],
  title: string,
  issues: ExportIssue[],
): WorkExport {
  const all = issues.flatMap((i) => i.spans);
  return {
    scope,
    title: redact(title),
    generatedAt: new Date().toISOString(),
    note: NOTE,
    totals: totals(all),
    issues: issues.map((i) => ({
      ...i,
      title: redact(i.title),
      plan: redact(i.plan),
      totals: totals(i.spans),
    })),
  };
}

const list = (r: Record<string, number>) =>
  Object.entries(r)
    .sort((a, b) => b[1] - a[1])
    .map(([k, v]) => `${k} ×${v}`)
    .join(', ') || 'none';

function totalsLine(t: WorkTotals): string {
  return (
    `${t.spans} span(s); ${fmtDur(t.wallSeconds)} wall, ${fmtDur(t.activeSeconds)} active; ` +
    `${fmtTok(t.tokensTotal)} tokens (input ${t.tokens.input.toLocaleString('en')}, ` +
    `cache write ${t.tokens.cacheWrite.toLocaleString('en')}, cache read ${t.tokens.cacheRead.toLocaleString('en')}, ` +
    `output ${t.tokens.output.toLocaleString('en')}); ${t.commits.length} commit(s)`
  );
}

export function exportMarkdown(x: WorkExport): string {
  const md = [`# ${x.title}`, '', x.note, '', `Generated ${x.generatedAt}.`, ''];
  md.push(`**Total:** ${totalsLine(x.totals)}.`, '', `Models: ${list(x.totals.models)}.`, '');
  for (const i of x.issues) {
    md.push(`## ${i.key ? `${i.key} ` : ''}${i.title}`, '', `${i.plan} · ${i.status}`, '');
    if (!i.spans.length) {
      md.push('No work recorded.', '');
      continue;
    }
    md.push(`${totalsLine(i.totals)}.`, '');
    i.spans.forEach((s, n) => {
      md.push(
        `### Span ${n + 1}: ${s.outcome}`,
        '',
        `- Agent: ${s.agent ?? 'unknown'}${s.repo ? `, in ${s.repo}` : ''}`,
        `- ${s.startedAt ?? '(no start registered)'}${s.startInferred ? ' (inferred)' : ''} → ${s.endedAt ?? 'open'}`,
        `- Wall ${fmtDur(s.wallSeconds)}, active ${fmtDur(s.activeSeconds)}; ${s.turns} model turns, ${s.subagents} subagent(s)`,
        `- Tokens ${fmtTok(s.tokensTotal)}: input ${s.tokens.input.toLocaleString('en')}, cache write ${s.tokens.cacheWrite.toLocaleString('en')}, cache read ${s.tokens.cacheRead.toLocaleString('en')}, output ${s.tokens.output.toLocaleString('en')} (thinking ${s.tokens.thinking.toLocaleString('en')})`,
        `- Models: ${list(s.models)}`,
        `- Tool calls: ${list(s.tools)}`,
        `- Commits: ${s.commits.join(', ') || 'none'}`,
        '',
      );
    });
  }
  return md.join('\n');
}
