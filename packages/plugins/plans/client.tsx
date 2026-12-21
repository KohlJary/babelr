// SPDX-License-Identifier: MIT
import './plans.css';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  createElement,
} from 'react';
import type { ReactNode } from 'react';
import { Board, Backlog, IssueView, DashboardLists, GoalsList, WorkPanel } from './jira.js';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import type {
  ItemKind,
  MapAct,
  MapNode,
  OnYou,
  OnYouEntry,
  PlanDetail,
  PlanEvent,
  PlanItem,
  PlanPhase,
  PlanSummary,
  Unseen,
  Goal,
  GoalStatus,
} from './manifest.js';

/**
 * The Plans view: every plan you can see down the side, one plan in
 * the middle (phases and their items), and its discussion and full
 * history on the right. Anyone in the server shapes a plan; the
 * server's owner (and anyone the plan names) approves a phase.
 */

const SURFACE = { 'x-plans-surface': 'plans-view' };

/** The item to open, scroll to and highlight when the plan page loads. */
const FocusItem = createContext<string | null>(null);

/** Tell the page an item was opened, so the agent in the chat pane sees it too. */
const OpenedItem = createContext<(itemId: string) => void>(() => {});

type ViewingIn = {
  view: 'map' | 'list' | 'plan';
  planSlug?: string;
  itemId?: string;
  actId?: string;
};
const KINDS: ItemKind[] = ['build', 'outreach', 'research', 'decision', 'ask'];

export async function call<T>(url: string, method = 'GET', body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    credentials: 'include',
    cache: 'no-store',
    headers: { ...SURFACE, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? res.statusText);
  return data;
}

export function md(text: string): string {
  return DOMPurify.sanitize(
    marked.parse(text || '', { gfm: true, breaks: true, async: false }) as string,
  );
}

const UNSEEN_LABEL: Record<Unseen, string> = {
  added: 'added under your yes',
  changed: 'changed under your yes',
  silence: 'approved by silence',
};

const PHASE_LABEL: Record<PlanPhase['status'], string> = {
  draft: 'Draft',
  proposed: 'Proposed',
  approved: 'Approved',
  done: 'Done',
  declined: 'Declined',
};

type ThreadComponent = (props: {
  serverId: string;
  kind: string;
  slug: string;
  actor: unknown;
}) => unknown;

export function PlansView({
  routeBase,
  onClose,
  serverId,
  initialSlug,
  dm,
  Thread,
  actor,
  viewState,
  nav,
}: {
  routeBase: string;
  Thread?: ThreadComponent;
  actor?: unknown;
  onClose: () => void;
  serverId: string | null;
  initialSlug?: string | null;
  dm?: DMCrypto;
  viewState?: Record<string, unknown>;
  nav?: (state: Record<string, string>) => void;
}) {
  const [plans, setPlans] = useState<PlanSummary[] | null>(null);
  const [slug, setSlug] = useState<string | null>(initialSlug ?? null);
  const [plan, setPlan] = useState<PlanDetail | null>(null);
  const [events, setEvents] = useState<PlanEvent[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  // Land on what's on Kohl unless a link named a plan: the filter is the point.
  const [onYou, setOnYou] = useState(!initialSlug);
  const vs = (k: string) => (typeof viewState?.[k] === 'string' ? (viewState[k] as string) : null);
  const [focus, setFocus] = useState<string | null>(vs('item'));
  const [phaseFocus, setPhaseFocus] = useState<string | null>(vs('phase'));
  const [goalSlug, setGoalSlug] = useState<string | null>(vs('goal'));
  const [issueKey, setIssueKey] = useState<string | null>(vs('key'));
  // The epic of the open issue, once it's loaded: the rail marks that one, not the
  // last epic opened (an issue opened from the board can belong to any epic).
  const [issueEpic, setIssueEpic] = useState<string | null>(null);
  const railSlug = issueKey ? issueEpic : slug;
  type Tab = 'dashboard' | 'board' | 'backlog' | 'goals';
  const tabOf = (t: string | null): Tab =>
    t === 'board' || t === 'backlog' || t === 'goals' ? t : 'dashboard';
  const [tab, setTab] = useState<Tab>(tabOf(vs('tab')));
  const [q, setQ] = useState(vs('q') ?? '');
  // The URL is where we are: follow it (a pasted link, Back, Forward).
  const here = JSON.stringify([
    vs('goal'),
    vs('slug'),
    vs('phase'),
    vs('item'),
    vs('key'),
    vs('tab'),
    vs('q'),
  ]);
  type To = {
    slug?: string;
    phase?: string;
    item?: string;
    goal?: string;
    key?: string;
    tab?: Tab;
    q?: string;
  };
  const apply = useCallback((to: To) => {
    setGoalSlug(to.goal ?? null);
    if (to.slug) setSlug(to.slug);
    setPhaseFocus(to.phase ?? null);
    setFocus(to.item ?? null);
    setIssueKey(to.key ?? null);
    setTab(tabOf(to.tab ?? null));
    setQ(to.q ?? '');
    setOnYou(!to.goal && !to.slug && !to.key);
    setCreating(false);
  }, []);
  useEffect(() => {
    const [goal, sl, phase, item, key, t, qq] = JSON.parse(here) as (string | null)[];
    if (!viewState) return;
    apply({
      goal: goal ?? undefined,
      slug: sl ?? undefined,
      phase: phase ?? undefined,
      item: item ?? undefined,
      key: key ?? undefined,
      tab: tabOf(t),
      q: qq ?? undefined,
    });
    // The serialized URL state is the dependency: a new viewState object with
    // the same contents (any host re-render) must not reset what is open.
  }, [here, apply]);
  /** Go somewhere in Plans, through the URL when the host gives one. */
  const go = useCallback(
    (to: To) => {
      const state: Record<string, string> = {};
      for (const [k, v] of Object.entries(to))
        if (v && !(k === 'tab' && v === 'dashboard')) state[k] = v;
      if (nav) {
        nav(state);
        return;
      }
      apply(to);
    },
    [nav, apply],
  );
  // The RoboKohl chat is Kohl's house's: offer it only to someone who has a DM with @robokohl,
  // so a house without that agent doesn't show a button for it.
  const [hasAgent, setHasAgent] = useState(false);
  useEffect(() => {
    const api = routeBase.replace(/\/plugins\/[^/]+$/, '');
    void call<{ participants: { preferredUsername: string }[] }[]>(`${api}/dms`)
      .then((ds) =>
        setHasAgent(
          ds.some((d) =>
            d.participants.some((p) => p.preferredUsername.toLowerCase() === 'robokohl'),
          ),
        ),
      )
      .catch(() => setHasAgent(false));
  }, [routeBase]);
  const [chat, setChat] = useState(() => {
    try {
      return localStorage.getItem('plans:chat') === '1';
    } catch {
      return false;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem('plans:chat', chat ? '1' : '0');
    } catch {
      /* a convenience only */
    }
  }, [chat]);

  // A plan page with the host's thread (61201de1): the plan's discussion is its own thread,
  // and an @robokohl or @daedalus there gets a turn (house-presence reads /mentions), so the
  // DM pane, a second copy of Kohl's RoboKohl DM, isn't offered beside it.
  const onPlanPage = !!(plan && !creating && !onYou && !goalSlug && !issueKey);
  const planThread = onPlanPage && !!Thread && !!actor;
  const showChat = chat && !planThread && hasAgent;

  // What's open, reported (debounced) so RoboKohl's replies are about it.
  const viewing = useRef<ViewingIn>({ view: 'map' });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const report = useCallback(
    (v: ViewingIn) => {
      viewing.current = v;
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        void call(`${routeBase}/viewing`, 'PUT', viewing.current).catch(() => {});
      }, 400);
    },
    [routeBase],
  );
  const opened = useCallback((itemId: string) => report({ ...viewing.current, itemId }), [report]);
  useEffect(() => {
    if (!onYou && slug)
      report({ view: 'plan', planSlug: slug, ...(focus ? { itemId: focus } : {}) });
  }, [onYou, slug, focus, report]);

  const loadList = useCallback(async () => {
    try {
      setPlans(await call<PlanSummary[]>(`${routeBase}/plans`));
    } catch (err) {
      setError((err as Error).message);
    }
  }, [routeBase]);

  const loadPlan = useCallback(async () => {
    if (!slug) return;
    try {
      const [d, ev] = await Promise.all([
        call<PlanDetail>(`${routeBase}/plans/${slug}`),
        call<PlanEvent[]>(`${routeBase}/plans/${slug}/events`),
      ]);
      setPlan(d);
      setEvents(ev);
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [routeBase, slug]);

  useEffect(() => {
    void loadList();
    const id = setInterval(() => void loadList(), 30_000);
    return () => clearInterval(id);
  }, [loadList]);

  useEffect(() => {
    void loadPlan();
    const id = setInterval(() => void loadPlan(), 15_000);
    return () => clearInterval(id);
  }, [loadPlan]);

  useEffect(() => {
    if (!slug && plans?.length) setSlug(plans[0].slug);
  }, [plans, slug]);

  /** Run an action; the server answers with the plan as it now stands. */
  const act = useCallback(
    async (url: string, method: string, body?: unknown) => {
      setError(null);
      try {
        const d = await call<PlanDetail | { ok: boolean }>(`${routeBase}${url}`, method, body);
        if ('phases' in d) setPlan(d);
        if (slug) setEvents(await call<PlanEvent[]>(`${routeBase}/plans/${slug}/events`));
        void loadList();
        return true;
      } catch (err) {
        setError((err as Error).message);
        return false;
      }
    },
    [routeBase, slug, loadList],
  );

  const awaitingMe = (plans ?? []).reduce((n, p) => n + p.awaitingMe, 0);

  return (
    <div className="plans-view">
      <header className="plans-bar">
        <button type="button" className="plans-secondary" onClick={onClose}>
          ← Back
        </button>
        <span className="plans-count">
          {plans === null
            ? 'Loading…'
            : awaitingMe
              ? `${awaitingMe} phase${awaitingMe === 1 ? '' : 's'} waiting on your yes`
              : 'Plans'}
        </span>
        {!hasAgent ? null : planThread ? (
          <span className="plans-meta">@robokohl in this plan's thread gets a turn</span>
        ) : (
          <button
            type="button"
            className={chat ? 'plans-primary' : 'plans-secondary'}
            aria-pressed={chat}
            onClick={() => setChat((c) => !c)}
          >
            Chat with RoboKohl
          </button>
        )}
        <button type="button" className="plans-primary" onClick={() => setCreating(true)}>
          New epic
        </button>
      </header>
      {error && <div className="plans-error">{error}</div>}

      <OpenedItem.Provider value={opened}>
        <div
          className={`plans-layout${showChat ? ' plans-layout-chat' : ''}${
            !showChat && !onPlanPage ? ' plans-layout-two' : ''
          }`}
        >
          <nav className="plans-list" aria-label="Plans">
            <button
              type="button"
              className={`plans-list-item plans-onyou-tab${onYou && tab === 'dashboard' ? ' plans-current' : ''}`}
              aria-current={onYou && tab === 'dashboard' ? 'true' : undefined}
              onClick={() => go({})}
            >
              <span className="plans-list-title">Dashboard</span>
              <span className="plans-list-meta">waiting on you, assigned to you</span>
            </button>
            {(['board', 'backlog', 'goals'] as const).map((t) => (
              <button
                key={t}
                type="button"
                className={`plans-list-item${onYou && tab === t ? ' plans-current' : ''}`}
                aria-current={onYou && tab === t ? 'true' : undefined}
                onClick={() => go({ tab: t, q: t === 'goals' ? undefined : q || undefined })}
              >
                <span className="plans-list-title">
                  {t === 'board' ? 'Board' : t === 'backlog' ? 'Backlog' : 'Goals'}
                </span>
              </button>
            ))}
            <h4 className="plans-list-heading">Epics</h4>
            {plans?.length === 0 && <p className="plans-hint">No plans yet.</p>}
            <ul>
              {(plans ?? []).map((p) => (
                <li key={p.id}>
                  <button
                    type="button"
                    className={`plans-list-item${!onYou && !goalSlug && p.slug === railSlug ? ' plans-current' : ''}`}
                    aria-current={!onYou && !goalSlug && p.slug === railSlug ? 'true' : undefined}
                    onClick={() => go({ slug: p.slug })}
                  >
                    <span className="plans-list-title">{p.title}</span>
                    <span className="plans-list-meta">
                      {p.status} · {p.phaseCounts.approved + p.phaseCounts.done}/
                      {Object.values(p.phaseCounts).reduce((a, b) => a + b, 0) -
                        p.phaseCounts.declined}{' '}
                      phases · {p.itemCounts.done}/{p.itemCounts.total} items
                    </span>
                    {p.awaitingMe > 0 && <span className="plans-badge-you">Needs your yes</span>}
                  </button>
                </li>
              ))}
            </ul>
          </nav>

          <main className="plans-main">
            {creating ? (
              <NewPlan
                routeBase={routeBase}
                serverId={serverId}
                onCreated={(s) => {
                  setCreating(false);
                  go({ slug: s });
                  void loadList();
                }}
                onCancel={() => setCreating(false)}
              />
            ) : onYou && tab === 'board' ? (
              <Board
                routeBase={routeBase}
                q={q}
                onQ={(nq) => go({ tab: 'board', q: nq || undefined })}
                onOpen={(k) => go({ key: k })}
              />
            ) : onYou && tab === 'backlog' ? (
              <Backlog
                routeBase={routeBase}
                q={q}
                onQ={(nq) => go({ tab: 'backlog', q: nq || undefined })}
                onOpen={(k) => go({ key: k })}
              />
            ) : onYou && tab === 'goals' ? (
              <GoalsList routeBase={routeBase} onGoal={(g) => go({ goal: g })} />
            ) : onYou ? (
              <OnYouView
                onIssue={(k) => go({ key: k })}
                routeBase={routeBase}
                decides={plan?.decidesSends ?? false}
                onOpen={(s, itemId, phaseId) => go({ slug: s, item: itemId, phase: phaseId })}
                onGoal={(g) => go({ goal: g })}
                onViewing={report}
              />
            ) : issueKey ? (
              <IssueView
                routeBase={routeBase}
                issueKey={issueKey}
                onOpen={(k) => go({ key: k })}
                onEpic={setIssueEpic}
                onPlan={(s, itemId) => go({ slug: s, item: itemId })}
              />
            ) : goalSlug ? (
              <GoalBody
                routeBase={routeBase}
                slug={goalSlug}
                onPlan={(s) => go({ slug: s })}
                onChanged={() => void loadList()}
              />
            ) : plan ? (
              <FocusItem.Provider value={focus}>
                <PlanBody
                  plan={plan}
                  events={events}
                  act={act}
                  routeBase={routeBase}
                  phaseFocus={phaseFocus}
                  onGoal={(g) => go({ goal: g })}
                />
              </FocusItem.Provider>
            ) : (
              <p className="plans-hint">Pick a plan, or start one.</p>
            )}
          </main>

          {showChat ? (
            <ChatPane routeBase={routeBase} agent="robokohl" dm={dm} />
          ) : (
            plan &&
            !creating &&
            !onYou &&
            !goalSlug &&
            !issueKey && (
              <History plan={plan} events={events} act={act} Thread={Thread} actor={actor} />
            )
          )}
        </div>
      </OpenedItem.Provider>
    </div>
  );
}

// ── on you: the next step on every path ───────────────────────────────

const firstLine = (t: string) =>
  (t || '')
    .split('\n')
    .find((l) => l.trim())
    ?.replace(/^[#*\s-]+/, '') ?? '';

/** Copy an absolute link to something in Plans. */
function CopyLink({ link, label = 'Copy link' }: { link: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="plans-link"
      title={link}
      onClick={() => {
        void navigator.clipboard?.writeText(`${window.location.origin}${link}`).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        });
      }}
    >
      {done ? 'Copied' : label}
    </button>
  );
}

/**
 * Waiting on you, at the top of Plans: one row per thing that needs Kohl,
 * with its action on the row. Goals waiting on a go, phases (of plans
 * outside any goal) waiting on a yes, and what's Kohl's by identity:
 * decisions that are Kohl's, and outreach drafts waiting on a send yes.
 * A plan under a goal is never here: the goal is (Kohl, 2026-12-14).
 */
function Waiting({
  data,
  act,
  onOpen,
  onGoal,
}: {
  data: OnYou;
  act: Act;
  onOpen: (slug: string, itemId?: string, phaseId?: string) => void;
  onGoal: (slug: string) => void;
}) {
  const mine = [...data.next, ...data.more, ...data.blocked];
  const identity = mine.filter(
    (e) =>
      (e.item.kind === 'decision' && e.item.status === 'open') ||
      (!!e.item.outreach && ['pending', 'edited'].includes(e.item.outreach.sendStatus)),
  );
  const n = data.goals.length + data.phases.length + identity.length;
  return (
    <section className="plans-phase plans-waiting">
      <h3>Waiting on you{n ? ` (${n})` : ''}</h3>
      {n === 0 && <p className="plans-hint">Nothing needs your yes.</p>}
      <ul>
        {data.goals.map((g) => (
          <li key={g.id} className="plans-onyou-row plans-waiting-row">
            <span className="plans-chip">Goal</span>
            <button type="button" className="plans-onyou-open" onClick={() => onGoal(g.slug)}>
              <span className="plans-item-title">{g.title}</span>
              <span className="plans-onyou-where">
                carried by {g.owner} · {firstLine(g.doneMeans || g.summary)}
              </span>
            </button>
            <button
              type="button"
              className="plans-approve"
              title="Every plan filed under this goal is approved, now and as it's filed; revoke any time"
              onClick={() => void act(`/goals/${g.slug}/go`, 'POST')}
            >
              Go
            </button>
          </li>
        ))}
        {data.phases.map((p) => (
          <li key={p.phase.id} className="plans-onyou-row plans-waiting-row">
            <span className="plans-chip">Phase</span>
            <button
              type="button"
              className="plans-onyou-open"
              onClick={() => onOpen(p.planSlug, undefined, p.phase.id)}
            >
              <span className="plans-item-title">
                {p.planTitle} → {p.phase.title}
              </span>
              <span className="plans-onyou-where">{firstLine(p.phase.goal)}</span>
            </button>
            <button
              type="button"
              className="plans-approve"
              onClick={() => void act(`/phases/${p.phase.id}/approve`, 'POST')}
            >
              Approve
            </button>
            <button
              type="button"
              className="plans-secondary"
              onClick={() => void act(`/phases/${p.phase.id}/hold`, 'POST', {})}
            >
              Hold
            </button>
          </li>
        ))}
        {identity.map((e) => (
          <li key={e.item.id} className="plans-onyou-row plans-waiting-row">
            <span className="plans-chip">{e.item.outreach ? 'Send' : 'Decision'}</span>
            <button
              type="button"
              className="plans-onyou-open"
              onClick={() => onOpen(e.planSlug, e.item.id)}
            >
              <span className="plans-item-title">{e.item.title}</span>
              <span className="plans-onyou-where">
                {e.planTitle}
                {e.item.why ? ` · ${e.item.why}` : ''}
              </span>
            </button>
            <button
              type="button"
              className="plans-secondary"
              onClick={() => onOpen(e.planSlug, e.item.id)}
            >
              {e.item.outreach ? 'Read and decide' : 'Decide'}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function OnYouView({
  routeBase,
  decides,
  onOpen,
  onGoal,
  onIssue,
  onViewing,
}: {
  routeBase: string;
  onIssue: (key: string) => void;
  decides: boolean;
  onOpen: (slug: string, itemId?: string, phaseId?: string) => void;
  onGoal: (slug: string) => void;
  onViewing: (v: ViewingIn) => void;
}) {
  const [data, setData] = useState<OnYou | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Each plan's history, for an outreach draft's approval line.
  const [events, setEvents] = useState<Record<string, PlanEvent[]>>({});
  const [mode, setMode] = useState<'map' | 'list'>('map');
  const [actId, setActId] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const d = await call<OnYou>(`${routeBase}/on-you`);
      setData(d);
      setError(null);
      const slugs = [...new Set([...d.next, ...d.more, ...d.blocked].map((e) => e.planSlug))];
      const got = await Promise.all(
        slugs.map((s) => call<PlanEvent[]>(`${routeBase}/plans/${s}/events`).catch(() => [])),
      );
      setEvents(Object.fromEntries(slugs.map((s, i) => [s, got[i]])));
    } catch (err) {
      setError((err as Error).message);
    }
  }, [routeBase]);

  /** The plan page's item controls, here: act, then read the list again. */
  const act = useCallback<Act>(
    async (url, method, body) => {
      setError(null);
      try {
        await call(`${routeBase}${url}`, method, body);
        await load();
        return true;
      } catch (err) {
        setError((err as Error).message);
        return false;
      }
    },
    [routeBase, load],
  );

  useEffect(() => {
    void load();
    const id = setInterval(() => void load(), 15_000);
    return () => clearInterval(id);
  }, [load]);

  /** Kohl moves a ready item up or down: the whole ready order becomes Kohl's (pinned). */
  const move = async (from: number, to: number) => {
    if (!data) return;
    const ready = [...data.next, ...data.more];
    if (to < 0 || to >= ready.length) return;
    const [x] = ready.splice(from, 1);
    ready.splice(to, 0, x);
    try {
      for (const [i, e] of ready.entries()) {
        if (e.item.rank !== i + 1 || e.item.rankedBy !== 'kohl') {
          await call(`${routeBase}/items/${e.item.id}`, 'PATCH', { rank: i + 1 });
        }
      }
    } catch (err) {
      setError((err as Error).message);
    }
    void load();
  };
  const unpin = async (e: OnYouEntry) => {
    try {
      await call(`${routeBase}/items/${e.item.id}`, 'PATCH', { rank: null });
    } catch (err) {
      setError((err as Error).message);
    }
    void load();
  };

  // Report the map's act and picked step (or the list) as what's open.
  const lastKey = useRef('');
  useEffect(() => {
    if (!data) return;
    const map = mode === 'map' && data.acts.length > 0;
    const a =
      data.acts.find((x) => x.id === actId) ??
      data.acts.find((x) => Object.values(x.nodes).some((n) => n.next === 1)) ??
      data.acts[0];
    const pick =
      a &&
      (a.nodes[picked ?? ''] ??
        Object.values(a.nodes)
          .filter((n) => n.next)
          .sort((x, y) => (x.next ?? 0) - (y.next ?? 0))[0]);
    const key = map ? `map:${a?.id ?? ''}:${pick?.item.id ?? ''}` : 'list';
    if (key === lastKey.current) return;
    lastKey.current = key;
    onViewing(
      map
        ? {
            view: 'map',
            ...(a ? { actId: a.id } : {}),
            ...(pick ? { itemId: pick.item.id, planSlug: pick.planSlug } : {}),
          }
        : { view: 'list' },
    );
  }, [data, mode, actId, picked, onViewing]);

  if (!data) return <p className="plans-hint">{error ?? 'Loading…'}</p>;
  const nothing = !data.next.length && !data.phases.length;
  const showMap = mode === 'map' && data.acts.length > 0;
  // The act with the rank-1 step in it, unless one was picked.
  const shown =
    data.acts.find((a) => a.id === actId) ??
    data.acts.find((a) => Object.values(a.nodes).some((n) => n.next === 1)) ??
    data.acts[0];
  const onMap = new Set(data.acts.flatMap((a) => Object.keys(a.nodes)));
  const node: MapNode | undefined =
    shown &&
    (shown.nodes[picked ?? ''] ??
      Object.values(shown.nodes)
        .filter((n) => n.next)
        .sort((x, y) => (x.next ?? 0) - (y.next ?? 0))[0]);
  const entryOf = (n: MapNode): OnYouEntry =>
    [...data.next, ...data.more, ...data.blocked, ...data.stuck].find(
      (e) => e.item.id === n.item.id,
    ) ?? { ...n, unlocks: 0, link: `/v/plans#slug=${n.planSlug}&item=${n.item.id}` };

  const row = (e: OnYouEntry, i?: number, openFirst = false) => (
    <li key={e.item.id} className="plans-onyou-row">
      <ItemRow
        plan={{ decidesSends: decides }}
        item={e.item}
        events={events[e.planSlug] ?? []}
        act={act}
        defaultOpen={openFirst}
        context={
          <div className="plans-onyou-where">
            in {e.planTitle}
            {e.phaseTitle ? ` · ${e.phaseTitle}` : ''} ·{' '}
            <button
              type="button"
              className="plans-link"
              onClick={() => onOpen(e.planSlug, e.item.id)}
            >
              open in plan
            </button>
          </div>
        }
      />
      <div className="plans-meta">
        {e.item.why && <>{e.item.why} · </>}
        {e.unlocks > 0 && <>unlocks {e.unlocks} · </>}
        {e.stale && <>stale draft · </>}
        {e.waitingOn && (
          <>
            waiting on{' '}
            {e.waitingOn.map((w) => `"${w.title}"${w.owner ? ` (@${w.owner})` : ''}`).join(', ')}
            {' · '}
          </>
        )}
        {e.stuckOn && <>stuck: "{e.stuckOn.title}" was declined · </>}
        {e.item.rankedBy === 'kohl'
          ? 'your order'
          : e.item.rankedBy
            ? `ranked by ${e.item.rankedBy}`
            : 'unranked'}
        {decides && i !== undefined && (
          <span className="plans-onyou-order">
            <button
              type="button"
              className="plans-link"
              aria-label="Move up"
              onClick={() => void move(i, i - 1)}
            >
              ↑
            </button>
            <button
              type="button"
              className="plans-link"
              aria-label="Move down"
              onClick={() => void move(i, i + 1)}
            >
              ↓
            </button>
            {e.item.rankedBy === 'kohl' && (
              <button type="button" className="plans-link" onClick={() => void unpin(e)}>
                let RoboKohl rank it
              </button>
            )}
          </span>
        )}
      </div>
    </li>
  );

  const fold = (label: string, xs: OnYouEntry[], offset?: number) =>
    xs.length > 0 && (
      <details className="plans-onyou-fold">
        <summary>
          {label} ({xs.length})
        </summary>
        <ul>{xs.map((e, k) => row(e, offset === undefined ? undefined : offset + k))}</ul>
      </details>
    );

  return (
    <article className="plans-plan plans-onyou">
      <Pitches routeBase={routeBase} source="/pitches/mine" title="Pitches waiting on you" />
      <div className="plans-plan-top">
        <h2>On you</h2>
        {data.acts.length > 0 && (
          <div className="plans-row">
            <button
              type="button"
              className={mode === 'map' ? 'plans-primary' : 'plans-secondary'}
              onClick={() => setMode('map')}
            >
              Map
            </button>
            <button
              type="button"
              className={mode === 'list' ? 'plans-primary' : 'plans-secondary'}
              onClick={() => setMode('list')}
            >
              List
            </button>
          </div>
        )}
      </div>
      {error && <div className="plans-error">{error}</div>}
      <Waiting data={data} act={act} onOpen={onOpen} onGoal={onGoal} />
      <DashboardLists routeBase={routeBase} onOpen={onIssue} />
      {data.unseen?.length > 0 && (
        <section className="plans-phase">
          <h3>Moved under your yes</h3>
          <ul>
            {data.unseen.map((p) => (
              <li key={p.phase.id} className="plans-onyou-row">
                <button
                  type="button"
                  className="plans-onyou-open"
                  onClick={() => onOpen(p.planSlug)}
                >
                  <span className="plans-item-title">{p.phase.title}</span>
                  <span className="plans-onyou-where">
                    {p.planTitle} · {UNSEEN_LABEL[p.phase.unseen ?? 'changed']}
                  </span>
                </button>
                <button
                  type="button"
                  className="plans-secondary"
                  onClick={() => void act(`/phases/${p.phase.id}/hold`, 'POST', {})}
                >
                  Hold
                </button>
                <button
                  type="button"
                  className="plans-secondary"
                  onClick={() => void act(`/phases/${p.phase.id}/seen`, 'POST')}
                >
                  Seen
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {showMap && shown ? (
        <>
          <ActHeader
            acts={data.acts}
            act={shown}
            onPick={(id) => {
              setActId(id);
              setPicked(null);
            }}
          />
          <div className="plans-map-wrap">
            <ActMap act={shown} picked={node?.item.id ?? null} onPick={setPicked} />
            <aside className="plans-map-panel" aria-label="The step you picked">
              {node ? (
                <ul>{row(entryOf(node), undefined, true)}</ul>
              ) : (
                <p className="plans-hint">Pick a step on the map.</p>
              )}
            </aside>
          </div>
          {data.next.some((e) => !onMap.has(e.item.id)) && (
            <section className="plans-phase">
              <h3>Next, off the map</h3>
              <ul>{data.next.map((e, i) => (onMap.has(e.item.id) ? null : row(e, i, false)))}</ul>
            </section>
          )}
        </>
      ) : (
        <section className="plans-phase">
          <h3>Next</h3>
          {nothing ? (
            <p className="plans-hint">Nothing's waiting on you.</p>
          ) : (
            <ul>{data.next.map((e, i) => row(e, i, true))}</ul>
          )}
        </section>
      )}
      {fold('More on you', data.more, data.next.length)}
      {fold('Waiting on something first', data.blocked)}
      {fold('Stuck behind something declined', data.stuck)}
      {fold('In flight', data.inFlight)}
      {fold('Shipped this week', data.shipped)}
    </article>
  );
}

// ── the map: an act drawn bottom to top, its goal at the top ──────────

const GLYPH: Record<ItemKind, string> = {
  outreach: '✎',
  build: '⚒',
  research: '⌕',
  decision: '⚖',
  ask: '?',
};
const STATE_WORD: Record<MapNode['state'], string> = {
  done: 'done',
  lit: 'next',
  ready: 'ready, not in Next',
  waiting: "someone else's",
  locked: 'waiting on an earlier step',
  stuck: 'stuck behind something declined',
};
const ROW_H = 92;

export function ActHeader({
  acts,
  act,
  onPick,
}: {
  acts: MapAct[];
  act: MapAct;
  onPick: (id: string) => void;
}) {
  const ns = Object.values(act.nodes);
  const count = (st: MapNode['state']) => ns.filter((n) => n.state === st).length;
  const name = (a: MapAct) => a.boss.goal || a.boss.planTitle;
  return (
    <div className="plans-map-head">
      <strong>
        Act {acts.indexOf(act) + 1} · {name(act)}
      </strong>
      <span className="plans-meta">
        {count('done')} walked · {count('lit')} lit · {ns.length - count('done') - count('lit')}{' '}
        ahead
      </span>
      {acts.length > 1 && (
        <select value={act.id} onChange={(e) => onPick(e.target.value)} aria-label="Act">
          {acts.map((a, i) => (
            <option key={a.id} value={a.id}>
              Act {i + 1} · {name(a)}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}

export function ActMap({
  act,
  picked,
  onPick,
}: {
  act: MapAct;
  picked: string | null;
  onPick: (id: string) => void;
}) {
  // Display rows top to bottom: the boss, then the act's rows from the top down.
  const levels = act.rows.length + 1;
  const height = levels * ROW_H;
  const pos = new Map<string, { x: number; y: number }>();
  act.rows.forEach((row, r) =>
    row.forEach((id, i) =>
      pos.set(id, { x: ((i + 1) / (row.length + 1)) * 100, y: (levels - 1 - r + 0.5) * ROW_H }),
    ),
  );
  const boss = { x: 50, y: 0.5 * ROW_H };
  const edges: { from: { x: number; y: number }; to: { x: number; y: number }; cls: string }[] = [];
  for (const [id, n] of Object.entries(act.nodes)) {
    for (const a of n.item.after) {
      const from = pos.get(a);
      const to = pos.get(id);
      if (!from || !to) continue;
      const up = act.nodes[a].state;
      edges.push({
        from,
        to,
        cls: up === 'done' ? 'walked' : n.state === 'stuck' ? 'broken' : 'ahead',
      });
    }
  }
  for (const t of act.tops) {
    const from = pos.get(t);
    if (from) edges.push({ from, to: boss, cls: 'ahead' });
  }

  return (
    <div className="plans-map" style={{ height: height + 24 }}>
      <svg
        className="plans-map-edges"
        viewBox={`0 0 100 ${height}`}
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        {edges.map((e, k) => (
          <line
            key={k}
            x1={e.from.x}
            y1={e.from.y}
            x2={e.to.x}
            y2={e.to.y}
            className={`plans-edge plans-edge-${e.cls}`}
            vectorEffect="non-scaling-stroke"
          />
        ))}
      </svg>
      <div
        className="plans-node plans-node-boss"
        style={{ left: `${boss.x}%`, top: boss.y }}
        title={act.boss.planTitle}
      >
        <span className="plans-node-glyph">♛</span>
        <span className="plans-node-title">{act.boss.goal || act.boss.planTitle}</span>
      </div>
      {[...pos.entries()].map(([id, p]) => {
        const n = act.nodes[id];
        const tip =
          n.state === 'lit'
            ? n.item.why || 'next'
            : n.state === 'waiting'
              ? n.item.outreach?.sendStatus === 'approved'
                ? 'you approved it; waiting to go out'
                : `@${n.item.owner ?? '?'}`
              : STATE_WORD[n.state];
        return (
          <button
            key={id}
            type="button"
            className={`plans-node plans-node-${n.state}${picked === id ? ' plans-node-picked' : ''}`}
            style={{ left: `${p.x}%`, top: p.y }}
            title={`${n.item.title} (${tip})`}
            aria-label={`${n.item.title}, ${STATE_WORD[n.state]}`}
            aria-pressed={picked === id}
            onClick={() => onPick(id)}
          >
            {n.next && <span className="plans-node-rank">{n.next}</span>}
            <span className="plans-node-glyph">
              {n.state === 'done' ? '✓' : n.state === 'stuck' ? '✕' : GLYPH[n.item.kind]}
            </span>
            <span className="plans-node-title">{n.item.title}</span>
          </button>
        );
      })}
    </div>
  );
}

// ── chat: Kohl's DM with an agent, beside what they're both looking at ─

interface ChatMsg {
  message: {
    id: string;
    content: string;
    published: string;
    inReplyTo?: string;
    properties?: { encrypted?: boolean; iv?: string };
  };
  author: { preferredUsername: string; displayName: string | null };
}

/** The host's DM encryption (PluginClientApi.dm): DMs are end to end. */
type DMCrypto = {
  decrypt: (content: string, iv: string, partnerId: string) => Promise<string | null>;
  encrypt: (
    plaintext: string,
    partnerId: string,
  ) => Promise<{ content: string; properties: { encrypted: true; iv: string } }>;
};

const UNREADABLE = "[couldn't read this message]";
const QUEUE_CARD = /^\[queue\] \*\*\d{4}\*\*/;

/** An old [queue] card: its first line, the rest on request (some are 100K+). */
function QueueCard({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const first = text.split('\n')[0];
  return (
    <details onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary className="plans-md" dangerouslySetInnerHTML={{ __html: md(first) }} />
      {open && <div className="plans-md" dangerouslySetInnerHTML={{ __html: md(text) }} />}
    </details>
  );
}

function ChatPane({
  routeBase,
  agent,
  dm: crypto,
}: {
  routeBase: string;
  agent: string;
  dm?: DMCrypto;
}) {
  // Core routes sit beside the plugin's: /api/plugins/plans -> /api.
  const api = routeBase.replace(/\/plugins\/[^/]+$/, '');
  const [dm, setDm] = useState<string | null | undefined>(undefined);
  const [partner, setPartner] = useState<string | null>(null);
  const [msgs, setMsgs] = useState<ChatMsg[]>([]);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void call<{ id: string; participants: { id: string; preferredUsername: string }[] }[]>(
      `${api}/dms`,
    )
      .then((ds) => {
        const isAgent = (p: { preferredUsername: string }) =>
          p.preferredUsername.toLowerCase() === agent;
        const d = ds.find((x) => x.participants.some(isAgent));
        setPartner(d?.participants.find(isAgent)?.id ?? null);
        setDm(d?.id ?? null);
      })
      .catch((e: Error) => setError(e.message));
  }, [api, agent]);

  const load = useCallback(async () => {
    if (!dm) return;
    try {
      const r = await call<{ messages: ChatMsg[] }>(`${api}/dms/${dm}/messages?limit=40`);
      // Never show ciphertext: what can't be decrypted says so.
      const read = await Promise.all(
        r.messages.map(async (m) => {
          const p = m.message.properties;
          if (!p?.encrypted) return m;
          const plain =
            crypto && partner && p.iv
              ? await crypto.decrypt(m.message.content, p.iv, partner)
              : null;
          return { ...m, message: { ...m.message, content: plain ?? UNREADABLE } };
        }),
      );
      setMsgs(read.sort((a, b) => a.message.published.localeCompare(b.message.published)));
    } catch (e) {
      setError((e as Error).message);
    }
  }, [api, dm, crypto, partner]);

  useEffect(() => {
    void load();
    const id = setInterval(() => void load(), 4000);
    return () => clearInterval(id);
  }, [load]);

  const last = msgs.at(-1)?.message.id;
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [last]);

  const send = async () => {
    if (!dm || !text.trim()) return;
    setSending(true);
    try {
      if (!crypto || !partner) throw new Error("can't encrypt this DM here yet");
      await call(`${api}/dms/${dm}/messages`, 'POST', await crypto.encrypt(text.trim(), partner));
      setText('');
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSending(false);
    }
  };

  return (
    <aside className="plans-chat" aria-label={`Chat with @${agent}`}>
      <div className="plans-chat-head">
        <strong>@{agent}</strong>
        <span className="plans-meta">sees what you have open here</span>
      </div>
      {error && <div className="plans-error">{error}</div>}
      {dm === null ? (
        <p className="plans-hint">No DM with @{agent} yet. Start one, then come back.</p>
      ) : (
        <div className="plans-chat-log">
          {msgs.map((m) => (
            <div
              key={m.message.id}
              className={`plans-chat-msg${m.author.preferredUsername.toLowerCase() === agent ? ' plans-chat-them' : ' plans-chat-me'}`}
            >
              {QUEUE_CARD.test(m.message.content) ? (
                <QueueCard text={m.message.content} />
              ) : (
                <div
                  className="plans-md"
                  dangerouslySetInnerHTML={{ __html: md(m.message.content) }}
                />
              )}
            </div>
          ))}
          <div ref={end} />
        </div>
      )}
      <form
        className="plans-chat-form"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <textarea
          rows={3}
          value={text}
          placeholder={`Ask @${agent} about what's open`}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void send();
            }
          }}
          disabled={!dm}
        />
        <button type="submit" className="plans-primary" disabled={!dm || sending || !text.trim()}>
          Send
        </button>
      </form>
    </aside>
  );
}

// ── a new plan ────────────────────────────────────────────────────────

/** A goal's page: what it is, its plans, Kohl's go, and its history. */
function GoalBody({
  routeBase,
  slug,
  onPlan,
  onChanged,
}: {
  routeBase: string;
  slug: string;
  onPlan: (slug: string) => void;
  onChanged: () => void;
}) {
  type GoalPage = Goal & { events: PlanEvent[] };
  const [g, setG] = useState<GoalPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setG(await call<GoalPage>(`${routeBase}/goals/${slug}`));
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [routeBase, slug]);
  useEffect(() => {
    void load();
  }, [load]);
  const act = async (url: string, body?: unknown) => {
    try {
      await call(`${routeBase}${url}`, 'POST', body);
      await load();
      onChanged();
    } catch (err) {
      setError((err as Error).message);
    }
  };
  if (error) return <div className="plans-error">{error}</div>;
  if (!g) return <p className="plans-hint">Loading…</p>;
  const label: Record<GoalStatus, string> = {
    proposed: "waiting on Kohl's go",
    approved: 'go',
    done: 'done',
    dropped: 'dropped',
  };
  return (
    <article className="plans-plan plans-goal">
      <div className="plans-plan-top">
        <h2>{g.title}</h2>
        <span
          className={`plans-chip plans-chip-${g.status === 'approved' ? 'approved' : g.status === 'proposed' ? 'proposed' : 'done'}`}
        >
          Goal · {label[g.status]}
        </span>
        <CopyLink link={g.link} />
      </div>
      <div className="plans-meta">
        carried by {g.owner}
        {g.go ? ` · go from ${g.go.by}, ${new Date(g.go.at).toLocaleString()}` : ''}
      </div>
      {g.canGo && (
        <div className="plans-row">
          {g.status === 'proposed' && (
            <button
              type="button"
              className="plans-approve"
              title="Every plan filed under this goal is approved, now and as it's filed"
              onClick={() => void act(`/goals/${g.slug}/go`)}
            >
              Go
            </button>
          )}
          {g.status === 'approved' && (
            <button
              type="button"
              className="plans-secondary"
              title="Every unfinished plan under it goes back to proposed"
              onClick={() => {
                const reason = window.prompt('Revoke the go? Why (optional):');
                if (reason !== null) void act(`/goals/${g.slug}/revoke`, { reason });
              }}
            >
              Revoke go
            </button>
          )}
        </div>
      )}
      {g.doneMeans && (
        <p>
          <strong>Done means:</strong> {g.doneMeans}
        </p>
      )}
      {g.summary && (
        <div className="plans-md" dangerouslySetInnerHTML={{ __html: md(g.summary) }} />
      )}
      {g.escalation && (
        <section>
          <h3>What still comes to Kohl</h3>
          <div className="plans-md" dangerouslySetInnerHTML={{ __html: md(g.escalation) }} />
        </section>
      )}
      <section>
        <h3>Plans under it</h3>
        {g.plans.length === 0 && <p className="plans-hint">None filed yet.</p>}
        <ul>
          {g.plans.map((p) => (
            <li key={p.slug}>
              <button type="button" className="plans-link" onClick={() => onPlan(p.slug)}>
                {p.title}
              </button>{' '}
              <span className="plans-meta">{p.status}</span>
            </li>
          ))}
        </ul>
      </section>
      <section>
        <h3>History</h3>
        <ul className="plans-events">
          {g.events.map((e) => (
            <li key={e.seq}>
              <span className="plans-meta">{new Date(e.at).toLocaleString()}</span> {e.actor.name}{' '}
              {e.action.replace(/^goal-/, '').replace('-', ' ')}
              {e.detail?.reason ? `: ${String(e.detail.reason)}` : ''}
            </li>
          ))}
        </ul>
      </section>
      <WorkPanel routeBase={routeBase} scope="goal" refId={g.slug} serverId={g.serverId} compact />
    </article>
  );
}

function NewPlan({
  routeBase,
  serverId,
  onCreated,
  onCancel,
}: {
  routeBase: string;
  serverId: string | null;
  onCreated: (slug: string) => void;
  onCancel: () => void;
}) {
  const [servers, setServers] = useState<{ id: string; name: string }[]>([]);
  const [server, setServer] = useState(serverId ?? '');
  const [title, setTitle] = useState('');
  const [goal, setGoal] = useState('');
  const [narrative, setNarrative] = useState('');
  const [needs, setNeeds] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const api = routeBase.replace(/\/plugins\/plans$/, '');
    void call<{ id: string; name: string }[]>(`${api}/servers`).then(
      (list) => {
        setServers(list);
        setServer((s) => s || list[0]?.id || '');
      },
      () => {},
    );
  }, [routeBase]);

  const create = async () => {
    setError(null);
    try {
      const d = await call<PlanDetail>(`${routeBase}/plans`, 'POST', {
        serverId: server,
        title,
        goal,
        narrative,
        needsYesFrom: needs
          .split(/[\s,]+/)
          .map((n) => n.replace(/^@/, '').trim())
          .filter(Boolean),
      });
      onCreated(d.slug);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <section className="plans-form">
      <h2>New plan</h2>
      <label>
        Server
        <select value={server} onChange={(e) => setServer(e.target.value)}>
          {servers.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        Title
        <input value={title} onChange={(e) => setTitle(e.target.value)} />
      </label>
      <label>
        Goal
        <textarea rows={3} value={goal} onChange={(e) => setGoal(e.target.value)} />
      </label>
      <label>
        Sequencing (why this order; markdown)
        <textarea rows={6} value={narrative} onChange={(e) => setNarrative(e.target.value)} />
      </label>
      <label>
        Also needs a yes from (usernames, e.g. cass if it concerns her)
        <input value={needs} onChange={(e) => setNeeds(e.target.value)} placeholder="cass" />
      </label>
      {error && <div className="plans-error">{error}</div>}
      <div className="plans-row">
        <button type="button" className="plans-secondary" onClick={onCancel}>
          Cancel
        </button>
        <button
          type="button"
          className="plans-primary"
          disabled={!title.trim() || !server}
          onClick={() => void create()}
        >
          Create plan
        </button>
      </div>
    </section>
  );
}

// ── a plan ────────────────────────────────────────────────────────────

type Pitch = {
  id: string;
  planSlug: string;
  question: string;
  options: string[];
  recommend: number;
  context: string;
  when: 'drive' | 'now';
  state: 'queued' | 'asked' | 'picked' | 'confirmed' | 'reversed' | 'withdrawn';
  pick: number | null;
  chosen: string | null;
  from: { id: string; name: string };
  to: string;
  forYou: boolean;
  answeredVia: string | null;
  reverseReason: string | null;
  createdAt: string;
};

/**
 * Pitches (a session asking Kohl to pick): the same answers the car takes,
 * as buttons. A pick is read back and needs a yes; a confirmed pick can be
 * reversed here. `source` is /plans/:slug/pitches or /pitches/mine.
 */
function Pitches({
  routeBase,
  source,
  title,
}: {
  routeBase: string;
  source: string;
  title: string;
}) {
  const [list, setList] = useState<Pitch[]>([]);
  const [said, setSaid] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setList(await call<Pitch[]>(`${routeBase}${source}`));
    } catch {
      setList([]);
    }
  }, [routeBase, source]);
  useEffect(() => {
    void load();
    const id = setInterval(() => void load(), 15_000);
    return () => clearInterval(id);
  }, [load]);

  const answer = async (p: Pitch, body: Record<string, unknown>, path = 'answer') => {
    try {
      const r = await call<{ say?: string } & Partial<Pitch>>(
        `${routeBase}/pitches/${p.id}/${path}`,
        'POST',
        body,
      );
      if (r.say) setSaid((m) => ({ ...m, [p.id]: r.say as string }));
      setError(null);
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  if (!list.length) return null;
  return (
    <section className="plans-phase plans-pitches">
      <h3>{title}</h3>
      {error && <p className="plans-error">{error}</p>}
      {list.map((p) => {
        const mine = p.forYou;
        const open = p.state === 'queued' || p.state === 'asked';
        return (
          <div key={p.id} className="plans-item plans-pitch">
            <div className="plans-meta">
              {p.from.name} asks · {p.state}
              {p.when === 'drive' && open ? ' · waits for a drive' : ''}
              {p.answeredVia ? ` · answered via ${p.answeredVia}` : ''}
            </div>
            <p>
              <strong>{p.question}</strong>
            </p>
            {p.context && <p className="plans-hint">{p.context}</p>}
            <ol>
              {p.options.map((o, i) => (
                <li key={o}>
                  {o}
                  {i + 1 === p.recommend ? ' (recommended)' : ''}
                  {p.pick === i + 1 ? ' ← picked' : ''}
                  {mine && (open || p.state === 'picked') && p.pick !== i + 1 && (
                    <button
                      type="button"
                      className="plans-secondary"
                      onClick={() => void answer(p, { pick: i + 1 })}
                    >
                      Pick
                    </button>
                  )}
                </li>
              ))}
            </ol>
            {said[p.id] && <p className="plans-hint">{said[p.id]}</p>}
            {mine && p.state === 'picked' && (
              <div className="plans-row">
                <button
                  type="button"
                  className="plans-primary"
                  onClick={() => void answer(p, { yes: true })}
                >
                  Yes, go with {p.pick}
                </button>
                <button
                  type="button"
                  className="plans-secondary"
                  onClick={() => void answer(p, { no: true })}
                >
                  No
                </button>
              </div>
            )}
            {mine && (open || p.state === 'picked') && (
              <button
                type="button"
                className="plans-link"
                onClick={() => void answer(p, { later: true })}
              >
                Later
              </button>
            )}
            {p.state === 'confirmed' && (
              <div className="plans-row">
                <span>Going with: {p.chosen}</span>
                {mine && (
                  <button
                    type="button"
                    className="plans-secondary"
                    onClick={() => {
                      const reason = window.prompt('Reverse this pick? Why (optional):');
                      if (reason !== null) void answer(p, { reason }, 'reverse');
                    }}
                  >
                    Reverse
                  </button>
                )}
              </div>
            )}
            {p.state === 'reversed' && (
              <p className="plans-hint">
                Reversed{p.reverseReason ? `: ${p.reverseReason}` : ''}. The session sees it.
              </p>
            )}
          </div>
        );
      })}
    </section>
  );
}

type Act = (url: string, method: string, body?: unknown) => Promise<boolean>;

function PlanBody({
  plan,
  events,
  act,
  routeBase,
  phaseFocus = null,
  onGoal,
}: {
  plan: PlanDetail;
  events: PlanEvent[];
  act: Act;
  routeBase: string;
  phaseFocus?: string | null;
  onGoal?: (slug: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  // A link to a phase lands on it.
  const phasesLoaded = plan.phases.length;
  useEffect(() => {
    if (!phaseFocus) return;
    document.getElementById(`plans-phase-${phaseFocus}`)?.scrollIntoView({ block: 'start' });
  }, [phaseFocus, plan.slug, phasesLoaded]);
  const [goal, setGoal] = useState(plan.goal);
  const [narrative, setNarrative] = useState(plan.narrative);
  const [newPhase, setNewPhase] = useState('');
  const loose = plan.items.filter((i) => !i.phaseId);

  useEffect(() => {
    if (!editing) {
      setGoal(plan.goal);
      setNarrative(plan.narrative);
    }
  }, [plan, editing]);

  return (
    <article className="plans-plan">
      <div className="plans-plan-top">
        <h2>{plan.title}</h2>
        <CopyLink link={plan.link} />
        <select
          aria-label="Plan status"
          value={plan.status}
          onChange={(e) => void act(`/plans/${plan.slug}`, 'PATCH', { status: e.target.value })}
        >
          {['draft', 'active', 'done', 'archived'].map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
      </div>
      <div className="plans-meta">
        by {plan.createdBy.name} · approves: {plan.approvers.join(', ') || 'the server owner'}
        {plan.silenceHours !== null &&
          ` · silence approves a proposed phase after ${plan.silenceHours}h unless it's held`}
      </div>
      {plan.underGoal && (
        <div className="plans-meta">
          Under goal{' '}
          <button
            type="button"
            className="plans-link"
            onClick={() => plan.underGoal && onGoal?.(plan.underGoal.slug)}
          >
            “{plan.underGoal.title}”
          </button>{' '}
          ({plan.underGoal.owner}):{' '}
          {plan.underGoal.status === 'approved'
            ? "it has Kohl's go, so this plan's phases are approved as they're filed"
            : plan.underGoal.status === 'proposed'
              ? "waiting on Kohl's go for the goal"
              : plan.underGoal.status}
          .
        </div>
      )}
      <WorkPanel
        routeBase={routeBase}
        scope="plan"
        refId={plan.slug}
        serverId={plan.serverId}
        compact
      />
      <div className="plans-row" hidden={!!plan.underGoal}>
        {plan.approvedWhole ? (
          <span className="plans-meta">
            Whole plan approved ({plan.wholeYes.map((y) => y.name).join(', ')}): every phase, now
            and later, unless held.
          </span>
        ) : (
          plan.wholeYes.length > 0 && (
            <span className="plans-meta">
              Yes to the whole plan from {plan.wholeYes.map((y) => y.name).join(', ')}.
            </span>
          )
        )}
        {plan.canApprove &&
          !plan.wholeYes.some((y) => y.name.toLowerCase() === plan.you.toLowerCase()) && (
            <button
              type="button"
              className="plans-approve"
              title="Approves every phase of this plan, now and later; hold any one to stop it"
              onClick={() => void act(`/plans/${plan.slug}/approve`, 'POST')}
            >
              Approve plan
            </button>
          )}
        {plan.canApprove &&
          plan.wholeYes.some((y) => y.name.toLowerCase() === plan.you.toLowerCase()) && (
            <button
              type="button"
              className="plans-secondary"
              title="Every unfinished approved phase goes back to proposed"
              onClick={() => void act(`/plans/${plan.slug}/revoke`, 'POST', {})}
            >
              Revoke plan approval
            </button>
          )}
      </div>

      {editing ? (
        <section className="plans-form">
          <label>
            Goal
            <textarea rows={3} value={goal} onChange={(e) => setGoal(e.target.value)} />
          </label>
          <label>
            Sequencing
            <textarea rows={8} value={narrative} onChange={(e) => setNarrative(e.target.value)} />
          </label>
          <div className="plans-row">
            <button type="button" className="plans-secondary" onClick={() => setEditing(false)}>
              Cancel
            </button>
            <button
              type="button"
              className="plans-primary"
              onClick={async () => {
                if (await act(`/plans/${plan.slug}`, 'PATCH', { goal, narrative }))
                  setEditing(false);
              }}
            >
              Save
            </button>
          </div>
        </section>
      ) : (
        <section className="plans-goal">
          {plan.goal && <p className="plans-goal-text">{plan.goal}</p>}
          {plan.narrative && (
            <div className="plans-md" dangerouslySetInnerHTML={{ __html: md(plan.narrative) }} />
          )}
          <button type="button" className="plans-link" onClick={() => setEditing(true)}>
            Edit goal and sequencing
          </button>
        </section>
      )}

      <Pitches routeBase={routeBase} source={`/plans/${plan.slug}/pitches`} title="Pitches" />

      {plan.phases.map((f) => (
        <PhaseCard
          key={f.id}
          plan={plan}
          phase={f}
          items={plan.items.filter((i) => i.phaseId === f.id)}
          events={events}
          act={act}
          focused={f.id === phaseFocus}
        />
      ))}

      {loose.length > 0 && (
        <section className="plans-phase">
          <h3>Not in a phase</h3>
          {loose.map((i) => (
            <ItemRow key={i.id} plan={plan} item={i} events={events} act={act} />
          ))}
        </section>
      )}

      <div className="plans-row plans-add">
        <input
          placeholder="New phase title"
          value={newPhase}
          onChange={(e) => setNewPhase(e.target.value)}
        />
        <button
          type="button"
          className="plans-secondary"
          disabled={!newPhase.trim()}
          onClick={async () => {
            if (await act(`/plans/${plan.slug}/phases`, 'POST', { title: newPhase }))
              setNewPhase('');
          }}
        >
          Add phase
        </button>
      </div>
    </article>
  );
}

function PhaseCard({
  plan,
  phase,
  items,
  events,
  act,
  focused,
}: {
  plan: PlanDetail;
  phase: PlanPhase;
  items: PlanItem[];
  events: PlanEvent[];
  act: Act;
  focused?: boolean;
}) {
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState('');
  const [adding, setAdding] = useState(false);
  const [kind, setKind] = useState<ItemKind>('build');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [owner, setOwner] = useState('');
  const youSaid = !phase.awaiting.some((n) => n.toLowerCase() === plan.you.toLowerCase());
  const canSay = plan.canApprove && phase.status === 'proposed';
  // Phase approval never stacks on a send approval (RoboKohl's rule 1): say so.
  const drafts = items.filter((i) => i.kind === 'outreach').length;

  return (
    <section
      id={`plans-phase-${phase.id}`}
      className={`plans-phase plans-phase-${phase.status}${focused ? ' plans-focused' : ''}`}
    >
      <div className="plans-phase-top">
        <h3>
          <span className="plans-phase-n">Phase {phase.position + 1}</span> {phase.title}
        </h3>
        <span className={`plans-chip plans-chip-${phase.status}`}>{PHASE_LABEL[phase.status]}</span>
        <CopyLink link={phase.link} />
      </div>
      {phase.goal && <p className="plans-phase-goal">{phase.goal}</p>}
      {phase.holdingPen && (
        <div className="plans-meta">
          A holding pen, not a step: each draft here gets its own yes. Open one to approve it.
        </div>
      )}
      {(phase.needsYesFrom !== null || plan.decidesSends) && (
        <div className="plans-meta">
          Needs a yes from {phase.approvers.join(', ')}
          {phase.needsYesFrom !== null ? ' (set for this phase)' : ''}
          {plan.decidesSends && (
            <>
              {' '}
              <button
                type="button"
                className="plans-link"
                title="Who besides you must say yes to this phase; leave blank to use the plan's list"
                onClick={() => {
                  const cur = (phase.needsYesFrom ?? plan.needsYesFrom).join(', ');
                  const v = window.prompt(
                    "Who else must say yes to this phase? Comma-separated usernames. Type 'plan' to use the plan's list; leave empty for nobody but you.",
                    cur,
                  );
                  if (v === null) return;
                  const t = v.trim();
                  void act(`/phases/${phase.id}/approvers`, 'PUT', {
                    needsYesFrom:
                      t.toLowerCase() === 'plan'
                        ? null
                        : t
                            .split(',')
                            .map((x) => x.trim().replace(/^@/, ''))
                            .filter(Boolean),
                  });
                }}
              >
                Change
              </button>
            </>
          )}
        </div>
      )}
      {phase.hold && (
        <div className="plans-declined">
          Held by {phase.hold.by}
          {phase.hold.reason ? `: ${phase.hold.reason}` : ''}. It stays proposed until lifted.
        </div>
      )}
      {(phase.status === 'approved' || phase.status === 'done') &&
        phase.approvals.some((a) => a.how !== 'click') && (
          <div className="plans-meta">
            Approved{' '}
            {phase.approvals.some((a) => a.how === 'silence')
              ? `by silence (${phase.approvals.map((a) => a.name).join(', ')} could hold it)`
              : phase.approvals.some((a) => a.how === 'goal')
                ? `under goal “${plan.underGoal?.title ?? ''}” (${plan.underGoal?.owner ?? ''})`
                : `under the whole plan's yes (${phase.approvals.map((a) => a.name).join(', ')})`}
            {phase.unseen ? ` · ${UNSEEN_LABEL[phase.unseen]}` : ''}.
          </div>
        )}
      {phase.status === 'proposed' && !phase.holdingPen && (
        <div className="plans-meta">
          {phase.approvals.length > 0 &&
            `Yes from ${phase.approvals.map((a) => a.name).join(', ')}. `}
          Waiting on {phase.awaiting.join(', ') || 'nobody'}.
          {drafts > 0 &&
            ` Approving it approves its build work only; ${
              drafts === 1
                ? 'the outreach draft in it still needs'
                : `its ${drafts} outreach drafts each still need`
            } its own yes before anything is sent.`}
        </div>
      )}
      {phase.status === 'declined' && phase.declineReason && (
        <div className="plans-declined">Declined: {phase.declineReason}</div>
      )}

      {items.map((i) => (
        <ItemRow key={i.id} plan={plan} item={i} events={events} act={act} />
      ))}

      {adding ? (
        <div className="plans-form plans-item-form">
          <div className="plans-row">
            <select
              value={kind}
              onChange={(e) => setKind(e.target.value as ItemKind)}
              aria-label="Kind"
            >
              {KINDS.map((k) => (
                <option key={k} value={k}>
                  {k}
                </option>
              ))}
            </select>
            <input placeholder="Title" value={title} onChange={(e) => setTitle(e.target.value)} />
            <input
              placeholder="Owner (username)"
              value={owner}
              onChange={(e) => setOwner(e.target.value)}
            />
          </div>
          <textarea
            rows={3}
            placeholder="Details (markdown)"
            value={body}
            onChange={(e) => setBody(e.target.value)}
          />
          {phase.status === 'approved' && (
            <div className="plans-warn">
              This phase is approved; adding an item sends it back for approval.
            </div>
          )}
          <div className="plans-row">
            <button type="button" className="plans-secondary" onClick={() => setAdding(false)}>
              Cancel
            </button>
            <button
              type="button"
              className="plans-primary"
              disabled={!title.trim()}
              onClick={async () => {
                const ok = await act(`/plans/${plan.slug}/items`, 'POST', {
                  phaseId: phase.id,
                  kind,
                  title,
                  body,
                  owner: owner.replace(/^@/, '') || undefined,
                });
                if (ok) {
                  setAdding(false);
                  setTitle('');
                  setBody('');
                  setOwner('');
                }
              }}
            >
              Add item
            </button>
          </div>
        </div>
      ) : (
        <button type="button" className="plans-link" onClick={() => setAdding(true)}>
          + Add item
        </button>
      )}

      {declining && (
        <div className="plans-form">
          <textarea
            rows={2}
            placeholder="Why not? (required)"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          <div className="plans-row">
            <button type="button" className="plans-secondary" onClick={() => setDeclining(false)}>
              Cancel
            </button>
            <button
              type="button"
              className="plans-danger"
              disabled={!reason.trim()}
              onClick={async () => {
                if (await act(`/phases/${phase.id}/decline`, 'POST', { reason })) {
                  setDeclining(false);
                  setReason('');
                }
              }}
            >
              Decline phase
            </button>
          </div>
        </div>
      )}

      <div className="plans-row plans-phase-actions" hidden={phase.holdingPen}>
        {(phase.status === 'draft' || phase.status === 'declined') && (
          <button
            type="button"
            className="plans-secondary"
            onClick={() => void act(`/phases/${phase.id}/propose`, 'POST')}
          >
            Propose for approval
          </button>
        )}
        {canSay && !youSaid && (
          <>
            <button
              type="button"
              className="plans-approve"
              onClick={() => void act(`/phases/${phase.id}/approve`, 'POST')}
            >
              Approve phase
            </button>
            <button type="button" className="plans-danger" onClick={() => setDeclining(true)}>
              Decline
            </button>
          </>
        )}
        {phase.status === 'approved' && (
          <button
            type="button"
            className="plans-secondary"
            onClick={() => void act(`/phases/${phase.id}/done`, 'POST', {})}
          >
            Mark phase done
          </button>
        )}
        {plan.canApprove &&
          !phase.hold &&
          ['draft', 'proposed', 'approved'].includes(phase.status) && (
            <button
              type="button"
              className="plans-secondary"
              title="A veto: it stays proposed, whatever else says yes, until you lift it"
              onClick={() => {
                const reason = window.prompt('Hold this phase? Why (optional):');
                if (reason !== null) void act(`/phases/${phase.id}/hold`, 'POST', { reason });
              }}
            >
              Hold
            </button>
          )}
        {phase.hold &&
          (phase.hold.by.toLowerCase() === plan.you.toLowerCase() || plan.decidesSends) && (
            <button
              type="button"
              className="plans-secondary"
              onClick={() => void act(`/phases/${phase.id}/lift`, 'POST')}
            >
              Lift hold
            </button>
          )}
        {plan.canApprove && (phase.status === 'approved' || phase.status === 'done') && (
          <button
            type="button"
            className="plans-secondary"
            title="Back to proposed: its approvals are cleared and it needs a fresh yes"
            onClick={() => void act(`/phases/${phase.id}/reopen`, 'POST', {})}
          >
            Reopen
          </button>
        )}
      </div>
    </section>
  );
}

function ItemRow({
  plan,
  item,
  events,
  act,
  defaultOpen = false,
  context,
}: {
  plan: Pick<PlanDetail, 'decidesSends'>;
  item: PlanItem;
  events: PlanEvent[];
  act: Act;
  defaultOpen?: boolean;
  /** Where it lives, when shown outside its plan (On you). */
  context?: ReactNode;
}) {
  const focus = useContext(FocusItem);
  const focused = focus === item.id;
  const [open, setOpen] = useState(defaultOpen || focused);
  const ref = useRef<HTMLDivElement>(null);
  const openedItem = useContext(OpenedItem);
  useEffect(() => {
    if (!focused) return;
    setOpen(true);
    ref.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [focused]);
  const [finishing, setFinishing] = useState(false);
  const [resolution, setResolution] = useState('');
  const o = item.outreach;
  return (
    <div
      ref={ref}
      className={`plans-item plans-item-${item.status}${focused ? ' plans-item-focus' : ''}`}
    >
      <button
        type="button"
        className="plans-item-head"
        onClick={() => {
          if (!open) openedItem(item.id);
          setOpen((o) => !o);
        }}
        aria-expanded={open}
      >
        {item.key && <span className="plans-key">{item.key}</span>}
        <span className={`plans-kind plans-kind-${item.kind}`}>{item.kind}</span>
        <span className="plans-item-title">{item.title}</span>
        {item.labels.map((l) => (
          <span key={l} className="plans-label">
            {l}
          </span>
        ))}
        {item.owner && <span className="plans-item-owner">@{item.owner}</span>}
        <span className="plans-item-status">
          {o ? SEND_LABEL[o.sendStatus] : item.status.replace('_', ' ')}
        </span>
      </button>
      {open && (
        <div className="plans-item-body">
          {o ? (
            <SendPanel plan={plan} item={item} outreach={o} events={events} act={act} />
          ) : (
            item.body && (
              <div className="plans-md" dangerouslySetInnerHTML={{ __html: md(item.body) }} />
            )
          )}
          {item.resolution && (
            <div className="plans-resolution">
              <strong>Resolution:</strong> {item.resolution}
            </div>
          )}
          {context}
          <div className="plans-meta">added by {item.createdBy.name}</div>
          {o ? null : finishing ? (
            <div className="plans-form">
              <textarea
                rows={2}
                placeholder="What shipped (commits, links)"
                value={resolution}
                onChange={(e) => setResolution(e.target.value)}
              />
              <div className="plans-row">
                <button
                  type="button"
                  className="plans-secondary"
                  onClick={() => setFinishing(false)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="plans-primary"
                  disabled={!resolution.trim()}
                  onClick={async () => {
                    if (
                      await act(`/items/${item.id}/status`, 'POST', { status: 'done', resolution })
                    ) {
                      setFinishing(false);
                    }
                  }}
                >
                  Done
                </button>
              </div>
            </div>
          ) : (
            <div className="plans-row">
              {item.status === 'open' && (
                <button
                  type="button"
                  className="plans-secondary"
                  onClick={() =>
                    void act(`/items/${item.id}/status`, 'POST', { status: 'in_progress' })
                  }
                >
                  Start
                </button>
              )}
              {(item.status === 'open' || item.status === 'in_progress') && (
                <>
                  <button
                    type="button"
                    className="plans-secondary"
                    onClick={() => setFinishing(true)}
                  >
                    Mark done
                  </button>
                  <button
                    type="button"
                    className="plans-secondary"
                    onClick={() =>
                      void act(`/items/${item.id}/status`, 'POST', { status: 'declined' })
                    }
                  >
                    Decline
                  </button>
                </>
              )}
              {(item.status === 'done' || item.status === 'declined') && (
                <button
                  type="button"
                  className="plans-secondary"
                  onClick={() => void act(`/items/${item.id}/status`, 'POST', { status: 'open' })}
                >
                  Reopen
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ── outreach: Kohl's yes on one draft ─────────────────────────────────

const SEND_LABEL: Record<NonNullable<PlanItem['outreach']>['sendStatus'], string> = {
  pending: 'waiting on Kohl',
  edited: 'edited, waiting on Kohl',
  approved: 'approved to send',
  vetoed: 'vetoed',
  sent: 'sent',
};

/** Where an outreach draft's approval stands, in words. */
function approvalLine(o: NonNullable<PlanItem['outreach']>, mine: PlanEvent[]): string {
  if (o.sendStatus === 'sent') return `rev ${o.rev}, sent`;
  if (o.sendStatus === 'vetoed') return `rev ${o.rev}, vetoed`;
  if (o.approvedRev === o.rev) return `rev ${o.rev}, approved to send`;
  const last = [...mine].reverse().find((e) => e.action === 'send-approve');
  if (last && Number(last.detail.rev) !== o.rev) {
    return `rev ${o.rev}, not approved; rev ${String(last.detail.rev)} was, before it changed`;
  }
  if (mine.some((e) => e.action === 'history-approved')) {
    return `rev ${o.rev}, not approved here; the queue's approval didn't carry over`;
  }
  return `rev ${o.rev}, not approved`;
}

function SendPanel({
  plan,
  item,
  outreach: o,
  events,
  act,
}: {
  plan: Pick<PlanDetail, 'decidesSends'>;
  item: PlanItem;
  outreach: NonNullable<PlanItem['outreach']>;
  events: PlanEvent[];
  act: Act;
}) {
  const [mode, setMode] = useState<null | 'hold' | 'veto' | 'sent'>(null);
  const [note, setNote] = useState('');
  const mine = events.filter((e) => e.itemId === item.id);
  const lastDecision = [...mine].reverse().find((e) => e.action.startsWith('send-'));
  const send = async (body: Record<string, unknown>) => {
    if (await act(`/items/${item.id}/send`, 'POST', body)) {
      setMode(null);
      setNote('');
    }
  };
  const done = o.sendStatus === 'sent' || o.sendStatus === 'vetoed';
  const approved = o.approvedRev === o.rev && o.sendStatus === 'approved';

  return (
    <div className="plans-send">
      <div className="plans-meta">
        {o.ref && <>#{o.ref} · </>}to {o.to || '?'} · room {o.room || '?'} ·{' '}
        <strong>{approvalLine(o, mine)}</strong>
        {lastDecision?.action === 'send-hold' && (
          <> · held{lastDecision.detail.note ? `: ${lastDecision.detail.note as string}` : ''}</>
        )}
      </div>
      <pre className="plans-draft">{item.body.replace(/^\n+/, '')}</pre>

      {plan.decidesSends && !done && mode === null && (
        <div className="plans-row">
          {!approved && (
            <button
              type="button"
              className="plans-approve"
              onClick={() => void send({ action: 'approve', rev: o.rev })}
            >
              Approve rev {o.rev}
            </button>
          )}
          <button type="button" className="plans-secondary" onClick={() => setMode('hold')}>
            Hold
          </button>
          <button type="button" className="plans-danger" onClick={() => setMode('veto')}>
            Veto
          </button>
          <button type="button" className="plans-secondary" onClick={() => setMode('sent')}>
            Mark sent
          </button>
        </div>
      )}
      {mode === 'hold' || mode === 'veto' ? (
        <div className="plans-form">
          <textarea
            rows={2}
            placeholder={
              mode === 'veto' ? 'Why not? (required)' : 'Note (optional): not now because…'
            }
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <div className="plans-row">
            <button type="button" className="plans-secondary" onClick={() => setMode(null)}>
              Cancel
            </button>
            {mode === 'hold' ? (
              <button
                type="button"
                className="plans-primary"
                onClick={() =>
                  void send({ action: 'hold', ...(note.trim() ? { note: note.trim() } : {}) })
                }
              >
                Hold it
              </button>
            ) : (
              <button
                type="button"
                className="plans-danger"
                disabled={!note.trim()}
                onClick={() => void send({ action: 'veto', reason: note.trim() })}
              >
                Veto
              </button>
            )}
          </div>
        </div>
      ) : null}
      {mode === 'sent' && (
        <div className="plans-form">
          <div className="plans-warn">
            {approved
              ? `Mark rev ${o.rev} as sent?`
              : `Rev ${o.rev} isn't approved here, so this records it as sent outside the queue.`}
          </div>
          <div className="plans-row">
            <button type="button" className="plans-secondary" onClick={() => setMode(null)}>
              Cancel
            </button>
            <button
              type="button"
              className="plans-primary"
              onClick={() => void send({ action: 'sent' })}
            >
              It went out
            </button>
          </div>
        </div>
      )}
      {!plan.decidesSends && !done && (
        <div className="plans-meta">Only Kohl, from Kohl's own account, approves a send.</div>
      )}
    </div>
  );
}

// ── discussion and history ────────────────────────────────────────────

export function describe(e: PlanEvent, plan: PlanDetail): string {
  const d = e.detail as Record<string, unknown>;
  const item = plan.items.find((i) => i.id === e.itemId)?.title;
  const phase = plan.phases.find((f) => f.id === e.phaseId)?.title;
  switch (e.action) {
    case 'plan-created':
      return 'started the plan';
    case 'plan-edited':
      return `edited the plan (${Object.keys((d.changes as object) ?? {}).join(', ')})`;
    case 'phase-added':
      return `added phase "${d.title as string}"`;
    case 'phase-edited':
      return `edited phase "${phase ?? ''}"`;
    case 'phase-proposed':
      return `proposed "${phase ?? ''}" for approval`;
    case 'phase-yes':
      return `said yes to "${phase ?? ''}"`;
    case 'phase-approved':
      return d.how === 'silence' || d.how === 'goal'
        ? `"${phase ?? ''}" ${(d.note as string) ?? `approved by ${d.how as string}`}`
        : d.how === 'whole'
          ? `"${phase ?? ''}" is approved under the whole plan's yes`
          : `"${phase ?? ''}" is approved`;
    case 'phase-declined':
      return `declined "${phase ?? ''}": ${d.reason as string}`;
    case 'phase-done':
      return `marked "${phase ?? ''}" done`;
    case 'phase-reopened':
      return `reopened "${phase ?? ''}" (was ${d.from as string}); it needs a fresh yes`;
    case 'goal-go':
      return `goal "${d.title as string}" got its go: this plan is approved under it`;
    case 'goal-approval-void':
      return `${d.why as string}: ${String(d.phases)} phases back to proposed`;
    case 'phase-approvers': {
      const r = (d.removed as string[]) ?? [];
      const a = (d.added as string[]) ?? [];
      return `set who must say yes to "${phase ?? ''}": ${((d.approvers as string[]) ?? []).join(', ')}${r.length ? ` (took off ${r.join(', ')})` : ''}${a.length ? ` (added ${a.join(', ')})` : ''}`;
    }
    case 'plan-yes':
      return 'said yes to the whole plan';
    case 'plan-approved':
      return 'the whole plan is approved: every phase, now and later';
    case 'plan-revoked':
      return `revoked the plan's approval (${String(d.phases)} phases back to proposed)${d.reason ? `: ${d.reason as string}` : ''}`;
    case 'phase-held':
      return `held "${phase ?? ''}"${d.reason ? `: ${d.reason as string}` : ''}`;
    case 'phase-lifted':
      return `lifted the hold on "${phase ?? ''}"`;
    case 'changed-under-yes':
      return `"${phase ?? ''}" changed under the whole plan's yes; it stays approved`;
    case 'approval-void':
      return `"${phase ?? ''}" changed after approval, so it needs approval again`;
    case 'item-added':
      return `added ${d.kind as string} item "${d.title as string}"`;
    case 'item-edited':
      return `edited "${item ?? ''}" (${Object.keys((d.changes as object) ?? {}).join(', ')})`;
    case 'item-status':
      return `moved "${item ?? ''}" to ${String(d.after).replace('_', ' ')}${d.resolution ? `: ${d.resolution as string}` : ''}`;
    case 'item-ordered':
      return `reordered "${item ?? ''}" (${Object.keys((d.changes as object) ?? {}).join(', ')})`;
    case 'send-approve':
      return `approved "${item ?? ''}" to send (rev ${String(d.rev)})`;
    case 'send-veto':
      return `vetoed "${item ?? ''}": ${String(d.reason ?? '')}`;
    case 'send-hold':
      return `held "${item ?? ''}" (rev ${String(d.rev)})${d.note ? `: ${d.note as string}` : ''}`;
    case 'send-sent':
      return `marked "${item ?? ''}" sent${d.outsideQueue ? ' (outside the queue)' : ''}`;
    case 'send-executed':
      return `carried out "${item ?? ''}" as approved (rev ${String(d.rev)}): ${String((d.receipt as { where?: string })?.where ?? '')} ${String((d.receipt as { ref?: string })?.ref ?? '')}`;
    case 'send-approval-void':
      return `"${item ?? ''}" changed after its send approval, so it needs a new yes`;
    case 'pitch-queued':
      return `pitched "${String(d.question)}"`;
    case 'pitch-asked':
      return 'was asked a pitch';
    case 'pitch-picked':
      return `picked "${String(d.option)}" (waiting for a yes)`;
    case 'pitch-unpicked':
      return 'took back a pick';
    case 'pitch-later':
      return `put "${String(d.question)}" off till later`;
    case 'pitch-confirmed':
      return `decided "${String(d.question)}": ${String(d.option)}`;
    case 'pitch-reversed':
      return `reversed the pick on "${String(d.question)}"${d.reason ? `: ${String(d.reason)}` : ''}`;
    case 'pitch-withdrawn':
      return 'withdrew a pitch';
    case 'outreach-revised':
      return `revised "${item ?? ''}" (rev ${String(d.rev ?? '')})`;
    default:
      return e.action;
  }
}

function History({
  plan,
  events,
  act,
  Thread,
  actor,
}: {
  plan: PlanDetail;
  events: PlanEvent[];
  act: Act;
  Thread?: ThreadComponent;
  actor?: unknown;
}) {
  const [text, setText] = useState('');
  const [tab, setTab] = useState<'talk' | 'all'>('talk');
  // With the host's thread (61201de1) the discussion is the plan's own thread;
  // comments from before it (not posted there) show above it as earlier discussion.
  const threaded = !!Thread && !!actor;
  const shown = useMemo(
    () =>
      tab === 'talk'
        ? events.filter(
            (e) =>
              e.action === 'comment' &&
              !(threaded && (e.detail as { threaded?: boolean }).threaded),
          )
        : events,
    [events, tab, threaded],
  );
  return (
    <aside className="plans-history" aria-label="Discussion and history">
      <div className="plans-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'talk'}
          onClick={() => setTab('talk')}
        >
          Discussion
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'all'}
          onClick={() => setTab('all')}
        >
          Everything ({events.length})
        </button>
      </div>
      {threaded && tab === 'talk' && shown.length > 0 && (
        <div className="plans-hint">Earlier discussion</div>
      )}
      <ol className="plans-events">
        {shown.length === 0 && !(threaded && tab === 'talk') && (
          <li className="plans-hint">Nothing yet.</li>
        )}
        {shown.map((e) =>
          e.action === 'comment' ? (
            <li key={e.seq} className="plans-comment">
              <span className="plans-who">
                @{e.actor.name}{' '}
                <span className="plans-when">{new Date(e.at).toLocaleString()}</span>
              </span>
              <div
                className="plans-md"
                dangerouslySetInnerHTML={{
                  __html: md(String((e.detail as { body?: string }).body ?? '')),
                }}
              />
            </li>
          ) : (
            <li key={e.seq} className="plans-event">
              <span className="plans-who">@{e.actor.name}</span> {describe(e, plan)}
              <span className="plans-when">
                {' '}
                · {e.surface} · {new Date(e.at).toLocaleString()}
              </span>
            </li>
          ),
        )}
      </ol>
      {threaded && tab === 'talk' ? (
        <div className="plans-thread">
          {createElement(Thread as never, {
            key: plan.slug,
            serverId: plan.serverId,
            kind: 'plan',
            slug: plan.slug,
            actor,
          })}
        </div>
      ) : (
        <div className="plans-compose">
          <textarea
            rows={3}
            placeholder="Say something about this plan"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={async (e) => {
              if (e.key === 'Enter' && !e.shiftKey && text.trim()) {
                e.preventDefault();
                if (await act(`/plans/${plan.slug}/comments`, 'POST', { body: text.trim() }))
                  setText('');
              }
            }}
          />
          <button
            type="button"
            className="plans-primary"
            disabled={!text.trim()}
            onClick={async () => {
              if (await act(`/plans/${plan.slug}/comments`, 'POST', { body: text.trim() }))
                setText('');
            }}
          >
            Send
          </button>
        </div>
      )}
    </aside>
  );
}

// ── [[plan:slug]] embeds ──────────────────────────────────────────────

function usePlan(slug: string, routeBase: string) {
  const [plan, setPlan] = useState<PlanDetail | null | 'missing'>(null);
  useEffect(() => {
    let live = true;
    const load = () =>
      call<PlanDetail>(`${routeBase}/plans/${encodeURIComponent(slug)}`).then(
        (d) => live && setPlan(d),
        () => live && setPlan((p) => (p && p !== 'missing' ? p : 'missing')),
      );
    void load();
    // A meeting's working draft changes while people talk: keep up.
    const id = setInterval(() => void load(), 15_000);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, [slug, routeBase]);
  return plan;
}

function progress(plan: PlanDetail): string {
  const live = plan.phases.filter((f) => f.status !== 'declined');
  const ok = live.filter((f) => f.status === 'approved' || f.status === 'done').length;
  return `${ok} of ${live.length} phase${live.length === 1 ? '' : 's'} approved`;
}

function waitingOnYou(plan: PlanDetail): number {
  return plan.phases.filter((f) =>
    f.awaiting.some((n) => n.toLowerCase() === plan.you.toLowerCase()),
  ).length;
}

/** The card in a message: the plan's title, how far approval has got, and
 *  whether it's waiting on you. Click to open it. */
export function PlanInline(props: Record<string, unknown>) {
  const { slug, routeBase, onClick } = props as {
    slug: string;
    routeBase: string;
    onClick: () => void;
  };
  const plan = usePlan(slug, routeBase);
  if (plan === null) {
    return (
      <button type="button" className="poll-embed loading" onClick={onClick}>
        Loading plan…
      </button>
    );
  }
  if (plan === 'missing') {
    return <span className="poll-embed">Plan not found (or not in your servers)</span>;
  }
  const mine = waitingOnYou(plan);
  return (
    <button
      type="button"
      className="poll-embed ok plans-embed"
      onClick={onClick}
      aria-label={`Plan: ${plan.title}. ${progress(plan)}.${mine ? ' Waiting on your yes.' : ''} Open it.`}
    >
      <span className="poll-embed-body">
        <span className="poll-embed-question">🗺️ {plan.title}</span>
        <span className="poll-embed-meta">
          {progress(plan)} · {plan.items.length} items
          {mine ? ` · ${mine} waiting on your yes` : ''}
        </span>
      </span>
    </button>
  );
}

/** The embed sidebar: the whole plan beside the conversation (a meeting's
 *  working draft, say), refreshed as it changes. */
export function PlanPreview(props: Record<string, unknown>) {
  const { slug, routeBase } = props as { slug: string; routeBase: string };
  const plan = usePlan(slug, routeBase);
  if (plan === null) return <div className="poll-preview-loading">Loading plan…</div>;
  if (plan === 'missing') return <div className="poll-preview-error">Plan not found.</div>;
  return (
    <div className="plans-preview">
      <h2 className="poll-preview-question">{plan.title}</h2>
      {plan.goal && <p className="plans-goal-text">{plan.goal}</p>}
      {plan.phases
        .slice()
        .sort((a, b) => a.position - b.position)
        .map((f) => (
          <section key={f.id} className={`plans-phase plans-phase-${f.status}`}>
            <div className="plans-phase-top">
              <h3>
                <span className="plans-phase-n">Phase {f.position + 1}</span> {f.title}
              </h3>
              <span className={`plans-chip plans-chip-${f.status}`}>{PHASE_LABEL[f.status]}</span>
            </div>
            {f.goal && <p className="plans-phase-goal">{f.goal}</p>}
            <ul className="plans-preview-items">
              {plan.items
                .filter((i) => i.phaseId === f.id)
                .map((i) => (
                  <li key={i.id} className={`plans-item-${i.status}`}>
                    <span className={`plans-kind plans-kind-${i.kind}`}>{i.kind}</span>{' '}
                    <span className="plans-item-title">{i.title}</span>
                    {i.owner && <span className="plans-item-owner"> @{i.owner}</span>}
                  </li>
                ))}
            </ul>
          </section>
        ))}
      <p className="plans-meta">
        {progress(plan)}. Updates every 15 seconds; approve phases in Plans.
      </p>
    </div>
  );
}
