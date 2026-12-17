// SPDX-License-Identifier: MIT
/**
 * Plans, the Jira way (Kohl, 2026-12-14: "just fucking rip off jira. full
 * stock."): the board, the backlog, the issue view, the dashboard's own
 * lists, and the filter bar. Layout: layouts/plans-jira.oph.
 *
 * Goal = Initiative, Plan = Epic, Phase = Release, Item = Issue (HS-12).
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  ItemStatus,
  IssueRow,
  PlanDetail,
  PlanEvent,
  Goal,
  WorkExport,
  WorkTotals,
} from './manifest.js';
import { call, md, describe } from './client.js';

export const STATUS_TITLE: Record<ItemStatus, string> = {
  open: 'To Do',
  in_progress: 'In Progress',
  review: 'In Review',
  done: 'Done',
  declined: "Won't Do",
};
const COLUMNS: ItemStatus[] = ['open', 'in_progress', 'review', 'done'];
const DONE_SHOWN = 25;

type Open = (key: string) => void;

/** Issues for a JQL-lite query; error is the query's problem, said plainly. */
export function useIssues(routeBase: string, q: string, serverId?: string | null) {
  const [rows, setRows] = useState<IssueRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      const qs = new URLSearchParams({ q, limit: '1000' });
      if (serverId) qs.set('serverId', serverId);
      setRows(await call<IssueRow[]>(`${routeBase}/issues?${qs.toString()}`));
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [routeBase, q, serverId]);
  useEffect(() => {
    void load();
    const id = setInterval(() => void load(), 20_000);
    return () => clearInterval(id);
  }, [load]);
  return { rows, error, reload: load };
}

/** Move an issue: Done asks for a resolution, as the record keeps one. */
export async function transition(
  routeBase: string,
  row: IssueRow,
  status: ItemStatus,
): Promise<string | null> {
  if (status === row.item.status) return null;
  let resolution: string | undefined;
  if (status === 'done') {
    const r = window.prompt(`Done: what came of ${row.key ?? row.item.title}?`);
    if (r === null || !r.trim()) return null;
    resolution = r.trim();
  }
  try {
    await call(`${routeBase}/items/${row.item.id}/status`, 'POST', {
      status,
      ...(resolution ? { resolution } : {}),
    });
    return null;
  } catch (err) {
    return (err as Error).message;
  }
}

export function IssueKey({ k, onOpen }: { k: string | null; onOpen: Open }) {
  if (!k) return null;
  return (
    <button
      type="button"
      className="plans-key"
      onClick={(e) => {
        e.stopPropagation();
        onOpen(k);
      }}
    >
      {k}
    </button>
  );
}

/** The JQL-lite bar: type, Enter to run. */
export function FilterBar({
  q,
  onQ,
  error,
  children,
}: {
  q: string;
  onQ: (q: string) => void;
  error?: string | null;
  children?: React.ReactNode;
}) {
  const [text, setText] = useState(q);
  useEffect(() => setText(q), [q]);
  return (
    <div className="plans-filter">
      <form
        className="plans-row"
        onSubmit={(e) => {
          e.preventDefault();
          onQ(text.trim());
        }}
      >
        <input
          className="plans-filter-input"
          aria-label="Filter (JQL)"
          placeholder='project = HS AND status = "In Progress" AND assignee = currentUser()'
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <button type="submit" className="plans-secondary">
          Search
        </button>
        {children}
      </form>
      {error && <div className="plans-error">{error}</div>}
    </div>
  );
}

function Card({ row, onOpen, drag }: { row: IssueRow; onOpen: Open; drag: boolean }) {
  return (
    <div
      className={`plans-card plans-kind-${row.item.kind}`}
      draggable={drag}
      onDragStart={(e) => {
        e.dataTransfer.setData('text/plain', row.item.id);
        e.dataTransfer.effectAllowed = 'move';
      }}
      onClick={() => row.key && onOpen(row.key)}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && row.key) onOpen(row.key);
      }}
    >
      <div className="plans-card-title">{row.item.title}</div>
      <div className="plans-card-meta">
        <IssueKey k={row.key} onOpen={onOpen} />
        <span className={`plans-kind plans-kind-${row.item.kind}`}>{row.item.kind}</span>
        {row.item.labels.map((l) => (
          <span key={l} className="plans-label">
            {l}
          </span>
        ))}
        {row.item.owner && <span className="plans-item-owner">@{row.item.owner}</span>}
      </div>
    </div>
  );
}

/** Kanban: To Do, In Progress, In Review, Done. Drag a card to move it. */
export function Board({
  routeBase,
  q,
  onQ,
  onOpen,
}: {
  routeBase: string;
  q: string;
  onQ: (q: string) => void;
  onOpen: Open;
}) {
  const { rows, error, reload } = useIssues(routeBase, q);
  const [lanes, setLanes] = useState(() => {
    try {
      return localStorage.getItem('plans:lanes') === '1';
    } catch {
      return false;
    }
  });
  const [moveError, setMoveError] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  useEffect(() => {
    try {
      localStorage.setItem('plans:lanes', lanes ? '1' : '0');
    } catch {
      /* a convenience only */
    }
  }, [lanes]);
  const doneTotal = useMemo(
    () => (rows ?? []).filter((r) => r.item.status === 'done').length,
    [rows],
  );
  const shown = useMemo(() => {
    const live = (rows ?? []).filter((r) => r.item.status !== 'declined');
    const done = live
      .filter((r) => r.item.status === 'done')
      .sort((a, b) => b.item.updatedAt.localeCompare(a.item.updatedAt))
      .slice(0, DONE_SHOWN);
    return [...live.filter((r) => r.item.status !== 'done'), ...done];
  }, [rows]);
  const groups = useMemo(() => {
    if (!lanes) return [{ id: '', title: '', rows: shown }];
    const by = new Map<string, { id: string; title: string; rows: IssueRow[] }>();
    for (const r of shown) {
      if (!by.has(r.planSlug)) by.set(r.planSlug, { id: r.planSlug, title: r.planTitle, rows: [] });
      by.get(r.planSlug)!.rows.push(r);
    }
    return [...by.values()].sort((a, b) => a.title.localeCompare(b.title));
  }, [shown, lanes]);
  const byId = useMemo(() => new Map(shown.map((r) => [r.item.id, r])), [shown]);

  const drop = async (status: ItemStatus, id: string) => {
    setOver(null);
    const row = byId.get(id);
    if (!row) return;
    setMoveError(await transition(routeBase, row, status));
    await reload();
  };
  // currentUser(), not a name from an epic's detail: that can still be loading (or absent).
  const mine = 'assignee = currentUser()';
  return (
    <article className="plans-plan plans-board">
      <FilterBar q={q} onQ={onQ} error={error ?? moveError}>
        <button
          type="button"
          className={q === mine ? 'plans-primary' : 'plans-secondary'}
          onClick={() => onQ(q === mine ? '' : mine)}
        >
          Only mine
        </button>
        <button
          type="button"
          className={lanes ? 'plans-primary' : 'plans-secondary'}
          aria-pressed={lanes}
          onClick={() => setLanes((l) => !l)}
        >
          Swimlanes by epic
        </button>
      </FilterBar>
      {rows === null && !error && <p className="plans-hint">Loading…</p>}
      {rows !== null && shown.length === 0 && (
        <p className="plans-hint">{q ? 'No issues match this filter.' : 'No issues yet.'}</p>
      )}
      {groups.map((g) => (
        <section key={g.id} className="plans-lane">
          {lanes && <h3 className="plans-lane-title">{g.title}</h3>}
          <div className="plans-columns">
            {COLUMNS.map((c) => {
              const cards = g.rows.filter((r) => r.item.status === c);
              const zone = `${g.id}:${c}`;
              return (
                <div
                  key={c}
                  className={`plans-column${over === zone ? ' plans-column-over' : ''}`}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setOver(zone);
                  }}
                  onDragLeave={() => setOver((o) => (o === zone ? null : o))}
                  onDrop={(e) => {
                    e.preventDefault();
                    void drop(c, e.dataTransfer.getData('text/plain'));
                  }}
                >
                  <h4 className="plans-column-title">
                    {STATUS_TITLE[c]} <span className="plans-meta">{cards.length}</span>
                  </h4>
                  {cards.map((r) => (
                    <Card key={r.item.id} row={r} onOpen={onOpen} drag />
                  ))}
                  {c === 'done' && !lanes && doneTotal > DONE_SHOWN && (
                    <p className="plans-hint">
                      The newest {DONE_SHOWN} of {doneTotal}.
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      ))}
    </article>
  );
}

/** The backlog: every open issue, ranked; drag to reorder. Releases group above. */
export function Backlog({
  routeBase,
  q,
  onQ,
  onOpen,
}: {
  routeBase: string;
  q: string;
  onQ: (q: string) => void;
  onOpen: Open;
}) {
  const { rows, error, reload } = useIssues(routeBase, q);
  const [moveError, setMoveError] = useState<string | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const open = useMemo(
    () => (rows ?? []).filter((r) => r.item.status !== 'done' && r.item.status !== 'declined'),
    [rows],
  );
  const releases = useMemo(() => {
    const by = new Map<string, { title: string; epic: string; rows: IssueRow[] }>();
    for (const r of open) {
      if (!r.phaseId) continue;
      if (!by.has(r.phaseId)) {
        by.set(r.phaseId, { title: r.phaseTitle ?? '', epic: r.planTitle, rows: [] });
      }
      by.get(r.phaseId)!.rows.push(r);
    }
    return [...by.entries()];
  }, [open]);
  const ranked = useMemo(
    () =>
      [...open].sort((a, b) => {
        if (a.item.rank === null && b.item.rank === null) return 0;
        if (a.item.rank === null) return 1;
        if (b.item.rank === null) return -1;
        return a.item.rank - b.item.rank;
      }),
    [open],
  );

  /** Drop `id` before `beforeId`: every ranked item above the new spot keeps its order. */
  const move = async (id: string, beforeId: string) => {
    if (id === beforeId) return;
    const list = ranked.filter((r) => r.item.id !== id);
    const at = list.findIndex((r) => r.item.id === beforeId);
    const row = ranked.find((r) => r.item.id === id);
    if (!row || at < 0) return;
    list.splice(at, 0, row);
    setMoveError(null);
    try {
      // Ranks run 1..n down to the moved one (or the last ranked one);
      // only the ranks that change are written.
      const ranked = list.filter((r) => r.item.rank !== null).length;
      const upto = Math.max(at + 1, ranked + (row.item.rank === null ? 1 : 0));
      for (const [i, r] of list.slice(0, upto).entries()) {
        if (r.item.rank !== i + 1) {
          await call(`${routeBase}/items/${r.item.id}`, 'PATCH', { rank: i + 1 });
        }
      }
    } catch (err) {
      setMoveError((err as Error).message);
    }
    await reload();
  };

  const line = (r: IssueRow) => (
    <li
      key={r.item.id}
      className={`plans-backlog-row${dragging === r.item.id ? ' plans-dragging' : ''}`}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData('text/plain', r.item.id);
        setDragging(r.item.id);
      }}
      onDragEnd={() => setDragging(null)}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        void move(e.dataTransfer.getData('text/plain'), r.item.id);
      }}
    >
      <span className="plans-grip" aria-hidden>
        ≡
      </span>
      <span className="plans-meta">{r.item.rank ?? '–'}</span>
      <IssueKey k={r.key} onOpen={onOpen} />
      <button type="button" className="plans-onyou-open" onClick={() => r.key && onOpen(r.key)}>
        <span className="plans-item-title">{r.item.title}</span>
        <span className="plans-onyou-where">{r.planTitle}</span>
      </button>
      <span className="plans-item-status">{STATUS_TITLE[r.item.status]}</span>
      {r.item.owner && <span className="plans-item-owner">@{r.item.owner}</span>}
      {r.item.labels.map((l) => (
        <span key={l} className="plans-label">
          {l}
        </span>
      ))}
    </li>
  );

  return (
    <article className="plans-plan plans-backlog">
      <FilterBar q={q} onQ={onQ} error={error ?? moveError} />
      {rows === null && !error && <p className="plans-hint">Loading…</p>}
      {releases.length > 0 && (
        <section className="plans-releases">
          <h3>Releases</h3>
          {releases.map(([id, g]) => (
            <details key={id} className="plans-onyou-fold">
              <summary>
                {g.epic} → {g.title} <span className="plans-meta">({g.rows.length} open)</span>
              </summary>
              <ul>{g.rows.map(line)}</ul>
            </details>
          ))}
        </section>
      )}
      <section>
        <h3>Backlog ({ranked.length})</h3>
        {rows !== null && ranked.length === 0 && (
          <p className="plans-hint">
            {q ? 'Nothing open matches this filter.' : 'Nothing open in the backlog.'}
          </p>
        )}
        <ul className="plans-backlog-list">{ranked.map(line)}</ul>
      </section>
    </article>
  );
}

/** One issue: what it is, where it stands, what it's linked to, and what happened. */
const dur = (s: number | null) => {
  if (s === null) return '?';
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}h ${m}m` : `${m}m`;
};
const tok = (n: number) =>
  n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n);
const modelList = (m: Record<string, number>) =>
  Object.keys(m)
    .sort((a, b) => m[b] - m[a])
    .join(', ') || 'none';

function TotalsLine({ t }: { t: WorkTotals }) {
  return (
    <p className="plans-work-totals">
      <strong>{dur(t.wallSeconds)}</strong> wall · <strong>{dur(t.activeSeconds)}</strong> active ·{' '}
      <strong>{tok(t.tokensTotal)}</strong> tokens ({tok(t.tokens.output)} out) ·{' '}
      <strong>{t.commits.length}</strong> commit{t.commits.length === 1 ? '' : 's'} · {t.spans} span
      {t.spans === 1 ? '' : 's'}
      {t.agents.length > 0 && <> · {t.agents.map((a) => `@${a}`).join(', ')}</>}
    </p>
  );
}

/**
 * What the work cost, from the house work ledger: for the server owner and
 * the readers they name only (everyone else gets nothing, not an empty box).
 * Download hands the redacted export to someone; the owner can mint an
 * expiring link to it for a researcher.
 */
export function WorkPanel({
  routeBase,
  scope,
  refId,
  serverId,
  compact = false,
}: {
  routeBase: string;
  scope: 'item' | 'plan' | 'goal';
  refId: string;
  serverId: string;
  compact?: boolean;
}) {
  const [access, setAccess] = useState<{
    read: boolean;
    share: boolean;
    readers?: string[];
  } | null>(null);
  const [x, setX] = useState<WorkExport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [shared, setShared] = useState<{ url: string; expiresAt: string } | null>(null);
  const q = `scope=${scope}&ref=${encodeURIComponent(refId)}`;

  useEffect(() => {
    let live = true;
    setX(null);
    setShared(null);
    void (async () => {
      try {
        const a = await call<{ read: boolean; share: boolean; readers?: string[] }>(
          `${routeBase}/work/access?serverId=${encodeURIComponent(serverId)}`,
        );
        if (!live) return;
        setAccess(a);
        if (a.read) {
          const w = await call<WorkExport>(`${routeBase}/work?${q}`);
          if (live) setX(w);
        }
      } catch (err) {
        if (live) setError((err as Error).message);
      }
    })();
    return () => {
      live = false;
    };
  }, [routeBase, serverId, q]);

  // People without the ledger get read: false, so a missing answer is a failure: say so.
  if (!access)
    return error ? <p className="plans-error">Couldn’t check the work ledger: {error}</p> : null;
  if (!access.read) return null;
  const share = async () => {
    const h = window.prompt(
      'Share this export with a researcher: a link anyone holding it can open, without logging in. Expires after how many hours? (max 720)',
      '168',
    );
    if (h === null) return;
    const note = window.prompt('Who is it for? (only you see this)', '') ?? '';
    try {
      const r = await call<{ url: string; expiresAt: string }>(`${routeBase}/work/shares`, 'POST', {
        scope,
        ref: refId,
        hours: Number(h),
        note: note || undefined,
      });
      const url = `${window.location.origin}${r.url}`;
      setShared({ url, expiresAt: r.expiresAt });
      void navigator.clipboard?.writeText(url);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <section className={`plans-work${compact ? ' plans-work-compact' : ''}`}>
      <h3>Work</h3>
      {error && <div className="plans-error">{error}</div>}
      {!x ? (
        <p className="plans-hint">Loading…</p>
      ) : x.totals.spans === 0 ? (
        <p className="plans-hint">No work recorded in the ledger.</p>
      ) : (
        <>
          <TotalsLine t={x.totals} />
          <p className="plans-meta">Models: {modelList(x.totals.models)}</p>
          {!compact &&
            x.issues.flatMap((i) =>
              i.spans.map((sp, n) => (
                <details key={`${i.key}-${n}`} className="plans-work-span">
                  <summary>
                    {sp.startedAt ? new Date(sp.startedAt).toLocaleString() : 'start unknown'} · @
                    {sp.agent ?? '?'} · {sp.outcome} · {dur(sp.wallSeconds)} wall,{' '}
                    {dur(sp.activeSeconds)} active · {tok(sp.tokensTotal)} tokens
                  </summary>
                  <dl className="plans-fields">
                    <dt>Window</dt>
                    <dd>
                      {sp.startedAt ?? '?'}
                      {sp.startInferred ? ' (inferred)' : ''} → {sp.endedAt ?? 'open'}
                    </dd>
                    {sp.repo && (
                      <>
                        <dt>Repo</dt>
                        <dd>{sp.repo}</dd>
                      </>
                    )}
                    <dt>Tokens</dt>
                    <dd>
                      in {sp.tokens.input.toLocaleString()} · cache write{' '}
                      {sp.tokens.cacheWrite.toLocaleString()} · cache read{' '}
                      {sp.tokens.cacheRead.toLocaleString()} · out{' '}
                      {sp.tokens.output.toLocaleString()}
                    </dd>
                    <dt>Models</dt>
                    <dd>{modelList(sp.models)}</dd>
                    <dt>Turns</dt>
                    <dd>
                      {sp.turns} ({sp.subagents} subagent{sp.subagents === 1 ? '' : 's'})
                    </dd>
                    <dt>Tools</dt>
                    <dd>
                      {Object.entries(sp.tools)
                        .sort((a, b) => b[1] - a[1])
                        .map(([k, v]) => `${k} ×${v}`)
                        .join(', ') || 'none'}
                    </dd>
                    <dt>Commits</dt>
                    <dd>
                      {sp.commits.length
                        ? sp.commits.map((c) => (
                            <code key={c} className="plans-key">
                              {c}
                            </code>
                          ))
                        : 'none'}
                    </dd>
                  </dl>
                </details>
              )),
            )}
        </>
      )}
      <div className="plans-row">
        <a className="plans-secondary" href={`${routeBase}/work?${q}&format=md&download=1`}>
          Download (Markdown)
        </a>
        <a className="plans-secondary" href={`${routeBase}/work?${q}&format=json&download=1`}>
          JSON
        </a>
        {access.share && (
          <button type="button" className="plans-secondary" onClick={() => void share()}>
            Share link…
          </button>
        )}
      </div>
      {access.readers && (
        <p className="plans-meta">
          Who sees this: you
          {access.readers.length
            ? `, ${access.readers.map((r) => `@${r}`).join(', ')}`
            : ' only'}.{' '}
          <button
            type="button"
            className="plans-link"
            onClick={async () => {
              const v = window.prompt(
                'Who besides you sees the work ledger on this server? Usernames, comma-separated (e.g. robokohl, daedalus). Empty for you only.',
                (access.readers ?? []).join(', '),
              );
              if (v === null) return;
              try {
                const r = await call<{ readers: string[] }>(`${routeBase}/work/readers`, 'PUT', {
                  serverId,
                  readers: v
                    .split(',')
                    .map((x) => x.trim().replace(/^@/, ''))
                    .filter(Boolean),
                });
                setAccess({ ...access, readers: r.readers });
              } catch (err) {
                setError((err as Error).message);
              }
            }}
          >
            Change
          </button>
        </p>
      )}
      {shared && (
        <p className="plans-meta">
          Copied. Anyone with this link can read the export until{' '}
          {new Date(shared.expiresAt).toLocaleString()}: <code>{shared.url}</code>
        </p>
      )}
    </section>
  );
}

export function IssueView({
  routeBase,
  issueKey,
  onOpen,
  onPlan,
  onEpic,
}: {
  routeBase: string;
  issueKey: string;
  onOpen: Open;
  onPlan: (slug: string, itemId?: string) => void;
  /** Told the issue's epic (plan slug) once it's known, so the rail can mark it. */
  onEpic?: (slug: string | null) => void;
}) {
  const [row, setRow] = useState<IssueRow | null>(null);
  const [plan, setPlan] = useState<PlanDetail | null>(null);
  const [events, setEvents] = useState<PlanEvent[]>([]);
  const [all, setAll] = useState<IssueRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<'comments' | 'history'>('comments');
  const [comment, setComment] = useState('');
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');

  const load = useCallback(async () => {
    try {
      const r = await call<IssueRow>(`${routeBase}/issues/${encodeURIComponent(issueKey)}`);
      const [d, ev, rows] = await Promise.all([
        call<PlanDetail>(`${routeBase}/plans/${r.planSlug}`),
        call<PlanEvent[]>(`${routeBase}/plans/${r.planSlug}/events`),
        call<IssueRow[]>(`${routeBase}/issues?limit=1000`),
      ]);
      setRow(r);
      onEpic?.(r.planSlug);
      setPlan(d);
      setEvents(ev);
      setAll(rows);
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [routeBase, issueKey, onEpic]);
  // Poll like the board does, so a status change or a comment from someone else
  // shows up without reopening the issue. Only what came from the server is
  // replaced: a comment being typed or an edit in progress lives in its own state.
  useEffect(() => {
    void load();
    const id = setInterval(() => {
      if (document.visibilityState !== 'hidden') void load();
    }, 20_000);
    return () => clearInterval(id);
  }, [load]);
  useEffect(() => () => onEpic?.(null), [issueKey, onEpic]);

  const act = async (url: string, method: string, b?: unknown) => {
    try {
      await call(`${routeBase}${url}`, method, b);
      setError(null);
      await load();
      return true;
    } catch (err) {
      setError((err as Error).message);
      return false;
    }
  };

  if (error && !row) return <div className="plans-error">{error}</div>;
  if (!row || !plan) return <p className="plans-hint">Loading…</p>;
  const it = row.item;
  const keyOf = (id: string) => all.find((r) => r.item.id === id);
  const blockedBy = it.after.map((id) => keyOf(id)).filter((r): r is IssueRow => !!r);
  const blocks = all.filter((r) => r.item.after.includes(it.id));
  const mine = events.filter((e) => e.itemId === it.id);
  const comments = mine.filter((e) => e.action === 'comment');
  const phase = plan.phases.find((f) => f.id === it.phaseId);
  const linkRow = (r: IssueRow) => (
    <li key={r.item.id}>
      <IssueKey k={r.key} onOpen={onOpen} /> {r.item.title}{' '}
      <span className="plans-meta">{STATUS_TITLE[r.item.status]}</span>
    </li>
  );

  return (
    <article className="plans-plan plans-issue">
      {error && <div className="plans-error">{error}</div>}
      <div className="plans-issue-grid">
        <div className="plans-issue-main">
          <div className="plans-meta">
            <button type="button" className="plans-link" onClick={() => onPlan(row.planSlug)}>
              {row.planTitle}
            </button>{' '}
            / {row.key}{' '}
            <button
              type="button"
              className="plans-link"
              onClick={() =>
                void navigator.clipboard?.writeText(`${window.location.origin}${row.link}`)
              }
            >
              Copy link
            </button>
          </div>
          {editing ? (
            <form
              className="plans-form"
              onSubmit={async (e) => {
                e.preventDefault();
                if (await act(`/items/${it.id}`, 'PATCH', { title, body })) setEditing(false);
              }}
            >
              <input value={title} onChange={(e) => setTitle(e.target.value)} aria-label="Title" />
              <textarea rows={10} value={body} onChange={(e) => setBody(e.target.value)} />
              <div className="plans-row">
                <button type="button" className="plans-secondary" onClick={() => setEditing(false)}>
                  Cancel
                </button>
                <button type="submit" className="plans-primary">
                  Save
                </button>
              </div>
            </form>
          ) : (
            <>
              <h2>{it.title}</h2>
              {it.outreach ? (
                <p className="plans-meta">
                  An outreach draft: read and decide it on its epic, where the send yes lives.{' '}
                  <button
                    type="button"
                    className="plans-link"
                    onClick={() => onPlan(row.planSlug, it.id)}
                  >
                    Open the draft
                  </button>
                </p>
              ) : (
                <>
                  <div
                    className="plans-md"
                    dangerouslySetInnerHTML={{ __html: md(it.body || '_No description._') }}
                  />
                  <button
                    type="button"
                    className="plans-secondary"
                    onClick={() => {
                      setTitle(it.title);
                      setBody(it.body);
                      setEditing(true);
                    }}
                  >
                    Edit
                  </button>
                </>
              )}
            </>
          )}
          {it.resolution && (
            <p>
              <strong>Resolution:</strong> {it.resolution}
            </p>
          )}
          {(blockedBy.length > 0 || blocks.length > 0) && (
            <section>
              <h3>Linked issues</h3>
              {blockedBy.length > 0 && (
                <>
                  <div className="plans-meta">is blocked by</div>
                  <ul>{blockedBy.map(linkRow)}</ul>
                </>
              )}
              {blocks.length > 0 && (
                <>
                  <div className="plans-meta">blocks</div>
                  <ul>{blocks.map(linkRow)}</ul>
                </>
              )}
            </section>
          )}
          <WorkPanel routeBase={routeBase} scope="item" refId={it.id} serverId={plan.serverId} />
          <section className="plans-activity">
            <div className="plans-row">
              <button
                type="button"
                className={tab === 'comments' ? 'plans-primary' : 'plans-secondary'}
                onClick={() => setTab('comments')}
              >
                Comments ({comments.length})
              </button>
              <button
                type="button"
                className={tab === 'history' ? 'plans-primary' : 'plans-secondary'}
                onClick={() => setTab('history')}
              >
                History ({mine.length})
              </button>
            </div>
            {tab === 'comments' ? (
              <>
                <ul className="plans-events">
                  {comments.map((e) => (
                    <li key={e.seq}>
                      <span className="plans-meta">
                        {e.actor.name} · {new Date(e.at).toLocaleString()}
                      </span>
                      <div
                        className="plans-md"
                        dangerouslySetInnerHTML={{ __html: md(String(e.detail.text ?? '')) }}
                      />
                    </li>
                  ))}
                </ul>
                <form
                  className="plans-form"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!comment.trim()) return;
                    if (
                      await act(`/plans/${row.planSlug}/comments`, 'POST', {
                        text: comment,
                        itemId: it.id,
                      })
                    ) {
                      setComment('');
                    }
                  }}
                >
                  <textarea
                    rows={3}
                    placeholder="Add a comment"
                    value={comment}
                    onChange={(e) => setComment(e.target.value)}
                  />
                  <button type="submit" className="plans-primary">
                    Comment
                  </button>
                </form>
              </>
            ) : (
              <ul className="plans-events">
                {[...mine].reverse().map((e) => (
                  <li key={e.seq}>
                    <span className="plans-meta">{new Date(e.at).toLocaleString()}</span>{' '}
                    {e.actor.name} {describe(e, plan)}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
        <aside className="plans-issue-side">
          <label>
            Status
            <select
              value={it.status}
              onChange={async (e) => {
                const why = await transition(routeBase, row, e.target.value as ItemStatus);
                if (why) setError(why);
                await load();
              }}
            >
              {(Object.keys(STATUS_TITLE) as ItemStatus[]).map((s) => (
                <option key={s} value={s}>
                  {STATUS_TITLE[s]}
                </option>
              ))}
            </select>
          </label>
          <dl className="plans-fields">
            <dt>Assignee</dt>
            <dd>
              <button
                type="button"
                className="plans-link"
                onClick={() => {
                  const v = window.prompt('Assignee (username; empty for nobody):', it.owner ?? '');
                  if (v !== null)
                    void act(`/items/${it.id}`, 'PATCH', {
                      owner: v.trim().replace(/^@/, '') || null,
                    });
                }}
              >
                {it.owner ? `@${it.owner}` : 'Unassigned'}
              </button>
            </dd>
            <dt>Reporter</dt>
            <dd>@{it.createdBy.name}</dd>
            <dt>Type</dt>
            <dd>{it.kind}</dd>
            <dt>Labels</dt>
            <dd>
              <button
                type="button"
                className="plans-link"
                onClick={() => {
                  const v = window.prompt('Labels (comma-separated words):', it.labels.join(', '));
                  if (v !== null) {
                    void act(`/items/${it.id}`, 'PATCH', {
                      labels: v
                        .split(',')
                        .map((x) => x.trim())
                        .filter(Boolean),
                    });
                  }
                }}
              >
                {it.labels.length ? it.labels.join(', ') : 'None'}
              </button>
            </dd>
            <dt>Epic</dt>
            <dd>
              <button type="button" className="plans-link" onClick={() => onPlan(row.planSlug)}>
                {row.planTitle}
              </button>
            </dd>
            <dt>Release</dt>
            <dd>
              {phase ? (
                <button
                  type="button"
                  className="plans-link"
                  onClick={() => onPlan(row.planSlug)}
                  title={`Release status: ${phase.status}`}
                >
                  {phase.title} ({phase.status})
                </button>
              ) : (
                'None'
              )}
            </dd>
            {row.goal && (
              <>
                <dt>Initiative</dt>
                <dd>{row.goal}</dd>
              </>
            )}
            <dt>Rank</dt>
            <dd>{it.rank ?? 'Unranked'}</dd>
            <dt>Created</dt>
            <dd>{new Date(it.createdAt).toLocaleString()}</dd>
            <dt>Updated</dt>
            <dd>{new Date(it.updatedAt).toLocaleString()}</dd>
          </dl>
        </aside>
      </div>
    </article>
  );
}

/** The dashboard's own lists: assigned to me, recently done. */
export function DashboardLists({ routeBase, onOpen }: { routeBase: string; onOpen: Open }) {
  const assigned = useIssues(
    routeBase,
    'assignee = currentUser() AND status in ("To Do", "In Progress", "In Review") ORDER BY rank',
  );
  const done = useIssues(
    routeBase,
    'assignee = currentUser() AND status = Done ORDER BY updated DESC',
  );
  const list = (rows: IssueRow[] | null, empty: string, max: number) =>
    rows === null ? (
      <p className="plans-hint">Loading…</p>
    ) : rows.length === 0 ? (
      <p className="plans-hint">{empty}</p>
    ) : (
      <ul>
        {rows.slice(0, max).map((r) => (
          <li key={r.item.id} className="plans-onyou-row">
            <IssueKey k={r.key} onOpen={onOpen} />
            <button
              type="button"
              className="plans-onyou-open"
              onClick={() => r.key && onOpen(r.key)}
            >
              <span className="plans-item-title">{r.item.title}</span>
              <span className="plans-onyou-where">
                {STATUS_TITLE[r.item.status]} · {r.planTitle}
              </span>
            </button>
          </li>
        ))}
      </ul>
    );
  return (
    <>
      <section className="plans-phase">
        <h3>Assigned to me{assigned.rows ? ` (${assigned.rows.length})` : ''}</h3>
        {list(assigned.rows, 'Nothing assigned to you.', 15)}
      </section>
      <section className="plans-phase">
        <h3>Recently done</h3>
        {list(done.rows, 'Nothing done yet.', 8)}
      </section>
    </>
  );
}

/** Initiatives: every goal, its status and owner. */
export function GoalsList({
  routeBase,
  onGoal,
}: {
  routeBase: string;
  onGoal: (slug: string) => void;
}) {
  const [goals, setGoals] = useState<Goal[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    call<Goal[]>(`${routeBase}/goals`)
      .then(setGoals)
      .catch((err: Error) => setError(err.message));
  }, [routeBase]);
  if (error) return <div className="plans-error">{error}</div>;
  if (!goals) return <p className="plans-hint">Loading…</p>;
  return (
    <article className="plans-plan">
      <h2>Goals</h2>
      {goals.length === 0 && <p className="plans-hint">No goals yet.</p>}
      <ul>
        {goals.map((g) => (
          <li key={g.id} className="plans-onyou-row">
            <span className="plans-chip">{g.status === 'approved' ? 'Go' : g.status}</span>
            <button type="button" className="plans-onyou-open" onClick={() => onGoal(g.slug)}>
              <span className="plans-item-title">{g.title}</span>
              <span className="plans-onyou-where">
                carried by {g.owner} · {g.plans.length} epic{g.plans.length === 1 ? '' : 's'}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </article>
  );
}
