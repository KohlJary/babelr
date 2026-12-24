// SPDX-License-Identifier: MIT
import './arcade.css';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { byClock, bytes, chapters, clock, indexAt, lengthOf, replayLength } from './sync.js';

/**
 * The Arcade (docs/arcade-plugin.md): the house's daemons playing, live, and their past
 * sessions replayed with the decision feed on the video's clock. Read-only. What each
 * viewer gets was decided on the server (sharing.ts); this view only draws it.
 */

interface Meta {
  id: string;
  game: string;
  daemon: string;
  started: string;
  ended: string | null;
  sharing: string;
  share_ok: boolean | null;
  video: boolean;
  frames: boolean;
  bytes: number;
  how_it_ended: string | null;
  role?: 'owner' | 'self' | 'member';
  shareable?: boolean;
  can_share?: boolean;
}

interface FeedEvent {
  t: number;
  at?: string;
  kind: string;
  seen?: string;
  action?: {
    action?: string;
    keys?: string;
    label?: string;
    target?: string;
    why?: string;
    [k: string]: unknown;
  };
  result?: unknown;
  text?: string;
  private?: boolean;
  pending_yes?: boolean;
  withheld?: boolean;
  summary?: string | null;
  share_ok?: boolean | null;
}

interface Frame {
  t: number;
  screen: string;
}

interface Props {
  routeBase: string;
  onClose: () => void;
}

const enc = encodeURIComponent;

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { credentials: 'include' });
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
  return body;
}

const GAME_NAMES: Record<string, string> = {
  df: 'Dwarf Fortress',
  dwarf_fortress: 'Dwarf Fortress',
  nethack: 'NetHack',
  dcss: 'Dungeon Crawl',
  crawl: 'Dungeon Crawl',
  cataclysm: 'Cataclysm: DDA',
  cdda: 'Cataclysm: DDA',
  angband: 'Angband',
};
const gameName = (g: string) => GAME_NAMES[g?.toLowerCase()] ?? g;
const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const when = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
};

/** A DF session has video; a terminal game has screen-text frames. */
const isTerm = (m: Meta) => !m.video && m.frames;

export function ArcadeView(props: Props) {
  const [tab, setTab] = useState<'live' | 'replays'>('live');
  return (
    <section className="arc">
      <header className="arc-head">
        <div className="arc-title">
          <span aria-hidden="true">🕹️</span> Arcade
        </div>
        <div className="arc-tabs" role="tablist" aria-label="Arcade">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'live'}
            className={tab === 'live' ? 'on' : ''}
            onClick={() => setTab('live')}
          >
            Live
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'replays'}
            className={tab === 'replays' ? 'on' : ''}
            onClick={() => setTab('replays')}
          >
            Replays
          </button>
        </div>
        <button type="button" className="arc-pill arc-close" onClick={props.onClose}>
          Close
        </button>
      </header>
      {tab === 'live' ? (
        <LiveTab routeBase={props.routeBase} onReplays={() => setTab('replays')} />
      ) : (
        <ReplaysTab routeBase={props.routeBase} />
      )}
    </section>
  );
}

// ── live ─────────────────────────────────────────────────────────────

function LiveTab({ routeBase, onReplays }: { routeBase: string; onReplays: () => void }) {
  const [sessions, setSessions] = useState<Meta[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const load = () =>
      getJson<{ sessions: Meta[] }>(`${routeBase}/live`)
        .then((b) => {
          if (!live) return;
          setSessions(b.sessions ?? []);
          setError(null);
        })
        .catch((e: Error) => live && setError(e.message));
    void load();
    const iv = setInterval(load, 5000);
    return () => {
      live = false;
      clearInterval(iv);
    };
  }, [routeBase]);

  if (error && !sessions) return <p className="arc-empty">{error}</p>;
  if (!sessions) return <p className="arc-empty">Looking for open sessions…</p>;
  if (!sessions.length)
    return (
      <div className="arc-empty">
        <p>Nobody you can watch is playing right now.</p>
        <button type="button" className="arc-pill" onClick={onReplays}>
          See the replays
        </button>
      </div>
    );
  return (
    <div className="arc-live">
      {sessions.map((m) => (
        <LiveSession key={m.id} routeBase={routeBase} meta={m} />
      ))}
    </div>
  );
}

function LiveSession({ routeBase, meta }: { routeBase: string; meta: Meta }) {
  const base = `${routeBase}/live/${enc(meta.id)}`;
  const [events, setEvents] = useState<FeedEvent[]>([]);
  const next = useRef(0);
  const [tick, setTick] = useState(0);
  const [screen, setScreen] = useState<string | null>(null);
  const [noScreen, setNoScreen] = useState(false);
  const term = isTerm(meta);

  // The feed fills in: only the lines since the last poll.
  useEffect(() => {
    let live = true;
    next.current = 0;
    setEvents([]);
    const load = () =>
      getJson<{ events: FeedEvent[]; next: number }>(`${base}/feed?since=${next.current}`)
        .then((b) => {
          if (!live) return;
          if (typeof b.next === 'number') next.current = b.next;
          if (b.events?.length) setEvents((xs) => [...xs, ...b.events]);
        })
        .catch(() => undefined);
    void load();
    const iv = setInterval(load, 2000);
    return () => {
      live = false;
      clearInterval(iv);
    };
  }, [base]);

  // The screen: DF's latest jpeg, or the terminal's text, every 1.5 s.
  useEffect(() => {
    let live = true;
    const load = () => {
      if (!term) {
        setTick((n) => n + 1);
        return;
      }
      getJson<{ screen: string }>(`${base}/screen`)
        .then((b) => live && setScreen(b.screen ?? ''))
        .catch(() => undefined);
    };
    load();
    const iv = setInterval(load, 1500);
    return () => {
      live = false;
      clearInterval(iv);
    };
  }, [base, term]);

  const newestFirst = useMemo(() => [...events].reverse(), [events]);
  const owner = meta.role === 'owner' || meta.role === 'self';

  return (
    <article className="arc-card">
      <header className="arc-card-head">
        <span className="arc-dot" aria-hidden="true" />
        <strong>{cap(meta.daemon)}</strong> plays {gameName(meta.game)}
        <span className="arc-mute"> · since {when(meta.started)}</span>
        {meta.sharing !== 'yes' && owner ? (
          <span className="arc-tag" title="Who else sees this session">
            {meta.sharing === 'ask'
              ? meta.share_ok
                ? 'shared after her yes'
                : 'only you, until her yes'
              : 'only you'}
          </span>
        ) : null}
      </header>
      <div className="arc-split">
        <div className="arc-stage">
          {term ? (
            <pre className="arc-term" aria-label="Screen">
              {screen ?? 'Waiting for the screen…'}
            </pre>
          ) : noScreen ? (
            <div className="arc-noscreen">No screen yet</div>
          ) : (
            <img
              className="arc-screen"
              alt={`${meta.daemon}'s screen`}
              src={`${base}/screen.jpg?n=${tick}`}
              onError={() => setNoScreen(true)}
              onLoad={() => setNoScreen(false)}
            />
          )}
        </div>
        <ol className="arc-feed" aria-label="Decisions, newest first" aria-live="polite">
          {newestFirst.length ? (
            newestFirst.map((e, i) => (
              <EventLine key={events.length - i} e={e} meta={meta} owner={owner} />
            ))
          ) : (
            <li className="arc-mute arc-feed-empty">No decisions yet.</li>
          )}
        </ol>
      </div>
    </article>
  );
}

// ── one feed line ────────────────────────────────────────────────────

export function EventLine({
  e,
  meta,
  owner,
  on,
  past,
  onClick,
  lineRef,
}: {
  e: FeedEvent;
  meta: Pick<Meta, 'share_ok'>;
  owner: boolean;
  on?: boolean;
  past?: boolean;
  onClick?: () => void;
  lineRef?: (el: HTMLLIElement | null) => void;
}) {
  const cls = ['arc-ev', `arc-${e.kind}`, on ? 'on' : '', past ? 'past' : '']
    .filter(Boolean)
    .join(' ');
  let body: ReactNode;
  if (e.kind === 'note') {
    if (e.private)
      body = (
        <span className="arc-flag" title="Her private note: only that she made one shows">
          🔒 A private note (hers to keep)
        </span>
      );
    else if (e.withheld) body = <span className="arc-flag">A note (its words aren't shared)</span>;
    else
      body = (
        <>
          <span className="arc-text">{e.text}</span>
          {e.pending_yes && owner ? (
            <span className="arc-pending">
              {meta.share_ok === false
                ? 'She said no: not shareable'
                : 'Not shareable until she says yes'}
            </span>
          ) : null}
        </>
      );
  } else if (e.kind === 'act') {
    const a = e.action ?? {};
    const what = [a.action, a.keys ? `[${a.keys}]` : '', a.label ?? a.target ?? '']
      .filter(Boolean)
      .join(' ');
    body = (
      <>
        <span className="arc-text">{what || 'Acted'}</span>
        {a.why ? <span className="arc-why">{a.why}</span> : null}
      </>
    );
  } else if (e.kind === 'end') {
    body = <span className="arc-text">{e.summary ? e.summary : 'Session over'}</span>;
  } else {
    body = (
      <>
        <span className="arc-text">Looked at the screen</span>
        {e.seen ? <span className="arc-seen">{e.seen}</span> : null}
      </>
    );
  }
  return (
    <li
      ref={lineRef}
      className={cls}
      onClick={onClick}
      onKeyDown={
        onClick
          ? (ev) => {
              if (ev.key === 'Enter' || ev.key === ' ') {
                ev.preventDefault();
                onClick();
              }
            }
          : undefined
      }
      tabIndex={onClick ? 0 : undefined}
      aria-current={on ? 'true' : undefined}
    >
      <span className="arc-kind">{e.kind}</span>
      <span className="arc-t">{clock(e.t)}</span>
      <div className="arc-body">{body}</div>
    </li>
  );
}

// ── replays ──────────────────────────────────────────────────────────

function ReplaysTab({ routeBase }: { routeBase: string }) {
  const [sessions, setSessions] = useState<Meta[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [daemon, setDaemon] = useState('');
  const [game, setGame] = useState('');
  const [open, setOpen] = useState<Meta | null>(null);

  useEffect(() => {
    let live = true;
    getJson<{ sessions: Meta[] }>(`${routeBase}/sessions?limit=500`)
      .then((b) => live && setSessions(b.sessions ?? []))
      .catch((e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [routeBase]);

  const daemons = useMemo(
    () => [...new Set((sessions ?? []).map((s) => s.daemon))].sort(),
    [sessions],
  );
  const games = useMemo(() => [...new Set((sessions ?? []).map((s) => s.game))].sort(), [sessions]);
  const shown = (sessions ?? []).filter(
    (s) => (!daemon || s.daemon === daemon) && (!game || s.game === game),
  );

  if (open) return <Player routeBase={routeBase} meta={open} onBack={() => setOpen(null)} />;
  if (error) return <p className="arc-empty">{error}</p>;
  if (!sessions) return <p className="arc-empty">Loading the replays…</p>;
  if (!sessions.length) return <p className="arc-empty">No replays you can watch yet.</p>;

  return (
    <div className="arc-replays">
      <div className="arc-filters">
        <label>
          Daemon{' '}
          <select value={daemon} onChange={(e) => setDaemon(e.target.value)}>
            <option value="">All</option>
            {daemons.map((d) => (
              <option key={d} value={d}>
                {cap(d)}
              </option>
            ))}
          </select>
        </label>
        <label>
          Game{' '}
          <select value={game} onChange={(e) => setGame(e.target.value)}>
            <option value="">All</option>
            {games.map((g) => (
              <option key={g} value={g}>
                {gameName(g)}
              </option>
            ))}
          </select>
        </label>
        <span className="arc-mute">
          {shown.length} session{shown.length === 1 ? '' : 's'}
        </span>
      </div>
      <ul className="arc-list">
        {shown.map((s) => {
          const len = lengthOf(s.started, s.ended);
          return (
            <li key={s.id}>
              <button type="button" className="arc-row" onClick={() => setOpen(s)}>
                <span className="arc-row-who">
                  <strong>{cap(s.daemon)}</strong> · {gameName(s.game)}
                </span>
                <span className="arc-row-when">{when(s.started)}</span>
                <span className="arc-row-len">{len === null ? 'still open' : clock(len)}</span>
                <span className="arc-row-end">{s.how_it_ended ?? '—'}</span>
                <span className="arc-row-size">{bytes(s.bytes)}</span>
                <span className="arc-row-tag">
                  {s.role !== 'member' && !s.shareable ? (
                    <span className="arc-tag">only you</span>
                  ) : null}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function Player({
  routeBase,
  meta,
  onBack,
}: {
  routeBase: string;
  meta: Meta;
  onBack: () => void;
}) {
  const base = `${routeBase}/rec/${enc(meta.id)}`;
  const [events, setEvents] = useState<FeedEvent[] | null>(null);
  const [frames, setFrames] = useState<Frame[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [time, setTime] = useState(0);
  const [videoLen, setVideoLen] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const video = useRef<HTMLVideoElement | null>(null);
  const feed = useRef<HTMLOListElement | null>(null);
  const lines = useRef<(HTMLLIElement | null)[]>([]);
  const term = isTerm(meta);
  const owner = meta.role === 'owner' || meta.role === 'self';

  useEffect(() => {
    let live = true;
    getJson<{ events: FeedEvent[] }>(`${base}/feed`)
      .then((b) => live && setEvents(byClock(b.events ?? [])))
      .catch((e: Error) => live && setError(e.message));
    if (term)
      getJson<{ frames: Frame[] }>(`${base}/frames`)
        .then((b) => live && setFrames(byClock(b.frames ?? [])))
        .catch((e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [base, term]);

  const evs = events ?? [];
  const length = replayLength(term ? null : videoLen, evs, frames);
  const current = indexAt(evs, time);
  const marks = useMemo(() => chapters(evs), [evs]);

  const seek = useCallback(
    (t: number) => {
      const c = Math.max(0, Math.min(length || t, t));
      if (!term && video.current) video.current.currentTime = c;
      setTime(c);
    },
    [length, term],
  );

  // A terminal replay runs on its own clock.
  useEffect(() => {
    if (!term || !playing) return;
    let raf = 0;
    let last = performance.now();
    const step = (now: number) => {
      const dt = (now - last) / 1000;
      last = now;
      setTime((t) => {
        const n = t + dt;
        if (n >= length) {
          setPlaying(false);
          return length;
        }
        return n;
      });
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [term, playing, length]);

  // The current line stays in view in the feed (not the page).
  useEffect(() => {
    const box = feed.current;
    const li = lines.current[current];
    if (!box || !li) return;
    const top = li.offsetTop - box.offsetTop;
    if (top < box.scrollTop || top > box.scrollTop + box.clientHeight - li.offsetHeight)
      box.scrollTo({ top: Math.max(0, top - box.clientHeight / 3), behavior: 'smooth' });
  }, [current]);

  const frame = term ? frames[Math.max(0, indexAt(frames, time))] : undefined;

  return (
    <div className="arc-player">
      <div className="arc-player-head">
        <button type="button" className="arc-pill" onClick={onBack}>
          ← All replays
        </button>
        <span>
          <strong>{cap(meta.daemon)}</strong> plays {gameName(meta.game)}
          <span className="arc-mute">
            {' '}
            · {when(meta.started)}
            {meta.how_it_ended ? ` · ${meta.how_it_ended}` : ''}
          </span>
        </span>
      </div>
      {error ? <p className="arc-empty">{error}</p> : null}
      <div className="arc-split">
        <div className="arc-stage">
          {term ? (
            <>
              <pre className="arc-term" aria-label="Screen">
                {frame?.screen ?? (frames.length ? '' : 'Loading the screen…')}
              </pre>
              <div className="arc-controls">
                <button
                  type="button"
                  className="arc-pill"
                  onClick={() => {
                    if (!playing && time >= length) setTime(0);
                    setPlaying((p) => !p);
                  }}
                >
                  {playing ? 'Pause' : 'Play'}
                </button>
                <input
                  type="range"
                  min={0}
                  max={length || 0}
                  step={0.1}
                  value={Math.min(time, length || 0)}
                  aria-label="Scrub"
                  onChange={(e) => seek(Number(e.target.value))}
                />
                <span className="arc-t">
                  {clock(time)} / {clock(length)}
                </span>
              </div>
            </>
          ) : (
            <video
              ref={video}
              className="arc-video"
              src={`${base}/video.mp4`}
              controls
              playsInline
              preload="metadata"
              onLoadedMetadata={(e) => setVideoLen(e.currentTarget.duration)}
              onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
              onSeeked={(e) => setTime(e.currentTarget.currentTime)}
            />
          )}
          <Timeline length={length} time={time} marks={marks} events={evs} onSeek={seek} />
          {meta.can_share ? <SharePanel routeBase={routeBase} meta={meta} /> : null}
          {owner && !meta.shareable ? (
            <p className="arc-mute arc-hint">
              {meta.sharing === 'ask'
                ? meta.share_ok === false
                  ? 'She said no to sharing this session: only you see it.'
                  : "Only you see this session until she says yes; it can't be shared before then."
                : 'Her notes are hers: only you see this session.'}
            </p>
          ) : null}
        </div>
        <ol className="arc-feed" ref={feed} aria-label="Decisions">
          {events === null ? (
            <li className="arc-mute arc-feed-empty">Loading the decisions…</li>
          ) : evs.length ? (
            evs.map((e, i) => (
              <EventLine
                key={i}
                e={e}
                meta={meta}
                owner={owner}
                on={i === current}
                past={i < current}
                onClick={() => seek(e.t)}
                lineRef={(el) => {
                  lines.current[i] = el;
                }}
              />
            ))
          ) : (
            <li className="arc-mute arc-feed-empty">No decisions in this session.</li>
          )}
        </ol>
      </div>
    </div>
  );
}

function Timeline({
  length,
  time,
  marks,
  events,
  onSeek,
}: {
  length: number;
  time: number;
  marks: { t: number; index: number; kind: string }[];
  events: FeedEvent[];
  onSeek: (t: number) => void;
}) {
  const pct = (t: number) => `${length ? Math.min(100, (t / length) * 100) : 0}%`;
  return (
    <div
      className="arc-timeline"
      role="slider"
      tabIndex={0}
      aria-label="Decision points"
      aria-valuemin={0}
      aria-valuemax={Math.round(length)}
      aria-valuenow={Math.round(time)}
      onClick={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        if (r.width && length) onSeek(((e.clientX - r.left) / r.width) * length);
      }}
      onKeyDown={(e) => {
        if (e.key === 'ArrowRight') onSeek(time + 5);
        if (e.key === 'ArrowLeft') onSeek(time - 5);
      }}
    >
      <span className="arc-timeline-fill" style={{ width: pct(time) }} />
      {marks.map((m) => {
        const a = events[m.index]?.action;
        return (
          <button
            key={m.index}
            type="button"
            className={`arc-mark arc-mark-${m.kind}`}
            style={{ left: pct(m.t) }}
            title={`${clock(m.t)} ${m.kind === 'end' ? 'end' : (a?.action ?? 'act')}${a?.why ? `: ${a.why}` : ''}`}
            aria-label={`Decision at ${clock(m.t)}`}
            onClick={(e) => {
              e.stopPropagation();
              onSeek(m.t);
            }}
          />
        );
      })}
    </div>
  );
}

interface Share {
  id: string;
  createdAt: string;
  revokedAt: string | null;
  opened: number;
}

function SharePanel({ routeBase, meta }: { routeBase: string; meta: Meta }) {
  const base = `${routeBase}/rec/${enc(meta.id)}/shares`;
  const [shares, setShares] = useState<Share[]>([]);
  const [made, setMade] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(
    () =>
      getJson<{ shares: Share[] }>(base)
        .then((b) => setShares(b.shares ?? []))
        .catch(() => undefined),
    [base],
  );
  useEffect(() => {
    void load();
  }, [load]);

  const mint = async () => {
    setError(null);
    const res = await fetch(base, { method: 'POST', credentials: 'include' });
    const body = (await res.json().catch(() => ({}))) as { path?: string; error?: string };
    if (!res.ok || !body.path) return setError(body.error ?? `HTTP ${res.status}`);
    setMade(`${window.location.origin}${routeBase}${body.path}`);
    void load();
  };
  const revoke = async (id: string) => {
    await fetch(`${routeBase}/shares/${enc(id)}/revoke`, {
      method: 'POST',
      credentials: 'include',
    });
    void load();
  };
  const liveShares = shares.filter((s) => !s.revokedAt);

  return (
    <div className="arc-share">
      <button type="button" className="arc-pill" onClick={() => void mint()}>
        Make a share link
      </button>
      <span className="arc-mute">
        {' '}
        Anyone with the link can watch this replay (video and decisions), nothing else.
      </span>
      {made ? (
        <div className="arc-share-made">
          <input readOnly value={made} onFocus={(e) => e.currentTarget.select()} />
          <button
            type="button"
            className="arc-pill"
            onClick={() => void navigator.clipboard?.writeText(made)}
          >
            Copy
          </button>
          <span className="arc-mute">Shown once: copy it now.</span>
        </div>
      ) : null}
      {error ? <p className="arc-error">{error}</p> : null}
      {liveShares.length ? (
        <ul className="arc-share-list">
          {liveShares.map((s) => (
            <li key={s.id}>
              Link made {when(s.createdAt)}, opened {s.opened}×{' '}
              <button type="button" className="arc-pill" onClick={() => void revoke(s.id)}>
                Revoke
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
