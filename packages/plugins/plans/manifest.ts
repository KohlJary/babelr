// SPDX-License-Identifier: MIT
import { definePlugin, canAccess } from '@babelr/plugin-sdk';
import { sql } from 'drizzle-orm';
import {
  decide,
  draftOf,
  edit as editDraft,
  lineDiff,
  setField as setFieldOf,
  split,
  SEND_STATUSES,
  needsSignoff,
  signoffProblem,
} from './outreach.js';
import type { SendStatus } from './outreach.js';
import { acts, makesCycle, place, PHASES_NEXT_MAX } from './order.js';
import type { Node, Placed } from './order.js';
import {
  problem as pitchProblem,
  speak as speakPitch,
  parse as parsePitchAnswer,
  step as stepPitch,
  next as nextPitch,
} from './pitch.js';
import type { Answer as PitchAnswer, PitchState, PitchWhen } from './pitch.js';
export { pitchProblem, speakPitch, parsePitchAnswer, stepPitch, nextPitch };
export { spokenSeconds as pitchSeconds, PER_DRIVE } from './pitch.js';
export type { Queued as QueuedPitch } from './pitch.js';
export { parse as parseJql, run as runJql, JqlError, STATUS_NAMES } from './jql.js';
import { run as runJql, JqlError } from './jql.js';
import { createHash, randomBytes } from 'node:crypto';
import { buildExport, exportMarkdown, spansFor } from './work.js';
import type { ExportIssue, WorkExport } from './work.js';
import type { Issue as JqlIssue } from './jql.js';
export type { Issue as JqlIssue } from './jql.js';
export type { WorkExport, WorkSpan, WorkTotals } from './work.js';

/**
 * Plans: the house's strategic planning, where everybody contributes and
 * the server's owner approves.
 *
 * Kohl, 2026-10-28: "a full strategic planning system, where queue items
 * can be grouped into phases and approved. Basically like your
 * roadmap/gameplan system, but in a space where *everybody* can
 * contribute to it." Approved build work is picked up by Daedalus
 * sessions; nothing here runs anything.
 *
 * The shape:
 *   - A plan (in a server) has a goal, a sequencing narrative, and
 *     ordered phases. A phase has a goal and items.
 *   - An item has a kind: build, outreach, research, decision or ask.
 *     Outreach items are reserved for phase 2 of this plan (folding
 *     RoboKohl's queue in); here they're plain items, and nothing here
 *     ever sends anything.
 *
 * Who decides:
 *   - Any member of the server (people and agents) can create plans,
 *     add and edit phases and items, comment, and propose a phase.
 *   - A phase is approved when every required approver has said yes:
 *     the server's owner, plus everyone the plan names in needsYesFrom
 *     (e.g. "cass" on a plan that concerns her). Any one of them can
 *     decline it, with a reason.
 *   - Approving a phase means "go do this work". It never approves a
 *     send (RoboKohl's rule 1).
 *   - Changing what an approved phase says (its goal, or an item's
 *     kind/title/body, or adding/moving an item into it) voids the
 *     approval: the phase goes back to proposed, approvals cleared.
 *     Item progress (start, done with a resolution, decline) doesn't.
 *   - A build item can only start once its phase is approved.
 *   - Only the owner or the person named can take a name off
 *     needsYesFrom; anyone can add one, but nobody but the owner can add
 *     themselves (nobody grants themselves approver).
 *
 * Default go (Kohl, 2026-12-14: "remove the fucking babysitting"):
 *   - Approve the plan: once every approver has said yes to the plan as a
 *     whole, every phase of it is approved, now and later. A phase added,
 *     proposed or changed under that yes stays approved, and is flagged
 *     "unseen" for the approver's digest (/on-you). An approver can revoke
 *     at any time: every unfinished approved phase goes back to proposed.
 *   - Silence is yes: on a server whose properties set silenceApproves
 *     (hours), a phase proposed that long with no hold is approved, and the
 *     record says so. An approver can hold a phase (a veto: it stays
 *     proposed, whatever else says yes, until lifted) or decline it,
 *     before or after.
 *   - Every approval keeps how it was given: click, whole, silence or goal.
 *
 * Goals, above plans (Kohl, 2026-12-14: "I say go, then you have permission
 * to *do the fucking goal*"; and the correction: "YOU STILL HAVE PLAN YES IN
 * THERE"):
 *   - A goal has a title, what done means, an executive summary, an owner
 *     (a house member) and what escalates. Only the server's owner, as a
 *     person, gives a goal its go, and can revoke it.
 *   - A plan filed under a goal with a go is approved by the goal: its
 *     phases are approved when they're filed, proposed or changed, with the
 *     record saying "approved under goal X". The goal speaks for the
 *     server's owner and the goal's owner, who becomes an approver of its
 *     plans; anyone else a plan names (needsYesFrom) still says their own yes.
 *   - Only the goal's owner or the server's owner files a plan under it.
 *   - Whole-plan yes and silence are for plans outside any goal. A plan
 *     under a goal waits for the goal's go, and isn't on Kohl's list: the
 *     goal is.
 *   - Revoking a goal puts every unfinished approved phase under it back to
 *     proposed.
 *   - A decision item owned by the server's owner is closed only by them,
 *     goal or no goal.
 *   - None of this decides a decision item or approves an outreach send:
 *     phase approval never did.
 *
 * The record: every change is an event (plugin_plans_events): who
 * (actor id and name), through which surface (the client's label:
 * "plans-view", "dm", "presence", ...; the actor is authoritative, the
 * surface is a label), what, when, and the text before and after for
 * edits. Comments are events too. Nothing is deleted: phases and items
 * are declined, not removed.
 *
 * Visibility: a plan is visible to members of its server only; anyone
 * else gets 404 for reads and writes alike. No WS broadcast; clients
 * refetch.
 */

/**
 * A stable link into the Plans view, as the app routes it: /v/plans#k=v.
 * Agents paste it with the title whenever they ask for a yes (Kohl,
 * 2026-12-14: "phase 2 and 3 of *what fucking plan*").
 */
export function planLink(at: {
  slug?: string;
  phase?: string;
  item?: string;
  goal?: string;
  key?: string;
}): string {
  const q = new URLSearchParams();
  for (const k of ['key', 'goal', 'slug', 'phase', 'item'] as const) {
    if (at[k]) q.set(k, at[k] as string);
  }
  return `/v/plans#${q.toString()}`;
}

export type ItemKind = 'build' | 'outreach' | 'research' | 'decision' | 'ask';
export const ITEM_KINDS: readonly ItemKind[] = ['build', 'outreach', 'research', 'decision', 'ask'];
/** How a phase's yes was given: a click on the phase, the whole plan's yes, or silence. */
export type ApprovalHow = 'click' | 'whole' | 'silence' | 'goal';

export type GoalStatus = 'proposed' | 'approved' | 'done' | 'dropped';
export const GOAL_STATUSES: readonly GoalStatus[] = ['proposed', 'approved', 'done', 'dropped'];

/** A goal above plans: the server owner's go makes its plans approved. */
export interface Goal {
  id: string;
  slug: string;
  serverId: string;
  title: string;
  /** What done means. */
  doneMeans: string;
  /** The executive summary Kohl reads before saying go. */
  summary: string;
  /** What still comes to Kohl. */
  escalation: string;
  /** The member who carries it (a username). */
  owner: string;
  status: GoalStatus;
  go: { by: string; at: string } | null;
  createdBy: Who;
  createdAt: string;
  updatedAt: string;
  plans: { slug: string; title: string; status: PlanStatus; link: string }[];
  link: string;
  /** Whether the caller can give or revoke its go (the server's owner, as a person). */
  canGo: boolean;
}
/** Why a phase is in the digest: added or changed under a whole-plan yes, or approved by silence. */
export type Unseen = 'changed' | 'added' | 'silence';
export type PhaseStatus = 'draft' | 'proposed' | 'approved' | 'done' | 'declined';
/** open is Jira's To Do; review is In Review. */
export type ItemStatus = 'open' | 'in_progress' | 'review' | 'done' | 'declined';
export const ITEM_STATUSES: readonly ItemStatus[] = [
  'open',
  'in_progress',
  'review',
  'done',
  'declined',
];

/** A project: the key its issues carry (DC-142 for daemon-core). */
export interface Project {
  key: string;
  name: string;
  serverId: string;
}

/** One issue as the board, backlog and search see it. */
export interface IssueRow {
  key: string | null;
  link: string;
  item: PlanItem;
  planSlug: string;
  planTitle: string;
  phaseId: string | null;
  phaseTitle: string | null;
  goal: string | null;
}
export type PlanStatus = 'draft' | 'active' | 'done' | 'archived';
export const PLAN_STATUSES: readonly PlanStatus[] = ['draft', 'active', 'done', 'archived'];

export interface Who {
  id: string;
  name: string;
}

export interface PlanItem {
  id: string;
  phaseId: string | null;
  position: number;
  kind: ItemKind;
  title: string;
  body: string;
  status: ItemStatus;
  owner: string | null;
  resolution: string;
  createdBy: Who;
  createdAt: string;
  updatedAt: string;
  /** Outreach items only: the queue file and where its send stands. */
  outreach?: Outreach;
  /** Items (any plan) this one waits on: ready when they're all done. */
  after: string[];
  /** Order on Kohl's list (1 is first); null is unranked. */
  rank: number | null;
  /** One line: why now. */
  why: string;
  /** Who set the rank; "kohl" pins it against agents. */
  rankedBy: string | null;
  /** Its key (DC-142), from its plan's project. */
  key: string | null;
  labels: string[];
}

export interface Outreach {
  /** The queue id (e.g. "0017"), when it came from or goes to a queue file. */
  ref: string | null;
  to: string;
  room: string;
  sendStatus: SendStatus;
  /** Revision of the draft; 1 is the original. */
  rev: number;
  /** The revision Kohl approved to send, while that approval holds. */
  approvedRev: number | null;
  /** The queue file, byte for byte as queue.py would write it. */
  raw: string;
}

export interface PlanPhase {
  id: string;
  position: number;
  title: string;
  goal: string;
  status: PhaseStatus;
  declineReason: string;
  approvals: { name: string; at: string; how: ApprovalHow }[];
  /** An approver's veto: stays proposed until lifted. */
  hold: { by: string; at: string; reason: string } | null;
  /** Approved or changed without an approver looking: shown in the digest until seen. */
  unseen: Unseen | null;
  /** This phase's own required approvers besides the owner, when Kohl set
   * them; null inherits the plan's needsYesFrom. */
  needsYesFrom: string[] | null;
  /** Usernames whose yes approves this phase. */
  approvers: string[];
  /** When it last became proposed (the silence clock). */
  proposedAt: string | null;
  /** Usernames still to say yes, while proposed. */
  awaiting: string[];
  /** Its stable link (planLink). */
  link: string;
  /** Every item is an outreach draft: each gets its own send yes, and the
   * phase is never proposed or approved as a whole (an inbox, not a step). */
  holdingPen: boolean;
  createdBy: Who;
  updatedAt: string;
}

export interface Plan {
  id: string;
  slug: string;
  serverId: string;
  title: string;
  goal: string;
  narrative: string;
  status: PlanStatus;
  needsYesFrom: string[];
  /** The goal this plan is filed under, if any. */
  goalId: string | null;
  /** The project its issues are keyed in. */
  projectKey: string | null;
  createdBy: Who;
  createdAt: string;
  updatedAt: string;
}

export interface PlanDetail extends Plan {
  link: string;
  /** The goal it's filed under: while that has a go, the goal approves its phases. */
  underGoal: { slug: string; title: string; status: GoalStatus; owner: string } | null;
  phases: PlanPhase[];
  items: PlanItem[];
  /** Usernames whose yes approves a phase: the owner, then needsYesFrom. */
  approvers: string[];
  /** Whether the caller is one of them. */
  canApprove: boolean;
  /** Every approver has said yes to the whole plan: its phases are approved, now and later. */
  approvedWhole: boolean;
  /** Who has said yes to the whole plan, and when. */
  wholeYes: { name: string; at: string }[];
  /** The server's silenceApproves hours, or null when silence doesn't approve. */
  silenceHours: number | null;
  /** The caller's username. */
  you: string;
  /** Whether the caller is Kohl, as a person: the one who decides a send. */
  decidesSends: boolean;
}

export interface PlanSummary extends Plan {
  link: string;
  phaseCounts: Record<PhaseStatus, number>;
  itemCounts: { total: number; done: number };
  awaitingMe: number;
}

export interface OnYouEntry {
  link: string;
  item: PlanItem;
  planSlug: string;
  planTitle: string;
  phaseTitle: string | null;
  /** Kohl items still to do downstream of this one. */
  unlocks: number;
  stale?: boolean;
  waitingOn?: { id: string; title: string; owner: string | null }[];
  stuckOn?: { id: string; title: string };
}

export interface OnYouPhase {
  phase: PlanPhase;
  /** The phase's link (same as phase.link). */
  link: string;
  planSlug: string;
  planTitle: string;
}

export type MapState = 'done' | 'lit' | 'ready' | 'waiting' | 'locked' | 'stuck';

export interface MapNode {
  item: PlanItem;
  planSlug: string;
  planTitle: string;
  phaseTitle: string | null;
  /** done: walked. lit: in Next (clickable, with `next` its place). ready:
   * Kohl's, ready, not in Next. waiting: someone else's. locked: Kohl's,
   * waiting on something. stuck: behind (or is) something declined. */
  state: MapState;
  next?: number;
}

/** A connected piece of the `after` graph, drawn bottom to top under its boss. */
export interface MapAct {
  id: string;
  /** The goal at the top: the plan most of its top items belong to. */
  boss: { planSlug: string; planTitle: string; goal: string };
  rows: string[][];
  tops: string[];
  nodes: Record<string, MapNode>;
}

/** What a person has open in Plans, so an agent in their DM sees the same thing. */
export interface Viewing {
  view: 'map' | 'list' | 'plan';
  planSlug?: string;
  itemId?: string;
  actId?: string;
  at: string;
}

/** GET /on-you: what's on Kohl, Next first, the rest folded. */
export interface OnYou {
  /** The map: each act that still has Kohl work in it. */
  acts: MapAct[];
  /** Goals waiting on Kohl's go. */
  goals: Goal[];
  /** Proposed phases waiting on Kohl's yes, all of them (plans outside any goal). */
  phases: OnYouPhase[];
  /** Phases approved or changed without Kohl looking (under a whole-plan
   * yes, or by silence), until Kohl marks them seen. */
  unseen: OnYouPhase[];
  /** The ones to show first: each plan's earliest waiting phase, at most two
   * (a plan's later phases mostly follow its earlier ones). */
  phasesNext: OnYouPhase[];
  /** The top three ready Kohl items by rank. */
  next: OnYouEntry[];
  /** Other ready Kohl items. */
  more: OnYouEntry[];
  /** Kohl items waiting on something not done yet. */
  blocked: OnYouEntry[];
  /** Kohl items downstream of a declined item. */
  stuck: OnYouEntry[];
  inFlight: OnYouEntry[];
  /** Done or sent in the last seven days. */
  shipped: OnYouEntry[];
}

export interface PlanEvent {
  seq: number;
  phaseId: string | null;
  itemId: string | null;
  actor: Who;
  surface: string;
  action: string;
  detail: Record<string, unknown>;
  at: string;
}

// raw: an outreach item's queue file and its drafts. Release reviews carry the
// plate's whole diff (0023 is 197 KB), so they get room an item body doesn't.
export const LIMITS = {
  title: 300,
  goal: 4000,
  narrative: 20_000,
  body: 50_000,
  text: 20_000,
  raw: 1_000_000,
};

export class PlanError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

function text(v: unknown, what: keyof typeof LIMITS, required = false): string {
  if (v === undefined || v === null) {
    if (required) throw new PlanError(`${what} is required`, 400);
    return '';
  }
  if (typeof v !== 'string' || v.length > LIMITS[what]) {
    throw new PlanError(`${what} must be a string up to ${LIMITS[what]} chars`, 400);
  }
  if (required && !v.trim()) throw new PlanError(`${what} is required`, 400);
  wallCheck(v);
  return v;
}

// RoboKohl's wall (Plans phase 3): nothing from its eval/ or data/ goes into
// a plan, phase, item or comment, so plan text never becomes a route past
// it. A backstop, not the wall: the wall is the queue adapter never reading
// those folders, and RoboKohl's CLAUDE.md. A filter can't recognize what's
// behind it by content, only paths, diff headers and the wall's own names.
const WALL: RegExp[] = [
  /(^|[\s`'"([<])(?:\.\/)?(?:eval|data)\/[\w.*-]/im, // eval/x, `data/open`, ./data/x, EVAL/x
  /robokohl[\w.-]*\/(?:eval|data)\//i, // ~/robokohl/eval/...
  /robokohl-(?:eval|family)/i, // ~/.local/share/robokohl-eval, the family room
  /^(?:---|\+\+\+) [ab]\/(?:eval|data)\//m, // a pasted diff of a file there
  /^diff --git a\/(?:eval|data)\//im, // its diff header alone
  /holdout_convs|ledger_runs/i, // the wall's own files
];

export function wallCheck(v: string): void {
  if (WALL.some((re) => re.test(v))) {
    throw new PlanError(
      "plans can't carry anything from behind RoboKohl's wall (its eval/ or data/, the family room); describe it without the path or the contents",
      400,
    );
  }
}

const USERNAME_RE = /^[a-zA-Z0-9_]{3,32}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function names(v: unknown): string[] {
  if (v === undefined) return [];
  if (!Array.isArray(v) || !v.every((n) => typeof n === 'string' && USERNAME_RE.test(n))) {
    throw new PlanError('needsYesFrom must be a list of usernames', 400);
  }
  return [...new Set((v as string[]).map((n) => n.toLowerCase()))];
}

function slugify(title: string): string {
  const base = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
  return `${base || 'plan'}-${Math.random().toString(36).slice(2, 7)}`;
}

/** The surface a change came through: a short label the client gives. */
function surfaceOf(headers: Record<string, unknown>, actor: Actor): string {
  const raw = headers['x-plans-surface'];
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (/^[a-z0-9][a-z0-9 _.-]{0,39}$/.test(s)) return s;
  return isAgent(actor) ? 'api' : 'plans-view';
}

type Actor = {
  id: string;
  uri: string;
  kind?: string;
  preferredUsername: string;
  displayName?: string | null;
};
const isAgent = (a: Actor) => a.kind === 'agent' || a.kind === 'service';
const iso = (v: string | Date) => new Date(v).toISOString();

// ── rows ─────────────────────────────────────────────────────────────

interface PlanRow {
  id: string;
  slug: string;
  server_id: string;
  title: string;
  goal: string;
  narrative: string;
  status: PlanStatus;
  needs_yes_from: string[] | string;
  goal_id: string | null;
  project_key: string | null;
  created_by: string;
  created_by_name: string;
  created_at: string | Date;
  updated_at: string | Date;
}
interface PhaseRow {
  id: string;
  plan_id: string;
  position: number;
  title: string;
  goal: string;
  status: PhaseStatus;
  decline_reason: string;
  created_by: string;
  created_by_name: string;
  updated_at: string | Date;
  proposed_at: string | Date | null;
  held_by: string | null;
  held_at: string | Date | null;
  hold_reason: string;
  unseen: Unseen | null;
  needs_yes_from: string[] | string | null;
}

/** A phase's own needsYesFrom, or null when it inherits the plan's. */
const phaseNeeds = (f: { needs_yes_from?: string[] | string | null }): string[] | null =>
  f.needs_yes_from === null || f.needs_yes_from === undefined
    ? null
    : json<string[]>(f.needs_yes_from);
interface ItemRow {
  id: string;
  plan_id: string;
  phase_id: string | null;
  position: number;
  kind: ItemKind;
  title: string;
  body: string;
  status: ItemStatus;
  owner: string | null;
  resolution: string;
  created_by: string;
  created_by_name: string;
  created_at: string | Date;
  updated_at: string | Date;
  o_ref: string | null;
  o_raw: string | null;
  o_rev: number | null;
  o_approved_rev: number | null;
  rank: number | null;
  why: string;
  ranked_by: string | null;
  after_ids: string[] | string | null;
  key_prefix: string | null;
  key_n: number | null;
  labels: string[] | string | null;
}
interface ApprovalRow {
  phase_id: string;
  actor_name: string;
  approved_at: string | Date;
  how: ApprovalHow;
}
interface EventRow {
  seq: string | number;
  phase_id: string | null;
  item_id: string | null;
  actor_id: string;
  actor_name: string;
  surface: string;
  action: string;
  detail: Record<string, unknown> | string;
  at: string | Date;
}

const json = <T>(v: T | string): T => (typeof v === 'string' ? (JSON.parse(v) as T) : v);

function toPlan(r: PlanRow): Plan {
  return {
    id: r.id,
    slug: r.slug,
    serverId: r.server_id,
    title: r.title,
    goal: r.goal,
    narrative: r.narrative,
    status: r.status,
    needsYesFrom: json<string[]>(r.needs_yes_from),
    goalId: r.goal_id ?? null,
    projectKey: r.project_key ?? null,
    createdBy: { id: r.created_by, name: r.created_by_name },
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
  };
}

function toItem(r: ItemRow): PlanItem {
  return {
    id: r.id,
    phaseId: r.phase_id,
    position: Number(r.position),
    kind: r.kind,
    title: r.title,
    body: r.body,
    status: r.status,
    owner: r.owner,
    resolution: r.resolution,
    createdBy: { id: r.created_by, name: r.created_by_name },
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
    ...(r.o_raw !== null && r.o_raw !== undefined ? { outreach: toOutreach(r) } : {}),
    after: json<string[]>(r.after_ids ?? '[]') ?? [],
    rank: r.rank === null || r.rank === undefined ? null : Number(r.rank),
    key: r.key_prefix && r.key_n ? `${r.key_prefix}-${Number(r.key_n)}` : null,
    labels: json<string[]>(r.labels ?? '[]') ?? [],
    why: r.why ?? '',
    rankedBy: r.ranked_by ?? null,
  };
}

function toOutreach(r: ItemRow): Outreach {
  const { meta } = split(r.o_raw as string);
  return {
    ref: r.o_ref,
    to: meta.to ?? '',
    room: meta.room ?? '',
    sendStatus: (SEND_STATUSES as readonly string[]).includes(meta.status)
      ? (meta.status as SendStatus)
      : 'pending',
    rev: Number(r.o_rev),
    approvedRev: r.o_approved_rev === null ? null : Number(r.o_approved_rev),
    raw: r.o_raw as string,
  };
}

/** A phase that holds outreach drafts and nothing else. */
export function isPen(
  items: { kind: string; phase_id: string | null }[],
  phaseId: string,
): boolean {
  const mine = items.filter((i) => i.phase_id === phaseId);
  return mine.length > 0 && mine.every((i) => i.kind === 'outreach');
}

/** Required approvers who haven't said yes. */
export function awaiting(approvers: string[], approvedBy: string[]): string[] {
  const done = new Set(approvedBy.map((n) => n.toLowerCase()));
  return approvers.filter((n) => !done.has(n.toLowerCase()));
}

interface GoalRow {
  id: string;
  slug: string;
  server_id: string;
  title: string;
  done_means: string;
  summary: string;
  escalation: string;
  owner: string;
  status: GoalStatus;
  go_by: string | null;
  go_at: string | Date | null;
  created_by: string;
  created_by_name: string;
  created_at: string | Date;
  updated_at: string | Date;
}

const GOAL_SELECT = sql`SELECT g.*, COALESCE(a.preferred_username, '') AS created_by_name
  FROM plugin_plans_goals g LEFT JOIN actors a ON a.id::text = g.created_by`;

const PLAN_SELECT = sql`SELECT p.*, COALESCE(a.preferred_username, '') AS created_by_name
  FROM plugin_plans_plans p LEFT JOIN actors a ON a.id::text = p.created_by`;
const PHASE_SELECT = sql`SELECT f.*, COALESCE(a.preferred_username, '') AS created_by_name
  FROM plugin_plans_phases f LEFT JOIN actors a ON a.id::text = f.created_by`;
const ITEM_SELECT = sql`SELECT i.*, COALESCE(a.preferred_username, '') AS created_by_name,
    o.ref AS o_ref, o.raw AS o_raw, o.rev AS o_rev, o.approved_rev AS o_approved_rev,
    COALESCE((SELECT json_agg(x.after_id::text ORDER BY x.after_id) FROM plugin_plans_after x
      WHERE x.item_id = i.id), '[]'::json) AS after_ids
  FROM plugin_plans_items i LEFT JOIN actors a ON a.id::text = i.created_by
  LEFT JOIN plugin_plans_outreach o ON o.item_id = i.id`;

export default definePlugin({
  id: 'plans',
  name: 'Plans',
  version: '0.1.0',
  description: 'Plans, phases and items anyone in the server can shape; the owner approves.',
  dependencies: { babelr: '^0.1.0' },

  migrations: [
    {
      id: 1,
      name: 'init',
      up: `
        CREATE TABLE IF NOT EXISTS plugin_plans_plans (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          slug TEXT NOT NULL UNIQUE,
          server_id TEXT NOT NULL,
          title TEXT NOT NULL,
          goal TEXT NOT NULL DEFAULT '',
          narrative TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'draft',
          needs_yes_from JSONB NOT NULL DEFAULT '[]'::jsonb,
          created_by TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE INDEX IF NOT EXISTS plugin_plans_plans_server_idx ON plugin_plans_plans (server_id);

        CREATE TABLE IF NOT EXISTS plugin_plans_phases (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          plan_id UUID NOT NULL REFERENCES plugin_plans_plans(id) ON DELETE CASCADE,
          position INTEGER NOT NULL DEFAULT 0,
          title TEXT NOT NULL,
          goal TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'draft',
          decline_reason TEXT NOT NULL DEFAULT '',
          created_by TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS plugin_plans_approvals (
          phase_id UUID NOT NULL REFERENCES plugin_plans_phases(id) ON DELETE CASCADE,
          actor_id TEXT NOT NULL,
          actor_name TEXT NOT NULL,
          approved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (phase_id, actor_id)
        );

        CREATE TABLE IF NOT EXISTS plugin_plans_items (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          plan_id UUID NOT NULL REFERENCES plugin_plans_plans(id) ON DELETE CASCADE,
          phase_id UUID REFERENCES plugin_plans_phases(id) ON DELETE SET NULL,
          position INTEGER NOT NULL DEFAULT 0,
          kind TEXT NOT NULL,
          title TEXT NOT NULL,
          body TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'open',
          owner TEXT,
          resolution TEXT NOT NULL DEFAULT '',
          created_by TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS plugin_plans_events (
          seq BIGSERIAL PRIMARY KEY,
          plan_id UUID NOT NULL REFERENCES plugin_plans_plans(id) ON DELETE CASCADE,
          phase_id UUID,
          item_id UUID,
          actor_id TEXT NOT NULL,
          actor_name TEXT NOT NULL,
          surface TEXT NOT NULL,
          action TEXT NOT NULL,
          detail JSONB NOT NULL DEFAULT '{}'::jsonb,
          at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE INDEX IF NOT EXISTS plugin_plans_events_plan_idx ON plugin_plans_events (plan_id, seq);
      `,
    },
    {
      id: 2,
      name: 'outreach',
      up: `
        CREATE TABLE IF NOT EXISTS plugin_plans_outreach (
          item_id UUID PRIMARY KEY REFERENCES plugin_plans_items(id) ON DELETE CASCADE,
          ref TEXT,
          raw TEXT NOT NULL,
          rev INTEGER NOT NULL DEFAULT 1,
          approved_rev INTEGER
        );

        CREATE UNIQUE INDEX IF NOT EXISTS plugin_plans_outreach_ref_idx
          ON plugin_plans_outreach (ref) WHERE ref IS NOT NULL;

        CREATE TABLE IF NOT EXISTS plugin_plans_revisions (
          item_id UUID NOT NULL REFERENCES plugin_plans_items(id) ON DELETE CASCADE,
          rev INTEGER NOT NULL,
          draft TEXT NOT NULL,
          actor_id TEXT NOT NULL,
          actor_name TEXT NOT NULL,
          surface TEXT NOT NULL,
          seen_rev INTEGER,
          cause_msg TEXT,
          verified BOOLEAN NOT NULL DEFAULT TRUE,
          claimed TEXT,
          at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (item_id, rev)
        );
      `,
    },
    {
      id: 3,
      name: 'order',
      up: `
        ALTER TABLE plugin_plans_items ADD COLUMN IF NOT EXISTS rank INTEGER;
        ALTER TABLE plugin_plans_items ADD COLUMN IF NOT EXISTS why TEXT NOT NULL DEFAULT '';
        ALTER TABLE plugin_plans_items ADD COLUMN IF NOT EXISTS ranked_by TEXT;

        CREATE TABLE IF NOT EXISTS plugin_plans_after (
          item_id UUID NOT NULL REFERENCES plugin_plans_items(id) ON DELETE CASCADE,
          after_id UUID NOT NULL REFERENCES plugin_plans_items(id) ON DELETE CASCADE,
          PRIMARY KEY (item_id, after_id),
          CHECK (item_id <> after_id)
        );
        CREATE INDEX IF NOT EXISTS plugin_plans_after_after_idx ON plugin_plans_after (after_id);
      `,
    },
    {
      id: 4,
      name: 'pitches',
      up: `
        CREATE TABLE IF NOT EXISTS plugin_plans_pitches (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          plan_id UUID NOT NULL REFERENCES plugin_plans_plans(id) ON DELETE CASCADE,
          to_actor UUID NOT NULL,
          created_by UUID NOT NULL,
          created_by_name TEXT NOT NULL,
          question TEXT NOT NULL,
          options JSONB NOT NULL,
          recommend INTEGER NOT NULL,
          context TEXT NOT NULL DEFAULT '',
          when_to TEXT NOT NULL DEFAULT 'drive',
          state TEXT NOT NULL DEFAULT 'queued',
          pick INTEGER,
          asked_at TIMESTAMPTZ,
          asked_drive TEXT,
          later_drive TEXT,
          answered_at TIMESTAMPTZ,
          answered_surface TEXT,
          reverse_reason TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS plugin_plans_pitches_to_idx ON plugin_plans_pitches (to_actor, state);
        CREATE INDEX IF NOT EXISTS plugin_plans_pitches_plan_idx ON plugin_plans_pitches (plan_id);
      `,
    },
    {
      id: 5,
      name: 'default-go',
      // The silence clock starts at this migration for phases already
      // proposed: nobody is approved by silence they didn't know counted.
      up: `
        ALTER TABLE plugin_plans_approvals ADD COLUMN IF NOT EXISTS how TEXT NOT NULL DEFAULT 'click';
        ALTER TABLE plugin_plans_phases ADD COLUMN IF NOT EXISTS proposed_at TIMESTAMPTZ;
        ALTER TABLE plugin_plans_phases ADD COLUMN IF NOT EXISTS held_by TEXT;
        ALTER TABLE plugin_plans_phases ADD COLUMN IF NOT EXISTS held_at TIMESTAMPTZ;
        ALTER TABLE plugin_plans_phases ADD COLUMN IF NOT EXISTS hold_reason TEXT NOT NULL DEFAULT '';
        ALTER TABLE plugin_plans_phases ADD COLUMN IF NOT EXISTS unseen TEXT;
        UPDATE plugin_plans_phases SET proposed_at = NOW() WHERE status = 'proposed' AND proposed_at IS NULL;

        CREATE TABLE IF NOT EXISTS plugin_plans_whole (
          plan_id UUID NOT NULL REFERENCES plugin_plans_plans(id) ON DELETE CASCADE,
          actor_id TEXT NOT NULL,
          actor_name TEXT NOT NULL,
          approved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (plan_id, actor_id)
        );
      `,
    },
    {
      id: 6,
      name: 'goals',
      up: `
        CREATE TABLE IF NOT EXISTS plugin_plans_goals (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          slug TEXT NOT NULL UNIQUE,
          server_id TEXT NOT NULL,
          title TEXT NOT NULL,
          done_means TEXT NOT NULL DEFAULT '',
          summary TEXT NOT NULL DEFAULT '',
          escalation TEXT NOT NULL DEFAULT '',
          owner TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'proposed',
          go_by TEXT,
          go_at TIMESTAMPTZ,
          created_by TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS plugin_plans_goals_server_idx ON plugin_plans_goals (server_id);
        ALTER TABLE plugin_plans_plans
          ADD COLUMN IF NOT EXISTS goal_id UUID REFERENCES plugin_plans_goals(id) ON DELETE SET NULL;
        CREATE TABLE IF NOT EXISTS plugin_plans_goal_events (
          seq BIGSERIAL PRIMARY KEY,
          goal_id UUID NOT NULL REFERENCES plugin_plans_goals(id) ON DELETE CASCADE,
          actor_id TEXT NOT NULL,
          actor_name TEXT NOT NULL,
          surface TEXT NOT NULL,
          action TEXT NOT NULL,
          detail JSONB NOT NULL DEFAULT '{}'::jsonb,
          at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `,
    },
    {
      id: 7,
      name: 'phase-approvers',
      up: `ALTER TABLE plugin_plans_phases ADD COLUMN IF NOT EXISTS needs_yes_from JSONB;`,
    },
    {
      id: 8,
      name: 'issue-keys',
      // Every plan starts in its server's HS (house) project; move a plan to
      // DC, BB or RK and its issues get keys there (old keys still resolve).
      up: `
        CREATE TABLE IF NOT EXISTS plugin_plans_projects (
          server_id TEXT NOT NULL,
          key TEXT NOT NULL,
          name TEXT NOT NULL,
          next_n INTEGER NOT NULL DEFAULT 1,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (server_id, key)
        );
        ALTER TABLE plugin_plans_plans ADD COLUMN IF NOT EXISTS project_key TEXT;
        ALTER TABLE plugin_plans_items ADD COLUMN IF NOT EXISTS key_prefix TEXT;
        ALTER TABLE plugin_plans_items ADD COLUMN IF NOT EXISTS key_n INTEGER;
        ALTER TABLE plugin_plans_items ADD COLUMN IF NOT EXISTS labels JSONB NOT NULL DEFAULT '[]'::jsonb;
        CREATE INDEX IF NOT EXISTS plugin_plans_items_key_idx ON plugin_plans_items (key_prefix, key_n);
        CREATE TABLE IF NOT EXISTS plugin_plans_key_aliases (
          key TEXT NOT NULL,
          server_id TEXT NOT NULL,
          item_id UUID NOT NULL REFERENCES plugin_plans_items(id) ON DELETE CASCADE,
          PRIMARY KEY (server_id, key)
        );

        INSERT INTO plugin_plans_projects (server_id, key, name)
          SELECT DISTINCT server_id, 'HS', 'House' FROM plugin_plans_plans
          ON CONFLICT DO NOTHING;
        UPDATE plugin_plans_plans SET project_key = 'HS' WHERE project_key IS NULL;
        UPDATE plugin_plans_items i SET key_prefix = 'HS', key_n = r.n
          FROM (
            SELECT i2.id, row_number() OVER (PARTITION BY p.server_id ORDER BY i2.created_at, i2.id) AS n
            FROM plugin_plans_items i2 JOIN plugin_plans_plans p ON p.id = i2.plan_id
          ) r
          WHERE r.id = i.id AND i.key_n IS NULL;
        UPDATE plugin_plans_projects pr SET next_n = COALESCE((
          SELECT MAX(i.key_n) + 1 FROM plugin_plans_items i
          JOIN plugin_plans_plans p ON p.id = i.plan_id
          WHERE p.server_id = pr.server_id AND i.key_prefix = pr.key
        ), 1);
      `,
    },
    {
      id: 9,
      name: 'work-ledger',
      // Who besides the owner reads the work ledger's numbers, and the
      // expiring links the owner mints to hand one export to a researcher.
      up: `
        CREATE TABLE IF NOT EXISTS plugin_plans_settings (
          server_id TEXT PRIMARY KEY,
          work_readers JSONB NOT NULL DEFAULT '[]'::jsonb,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE TABLE IF NOT EXISTS plugin_plans_work_shares (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          token_hash TEXT NOT NULL UNIQUE,
          server_id TEXT NOT NULL,
          scope TEXT NOT NULL,
          ref TEXT NOT NULL,
          title TEXT NOT NULL,
          note TEXT,
          created_by TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          expires_at TIMESTAMPTZ NOT NULL,
          revoked_at TIMESTAMPTZ,
          opened INTEGER NOT NULL DEFAULT 0,
          last_opened_at TIMESTAMPTZ
        );
      `,
    },
  ],

  publicRoutes: ['GET /work/shared/:token'],

  serverRoutes: async (fastify) => {
    const db = fastify.db;

    fastify.addHook('onRequest', async (_request, reply) => {
      reply.header('Cache-Control', 'no-store');
    });

    function fail(
      reply: { status: (n: number) => { send: (b: unknown) => unknown } },
      err: unknown,
    ) {
      if (err instanceof PlanError) return reply.status(err.status).send({ error: err.message });
      throw err;
    }

    function me(request: { actor?: unknown }): Actor {
      const a = request.actor as Actor | undefined;
      if (!a) throw new PlanError('Not authenticated', 401);
      return a;
    }

    async function ownerName(serverId: string): Promise<string | null> {
      const rows = (await db.execute(
        sql`SELECT o.preferred_username AS name FROM actors s
            JOIN actors o ON o.id::text = s.properties->>'ownerId'
            WHERE s.id::text = ${serverId}`,
      )) as unknown as { name: string }[];
      return rows[0]?.name ?? null;
    }

    /** The account a name means: a local username, or a name a local account
     * answers to (its profile's aliases, e.g. "kohl" for the owner). A name
     * no account answers to stays as written. */
    async function accountName(name: string): Promise<string> {
      const n = name.toLowerCase();
      const rows = (await db.execute(
        sql`SELECT preferred_username AS name FROM actors
            WHERE local = true AND (lower(preferred_username) = ${n}
                                    OR properties->'aliases' @> ${JSON.stringify([n])}::jsonb)
            ORDER BY (lower(preferred_username) = ${n}) DESC LIMIT 1`,
      )) as unknown as { name: string }[];
      return rows[0]?.name ?? n;
    }

    /** Whose yes approves: the server's owner, then the phase's own
     * needsYesFrom when it has one (else the plan's), then the goal's owner
     * under a goal with a go. */
    async function approversOf(plan: Plan, needs: string[] | null = null): Promise<string[]> {
      const owner = await ownerName(plan.serverId);
      const out = owner ? [owner] : [];
      for (const raw of needs ?? plan.needsYesFrom) {
        const n = await accountName(raw);
        if (!out.some((o) => o.toLowerCase() === n.toLowerCase())) out.push(n);
      }
      // A goal with a go makes its owner an approver of every plan under it.
      const goal = await goalOfPlan(plan);
      if (goal?.status === 'approved') {
        const n = await accountName(goal.owner);
        if (!out.some((o) => o.toLowerCase() === n.toLowerCase())) out.push(n);
      }
      return out;
    }

    async function goalOfPlan(plan: Plan): Promise<GoalRow | null> {
      if (!plan.goalId) return null;
      const rows = (await db.execute(
        sql`${GOAL_SELECT} WHERE g.id = ${plan.goalId}`,
      )) as unknown as GoalRow[];
      return rows[0] ?? null;
    }

    /** The server's owner, as a person: the only one who gives a goal its go. */
    async function isServerOwner(serverId: string, actor: Actor): Promise<boolean> {
      if (isAgent(actor)) return false;
      const owner = await ownerName(serverId);
      return !!owner && owner.toLowerCase() === actor.preferredUsername.toLowerCase();
    }

    interface Cover {
      how: 'whole' | 'goal';
      /** The approvers this yes speaks for. */
      names: string[];
      extra: Record<string, unknown>;
    }

    /** What approves this plan's phases without a click: its goal's go, or
     * (outside any goal) every approver's yes to the whole plan. */
    async function coverOf(plan: Plan, approvers?: string[]): Promise<Cover | null> {
      const need = approvers ?? (await approversOf(plan));
      if (plan.goalId) {
        const goal = await goalOfPlan(plan);
        if (goal?.status !== 'approved') return null;
        const owner = (await ownerName(plan.serverId))?.toLowerCase();
        const goalOwner = (await accountName(goal.owner)).toLowerCase();
        return {
          how: 'goal',
          names: need.filter((n) => [owner, goalOwner].includes(n.toLowerCase())),
          extra: {
            goal: goal.slug,
            note: `approved under goal "${goal.title}" by ${goal.owner}`,
          },
        };
      }
      const w = await wholeOf(plan, need);
      return w.whole ? { how: 'whole', names: need, extra: {} } : null;
    }

    async function phaseApprovers(plan: Plan, phaseId: string): Promise<string[]> {
      const rows = (await db.execute(
        sql`SELECT needs_yes_from FROM plugin_plans_phases WHERE id = ${phaseId}`,
      )) as unknown as { needs_yes_from: string[] | string | null }[];
      return approversOf(plan, rows[0] ? phaseNeeds(rows[0]) : null);
    }

    /** Under a cover, a draft or proposed phase is approved now (as far as the cover speaks). */
    async function applyCover(
      plan: Plan,
      phaseId: string,
      actor: Actor,
      surface: string,
      unseen: Unseen | null,
    ): Promise<boolean> {
      const c = await coverOf(plan, await phaseApprovers(plan, phaseId));
      if (!c) return false;
      return approveWithout(
        plan,
        phaseId,
        c.how,
        actor,
        surface,
        c.how === 'whole' ? unseen : null,
        c.extra,
        c.names,
      );
    }

    const isApprover = (approvers: string[], actor: Actor) =>
      approvers.some((n) => n.toLowerCase() === actor.preferredUsername.toLowerCase());

    /** Who said yes to the whole plan, and whether that's every approver. */
    async function wholeOf(
      plan: Plan,
      approvers?: string[],
    ): Promise<{ yes: { name: string; at: string }[]; whole: boolean }> {
      const rows = (await db.execute(
        sql`SELECT actor_name, approved_at FROM plugin_plans_whole WHERE plan_id = ${plan.id}
            ORDER BY approved_at`,
      )) as unknown as { actor_name: string; approved_at: string | Date }[];
      const yes = rows.map((r) => ({ name: r.actor_name, at: iso(r.approved_at) }));
      const need = approvers ?? (await approversOf(plan));
      const whole =
        need.length > 0 &&
        awaiting(
          need,
          yes.map((y) => y.name),
        ).length === 0;
      return { yes, whole };
    }

    /** The server's silenceApproves hours, or null when silence doesn't approve there. */
    async function silenceHours(serverId: string): Promise<number | null> {
      const rows = (await db.execute(
        sql`SELECT properties->'silenceApproves' AS h FROM actors WHERE id::text = ${serverId}`,
      )) as unknown as { h: unknown }[];
      const h = rows[0]?.h;
      return typeof h === 'number' && h > 0 ? h : null;
    }

    /** Silence, as the record's actor: not an account, and never an approver. */
    const SILENCE: Actor = {
      id: 'plans:silence',
      uri: '',
      kind: 'service',
      preferredUsername: 'silence',
    };

    /**
     * Approve a phase without a click: under the plan's whole yes, its
     * goal's go, or by silence. Every approver the yes speaks for (`names`;
     * all of them unless given) gets a yes recorded with how it was given.
     * Only a phase that's draft or proposed, not held and not a holding pen,
     * moves. If approvers the yes doesn't speak for are still awaited, a
     * draft becomes proposed and waits for them. Returns whether it was approved.
     */
    async function approveWithout(
      plan: Plan,
      phaseId: string,
      how: 'whole' | 'silence' | 'goal',
      actor: Actor,
      surface: string,
      unseen: Unseen | null,
      detailExtra: Record<string, unknown> = {},
      names?: string[],
    ): Promise<boolean> {
      const items = (await db.execute(
        sql`SELECT kind, phase_id FROM plugin_plans_items WHERE phase_id = ${phaseId}`,
      )) as unknown as Pick<ItemRow, 'kind' | 'phase_id'>[];
      if (isPen(items, phaseId)) return false;
      const cur = (await db.execute(
        sql`SELECT status FROM plugin_plans_phases
            WHERE id = ${phaseId} AND status IN ('draft', 'proposed') AND held_by IS NULL`,
      )) as unknown as { status: PhaseStatus }[];
      if (!cur.length) return false;
      const approvers = await phaseApprovers(plan, phaseId);
      const said = (await db.execute(
        sql`SELECT actor_name FROM plugin_plans_approvals WHERE phase_id = ${phaseId}`,
      )) as unknown as { actor_name: string }[];
      const speaksFor = new Set((names ?? approvers).map((n) => n.toLowerCase()));
      const covered = awaiting(
        approvers,
        said.map((r) => r.actor_name),
      ).filter((n) => speaksFor.has(n.toLowerCase()));
      const left = awaiting(approvers, [...said.map((r) => r.actor_name), ...covered]);
      if (left.length) {
        if (cur[0].status === 'draft') {
          await db.execute(
            sql`UPDATE plugin_plans_phases SET status = 'proposed', proposed_at = NOW(), updated_at = NOW()
                WHERE id = ${phaseId} AND status = 'draft'`,
          );
          await log(plan, actor, surface, 'phase-proposed', { how, awaiting: left }, { phaseId });
        }
        if (!covered.length) return false;
      } else {
        const moved = (await db.execute(
          sql`UPDATE plugin_plans_phases SET status = 'approved', decline_reason = '',
              unseen = ${unseen}, updated_at = NOW()
              WHERE id = ${phaseId} AND status IN ('draft', 'proposed') AND held_by IS NULL
              RETURNING id`,
        )) as unknown as { id: string }[];
        if (!moved.length) return false;
      }
      const whole = how === 'whole' ? await wholeOf(plan, approvers) : null;
      for (const name of covered) {
        const at = whole?.yes.find((y) => y.name.toLowerCase() === name.toLowerCase())?.at;
        await db.execute(
          sql`INSERT INTO plugin_plans_approvals (phase_id, actor_id, actor_name, approved_at, how)
              VALUES (${phaseId}, ${`plans:${how}:${name.toLowerCase()}`}, ${name},
                      ${at ?? new Date().toISOString()}, ${how})
              ON CONFLICT (phase_id, actor_id) DO NOTHING`,
        );
      }
      if (left.length) {
        await log(
          plan,
          actor,
          surface,
          'phase-yes',
          { how, for: covered, awaiting: left, ...detailExtra },
          { phaseId },
        );
        return false;
      }
      await log(
        plan,
        actor,
        surface,
        'phase-approved',
        { how, approvers, ...detailExtra },
        { phaseId },
      );
      return true;
    }

    /**
     * Silence is yes: every proposed phase nobody holds, on a server with
     * silenceApproves set, that has waited that many hours is approved.
     * Runs on a timer and before the reads that act on approval.
     */
    async function sweepSilence(): Promise<number> {
      const due = (await db.execute(
        sql`WITH s AS (
              SELECT id::text AS server_id,
                     CASE WHEN jsonb_typeof(properties->'silenceApproves') = 'number'
                          THEN (properties->>'silenceApproves')::numeric END AS hours
              FROM actors WHERE type = 'Group'
            )
            SELECT f.id AS phase_id, s.hours
            FROM plugin_plans_phases f
            JOIN plugin_plans_plans p ON p.id = f.plan_id
            JOIN s ON s.server_id = p.server_id
            WHERE f.status = 'proposed' AND f.held_by IS NULL AND f.proposed_at IS NOT NULL
              AND p.status NOT IN ('done', 'archived') AND p.goal_id IS NULL
              AND s.hours > 0
              AND f.proposed_at <= NOW() - make_interval(secs => (s.hours * 3600)::double precision)`,
      )) as unknown as { phase_id: string; hours: string | number }[];
      let n = 0;
      for (const d of due) {
        const rows = (await db.execute(
          sql`${PLAN_SELECT} WHERE p.id = (SELECT plan_id FROM plugin_plans_phases WHERE id = ${d.phase_id})`,
        )) as unknown as PlanRow[];
        if (!rows[0]) continue;
        const plan = toPlan(rows[0]);
        const hours = Number(d.hours);
        const owner = (await ownerName(plan.serverId)) ?? "the server's owner";
        if (
          await approveWithout(plan, d.phase_id, 'silence', SILENCE, 'silence', 'silence', {
            hours,
            note: `approved by silence after ${hours}h; ${owner} could hold it`,
          })
        ) {
          n += 1;
        }
      }
      return n;
    }

    const sweepTimer = setInterval(
      () => {
        sweepSilence().catch((err: unknown) => {
          fastify.log.warn({ err }, 'plans: silence sweep failed');
        });
      },
      10 * 60 * 1000,
    );
    sweepTimer.unref?.();
    fastify.addHook('onClose', async () => clearInterval(sweepTimer));

    /** Refuse naming yourself an approver: only the server's owner is one without being named by another. */
    async function noSelfGrant(plan: { serverId: string }, actor: Actor, added: string[]) {
      const mine = actor.preferredUsername.toLowerCase();
      if ((await ownerName(plan.serverId))?.toLowerCase() === mine && !isAgent(actor)) return;
      for (const n of added) {
        if ((await accountName(n)).toLowerCase() === mine) {
          throw new PlanError(
            "you can't make yourself an approver: someone else has to name you",
            403,
          );
        }
      }
    }

    /** The plan `slug`, if the caller is in its server; else the missing-plan 404. */
    async function planFor(actor: Actor, slug: string): Promise<Plan> {
      const rows = (await db.execute(
        sql`${PLAN_SELECT} WHERE p.slug = ${slug}`,
      )) as unknown as PlanRow[];
      const plan = rows[0] ? toPlan(rows[0]) : null;
      if (!plan || !(await canAccess(fastify, actor, plan.serverId))) {
        throw new PlanError('plan not found', 404);
      }
      return plan;
    }

    async function planById(actor: Actor, id: string): Promise<Plan> {
      const rows = (await db.execute(
        sql`${PLAN_SELECT} WHERE p.id = ${id}`,
      )) as unknown as PlanRow[];
      const plan = rows[0] ? toPlan(rows[0]) : null;
      if (!plan || !(await canAccess(fastify, actor, plan.serverId))) {
        throw new PlanError('not found', 404);
      }
      return plan;
    }

    async function phaseFor(actor: Actor, id: string): Promise<{ plan: Plan; phase: PhaseRow }> {
      if (!UUID_RE.test(id)) throw new PlanError('phase not found', 404);
      const rows = (await db.execute(
        sql`${PHASE_SELECT} WHERE f.id = ${id}`,
      )) as unknown as PhaseRow[];
      if (!rows[0]) throw new PlanError('phase not found', 404);
      return { plan: await planById(actor, rows[0].plan_id), phase: rows[0] };
    }

    async function itemFor(actor: Actor, id: string): Promise<{ plan: Plan; item: ItemRow }> {
      if (!UUID_RE.test(id)) throw new PlanError('item not found', 404);
      const rows = (await db.execute(
        sql`${ITEM_SELECT} WHERE i.id = ${id}`,
      )) as unknown as ItemRow[];
      if (!rows[0]) throw new PlanError('item not found', 404);
      return { plan: await planById(actor, rows[0].plan_id), item: rows[0] };
    }

    async function log(
      plan: Plan,
      actor: Actor,
      surface: string,
      action: string,
      detail: Record<string, unknown> = {},
      ids: { phaseId?: string | null; itemId?: string | null } = {},
    ) {
      await db.execute(
        sql`INSERT INTO plugin_plans_events (plan_id, phase_id, item_id, actor_id, actor_name, surface, action, detail)
            VALUES (${plan.id}, ${ids.phaseId ?? null}, ${ids.itemId ?? null}, ${actor.id},
                    ${actor.preferredUsername}, ${surface}, ${action}, ${JSON.stringify(detail)}::jsonb)`,
      );
      await db.execute(sql`UPDATE plugin_plans_plans SET updated_at = NOW() WHERE id = ${plan.id}`);
    }

    /** An approved phase's text changed: the approval no longer holds,
     * unless the whole plan is approved, when it stays approved and goes
     * in the approvers' digest as changed under their yes. */
    async function voidApproval(
      plan: Plan,
      phaseId: string | null,
      actor: Actor,
      surface: string,
      force = false,
    ) {
      if (!phaseId) return;
      const cover = force ? null : await coverOf(plan);
      if (cover) {
        const flag = cover.how === 'whole' ? 'changed' : null;
        const kept = (await db.execute(
          sql`UPDATE plugin_plans_phases SET unseen = COALESCE(unseen, ${flag}), updated_at = NOW()
              WHERE id = ${phaseId} AND status = 'approved' AND held_by IS NULL RETURNING id`,
        )) as unknown as { id: string }[];
        if (kept.length) {
          await log(
            plan,
            actor,
            surface,
            'changed-under-yes',
            {
              under: cover.how,
              why:
                cover.how === 'goal'
                  ? "its text changed; its goal has Kohl's go, so it stays approved"
                  : 'its text changed; the whole plan is approved, so it stays approved',
              ...cover.extra,
            },
            { phaseId },
          );
        }
        return;
      }
      const rows = (await db.execute(
        sql`UPDATE plugin_plans_phases SET status = 'proposed', proposed_at = NOW(), updated_at = NOW()
            WHERE id = ${phaseId} AND status = 'approved' RETURNING id`,
      )) as unknown as { id: string }[];
      if (!rows.length) return;
      await db.execute(sql`DELETE FROM plugin_plans_approvals WHERE phase_id = ${phaseId}`);
      await log(
        plan,
        actor,
        surface,
        'approval-void',
        { why: 'its text changed after approval' },
        { phaseId },
      );
    }

    async function detail(plan: Plan, actor: Actor): Promise<PlanDetail> {
      const phases = (await db.execute(
        sql`${PHASE_SELECT} WHERE f.plan_id = ${plan.id} ORDER BY f.position, f.created_at`,
      )) as unknown as PhaseRow[];
      const items = (await db.execute(
        sql`${ITEM_SELECT} WHERE i.plan_id = ${plan.id} ORDER BY i.position, i.created_at`,
      )) as unknown as ItemRow[];
      const approvals = (await db.execute(
        sql`SELECT a.phase_id, a.actor_name, a.approved_at, a.how FROM plugin_plans_approvals a
            JOIN plugin_plans_phases f ON f.id = a.phase_id WHERE f.plan_id = ${plan.id}
            ORDER BY a.approved_at`,
      )) as unknown as ApprovalRow[];
      const approvers = await approversOf(plan);
      const whole = await wholeOf(plan, approvers);
      const goal = await goalOfPlan(plan);
      const own = new Map<string, string[]>();
      for (const f of phases) {
        const n = phaseNeeds(f);
        if (n) own.set(f.id, await approversOf(plan, n));
      }
      return {
        ...plan,
        link: planLink({ slug: plan.slug }),
        underGoal: goal
          ? { slug: goal.slug, title: goal.title, status: goal.status, owner: goal.owner }
          : null,
        approvers,
        canApprove: isApprover(approvers, actor),
        approvedWhole: whole.whole && !plan.goalId,
        wholeYes: whole.yes,
        silenceHours: await silenceHours(plan.serverId),
        you: actor.preferredUsername,
        decidesSends: await isKohl(plan, actor),
        phases: phases.map((f) => {
          const mine = approvals.filter((a) => a.phase_id === f.id);
          const pen = isPen(items, f.id);
          const its = own.get(f.id) ?? approvers;
          return {
            link: planLink({ slug: plan.slug, phase: f.id }),
            needsYesFrom: phaseNeeds(f),
            approvers: its,
            id: f.id,
            position: Number(f.position),
            title: f.title,
            goal: f.goal,
            status: f.status,
            declineReason: f.decline_reason,
            approvals: mine.map((a) => ({
              name: a.actor_name,
              at: iso(a.approved_at),
              how: a.how ?? 'click',
            })),
            hold: f.held_by
              ? { by: f.held_by, at: iso(f.held_at ?? f.updated_at), reason: f.hold_reason ?? '' }
              : null,
            unseen: f.unseen ?? null,
            proposedAt: f.proposed_at ? iso(f.proposed_at) : null,
            holdingPen: pen,
            awaiting:
              f.status === 'proposed' && !pen && !f.held_by
                ? awaiting(
                    its,
                    mine.map((a) => a.actor_name),
                  )
                : [],
            createdBy: { id: f.created_by, name: f.created_by_name },
            updatedAt: iso(f.updated_at),
          };
        }),
        items: items.map(toItem),
      };
    }

    // ── plans ──────────────────────────────────────────────────────────

    fastify.get<{ Querystring: { serverId?: string } }>('/plans', async (request, reply) => {
      try {
        const actor = me(request);
        await sweepSilence();
        const { serverId } = request.query;
        const rows = (await db.execute(
          serverId
            ? sql`${PLAN_SELECT} WHERE p.server_id = ${serverId} ORDER BY p.updated_at DESC`
            : sql`${PLAN_SELECT} ORDER BY p.updated_at DESC`,
        )) as unknown as PlanRow[];
        const member = new Map<string, boolean>();
        const out: PlanSummary[] = [];
        for (const r of rows) {
          if (!member.has(r.server_id)) {
            member.set(r.server_id, await canAccess(fastify, actor, r.server_id));
          }
          if (!member.get(r.server_id)) continue;
          const plan = toPlan(r);
          const d = await detail(plan, actor);
          const phaseCounts = { draft: 0, proposed: 0, approved: 0, done: 0, declined: 0 };
          for (const f of d.phases) phaseCounts[f.status] += 1;
          const mine = actor.preferredUsername.toLowerCase();
          out.push({
            ...plan,
            link: planLink({ slug: plan.slug }),
            phaseCounts,
            itemCounts: {
              total: d.items.filter((i) => i.status !== 'declined').length,
              done: d.items.filter((i) => i.status === 'done').length,
            },
            awaitingMe: d.phases.filter((f) => f.awaiting.some((n) => n.toLowerCase() === mine))
              .length,
          });
        }
        return out;
      } catch (err) {
        return fail(reply, err);
      }
    });

    fastify.post<{ Body: Record<string, unknown> }>('/plans', async (request, reply) => {
      try {
        const actor = me(request);
        const b = request.body ?? {};
        const serverId = typeof b.serverId === 'string' ? b.serverId : '';
        if (!serverId || !(await canAccess(fastify, actor, serverId))) {
          throw new PlanError('server not found', 404);
        }
        const title = text(b.title, 'title', true);
        const goal = text(b.goal, 'goal');
        const narrative = text(b.narrative, 'narrative');
        const needs = names(b.needsYesFrom);
        await noSelfGrant({ serverId }, actor, needs);
        let under: GoalRow | null = null;
        if (b.goalSlug !== undefined && b.goalSlug !== null) {
          under = await goalFor(actor, String(b.goalSlug));
          if (under.server_id !== serverId)
            throw new PlanError('that goal is in another server', 400);
          await mayFile(under, actor);
        }
        const projectKey = b.projectKey === undefined ? 'HS' : String(b.projectKey).toUpperCase();
        if (!KEY_RE.test(projectKey))
          throw new PlanError('projectKey must be a project key like DC', 400);
        await ensureProject(serverId, projectKey);
        const slug = slugify(title);
        await db.execute(
          sql`INSERT INTO plugin_plans_plans (slug, server_id, title, goal, narrative, needs_yes_from, created_by, goal_id, project_key)
              VALUES (${slug}, ${serverId}, ${title}, ${goal}, ${narrative},
                      ${JSON.stringify(needs)}::jsonb, ${actor.id}, ${under?.id ?? null}, ${projectKey})`,
        );
        const plan = await planFor(actor, slug);
        await log(plan, actor, surfaceOf(request.headers, actor), 'plan-created', {
          title,
          goal,
          narrative,
          needsYesFrom: needs,
          ...(under ? { goal: under.slug } : {}),
        });
        return reply.status(201).send(await detail(plan, actor));
      } catch (err) {
        return fail(reply, err);
      }
    });

    fastify.get<{ Params: { slug: string } }>('/plans/:slug', async (request, reply) => {
      try {
        const actor = me(request);
        await sweepSilence();
        return await detail(await planFor(actor, request.params.slug), actor);
      } catch (err) {
        return fail(reply, err);
      }
    });

    fastify.patch<{ Params: { slug: string }; Body: Record<string, unknown> }>(
      '/plans/:slug',
      async (request, reply) => {
        try {
          const actor = me(request);
          const plan = await planFor(actor, request.params.slug);
          const b = request.body ?? {};
          const surface = surfaceOf(request.headers, actor);
          const changes: Record<string, { before: unknown; after: unknown }> = {};
          const next = { ...plan };
          for (const [k, lim] of [
            ['title', 'title'],
            ['goal', 'goal'],
            ['narrative', 'narrative'],
          ] as const) {
            if (b[k] !== undefined) {
              const v = text(b[k], lim, k === 'title');
              if (v !== plan[k]) {
                changes[k] = { before: plan[k], after: v };
                next[k] = v;
              }
            }
          }
          if (b.status !== undefined) {
            if (!PLAN_STATUSES.includes(b.status as PlanStatus)) {
              throw new PlanError(`status must be one of ${PLAN_STATUSES.join(', ')}`, 400);
            }
            if (b.status !== plan.status) {
              changes.status = { before: plan.status, after: b.status };
              next.status = b.status as PlanStatus;
            }
          }
          if (b.needsYesFrom !== undefined) {
            const want = names(b.needsYesFrom);
            const removed = plan.needsYesFrom.filter((n) => !want.includes(n));
            const owner = (await ownerName(plan.serverId))?.toLowerCase();
            const mine = actor.preferredUsername.toLowerCase();
            for (const n of removed) {
              if ((await accountName(n)).toLowerCase() !== mine && owner !== mine) {
                throw new PlanError(`only ${n} or the server's owner can take ${n} off`, 403);
              }
            }
            await noSelfGrant(
              plan,
              actor,
              want.filter((n) => !plan.needsYesFrom.includes(n)),
            );
            if (JSON.stringify(want) !== JSON.stringify(plan.needsYesFrom)) {
              changes.needsYesFrom = { before: plan.needsYesFrom, after: want };
              next.needsYesFrom = want;
            }
          }
          if (b.projectKey !== undefined) {
            const k = String(b.projectKey).toUpperCase();
            if (!KEY_RE.test(k))
              throw new PlanError('projectKey must be a project key like DC', 400);
            if (k !== plan.projectKey) {
              changes.projectKey = { before: plan.projectKey, after: k };
              next.projectKey = k;
            }
          }
          let refiled: { from: GoalRow | null; to: GoalRow | null } | null = null;
          if (b.goalSlug !== undefined) {
            const from = await goalOfPlan(plan);
            const to = b.goalSlug === null ? null : await goalFor(actor, String(b.goalSlug));
            if ((from?.id ?? null) !== (to?.id ?? null)) {
              if (to && to.server_id !== plan.serverId) {
                throw new PlanError('that goal is in another server', 400);
              }
              if (from) await mayFile(from, actor);
              if (to) await mayFile(to, actor);
              refiled = { from, to };
              changes.goal = { before: from?.slug ?? null, after: to?.slug ?? null };
              next.goalId = to?.id ?? null;
            }
          }
          if (Object.keys(changes).length) {
            await db.execute(
              sql`UPDATE plugin_plans_plans SET goal_id = ${next.goalId}, project_key = ${next.projectKey},
                  title = ${next.title}, goal = ${next.goal},
                  narrative = ${next.narrative}, status = ${next.status},
                  needs_yes_from = ${JSON.stringify(next.needsYesFrom)}::jsonb, updated_at = NOW()
                  WHERE id = ${plan.id}`,
            );
            await log(plan, actor, surface, 'plan-edited', { changes });
            if (changes.projectKey) {
              // Its issues move to the new project's keys; old keys still resolve.
              const its = (await db.execute(
                sql`SELECT id FROM plugin_plans_items WHERE plan_id = ${plan.id} ORDER BY created_at, id`,
              )) as unknown as { id: string }[];
              for (const it of its) await keyItem(next, it.id);
            }
            if (refiled) {
              // What the old goal approved isn't the new one's to keep, and the
              // other way round: back to proposed, then the new goal reaches it.
              if (refiled.from?.status === 'approved') {
                await unGoal(next, actor, surface, `moved out of goal "${refiled.from.title}"`);
              }
              if (refiled.to?.status === 'approved') await goalReaches(next, actor, surface);
            }
            if (changes.needsYesFrom) {
              // A new required approver hasn't seen what's proposed yet.
              const added = next.needsYesFrom.filter((n) => !plan.needsYesFrom.includes(n));
              if (added.length) {
                const approved = (await db.execute(
                  sql`SELECT id FROM plugin_plans_phases WHERE plan_id = ${plan.id} AND status = 'approved'`,
                )) as unknown as { id: string }[];
                // A goal's go doesn't speak for someone newly named: their yes is their own.
                for (const f of approved) await voidApproval(next, f.id, actor, surface, true);
              }
            }
          }
          return await detail(await planFor(actor, plan.slug), actor);
        } catch (err) {
          return fail(reply, err);
        }
      },
    );

    // ── phases ─────────────────────────────────────────────────────────

    fastify.post<{ Params: { slug: string }; Body: Record<string, unknown> }>(
      '/plans/:slug/phases',
      async (request, reply) => {
        try {
          const actor = me(request);
          const plan = await planFor(actor, request.params.slug);
          const b = request.body ?? {};
          const title = text(b.title, 'title', true);
          const goal = text(b.goal, 'goal');
          const pos = (await db.execute(
            sql`SELECT COALESCE(MAX(position), -1) + 1 AS n FROM plugin_plans_phases WHERE plan_id = ${plan.id}`,
          )) as unknown as { n: number }[];
          const rows = (await db.execute(
            sql`INSERT INTO plugin_plans_phases (plan_id, position, title, goal, created_by)
                VALUES (${plan.id}, ${Number(pos[0].n)}, ${title}, ${goal}, ${actor.id}) RETURNING id`,
          )) as unknown as { id: string }[];
          await log(
            plan,
            actor,
            surfaceOf(request.headers, actor),
            'phase-added',
            { title, goal },
            { phaseId: rows[0].id },
          );
          await applyCover(plan, rows[0].id, actor, surfaceOf(request.headers, actor), 'added');
          return reply.status(201).send(await detail(plan, actor));
        } catch (err) {
          return fail(reply, err);
        }
      },
    );

    fastify.patch<{ Params: { id: string }; Body: Record<string, unknown> }>(
      '/phases/:id',
      async (request, reply) => {
        try {
          const actor = me(request);
          const { plan, phase } = await phaseFor(actor, request.params.id);
          const b = request.body ?? {};
          const surface = surfaceOf(request.headers, actor);
          const title = b.title !== undefined ? text(b.title, 'title', true) : phase.title;
          const goal = b.goal !== undefined ? text(b.goal, 'goal') : phase.goal;
          const position =
            b.position !== undefined && Number.isInteger(b.position)
              ? (b.position as number)
              : Number(phase.position);
          const changes: Record<string, { before: unknown; after: unknown }> = {};
          if (title !== phase.title) changes.title = { before: phase.title, after: title };
          if (goal !== phase.goal) changes.goal = { before: phase.goal, after: goal };
          if (position !== Number(phase.position)) {
            changes.position = { before: Number(phase.position), after: position };
          }
          if (Object.keys(changes).length) {
            await db.execute(
              sql`UPDATE plugin_plans_phases SET title = ${title}, goal = ${goal}, position = ${position},
                  updated_at = NOW() WHERE id = ${phase.id}`,
            );
            await log(plan, actor, surface, 'phase-edited', { changes }, { phaseId: phase.id });
            if (changes.title || changes.goal) await voidApproval(plan, phase.id, actor, surface);
          }
          return await detail(plan, actor);
        } catch (err) {
          return fail(reply, err);
        }
      },
    );

    /** Refuse a whole-phase yes on a holding pen: its drafts are approved one by one. */
    async function notAPen(phaseId: string) {
      const items = (await db.execute(
        sql`SELECT kind, phase_id FROM plugin_plans_items WHERE phase_id = ${phaseId}`,
      )) as unknown as Pick<ItemRow, 'kind' | 'phase_id'>[];
      if (isPen(items, phaseId)) {
        throw new PlanError(
          'this phase only holds outreach drafts: each gets its own yes (Approve on the draft)',
          409,
        );
      }
    }

    async function setPhase(
      plan: Plan,
      phase: PhaseRow,
      actor: Actor,
      surface: string,
      status: PhaseStatus,
      action: string,
      extra: Record<string, unknown> = {},
      reason = '',
    ) {
      await db.execute(
        sql`UPDATE plugin_plans_phases SET status = ${status}, decline_reason = ${reason},
            proposed_at = CASE WHEN ${status}::text = 'proposed' THEN NOW() ELSE proposed_at END,
            updated_at = NOW() WHERE id = ${phase.id}`,
      );
      await log(plan, actor, surface, action, extra, { phaseId: phase.id });
    }

    fastify.post<{ Params: { id: string } }>('/phases/:id/propose', async (request, reply) => {
      try {
        const actor = me(request);
        const { plan, phase } = await phaseFor(actor, request.params.id);
        if (phase.status !== 'draft' && phase.status !== 'declined') {
          throw new PlanError(`a ${phase.status} phase can't be proposed`, 409);
        }
        await notAPen(phase.id);
        await db.execute(sql`DELETE FROM plugin_plans_approvals WHERE phase_id = ${phase.id}`);
        const surface = surfaceOf(request.headers, actor);
        await setPhase(plan, phase, actor, surface, 'proposed', 'phase-proposed');
        await applyCover(plan, phase.id, actor, surface, 'changed');
        return await detail(plan, actor);
      } catch (err) {
        return fail(reply, err);
      }
    });

    fastify.post<{ Params: { id: string } }>('/phases/:id/approve', async (request, reply) => {
      try {
        const actor = me(request);
        const { plan, phase } = await phaseFor(actor, request.params.id);
        const approvers = await approversOf(plan, phaseNeeds(phase));
        const mine = actor.preferredUsername.toLowerCase();
        if (!approvers.some((n) => n.toLowerCase() === mine)) {
          throw new PlanError(
            `only ${approvers.join(' and ') || "the server's owner"} can approve a phase`,
            403,
          );
        }
        if (phase.status !== 'proposed') {
          throw new PlanError(
            `only a proposed phase can be approved (this one is ${phase.status})`,
            409,
          );
        }
        await notAPen(phase.id);
        const surface = surfaceOf(request.headers, actor);
        if (phase.held_by) {
          // The one who held it says yes: that lifts the hold. Anyone else waits for them.
          if (phase.held_by.toLowerCase() !== mine) {
            throw new PlanError(
              `${phase.held_by} is holding this phase: only they can lift it`,
              409,
            );
          }
          await db.execute(
            sql`UPDATE plugin_plans_phases SET held_by = NULL, held_at = NULL, hold_reason = ''
                WHERE id = ${phase.id}`,
          );
          await log(plan, actor, surface, 'phase-lifted', { by: 'approve' }, { phaseId: phase.id });
        }
        await db.execute(
          sql`INSERT INTO plugin_plans_approvals (phase_id, actor_id, actor_name, how)
              VALUES (${phase.id}, ${actor.id}, ${actor.preferredUsername}, 'click')
              ON CONFLICT (phase_id, actor_id) DO NOTHING`,
        );
        await log(plan, actor, surface, 'phase-yes', {}, { phaseId: phase.id });
        const said = (await db.execute(
          sql`SELECT actor_name FROM plugin_plans_approvals WHERE phase_id = ${phase.id}`,
        )) as unknown as { actor_name: string }[];
        const left = awaiting(
          approvers,
          said.map((r) => r.actor_name),
        );
        if (left.length === 0) {
          await setPhase(plan, phase, actor, surface, 'approved', 'phase-approved', {
            how: 'click',
            approvers,
          });
        }
        return await detail(plan, actor);
      } catch (err) {
        return fail(reply, err);
      }
    });

    fastify.post<{ Params: { id: string }; Body: { reason?: unknown } }>(
      '/phases/:id/decline',
      async (request, reply) => {
        try {
          const actor = me(request);
          const { plan, phase } = await phaseFor(actor, request.params.id);
          const approvers = await approversOf(plan, phaseNeeds(phase));
          if (!approvers.some((n) => n.toLowerCase() === actor.preferredUsername.toLowerCase())) {
            throw new PlanError('only an approver can decline a phase', 403);
          }
          if (phase.status !== 'proposed' && phase.status !== 'approved') {
            throw new PlanError(`a ${phase.status} phase can't be declined`, 409);
          }
          const reason = text(request.body?.reason, 'text', true);
          await db.execute(sql`DELETE FROM plugin_plans_approvals WHERE phase_id = ${phase.id}`);
          await db.execute(
            sql`UPDATE plugin_plans_phases SET held_by = NULL, held_at = NULL, hold_reason = '',
                unseen = NULL WHERE id = ${phase.id}`,
          );
          await setPhase(
            plan,
            phase,
            actor,
            surfaceOf(request.headers, actor),
            'declined',
            'phase-declined',
            { reason },
            reason,
          );
          return await detail(plan, actor);
        } catch (err) {
          return fail(reply, err);
        }
      },
    );

    fastify.post<{ Params: { id: string }; Body: { resolution?: unknown } }>(
      '/phases/:id/done',
      async (request, reply) => {
        try {
          const actor = me(request);
          const { plan, phase } = await phaseFor(actor, request.params.id);
          if (phase.status !== 'approved') {
            throw new PlanError('only an approved phase can be marked done', 409);
          }
          const resolution = text(request.body?.resolution, 'text');
          await setPhase(
            plan,
            phase,
            actor,
            surfaceOf(request.headers, actor),
            'done',
            'phase-done',
            {
              resolution,
            },
          );
          return await detail(plan, actor);
        } catch (err) {
          return fail(reply, err);
        }
      },
    );

    // Undo a misclick: an approver takes a done or approved phase back to
    // proposed. Its approvals are cleared, so it needs a fresh yes; the
    // event log keeps the whole story (Kohl, 2026-11-20: two phases marked
    // done by mistake had no way back).
    fastify.post<{ Params: { id: string }; Body: { reason?: unknown } }>(
      '/phases/:id/reopen',
      async (request, reply) => {
        try {
          const actor = me(request);
          const { plan, phase } = await phaseFor(actor, request.params.id);
          const approvers = await approversOf(plan, phaseNeeds(phase));
          if (!approvers.some((n) => n.toLowerCase() === actor.preferredUsername.toLowerCase())) {
            throw new PlanError('only an approver can reopen a phase', 403);
          }
          if (phase.status !== 'done' && phase.status !== 'approved') {
            throw new PlanError(`a ${phase.status} phase can't be reopened`, 409);
          }
          const reason =
            request.body?.reason === undefined ? null : text(request.body.reason, 'text');
          await db.execute(sql`DELETE FROM plugin_plans_approvals WHERE phase_id = ${phase.id}`);
          await setPhase(
            plan,
            phase,
            actor,
            surfaceOf(request.headers, actor),
            'proposed',
            'phase-reopened',
            { from: phase.status, ...(reason ? { reason } : {}) },
          );
          return await detail(plan, actor);
        } catch (err) {
          return fail(reply, err);
        }
      },
    );

    // ── projects and issue keys (Jira: DC-142) ───────────────────────────

    const KEY_RE = /^[A-Z][A-Z0-9]{1,9}$/;
    const PROJECT_NAMES: Record<string, string> = {
      HS: 'House',
      DC: 'daemon-core',
      BB: 'Babelr',
      RK: 'RoboKohl',
    };

    async function ensureProject(serverId: string, key: string, name?: string) {
      await db.execute(
        sql`INSERT INTO plugin_plans_projects (server_id, key, name)
            VALUES (${serverId}, ${key}, ${name ?? PROJECT_NAMES[key] ?? key})
            ON CONFLICT DO NOTHING`,
      );
    }

    /** Give an item its key in its plan's project. A key it had in another
     * project stays an alias, so links to it keep working. */
    async function keyItem(plan: Plan, itemId: string) {
      const key = plan.projectKey ?? 'HS';
      await ensureProject(plan.serverId, key);
      const cur = (await db.execute(
        sql`SELECT key_prefix, key_n FROM plugin_plans_items WHERE id = ${itemId}`,
      )) as unknown as { key_prefix: string | null; key_n: number | null }[];
      if (!cur[0] || cur[0].key_prefix === key) return;
      if (cur[0].key_prefix && cur[0].key_n) {
        await db.execute(
          sql`INSERT INTO plugin_plans_key_aliases (key, server_id, item_id)
              VALUES (${`${cur[0].key_prefix}-${Number(cur[0].key_n)}`}, ${plan.serverId}, ${itemId})
              ON CONFLICT (server_id, key) DO UPDATE SET item_id = EXCLUDED.item_id`,
        );
      }
      const n = (await db.execute(
        sql`UPDATE plugin_plans_projects SET next_n = next_n + 1
            WHERE server_id = ${plan.serverId} AND key = ${key} RETURNING next_n - 1 AS n`,
      )) as unknown as { n: number }[];
      await db.execute(
        sql`UPDATE plugin_plans_items SET key_prefix = ${key}, key_n = ${Number(n[0].n)} WHERE id = ${itemId}`,
      );
    }

    function labelsOf(v: unknown): string[] {
      if (!Array.isArray(v) || v.length > 20) {
        throw new PlanError('labels must be a list of up to 20 words', 400);
      }
      const out: string[] = [];
      for (const x of v) {
        const l = String(x).trim().toLowerCase();
        if (!/^[a-z0-9][a-z0-9._-]{0,39}$/.test(l)) {
          throw new PlanError(
            `label "${String(x)}" must be one word (letters, digits, . _ -)`,
            400,
          );
        }
        if (!out.includes(l)) out.push(l);
      }
      return out;
    }

    /** Every issue the caller can see (in one server, if given), as the board and search see them. */
    async function issuesFor(
      actor: Actor,
      serverId?: string,
    ): Promise<(IssueRow & { j: JqlIssue })[]> {
      const rows = (await db.execute(
        sql`SELECT i.*, COALESCE(a.preferred_username, '') AS created_by_name,
              o.ref AS o_ref, o.raw AS o_raw, o.rev AS o_rev, o.approved_rev AS o_approved_rev,
              COALESCE((SELECT json_agg(x.after_id::text ORDER BY x.after_id) FROM plugin_plans_after x
                WHERE x.item_id = i.id), '[]'::json) AS after_ids,
              p.slug AS p_slug, p.title AS p_title, p.server_id AS p_server, p.project_key AS p_project,
              f.title AS f_title, g.title AS g_title
            FROM plugin_plans_items i
            JOIN plugin_plans_plans p ON p.id = i.plan_id
            LEFT JOIN plugin_plans_phases f ON f.id = i.phase_id
            LEFT JOIN plugin_plans_goals g ON g.id = p.goal_id
            LEFT JOIN actors a ON a.id::text = i.created_by
            LEFT JOIN plugin_plans_outreach o ON o.item_id = i.id
            ${serverId ? sql`WHERE p.server_id = ${serverId}` : sql``}`,
      )) as unknown as (ItemRow & {
        p_slug: string;
        p_title: string;
        p_server: string;
        p_project: string | null;
        f_title: string | null;
        g_title: string | null;
      })[];
      const member = new Map<string, boolean>();
      const out: (IssueRow & { j: JqlIssue })[] = [];
      for (const r of rows) {
        if (!member.has(r.p_server))
          member.set(r.p_server, await canAccess(fastify, actor, r.p_server));
        if (!member.get(r.p_server)) continue;
        const item = toItem(r);
        out.push({
          key: item.key,
          link: item.key
            ? planLink({ key: item.key })
            : planLink({ slug: r.p_slug, item: item.id }),
          item,
          planSlug: r.p_slug,
          planTitle: r.p_title,
          phaseId: item.phaseId,
          phaseTitle: r.f_title,
          goal: r.g_title,
          j: {
            key: item.key,
            project: r.key_prefix,
            status: item.status,
            type: item.kind,
            assignee: item.owner,
            reporter: item.createdBy.name,
            labels: item.labels,
            epic: { slug: r.p_slug, title: r.p_title },
            release: r.f_title,
            goal: r.g_title,
            title: item.title,
            body: item.body,
            rank: item.rank,
            created: item.createdAt,
            updated: item.updatedAt,
          },
        });
      }
      return out;
    }

    const strip = (i: IssueRow & { j: JqlIssue }): IssueRow => {
      const out: IssueRow & { j?: JqlIssue } = { ...i };
      delete out.j;
      return out;
    };

    fastify.get<{ Querystring: { serverId?: string } }>('/projects', async (request, reply) => {
      try {
        const actor = me(request);
        const { serverId } = request.query;
        const rows = (await db.execute(
          serverId
            ? sql`SELECT * FROM plugin_plans_projects WHERE server_id = ${serverId} ORDER BY key`
            : sql`SELECT * FROM plugin_plans_projects ORDER BY key`,
        )) as unknown as { server_id: string; key: string; name: string }[];
        const out: Project[] = [];
        for (const r of rows) {
          if (await canAccess(fastify, actor, r.server_id)) {
            out.push({ key: r.key, name: r.name, serverId: r.server_id });
          }
        }
        return out;
      } catch (err) {
        return fail(reply, err);
      }
    });

    fastify.post<{ Body: Record<string, unknown> }>('/projects', async (request, reply) => {
      try {
        const actor = me(request);
        const b = request.body ?? {};
        const serverId = typeof b.serverId === 'string' ? b.serverId : '';
        if (!serverId || !(await canAccess(fastify, actor, serverId))) {
          throw new PlanError('server not found', 404);
        }
        const key = String(b.key ?? '').toUpperCase();
        if (!KEY_RE.test(key))
          throw new PlanError(
            'key must be 2-10 capital letters or digits, starting with a letter',
            400,
          );
        const name = text(b.name, 'title', true);
        const rows = (await db.execute(
          sql`INSERT INTO plugin_plans_projects (server_id, key, name) VALUES (${serverId}, ${key}, ${name})
              ON CONFLICT DO NOTHING RETURNING key`,
        )) as unknown as { key: string }[];
        if (!rows.length) throw new PlanError(`project ${key} already exists`, 409);
        return reply.status(201).send({ key, name, serverId });
      } catch (err) {
        return fail(reply, err);
      }
    });

    // Search: JQL-lite over every issue the caller can see.
    fastify.get<{ Querystring: { q?: string; serverId?: string; limit?: string } }>(
      '/issues',
      async (request, reply) => {
        try {
          const actor = me(request);
          const all = await issuesFor(actor, request.query.serverId);
          let hits: JqlIssue[];
          try {
            hits = runJql(
              request.query.q ?? '',
              all.map((i) => i.j),
              actor.preferredUsername,
            );
          } catch (err) {
            if (err instanceof JqlError) throw new PlanError(err.message, 400);
            throw err;
          }
          const limit = Math.min(Math.max(Number(request.query.limit) || 200, 1), 1000);
          const byJ = new Map(all.map((i) => [i.j, i]));
          return hits.slice(0, limit).map((j) => {
            return strip(byJ.get(j)!);
          });
        } catch (err) {
          return fail(reply, err);
        }
      },
    );

    // One issue by its key (an old key still resolves to where it went).
    fastify.get<{ Params: { key: string } }>('/issues/:key', async (request, reply) => {
      try {
        const actor = me(request);
        const key = request.params.key.toUpperCase();
        const m = key.match(/^([A-Z][A-Z0-9]{1,9})-(\d{1,9})$/);
        if (!m) throw new PlanError('issue not found', 404);
        const ids = (await db.execute(
          sql`SELECT i.id, p.server_id FROM plugin_plans_items i JOIN plugin_plans_plans p ON p.id = i.plan_id
              WHERE i.key_prefix = ${m[1]} AND i.key_n = ${Number(m[2])}
              UNION ALL
              SELECT k.item_id AS id, k.server_id FROM plugin_plans_key_aliases k WHERE k.key = ${key}`,
        )) as unknown as { id: string; server_id: string }[];
        for (const r of ids) {
          if (!(await canAccess(fastify, actor, r.server_id))) continue;
          const hit = (await issuesFor(actor, r.server_id)).find((i) => i.item.id === r.id);
          if (hit) {
            return strip(hit);
          }
        }
        throw new PlanError('issue not found', 404);
      } catch (err) {
        return fail(reply, err);
      }
    });

    // ── the work ledger: what each issue cost, for Kohl, the familiars, researchers ──

    type WorkScope = 'item' | 'plan' | 'goal';
    type FastifyReplyLike = {
      header: (k: string, v: string) => unknown;
      send: (b: unknown) => unknown;
    };
    const WORK_SCOPES: readonly WorkScope[] = ['item', 'plan', 'goal'];

    async function workReaders(serverId: string): Promise<string[]> {
      const rows = (await db.execute(
        sql`SELECT work_readers FROM plugin_plans_settings WHERE server_id = ${serverId}`,
      )) as unknown as { work_readers: unknown }[];
      return json<string[]>((rows[0]?.work_readers ?? []) as string[]).filter(
        (n) => typeof n === 'string',
      );
    }

    /** The owner, and the members the owner named (the familiars). Nobody else. */
    async function mayReadWork(serverId: string, actor: Actor): Promise<boolean> {
      if (await isServerOwner(serverId, actor)) return true;
      if (!(await canAccess(fastify, actor, serverId))) return false;
      const name = actor.preferredUsername.toLowerCase();
      return (await workReaders(serverId)).includes(name);
    }

    /** What a scope covers, resolved by internal ids (keys and slugs can move). */
    async function workTarget(
      actor: Actor,
      scope: WorkScope,
      ref: string,
    ): Promise<{ serverId: string; id: string; title: string }> {
      if (scope === 'plan') {
        const plan = await planFor(actor, ref);
        return { serverId: plan.serverId, id: plan.id, title: plan.title };
      }
      if (scope === 'goal') {
        const g = await goalFor(actor, ref);
        return { serverId: g.server_id, id: g.id, title: g.title };
      }
      const key = ref.toUpperCase();
      const m = key.match(/^([A-Z][A-Z0-9]{1,9})-(\d{1,9})$/);
      const uuid = /^[0-9a-f-]{36}$/i.test(ref) ? ref.toLowerCase() : null;
      if (!m && !uuid) throw new PlanError('issue not found', 404);
      const rows = (await db.execute(
        m
          ? sql`SELECT i.id::text AS id, p.server_id, i.title FROM plugin_plans_items i
                  JOIN plugin_plans_plans p ON p.id = i.plan_id
                  WHERE i.key_prefix = ${m[1]} AND i.key_n = ${Number(m[2])}
                UNION ALL
                SELECT i.id::text, k.server_id, i.title FROM plugin_plans_key_aliases k
                  JOIN plugin_plans_items i ON i.id = k.item_id WHERE k.key = ${key}`
          : sql`SELECT i.id::text AS id, p.server_id, i.title FROM plugin_plans_items i
                  JOIN plugin_plans_plans p ON p.id = i.plan_id WHERE i.id::text = ${uuid}`,
      )) as unknown as { id: string; server_id: string; title: string }[];
      for (const r of rows) {
        if (await canAccess(fastify, actor, r.server_id)) {
          return { serverId: r.server_id, id: r.id, title: r.title };
        }
      }
      throw new PlanError('issue not found', 404);
    }

    /** The export for a scope, by internal id: no actor (a share link reads it too). */
    async function workExport(scope: WorkScope, id: string, title: string): Promise<WorkExport> {
      const where =
        scope === 'item'
          ? sql`i.id::text = ${id}`
          : scope === 'plan'
            ? sql`p.id::text = ${id}`
            : sql`p.goal_id::text = ${id}`;
      const rows = (await db.execute(
        sql`SELECT i.id::text AS id, i.key_prefix, i.key_n, i.title, i.status, p.title AS p_title
            FROM plugin_plans_items i JOIN plugin_plans_plans p ON p.id = i.plan_id
            WHERE ${where} ORDER BY p.created_at, i.key_n NULLS LAST, i.created_at`,
      )) as unknown as {
        id: string;
        key_prefix: string | null;
        key_n: number | null;
        title: string;
        status: string;
        p_title: string;
      }[];
      const spans = spansFor(rows.map((r) => r.id));
      const issues: ExportIssue[] = rows.map((r) => ({
        key: r.key_prefix && r.key_n ? `${r.key_prefix}-${r.key_n}` : null,
        title: r.title,
        plan: r.p_title,
        status: r.status,
        spans: spans.get(r.id) ?? [],
      }));
      const label = scope === 'item' && issues[0]?.key ? `${issues[0].key} ${title}` : title;
      return buildExport(scope, `Work ledger: ${label}`, issues);
    }

    function sendExport(
      reply: FastifyReplyLike,
      x: WorkExport,
      format: string | undefined,
      download: boolean,
    ) {
      const name = `work-${x.title
        .replace(/^Work ledger: /, '')
        .replace(/[^A-Za-z0-9-]+/g, '-')
        .slice(0, 60)}`;
      if (format === 'md') {
        reply.header('content-type', 'text/markdown; charset=utf-8');
        if (download) reply.header('content-disposition', `attachment; filename="${name}.md"`);
        return reply.send(exportMarkdown(x));
      }
      if (download) reply.header('content-disposition', `attachment; filename="${name}.json"`);
      return reply.send(x);
    }

    const scopeOf = (v: unknown): WorkScope => {
      if (!WORK_SCOPES.includes(v as WorkScope)) {
        throw new PlanError('scope must be item, plan or goal', 400);
      }
      return v as WorkScope;
    };

    // Who may read here, and whether the caller may mint share links.
    fastify.get<{ Querystring: { serverId?: string } }>('/work/access', async (request, reply) => {
      try {
        const actor = me(request);
        const serverId = request.query.serverId ?? '';
        if (!serverId || !(await canAccess(fastify, actor, serverId))) {
          return { read: false, share: false };
        }
        const owner = await isServerOwner(serverId, actor);
        return {
          read: await mayReadWork(serverId, actor),
          share: owner,
          ...(owner ? { readers: await workReaders(serverId) } : {}),
        };
      } catch (err) {
        return fail(reply, err);
      }
    });

    // The owner names who else reads the numbers (on the house: the familiars).
    fastify.put<{ Body: { serverId?: string; readers?: unknown } }>(
      '/work/readers',
      async (request, reply) => {
        try {
          const actor = me(request);
          const { serverId, readers } = request.body ?? {};
          if (!serverId || !(await isServerOwner(serverId, actor))) {
            throw new PlanError('only the server owner sets who reads the work ledger', 403);
          }
          if (
            !Array.isArray(readers) ||
            readers.length > 50 ||
            !readers.every((n) => typeof n === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(n))
          ) {
            throw new PlanError('readers must be a list of usernames', 400);
          }
          const list = [...new Set((readers as string[]).map((n) => n.toLowerCase()))];
          await db.execute(
            sql`INSERT INTO plugin_plans_settings (server_id, work_readers)
                VALUES (${serverId}, ${JSON.stringify(list)}::jsonb)
                ON CONFLICT (server_id) DO UPDATE SET work_readers = EXCLUDED.work_readers, updated_at = NOW()`,
          );
          return { readers: list };
        } catch (err) {
          return fail(reply, err);
        }
      },
    );

    // One issue's, plan's or goal's work: JSON, or Markdown to hand to someone.
    fastify.get<{
      Querystring: { scope?: string; ref?: string; format?: string; download?: string };
    }>('/work', async (request, reply) => {
      try {
        const actor = me(request);
        const scope = scopeOf(request.query.scope ?? 'item');
        const t = await workTarget(actor, scope, request.query.ref ?? '');
        if (!(await mayReadWork(t.serverId, actor))) {
          throw new PlanError('the work ledger is for the owner and the readers they name', 403);
        }
        return sendExport(
          reply,
          await workExport(scope, t.id, t.title),
          request.query.format,
          request.query.download === '1',
        );
      } catch (err) {
        return fail(reply, err);
      }
    });

    // The owner mints an expiring link to one export, for a researcher.
    fastify.post<{ Body: { scope?: string; ref?: string; hours?: unknown; note?: unknown } }>(
      '/work/shares',
      async (request, reply) => {
        try {
          const actor = me(request);
          const scope = scopeOf(request.body?.scope);
          const t = await workTarget(actor, scope, String(request.body?.ref ?? ''));
          if (!(await isServerOwner(t.serverId, actor))) {
            throw new PlanError('only the server owner shares the work ledger', 403);
          }
          const hours = request.body?.hours === undefined ? 168 : Number(request.body.hours);
          if (!Number.isFinite(hours) || hours <= 0 || hours > 720) {
            throw new PlanError('hours must be between 0 and 720', 400);
          }
          const note =
            typeof request.body?.note === 'string' ? request.body.note.slice(0, 200) : null;
          const token = randomBytes(24).toString('base64url');
          const hash = createHash('sha256').update(token).digest('hex');
          const rows = (await db.execute(
            sql`INSERT INTO plugin_plans_work_shares
                  (token_hash, server_id, scope, ref, title, note, created_by, expires_at)
                VALUES (${hash}, ${t.serverId}, ${scope}, ${t.id}, ${t.title}, ${note}, ${actor.id},
                        NOW() + make_interval(secs => ${Math.round(hours * 3600)}))
                RETURNING id::text, expires_at`,
          )) as unknown as { id: string; expires_at: Date | string }[];
          // The token is shown once; only its hash is kept.
          return reply.status(201).send({
            id: rows[0].id,
            url: `/plugins/plans/work/shared/${token}`,
            expiresAt: iso(rows[0].expires_at),
          });
        } catch (err) {
          return fail(reply, err);
        }
      },
    );

    fastify.get<{ Querystring: { serverId?: string } }>('/work/shares', async (request, reply) => {
      try {
        const actor = me(request);
        const serverId = request.query.serverId ?? '';
        if (!serverId || !(await isServerOwner(serverId, actor))) {
          throw new PlanError('only the server owner sees share links', 403);
        }
        const rows = (await db.execute(
          sql`SELECT id::text, scope, title, note, created_at, expires_at, revoked_at, opened, last_opened_at
              FROM plugin_plans_work_shares WHERE server_id = ${serverId} ORDER BY created_at DESC LIMIT 200`,
        )) as unknown as {
          id: string;
          scope: string;
          title: string;
          note: string | null;
          created_at: Date | string;
          expires_at: Date | string;
          revoked_at: Date | string | null;
          opened: number;
          last_opened_at: Date | string | null;
        }[];
        return rows.map((r) => ({
          id: r.id,
          scope: r.scope,
          title: r.title,
          note: r.note,
          createdAt: iso(r.created_at),
          expiresAt: iso(r.expires_at),
          revokedAt: r.revoked_at ? iso(r.revoked_at) : null,
          opened: r.opened,
          lastOpenedAt: r.last_opened_at ? iso(r.last_opened_at) : null,
        }));
      } catch (err) {
        return fail(reply, err);
      }
    });

    fastify.post<{ Params: { id: string } }>('/work/shares/:id/revoke', async (request, reply) => {
      try {
        const actor = me(request);
        const rows = (await db.execute(
          sql`SELECT server_id FROM plugin_plans_work_shares WHERE id::text = ${request.params.id}`,
        )) as unknown as { server_id: string }[];
        if (!rows[0] || !(await isServerOwner(rows[0].server_id, actor))) {
          throw new PlanError('share not found', 404);
        }
        await db.execute(
          sql`UPDATE plugin_plans_work_shares SET revoked_at = COALESCE(revoked_at, NOW())
              WHERE id::text = ${request.params.id}`,
        );
        return { ok: true };
      } catch (err) {
        return fail(reply, err);
      }
    });

    // Public: the one export a share link names, until it expires or is revoked.
    fastify.get<{ Params: { token: string }; Querystring: { format?: string } }>(
      '/work/shared/:token',
      async (request, reply) => {
        try {
          const hash = createHash('sha256').update(request.params.token).digest('hex');
          const rows = (await db.execute(
            sql`UPDATE plugin_plans_work_shares SET opened = opened + 1, last_opened_at = NOW()
                WHERE token_hash = ${hash} AND revoked_at IS NULL AND expires_at > NOW()
                RETURNING scope, ref, title`,
          )) as unknown as { scope: WorkScope; ref: string; title: string }[];
          if (!rows[0]) throw new PlanError('this link has expired or was revoked', 404);
          const x = await workExport(rows[0].scope, rows[0].ref, rows[0].title);
          return sendExport(reply, x, request.query.format === 'json' ? 'json' : 'md', false);
        } catch (err) {
          return fail(reply, err);
        }
      },
    );

    // ── goals, above plans ─────────────────────────────────────────────

    async function goalFor(actor: Actor, slug: string): Promise<GoalRow> {
      const rows = (await db.execute(
        sql`${GOAL_SELECT} WHERE g.slug = ${slug}`,
      )) as unknown as GoalRow[];
      const g = rows[0];
      if (!g || !(await canAccess(fastify, actor, g.server_id))) {
        throw new PlanError('goal not found', 404);
      }
      return g;
    }

    async function toGoal(g: GoalRow, actor: Actor): Promise<Goal> {
      const plans = (await db.execute(
        sql`SELECT slug, title, status FROM plugin_plans_plans WHERE goal_id = ${g.id} ORDER BY created_at`,
      )) as unknown as { slug: string; title: string; status: PlanStatus }[];
      return {
        id: g.id,
        slug: g.slug,
        serverId: g.server_id,
        title: g.title,
        doneMeans: g.done_means,
        summary: g.summary,
        escalation: g.escalation,
        owner: g.owner,
        status: g.status,
        go: g.go_by && g.go_at ? { by: g.go_by, at: iso(g.go_at) } : null,
        createdBy: { id: g.created_by, name: g.created_by_name },
        createdAt: iso(g.created_at),
        updatedAt: iso(g.updated_at),
        plans: plans.map((p) => ({ ...p, link: planLink({ slug: p.slug }) })),
        link: planLink({ goal: g.slug }),
        canGo: await isServerOwner(g.server_id, actor),
      };
    }

    async function goalLog(
      g: GoalRow,
      actor: Actor,
      surface: string,
      action: string,
      d: Record<string, unknown> = {},
    ) {
      await db.execute(
        sql`INSERT INTO plugin_plans_goal_events (goal_id, actor_id, actor_name, surface, action, detail)
            VALUES (${g.id}, ${actor.id}, ${actor.preferredUsername}, ${surface}, ${action},
                    ${JSON.stringify(d)}::jsonb)`,
      );
      await db.execute(sql`UPDATE plugin_plans_goals SET updated_at = NOW() WHERE id = ${g.id}`);
    }

    async function plansUnder(goalId: string): Promise<Plan[]> {
      const rows = (await db.execute(
        sql`${PLAN_SELECT} WHERE p.goal_id = ${goalId} ORDER BY p.created_at`,
      )) as unknown as PlanRow[];
      return rows.map(toPlan);
    }

    /** Take back what a goal approved in a plan: approved phases that aren't
     * done go back to proposed, approvals cleared. Returns how many. */
    async function unGoal(plan: Plan, actor: Actor, surface: string, why: string): Promise<number> {
      const back = (await db.execute(
        sql`UPDATE plugin_plans_phases SET status = 'proposed', proposed_at = NOW(),
            unseen = NULL, updated_at = NOW()
            WHERE plan_id = ${plan.id} AND status = 'approved' RETURNING id`,
      )) as unknown as { id: string }[];
      for (const f of back) {
        await db.execute(sql`DELETE FROM plugin_plans_approvals WHERE phase_id = ${f.id}`);
      }
      if (back.length)
        await log(plan, actor, surface, 'goal-approval-void', { why, phases: back.length });
      return back.length;
    }

    /** A goal's go reaches its plans: every draft or proposed phase nobody holds. */
    async function goalReaches(plan: Plan, actor: Actor, surface: string) {
      const phases = (await db.execute(
        sql`SELECT id FROM plugin_plans_phases WHERE plan_id = ${plan.id}
            AND status IN ('draft', 'proposed') AND held_by IS NULL ORDER BY position`,
      )) as unknown as { id: string }[];
      for (const f of phases) await applyCover(plan, f.id, actor, surface, null);
    }

    /** Who may file a plan under (or take it out of) a goal: its owner, or the server's owner. */
    async function mayFile(g: GoalRow, actor: Actor) {
      const mine = actor.preferredUsername.toLowerCase();
      if ((await accountName(g.owner)).toLowerCase() === mine) return;
      if (await isServerOwner(g.server_id, actor)) return;
      throw new PlanError(
        `only ${g.owner} or the server's owner can file plans under this goal`,
        403,
      );
    }

    fastify.get<{ Querystring: { serverId?: string } }>('/goals', async (request, reply) => {
      try {
        const actor = me(request);
        const { serverId } = request.query;
        const rows = (await db.execute(
          serverId
            ? sql`${GOAL_SELECT} WHERE g.server_id = ${serverId} ORDER BY g.created_at`
            : sql`${GOAL_SELECT} ORDER BY g.created_at`,
        )) as unknown as GoalRow[];
        const out: Goal[] = [];
        for (const g of rows) {
          if (await canAccess(fastify, actor, g.server_id)) out.push(await toGoal(g, actor));
        }
        return out;
      } catch (err) {
        return fail(reply, err);
      }
    });

    fastify.post<{ Body: Record<string, unknown> }>('/goals', async (request, reply) => {
      try {
        const actor = me(request);
        const b = request.body ?? {};
        const serverId = typeof b.serverId === 'string' ? b.serverId : '';
        if (!serverId || !(await canAccess(fastify, actor, serverId))) {
          throw new PlanError('server not found', 404);
        }
        const title = text(b.title, 'title', true);
        const ownerRaw = text(b.owner, 'title', true).trim().replace(/^@/, '');
        if (!/^[\w.-]{1,64}$/.test(ownerRaw)) throw new PlanError('owner must be a username', 400);
        const owner = await accountName(ownerRaw);
        const slug = slugify(title);
        await db.execute(
          sql`INSERT INTO plugin_plans_goals (slug, server_id, title, done_means, summary, escalation, owner, created_by)
              VALUES (${slug}, ${serverId}, ${title}, ${text(b.doneMeans, 'goal')}, ${text(b.summary, 'narrative')},
                      ${text(b.escalation, 'narrative')}, ${owner}, ${actor.id})`,
        );
        const g = await goalFor(actor, slug);
        await goalLog(g, actor, surfaceOf(request.headers, actor), 'goal-created', {
          title,
          owner,
        });
        return reply.status(201).send(await toGoal(g, actor));
      } catch (err) {
        return fail(reply, err);
      }
    });

    fastify.get<{ Params: { slug: string } }>('/goals/:slug', async (request, reply) => {
      try {
        const actor = me(request);
        const g = await goalFor(actor, request.params.slug);
        const events = (await db.execute(
          sql`SELECT seq, actor_id, actor_name, surface, action, detail, at
              FROM plugin_plans_goal_events WHERE goal_id = ${g.id} ORDER BY seq`,
        )) as unknown as EventRow[];
        return {
          ...(await toGoal(g, actor)),
          events: events.map((e) => ({
            seq: Number(e.seq),
            actor: { id: e.actor_id, name: e.actor_name },
            surface: e.surface,
            action: e.action,
            detail: json<Record<string, unknown>>(e.detail),
            at: iso(e.at),
          })),
        };
      } catch (err) {
        return fail(reply, err);
      }
    });

    // Edit a goal. While it has a go, what it covers (title, done, what
    // escalates, its owner, its status) is the server owner's to change;
    // the goal's owner keeps the summary current.
    fastify.patch<{ Params: { slug: string }; Body: Record<string, unknown> }>(
      '/goals/:slug',
      async (request, reply) => {
        try {
          const actor = me(request);
          const g = await goalFor(actor, request.params.slug);
          const b = request.body ?? {};
          const kohl = await isServerOwner(g.server_id, actor);
          const isOwner =
            (await accountName(g.owner)).toLowerCase() === actor.preferredUsername.toLowerCase();
          const next = {
            title: b.title !== undefined ? text(b.title, 'title', true) : g.title,
            done_means: b.doneMeans !== undefined ? text(b.doneMeans, 'goal') : g.done_means,
            summary: b.summary !== undefined ? text(b.summary, 'narrative') : g.summary,
            escalation: b.escalation !== undefined ? text(b.escalation, 'narrative') : g.escalation,
            owner:
              b.owner !== undefined
                ? await accountName(text(b.owner, 'title', true).trim().replace(/^@/, ''))
                : g.owner,
            status: g.status,
          };
          if (b.status !== undefined) {
            if (!['done', 'dropped'].includes(b.status as string)) {
              throw new PlanError(
                'status can be set to done or dropped (a go is POST .../go)',
                400,
              );
            }
            next.status = b.status as GoalStatus;
          }
          const changes: Record<string, { before: unknown; after: unknown }> = {};
          for (const k of Object.keys(next) as (keyof typeof next)[]) {
            if (next[k] !== g[k]) changes[k] = { before: g[k], after: next[k] };
          }
          if (!Object.keys(changes).length) return await toGoal(g, actor);
          const scope = Object.keys(changes).some((k) => k !== 'summary');
          if (!kohl && !(isOwner || !scope)) {
            throw new PlanError(`only ${g.owner} or the server's owner can edit this goal`, 403);
          }
          if (!kohl && scope && (g.status === 'approved' || changes.status || changes.owner)) {
            throw new PlanError(
              "this goal has Kohl's go: what it covers is the server owner's to change (the summary is yours)",
              403,
            );
          }
          await db.execute(
            sql`UPDATE plugin_plans_goals SET title = ${next.title}, done_means = ${next.done_means},
                summary = ${next.summary}, escalation = ${next.escalation}, owner = ${next.owner},
                status = ${next.status}, updated_at = NOW() WHERE id = ${g.id}`,
          );
          await goalLog(g, actor, surfaceOf(request.headers, actor), 'goal-edited', { changes });
          return await toGoal(await goalFor(actor, g.slug), actor);
        } catch (err) {
          return fail(reply, err);
        }
      },
    );

    // Kohl's go: the goal's plans are approved, now and as they're filed.
    fastify.post<{ Params: { slug: string } }>('/goals/:slug/go', async (request, reply) => {
      try {
        const actor = me(request);
        const g = await goalFor(actor, request.params.slug);
        if (!(await isServerOwner(g.server_id, actor))) {
          throw new PlanError(
            "only the server's owner, from their own account, gives a goal its go",
            403,
          );
        }
        if (g.status !== 'proposed') {
          throw new PlanError(`only a proposed goal gets a go (this one is ${g.status})`, 409);
        }
        const surface = surfaceOf(request.headers, actor);
        await db.execute(
          sql`UPDATE plugin_plans_goals SET status = 'approved', go_by = ${actor.preferredUsername},
              go_at = NOW(), updated_at = NOW() WHERE id = ${g.id}`,
        );
        await goalLog(g, actor, surface, 'goal-go', { owner: g.owner });
        for (const plan of await plansUnder(g.id)) {
          await log(plan, actor, surface, 'goal-go', {
            goal: g.slug,
            title: g.title,
            owner: g.owner,
          });
          await goalReaches(plan, actor, surface);
        }
        return await toGoal(await goalFor(actor, g.slug), actor);
      } catch (err) {
        return fail(reply, err);
      }
    });

    // Kohl takes the go back: every unfinished plan under it goes back to proposed.
    fastify.post<{ Params: { slug: string }; Body: { reason?: unknown } }>(
      '/goals/:slug/revoke',
      async (request, reply) => {
        try {
          const actor = me(request);
          const g = await goalFor(actor, request.params.slug);
          if (!(await isServerOwner(g.server_id, actor))) {
            throw new PlanError("only the server's owner can revoke a goal's go", 403);
          }
          if (g.status !== 'approved') {
            throw new PlanError(
              `only a goal with a go can be revoked (this one is ${g.status})`,
              409,
            );
          }
          const reason =
            request.body?.reason === undefined ? null : text(request.body.reason, 'text');
          const surface = surfaceOf(request.headers, actor);
          await db.execute(
            sql`UPDATE plugin_plans_goals SET status = 'proposed', go_by = NULL, go_at = NULL,
                updated_at = NOW() WHERE id = ${g.id}`,
          );
          let phases = 0;
          for (const plan of await plansUnder(g.id)) {
            phases += await unGoal(plan, actor, surface, `goal "${g.title}" revoked`);
          }
          await goalLog(g, actor, surface, 'goal-revoked', {
            phases,
            ...(reason ? { reason } : {}),
          });
          return await toGoal(await goalFor(actor, g.slug), actor);
        } catch (err) {
          return fail(reply, err);
        }
      },
    );

    // ── default go: the whole plan's yes, holds, silence ───────────────

    // One yes for the plan: once every approver has said it, every phase is
    // approved, now and later (Kohl, 2026-12-14). A held phase stays held.
    fastify.post<{ Params: { slug: string } }>('/plans/:slug/approve', async (request, reply) => {
      try {
        const actor = me(request);
        const plan = await planFor(actor, request.params.slug);
        const approvers = await approversOf(plan);
        if (!isApprover(approvers, actor)) {
          throw new PlanError(
            `only ${approvers.join(' and ') || "the server's owner"} can approve a plan`,
            403,
          );
        }
        if (plan.goalId) {
          throw new PlanError(
            "this plan is filed under a goal: the goal's go approves it, not a plan yes",
            409,
          );
        }
        const surface = surfaceOf(request.headers, actor);
        const was = await wholeOf(plan, approvers);
        await db.execute(
          sql`INSERT INTO plugin_plans_whole (plan_id, actor_id, actor_name)
              VALUES (${plan.id}, ${actor.id}, ${actor.preferredUsername})
              ON CONFLICT (plan_id, actor_id) DO NOTHING`,
        );
        await log(plan, actor, surface, 'plan-yes', {});
        const now = await wholeOf(plan, approvers);
        if (now.whole && !was.whole) {
          await log(plan, actor, surface, 'plan-approved', { approvers });
          const phases = (await db.execute(
            sql`SELECT id FROM plugin_plans_phases WHERE plan_id = ${plan.id}
                AND status IN ('draft', 'proposed') AND held_by IS NULL ORDER BY position`,
          )) as unknown as { id: string }[];
          for (const f of phases) await applyCover(plan, f.id, actor, surface, null);
        }
        return await detail(plan, actor);
      } catch (err) {
        return fail(reply, err);
      }
    });

    // Take the plan's yes back: every unfinished approved phase goes back to
    // proposed, its approvals cleared. Work already started keeps its status.
    fastify.post<{ Params: { slug: string }; Body: { reason?: unknown } }>(
      '/plans/:slug/revoke',
      async (request, reply) => {
        try {
          const actor = me(request);
          const plan = await planFor(actor, request.params.slug);
          const approvers = await approversOf(plan);
          if (!isApprover(approvers, actor)) {
            throw new PlanError('only an approver can revoke a plan', 403);
          }
          const gone = (await db.execute(
            sql`DELETE FROM plugin_plans_whole WHERE plan_id = ${plan.id} AND actor_id = ${actor.id}
                RETURNING actor_id`,
          )) as unknown as { actor_id: string }[];
          if (!gone.length) throw new PlanError("you haven't approved this plan", 409);
          const reason =
            request.body?.reason === undefined ? null : text(request.body.reason, 'text');
          const surface = surfaceOf(request.headers, actor);
          const back = (await db.execute(
            sql`UPDATE plugin_plans_phases SET status = 'proposed', proposed_at = NOW(),
                unseen = NULL, updated_at = NOW()
                WHERE plan_id = ${plan.id} AND status = 'approved' RETURNING id`,
          )) as unknown as { id: string }[];
          for (const f of back) {
            await db.execute(sql`DELETE FROM plugin_plans_approvals WHERE phase_id = ${f.id}`);
          }
          await log(plan, actor, surface, 'plan-revoked', {
            phases: back.length,
            ...(reason ? { reason } : {}),
          });
          return await detail(plan, actor);
        } catch (err) {
          return fail(reply, err);
        }
      },
    );

    // Kohl sets who must say yes to one phase (Kohl, 2026-12-15: a phase of
    // synthetic daemons only needn't wait on Cass, whose line is her data).
    // needsYesFrom replaces the plan's list for this phase; null inherits it.
    // The server's owner, as a person, only: nobody else, and no agent.
    fastify.put<{ Params: { id: string }; Body: { needsYesFrom?: unknown } }>(
      '/phases/:id/approvers',
      async (request, reply) => {
        try {
          const actor = me(request);
          const { plan, phase } = await phaseFor(actor, request.params.id);
          if (!(await isServerOwner(plan.serverId, actor))) {
            throw new PlanError(
              "only the server's owner, from their own account, sets a phase's approvers",
              403,
            );
          }
          const raw = request.body?.needsYesFrom;
          const want = raw === null ? null : names(raw);
          const before = phaseNeeds(phase);
          if (JSON.stringify(want) === JSON.stringify(before)) return await detail(plan, actor);
          const was = await approversOf(plan, before);
          const now = await approversOf(plan, want);
          const lower = (xs: string[]) => xs.map((x) => x.toLowerCase());
          const removed = was.filter((n) => !lower(now).includes(n.toLowerCase()));
          const added = now.filter((n) => !lower(was).includes(n.toLowerCase()));
          const surface = surfaceOf(request.headers, actor);
          await db.execute(
            sql`UPDATE plugin_plans_phases
                SET needs_yes_from = ${want === null ? null : JSON.stringify(want)}::jsonb, updated_at = NOW()
                WHERE id = ${phase.id}`,
          );
          // Removed people see it in the plan's history, by name.
          await log(
            plan,
            actor,
            surface,
            'phase-approvers',
            { before, after: want, removed, added, approvers: now },
            { phaseId: phase.id },
          );
          if (added.length && phase.status === 'approved') {
            // Someone newly required hasn't said yes to what's approved.
            await voidApproval(plan, phase.id, actor, surface, true);
          } else if (phase.status === 'proposed' && !phase.held_by) {
            // Fewer to wait on: if everyone left has said yes, it's approved.
            const said = (await db.execute(
              sql`SELECT actor_name FROM plugin_plans_approvals WHERE phase_id = ${phase.id}`,
            )) as unknown as { actor_name: string }[];
            if (
              said.length &&
              awaiting(
                now,
                said.map((r) => r.actor_name),
              ).length === 0
            ) {
              await setPhase(plan, phase, actor, surface, 'approved', 'phase-approved', {
                how: 'click',
                approvers: now,
                why: 'everyone still required had said yes',
              });
            } else {
              await applyCover(plan, phase.id, actor, surface, null);
            }
          }
          return await detail(plan, actor);
        } catch (err) {
          return fail(reply, err);
        }
      },
    );

    // Hold: an approver's veto. The phase stays proposed (an approved one
    // goes back) whatever else says yes, until its holder lifts it.
    fastify.post<{ Params: { id: string }; Body: { reason?: unknown } }>(
      '/phases/:id/hold',
      async (request, reply) => {
        try {
          const actor = me(request);
          const { plan, phase } = await phaseFor(actor, request.params.id);
          if (!isApprover(await approversOf(plan, phaseNeeds(phase)), actor)) {
            throw new PlanError('only an approver can hold a phase', 403);
          }
          if (!['draft', 'proposed', 'approved'].includes(phase.status)) {
            throw new PlanError(`a ${phase.status} phase can't be held`, 409);
          }
          const reason = text(request.body?.reason, 'text');
          const surface = surfaceOf(request.headers, actor);
          await db.execute(
            sql`UPDATE plugin_plans_phases SET held_by = ${actor.preferredUsername}, held_at = NOW(),
                hold_reason = ${reason}, unseen = NULL, updated_at = NOW() WHERE id = ${phase.id}`,
          );
          if (phase.status === 'approved') {
            await db.execute(sql`DELETE FROM plugin_plans_approvals WHERE phase_id = ${phase.id}`);
            await setPhase(plan, phase, actor, surface, 'proposed', 'phase-held', {
              from: 'approved',
              ...(reason ? { reason } : {}),
            });
          } else {
            await log(plan, actor, surface, 'phase-held', reason ? { reason } : {}, {
              phaseId: phase.id,
            });
          }
          return await detail(plan, actor);
        } catch (err) {
          return fail(reply, err);
        }
      },
    );

    // Lift a hold: its holder (or the server's owner). The silence clock
    // starts again; under the whole plan's yes, it's approved now.
    fastify.post<{ Params: { id: string } }>('/phases/:id/lift', async (request, reply) => {
      try {
        const actor = me(request);
        const { plan, phase } = await phaseFor(actor, request.params.id);
        if (!phase.held_by) throw new PlanError('this phase is not held', 409);
        const mine = actor.preferredUsername.toLowerCase();
        if (phase.held_by.toLowerCase() !== mine && !(await isKohl(plan, actor))) {
          throw new PlanError(
            `only ${phase.held_by} or the server's owner can lift this hold`,
            403,
          );
        }
        const surface = surfaceOf(request.headers, actor);
        await db.execute(
          sql`UPDATE plugin_plans_phases SET held_by = NULL, held_at = NULL, hold_reason = '',
              proposed_at = CASE WHEN status = 'proposed' THEN NOW() ELSE proposed_at END,
              updated_at = NOW() WHERE id = ${phase.id}`,
        );
        await log(
          plan,
          actor,
          surface,
          'phase-lifted',
          { heldBy: phase.held_by },
          {
            phaseId: phase.id,
          },
        );
        if (phase.status !== 'draft') await applyCover(plan, phase.id, actor, surface, null);
        return await detail(plan, actor);
      } catch (err) {
        return fail(reply, err);
      }
    });

    // An approver has looked: the phase leaves the digest.
    fastify.post<{ Params: { id: string } }>('/phases/:id/seen', async (request, reply) => {
      try {
        const actor = me(request);
        const { plan, phase } = await phaseFor(actor, request.params.id);
        if (!isApprover(await approversOf(plan, phaseNeeds(phase)), actor)) {
          throw new PlanError('only an approver can mark a phase seen', 403);
        }
        await db.execute(sql`UPDATE plugin_plans_phases SET unseen = NULL WHERE id = ${phase.id}`);
        return await detail(plan, actor);
      } catch (err) {
        return fail(reply, err);
      }
    });

    // ── items ──────────────────────────────────────────────────────────

    /** Move an item to another plan (and optionally a phase of it). History
     * stays where it happened; each plan logs its side. A send approval is
     * about the draft, not its plan, so it holds; phase approvals on both
     * sides don't, since what they approved changed. */
    async function moveItem(
      plan: Plan,
      item: ItemRow,
      actor: Actor,
      surface: string,
      b: Record<string, unknown>,
    ): Promise<Plan> {
      const extra = Object.keys(b).filter((k) => k !== 'planSlug' && k !== 'phaseId');
      if (extra.length) {
        throw new PlanError(`move first, then edit (${extra.join(', ')} came with planSlug)`, 400);
      }
      if (typeof b.planSlug !== 'string') throw new PlanError('planSlug must be a plan slug', 400);
      const target = await planFor(actor, b.planSlug);
      const phaseId = await phaseIn(target, b.phaseId);
      const pos = (await db.execute(
        sql`SELECT COALESCE(MAX(position), -1) + 1 AS n FROM plugin_plans_items WHERE plan_id = ${target.id}`,
      )) as unknown as { n: number }[];
      await db.execute(
        sql`UPDATE plugin_plans_items SET plan_id = ${target.id}, phase_id = ${phaseId},
            position = ${Number(pos[0]?.n ?? 0)}, updated_at = NOW() WHERE id = ${item.id}`,
      );
      await log(
        plan,
        actor,
        surface,
        'item-moved-out',
        { to: target.slug, title: item.title },
        {
          phaseId: item.phase_id,
          itemId: item.id,
        },
      );
      await log(
        target,
        actor,
        surface,
        'item-moved-in',
        { from: plan.slug, title: item.title },
        {
          phaseId,
          itemId: item.id,
        },
      );
      await voidApproval(plan, item.phase_id, actor, surface);
      await voidApproval(target, phaseId, actor, surface);
      await keyItem(target, item.id);
      return target;
    }

    async function phaseIn(plan: Plan, phaseId: unknown): Promise<string | null> {
      if (phaseId === undefined || phaseId === null) return null;
      if (typeof phaseId !== 'string' || !UUID_RE.test(phaseId)) {
        throw new PlanError('phaseId must be a phase of this plan', 400);
      }
      const rows = (await db.execute(
        sql`SELECT id FROM plugin_plans_phases WHERE id = ${phaseId} AND plan_id = ${plan.id}`,
      )) as unknown as { id: string }[];
      if (!rows[0]) throw new PlanError('phaseId must be a phase of this plan', 400);
      return phaseId;
    }

    function kindOf(v: unknown): ItemKind {
      if (typeof v !== 'string' || !ITEM_KINDS.includes(v as ItemKind)) {
        throw new PlanError(`kind must be one of ${ITEM_KINDS.join(', ')}`, 400);
      }
      return v as ItemKind;
    }

    /** A decision item that's the server owner's is decided (or reassigned) by them alone:
     * no goal, plan yes or silence decides it. */
    async function kohlDecides(plan: Plan, item: ItemRow, actor: Actor) {
      if (item.kind !== 'decision' || !item.owner) return;
      const owner = (await ownerName(plan.serverId))?.toLowerCase();
      if (!owner || (await accountName(item.owner)).toLowerCase() !== owner) return;
      if (await isServerOwner(plan.serverId, actor)) return;
      throw new PlanError(`this decision is ${item.owner}'s: only they decide it`, 403);
    }

    function ownerOf(v: unknown): string | null {
      if (v === undefined || v === null || v === '') return null;
      if (typeof v !== 'string' || !USERNAME_RE.test(v)) {
        throw new PlanError('owner must be a username', 400);
      }
      return v.toLowerCase();
    }

    fastify.post<{ Params: { slug: string }; Body: Record<string, unknown> }>(
      '/plans/:slug/items',
      async (request, reply) => {
        try {
          const actor = me(request);
          const plan = await planFor(actor, request.params.slug);
          const b = request.body ?? {};
          const surface = surfaceOf(request.headers, actor);
          const phaseId = await phaseIn(plan, b.phaseId);
          const kind = kindOf(b.kind);
          const title = text(b.title, 'title', true);
          const outreach = kind === 'outreach' ? outreachIn(b.outreach) : null;
          if (outreach && !(await isKohl(plan, actor))) {
            const { meta } = split(outreach.raw);
            if (needsSignoff(meta.kind, meta.to ?? '', meta.room ?? '')) {
              const problem = signoffProblem(draftOf(outreach.raw));
              if (problem) throw new PlanError(problem, 400);
            }
          }
          const body = outreach ? draftOf(outreach.raw) : text(b.body, 'body');
          const owner = ownerOf(b.owner);
          const pos = (await db.execute(
            sql`SELECT COALESCE(MAX(position), -1) + 1 AS n FROM plugin_plans_items WHERE plan_id = ${plan.id}`,
          )) as unknown as { n: number }[];
          const rows = (await db.execute(
            sql`INSERT INTO plugin_plans_items (plan_id, phase_id, position, kind, title, body, owner, created_by)
                VALUES (${plan.id}, ${phaseId}, ${Number(pos[0].n)}, ${kind}, ${title}, ${body}, ${owner}, ${actor.id})
                RETURNING id`,
          )) as unknown as { id: string }[];
          await log(
            plan,
            actor,
            surface,
            'item-added',
            { kind, title, body, owner, ...(outreach ? { ref: outreach.ref } : {}) },
            { phaseId, itemId: rows[0].id },
          );
          await keyItem(plan, rows[0].id);
          if (outreach) {
            // Outreach never waits on (or voids) a phase approval: its send
            // approval is its own, per item, Kohl's.
            await db.execute(
              sql`INSERT INTO plugin_plans_outreach (item_id, ref, raw) VALUES (${rows[0].id}, ${outreach.ref}, ${outreach.raw})`,
            );
            await addRevision(rows[0].id, 1, body, actor, surface, null, causeOf(b));
          } else {
            await voidApproval(plan, phaseId, actor, surface);
          }
          return reply.status(201).send(await detail(plan, actor));
        } catch (err) {
          return fail(reply, err);
        }
      },
    );

    // Queue history into Plans (phase 3): a queue file in any state, its
    // drafts as revisions and its decisions as events. Everything imported is
    // claimed by the name the file or git recorded, unverified, with the
    // importer as the actor. An imported approval is history only: approvedRev
    // stays empty, because the send is Kohl's click on a revision in Plans.
    const HISTORY_ACTIONS = ['drafted', 'edited', 'approved', 'vetoed', 'sent', 'note'];
    fastify.post<{ Params: { slug: string }; Body: Record<string, unknown> }>(
      '/plans/:slug/items/import',
      async (request, reply) => {
        try {
          const actor = me(request);
          const plan = await planFor(actor, request.params.slug);
          if (!isAgent(actor) && !(await isKohl(plan, actor))) {
            throw new PlanError('only an agent of the house or Kohl imports queue history', 403);
          }
          const b = request.body ?? {};
          const surface = 'import';
          const phaseId = await phaseIn(plan, b.phaseId);
          const title = text(b.title, 'title', true);
          const owner = ownerOf(b.owner);
          const o = (b.outreach ?? {}) as Record<string, unknown>;
          const raw = text(o.raw, 'raw', true);
          const ref = String(o.ref ?? '');
          if (!/^\d{4}$/.test(ref)) throw new PlanError('outreach.ref must be four digits', 400);
          const { head, meta } = split(raw);
          if (!head || !meta.to || !meta.room || !draftOf(raw).trim()) {
            throw new PlanError('outreach.raw must be a queue file with to, room and a draft', 400);
          }
          const sendStatus = (SEND_STATUSES as readonly string[]).includes(meta.status)
            ? meta.status
            : null;
          if (!sendStatus) throw new PlanError(`unknown queue status ${meta.status}`, 400);
          const taken = (await db.execute(
            sql`SELECT 1 FROM plugin_plans_outreach WHERE ref = ${ref}`,
          )) as unknown as unknown[];
          if (taken.length) throw new PlanError(`ref ${ref} is already in Plans`, 409);

          const name = (v: unknown, what: string) => {
            const s = typeof v === 'string' ? v.trim() : '';
            if (!/^[\w .@-]{1,60}$/.test(s))
              throw new PlanError(`${what} must be a short name`, 400);
            return s;
          };
          const when = (v: unknown) => {
            const s = typeof v === 'string' ? v : '';
            if (!/^\d{4}-\d{2}-\d{2}([T ][\d:.+-]+Z?)?$/.test(s)) {
              throw new PlanError('at must be a date (YYYY-MM-DD, optionally with a time)', 400);
            }
            return s;
          };
          const revs = Array.isArray(b.revisions) ? (b.revisions as Record<string, unknown>[]) : [];
          if (!revs.length || revs.length > 200) {
            throw new PlanError('revisions: 1 to 200, the original first', 400);
          }
          const drafts = revs.map((r) => ({
            draft: text(r.draft, 'raw', true),
            by: name(r.by, 'revisions[].by'),
            at: when(r.at),
            note: causeOf(r),
          }));
          if (drafts[drafts.length - 1].draft !== draftOf(raw)) {
            throw new PlanError("the last revision must be the file's current draft", 400);
          }
          const history = (
            Array.isArray(b.events) ? (b.events as Record<string, unknown>[]) : []
          ).map((e) => {
            if (typeof e.action !== 'string' || !HISTORY_ACTIONS.includes(e.action)) {
              throw new PlanError(
                `events[].action must be one of ${HISTORY_ACTIONS.join(', ')}`,
                400,
              );
            }
            const d = e.detail && typeof e.detail === 'object' ? (e.detail as object) : {};
            if (JSON.stringify(d).length > 4000)
              throw new PlanError('events[].detail is too long', 400);
            return { action: e.action, by: name(e.by, 'events[].by'), at: when(e.at), detail: d };
          });
          if (history.length > 500) throw new PlanError('events: at most 500', 400);

          const status: ItemStatus =
            sendStatus === 'sent' ? 'done' : sendStatus === 'vetoed' ? 'declined' : 'open';
          const pos = (await db.execute(
            sql`SELECT COALESCE(MAX(position), -1) + 1 AS n FROM plugin_plans_items WHERE plan_id = ${plan.id}`,
          )) as unknown as { n: number }[];
          const rows = (await db.execute(
            sql`INSERT INTO plugin_plans_items (plan_id, phase_id, position, kind, title, body, owner, status, created_by)
                VALUES (${plan.id}, ${phaseId}, ${Number(pos[0].n)}, 'outreach', ${title}, ${draftOf(raw)},
                        ${owner}, ${status}, ${actor.id})
                RETURNING id`,
          )) as unknown as { id: string }[];
          const itemId = rows[0].id;
          await keyItem(plan, itemId);
          await db.execute(
            sql`INSERT INTO plugin_plans_outreach (item_id, ref, raw, rev)
                VALUES (${itemId}, ${ref}, ${raw}, ${drafts.length})`,
          );
          for (const [i, r] of drafts.entries()) {
            await addRevision(itemId, i + 1, r.draft, actor, surface, null, r.note, r.by);
          }
          await log(
            plan,
            actor,
            surface,
            'outreach-imported',
            { ref, title, sendStatus, revisions: drafts.length, approvalCarried: false },
            { phaseId, itemId },
          );
          for (const e of history) {
            await log(
              plan,
              actor,
              surface,
              `history-${e.action}`,
              { ...e.detail, by: e.by, at: e.at },
              {
                itemId,
              },
            );
          }
          return reply.status(201).send(await detail(plan, actor));
        } catch (err) {
          return fail(reply, err);
        }
      },
    );

    fastify.patch<{ Params: { id: string }; Body: Record<string, unknown> }>(
      '/items/:id',
      async (request, reply) => {
        try {
          const actor = me(request);
          const { plan, item } = await itemFor(actor, request.params.id);
          const b = request.body ?? {};
          const surface = surfaceOf(request.headers, actor);
          if (b.planSlug !== undefined && b.planSlug !== plan.slug) {
            return await detail(await moveItem(plan, item, actor, surface, b), actor);
          }
          if (b.labels !== undefined) {
            const labels = labelsOf(b.labels);
            const before = toItem(item).labels;
            if (JSON.stringify(labels) !== JSON.stringify(before)) {
              await db.execute(
                sql`UPDATE plugin_plans_items SET labels = ${JSON.stringify(labels)}::jsonb, updated_at = NOW()
                    WHERE id = ${item.id}`,
              );
              await log(
                plan,
                actor,
                surface,
                'item-labels',
                { before, after: labels },
                {
                  phaseId: item.phase_id,
                  itemId: item.id,
                },
              );
            }
          }
          const b2 = { ...b };
          delete b2.labels;
          const rest = await reorder(plan, item, actor, surface, b2);
          if (!Object.keys(rest).length) return await detail(plan, actor);
          if (item.kind === 'outreach' && item.o_raw !== null) {
            await reviseOutreach(plan, item, actor, surface, rest);
            return await detail(plan, actor);
          }
          if (b.kind !== undefined || b.owner !== undefined) await kohlDecides(plan, item, actor);
          const next = {
            kind: b.kind !== undefined ? kindOf(b.kind) : item.kind,
            title: b.title !== undefined ? text(b.title, 'title', true) : item.title,
            body: b.body !== undefined ? text(b.body, 'body') : item.body,
            owner: b.owner !== undefined ? ownerOf(b.owner) : item.owner,
            phaseId: b.phaseId !== undefined ? await phaseIn(plan, b.phaseId) : item.phase_id,
            // Order within the plan: moving an item up or down says nothing
            // new, so it never voids an approval.
            position:
              b.position !== undefined && Number.isInteger(b.position)
                ? (b.position as number)
                : Number(item.position),
          };
          const changes: Record<string, { before: unknown; after: unknown }> = {};
          const before = {
            kind: item.kind,
            title: item.title,
            body: item.body,
            owner: item.owner,
            phaseId: item.phase_id,
            position: Number(item.position),
          };
          for (const k of Object.keys(next) as (keyof typeof next)[]) {
            if (next[k] !== before[k]) changes[k] = { before: before[k], after: next[k] };
          }
          if (Object.keys(changes).length) {
            await db.execute(
              sql`UPDATE plugin_plans_items SET kind = ${next.kind}, title = ${next.title}, body = ${next.body},
                  owner = ${next.owner}, phase_id = ${next.phaseId}, position = ${next.position},
                  updated_at = NOW()
                  WHERE id = ${item.id}`,
            );
            await log(
              plan,
              actor,
              surface,
              'item-edited',
              { changes },
              {
                phaseId: next.phaseId,
                itemId: item.id,
              },
            );
            if (changes.kind || changes.title || changes.body || changes.phaseId) {
              await voidApproval(plan, item.phase_id, actor, surface);
              if (changes.phaseId) await voidApproval(plan, next.phaseId, actor, surface);
            }
          }
          return await detail(plan, actor);
        } catch (err) {
          return fail(reply, err);
        }
      },
    );

    // ── order: what waits on what, and Kohl's list (Plans phase 5) ──────

    /**
     * Apply `after`, `rank` and `why` from a PATCH; return the other keys.
     * Ordering says nothing new about the work, so it never voids an
     * approval. A rank Kohl set is pinned: an agent can't change it.
     */
    async function reorder(
      plan: Plan,
      item: ItemRow,
      actor: Actor,
      surface: string,
      b: Record<string, unknown>,
    ): Promise<Record<string, unknown>> {
      const { after, rank, why, ...rest } = b;
      const changes: Record<string, { before: unknown; after: unknown }> = {};
      if (after !== undefined) {
        if (
          !Array.isArray(after) ||
          after.length > 50 ||
          !after.every((a) => typeof a === 'string')
        ) {
          throw new PlanError('after must be a list of item ids', 400);
        }
        const ids = [...new Set(after as string[])].sort();
        for (const a of ids) {
          if (a === item.id) throw new PlanError("an item can't wait on itself", 400);
          await itemFor(actor, a); // exists, and the caller can see it
        }
        const rows = (await db.execute(
          sql`SELECT item_id::text AS item_id, after_id::text AS after_id FROM plugin_plans_after`,
        )) as unknown as { item_id: string; after_id: string }[];
        const edges = new Map<string, string[]>();
        for (const r of rows) {
          if (r.item_id === item.id) continue;
          edges.set(r.item_id, [...(edges.get(r.item_id) ?? []), r.after_id]);
        }
        const loop = makesCycle(item.id, ids, edges);
        if (loop) throw new PlanError(`that makes a loop: ${loop} already waits on this item`, 409);
        const before = json<string[]>(item.after_ids ?? '[]') ?? [];
        if (before.join() !== ids.join()) {
          await db.execute(sql`DELETE FROM plugin_plans_after WHERE item_id = ${item.id}`);
          for (const a of ids) {
            await db.execute(
              sql`INSERT INTO plugin_plans_after (item_id, after_id) VALUES (${item.id}, ${a})`,
            );
          }
          changes.after = { before, after: ids };
        }
      }
      if (rank !== undefined) {
        if (rank !== null && !(Number.isInteger(rank) && (rank as number) >= 1)) {
          throw new PlanError('rank must be a whole number from 1, or null', 400);
        }
        const kohl = await isKohl(plan, actor);
        if (!kohl && item.ranked_by === 'kohl' && rank !== item.rank) {
          throw new PlanError("Kohl set this item's rank; only Kohl changes it", 409);
        }
        const by = rank === null ? null : kohl ? 'kohl' : actor.preferredUsername.toLowerCase();
        if (rank !== item.rank || by !== item.ranked_by) {
          await db.execute(
            sql`UPDATE plugin_plans_items SET rank = ${rank as number | null}, ranked_by = ${by}
                WHERE id = ${item.id}`,
          );
          changes.rank = { before: item.rank, after: rank };
        }
      }
      if (why !== undefined) {
        const w = text(why, 'title');
        if (w.includes('\n')) throw new PlanError('why is one line', 400);
        if (w !== item.why) {
          await db.execute(sql`UPDATE plugin_plans_items SET why = ${w} WHERE id = ${item.id}`);
          changes.why = { before: item.why, after: w };
        }
      }
      if (Object.keys(changes).length) {
        await log(
          plan,
          actor,
          surface,
          'item-ordered',
          { changes },
          {
            phaseId: item.phase_id,
            itemId: item.id,
          },
        );
      }
      return rest;
    }

    // Everything on Kohl, across every plan the caller can see. Agents read
    // it too (RoboKohl's DM shows Next); it's Kohl's list whoever asks.
    fastify.get('/on-you', async (request, reply) => {
      try {
        const actor = me(request);
        await sweepSilence();
        const rows = (await db.execute(
          sql`${PLAN_SELECT} ORDER BY p.created_at`,
        )) as unknown as PlanRow[];
        const member = new Map<string, boolean>();
        const owners = new Map<string, string | null>();
        const where = new Map<string, { item: PlanItem; plan: Plan; phase: string | null }>();
        const phases: OnYouPhase[] = [];
        const unseen: OnYouPhase[] = [];
        for (const r of rows) {
          if (!member.has(r.server_id)) {
            member.set(r.server_id, await canAccess(fastify, actor, r.server_id));
            owners.set(r.server_id, await ownerName(r.server_id));
          }
          if (!member.get(r.server_id)) continue;
          const plan = toPlan(r);
          const d = await detail(plan, actor);
          const owner = (owners.get(r.server_id) ?? '').toLowerCase();
          // A plan under a goal isn't on Kohl's list: the goal is (Kohl, 2026-12-14).
          for (const f of plan.goalId ? [] : d.phases) {
            if (f.awaiting.some((n) => n.toLowerCase() === owner)) {
              phases.push({ phase: f, link: f.link, planSlug: plan.slug, planTitle: plan.title });
            }
            if (f.unseen && d.approvers.some((n) => n.toLowerCase() === owner)) {
              unseen.push({ phase: f, link: f.link, planSlug: plan.slug, planTitle: plan.title });
            }
          }
          for (const it of d.items) {
            where.set(it.id, {
              item: it,
              plan,
              phase: d.phases.find((f) => f.id === it.phaseId)?.title ?? null,
            });
          }
        }
        const STALE_MS = 5 * 24 * 3600 * 1000;
        const now = Date.now();
        const nodes: Node[] = [...where.values()].map(({ item, plan }) => {
          const owner = (owners.get(plan.serverId) ?? '').toLowerCase();
          const waitingSend =
            !!item.outreach && ['pending', 'edited'].includes(item.outreach.sendStatus);
          return {
            id: item.id,
            status: item.status,
            after: item.after,
            onKohl: waitingSend || (!!owner && item.owner?.toLowerCase() === owner),
            owner: item.owner,
            rank: item.rank,
            createdAt: item.createdAt,
            stale: !!item.outreach && now - Date.parse(item.updatedAt) > STALE_MS,
          };
        });
        const stale = new Set(nodes.filter((n) => n.stale).map((n) => n.id));
        const b = place(nodes);
        const entry = (p: Placed): OnYouEntry => {
          const w = where.get(p.id)!;
          return {
            link: planLink({ slug: w.plan.slug, item: w.item.id }),
            item: w.item,
            planSlug: w.plan.slug,
            planTitle: w.plan.title,
            phaseTitle: w.phase,
            unlocks: p.unlocks,
            ...(stale.has(p.id) ? { stale: true } : {}),
            ...(p.waitingOn
              ? {
                  waitingOn: p.waitingOn.map((id) => ({
                    id,
                    title: where.get(id)?.item.title ?? '',
                    owner: where.get(id)?.item.owner ?? null,
                  })),
                }
              : {}),
            ...(p.stuckOn
              ? { stuckOn: { id: p.stuckOn, title: where.get(p.stuckOn)?.item.title ?? '' } }
              : {}),
          };
        };
        const all = [...where.values()];
        const week = now - 7 * 24 * 3600 * 1000;
        const firsts = phases.filter(
          (p, i) => phases.findIndex((q) => q.planSlug === p.planSlug) === i,
        );
        const lit = new Map(b.next.map((p, i) => [p.id, i + 1]));
        const ready = new Set(b.more.map((p) => p.id));
        const locked = new Set(b.blocked.map((p) => p.id));
        const stuckIds = new Set(b.stuck.map((p) => p.id));
        const stateOf = (n: Node): MapState =>
          n.status === 'done'
            ? 'done'
            : n.status === 'declined' || stuckIds.has(n.id)
              ? 'stuck'
              : lit.has(n.id)
                ? 'lit'
                : ready.has(n.id)
                  ? 'ready'
                  : locked.has(n.id)
                    ? 'locked'
                    : 'waiting';
        const byId = new Map(nodes.map((n) => [n.id, n]));
        const mapActs: MapAct[] = acts(nodes).map((a) => {
          const votes = new Map<string, number>();
          for (const t of a.tops) {
            const pl = where.get(t)!.plan.id;
            votes.set(pl, (votes.get(pl) ?? 0) + 1);
          }
          const top = [...votes.entries()].sort((x, y) => y[1] - x[1])[0][0];
          const bossPlan = [...where.values()].find((w) => w.plan.id === top)!.plan;
          return {
            id: a.rows[0][0],
            boss: { planSlug: bossPlan.slug, planTitle: bossPlan.title, goal: bossPlan.goal },
            rows: a.rows,
            tops: a.tops,
            nodes: Object.fromEntries(
              a.ids.map((id) => {
                const w = where.get(id)!;
                const state = stateOf(byId.get(id)!);
                return [
                  id,
                  {
                    item: w.item,
                    planSlug: w.plan.slug,
                    planTitle: w.plan.title,
                    phaseTitle: w.phase,
                    state,
                    ...(lit.has(id) ? { next: lit.get(id) } : {}),
                  },
                ];
              }),
            ),
          };
        });
        const goals: Goal[] = [];
        const goalRows = (await db.execute(
          sql`${GOAL_SELECT} WHERE g.status = 'proposed' ORDER BY g.created_at`,
        )) as unknown as GoalRow[];
        for (const g of goalRows) {
          if (!(await canAccess(fastify, actor, g.server_id))) continue;
          const t = await toGoal(g, actor);
          if (t.canGo) goals.push(t);
        }
        const out: OnYou = {
          goals,
          acts: mapActs,
          phases,
          unseen,
          phasesNext: firsts.slice(0, PHASES_NEXT_MAX),
          next: b.next.map(entry),
          more: b.more.map(entry),
          blocked: b.blocked.map(entry),
          stuck: b.stuck.map(entry),
          inFlight: all
            .filter((w) => w.item.status === 'in_progress')
            .sort((x, y) => x.item.updatedAt.localeCompare(y.item.updatedAt))
            .map((w) => entry({ id: w.item.id, unlocks: 0 })),
          shipped: all
            .filter((w) => w.item.status === 'done' && Date.parse(w.item.updatedAt) >= week)
            .sort((x, y) => y.item.updatedAt.localeCompare(x.item.updatedAt))
            .map((w) => entry({ id: w.item.id, unlocks: 0 })),
        };
        return out;
      } catch (err) {
        return fail(reply, err);
      }
    });

    // ── viewing: what Kohl has open, for the agent in the chat pane ─────
    //
    // A person's page reports what's open (view, plan, item, act); agents
    // read it, so "this one" in a DM means what's on Kohl's screen. Kept in
    // memory with a short history: an agent asks for the state as of a
    // message's time, so a click after sending doesn't change what the
    // message was about. A restart forgets it (404 until the next click).
    const VIEW_KEEP = 50;
    const viewings = new Map<string, Viewing[]>();
    const ID_RE = /^[\w.:-]{1,200}$/;

    fastify.put<{ Body: Record<string, unknown> }>('/viewing', async (request, reply) => {
      try {
        const actor = me(request);
        if (isAgent(actor)) throw new PlanError('only a person reports what they have open', 403);
        const b = request.body ?? {};
        if (!['map', 'list', 'plan'].includes(b.view as string)) {
          throw new PlanError('view must be map, list or plan', 400);
        }
        const v: Viewing = { view: b.view as Viewing['view'], at: new Date().toISOString() };
        for (const k of ['planSlug', 'itemId', 'actId'] as const) {
          if (b[k] === undefined || b[k] === null) continue;
          if (typeof b[k] !== 'string' || !ID_RE.test(b[k] as string)) {
            throw new PlanError(`${k} must be an id`, 400);
          }
          v[k] = b[k] as string;
        }
        const name = actor.preferredUsername.toLowerCase();
        const list = [...(viewings.get(name) ?? []), v].slice(-VIEW_KEEP);
        viewings.set(name, list);
        return v;
      } catch (err) {
        return fail(reply, err);
      }
    });

    // Your own, or (agents only) someone else's: ?user=jaryk. ?at=ISO gives
    // what was open at that moment, e.g. when a message was sent.
    fastify.get<{ Querystring: { user?: string; at?: string } }>(
      '/viewing',
      async (request, reply) => {
        try {
          const actor = me(request);
          const name = (request.query.user ?? actor.preferredUsername).toLowerCase();
          if (name !== actor.preferredUsername.toLowerCase() && !isAgent(actor)) {
            throw new PlanError('only agents read what someone else has open', 403);
          }
          const at = request.query.at === undefined ? null : Date.parse(request.query.at);
          if (at !== null && Number.isNaN(at)) throw new PlanError('at must be a time', 400);
          const list = viewings.get(name) ?? [];
          const v =
            at === null ? list.at(-1) : [...list].reverse().find((x) => Date.parse(x.at) <= at);
          if (!v) throw new PlanError('nothing reported yet', 404);
          return v;
        } catch (err) {
          return fail(reply, err);
        }
      },
    );

    // ── outreach (RoboKohl's queue, Plans phase 3) ──────────────────────

    /** Local date, as queue.py's today() writes it. */
    const today = () => new Date().toLocaleDateString('en-CA');

    /** The server's owner, as a person: never an agent or service token,
     * whatever surface it claims (the header is a label; the actor is auth). */
    async function isKohl(plan: Plan, actor: Actor): Promise<boolean> {
      if (isAgent(actor)) return false;
      const owner = await ownerName(plan.serverId);
      return !!owner && owner.toLowerCase() === actor.preferredUsername.toLowerCase();
    }

    /** The name queue files record: "kohl" for the owner, else the username. */
    const queueName = async (plan: Plan, actor: Actor) =>
      (await isKohl(plan, actor)) ? 'kohl' : actor.preferredUsername.toLowerCase();

    function outreachIn(v: unknown): { raw: string; ref: string | null } {
      const o = (v ?? {}) as Record<string, unknown>;
      const raw = text(o.raw, 'raw', true);
      const ref = o.ref === undefined || o.ref === null ? null : String(o.ref);
      if (ref !== null && !/^\d{4}$/.test(ref))
        throw new PlanError('outreach.ref must be four digits', 400);
      const { head, meta } = split(raw);
      if (!head)
        throw new PlanError(
          'outreach.raw must be a queue file (a --- header, then the draft)',
          400,
        );
      if (!meta.to || !meta.room) {
        throw new PlanError("an outreach item needs who it's to and its room: know the room", 400);
      }
      if (meta.status !== 'pending') throw new PlanError('a new outreach item starts pending', 400);
      if (!draftOf(raw).trim()) throw new PlanError('an outreach item needs a draft', 400);
      return { raw, ref };
    }

    const causeOf = (b: Record<string, unknown>) =>
      typeof b.causeMsg === 'string' && /^[\w:-]{1,100}$/.test(b.causeMsg) ? b.causeMsg : null;

    async function addRevision(
      itemId: string,
      rev: number,
      draft: string,
      actor: Actor,
      surface: string,
      seenRev: number | null,
      causeMsg: string | null,
      claimed: string | null = null,
    ) {
      await db.execute(
        sql`INSERT INTO plugin_plans_revisions (item_id, rev, draft, actor_id, actor_name, surface, seen_rev, cause_msg, verified, claimed)
            VALUES (${itemId}, ${rev}, ${draft}, ${actor.id}, ${actor.preferredUsername}, ${surface}, ${seenRev}, ${causeMsg}, ${claimed === null}, ${claimed})`,
      );
    }

    async function revisionDraft(itemId: string, rev: number): Promise<string | null> {
      const rows = (await db.execute(
        sql`SELECT draft FROM plugin_plans_revisions WHERE item_id = ${itemId} AND rev = ${rev}`,
      )) as unknown as { draft: string }[];
      return rows[0]?.draft ?? null;
    }

    /** Store a new queue file for an outreach item; a text change voids the send approval. */
    async function saveOutreach(
      plan: Plan,
      item: ItemRow,
      actor: Actor,
      surface: string,
      raw: string,
      newRev: boolean,
    ) {
      await db.execute(
        sql`UPDATE plugin_plans_outreach SET raw = ${raw}, rev = rev + ${newRev ? 1 : 0},
            approved_rev = CASE WHEN ${newRev} THEN NULL ELSE approved_rev END
            WHERE item_id = ${item.id}`,
      );
      await db.execute(
        sql`UPDATE plugin_plans_items SET body = ${draftOf(raw)}, updated_at = NOW() WHERE id = ${item.id}`,
      );
      if (newRev && item.o_approved_rev !== null) {
        await log(
          plan,
          actor,
          surface,
          'send-approval-void',
          {
            why: 'the draft changed after Kohl approved it',
            approvedRev: Number(item.o_approved_rev),
          },
          { phaseId: item.phase_id, itemId: item.id },
        );
      }
    }

    /** Header lines a PATCH may set. Status and the approved/sent/edited/vetoed
     * stamps stay server-owned: send actions and draft edits write them. */
    const OUTREACH_FIELDS = ['to', 'room', 'why', 'steer'];
    /** Where it goes: changing these after Kohl's yes changes what that yes sent. */
    const MATERIAL_FIELDS = new Set(['to', 'room']);

    async function reviseHeader(
      plan: Plan,
      item: ItemRow,
      actor: Actor,
      surface: string,
      v: unknown,
    ): Promise<ItemRow> {
      if (!v || typeof v !== 'object' || Array.isArray(v)) {
        throw new PlanError('fields must be an object', 400);
      }
      const entries = Object.entries(v as Record<string, unknown>);
      const bad = entries.map(([k]) => k).filter((k) => !OUTREACH_FIELDS.includes(k));
      if (bad.length) {
        throw new PlanError(
          `fields can set only ${OUTREACH_FIELDS.join(', ')} (not ${bad.join(', ')})`,
          400,
        );
      }
      let raw = item.o_raw as string;
      const { meta } = split(raw);
      const changes: Record<string, { before: string | null; after: string }> = {};
      for (const [k, val] of entries) {
        const s = text(val, 'text').trim();
        // One header line, and no " #": queue.py would read the rest as a comment.
        if (/\n|\s#/.test(s)) throw new PlanError(`${k} must be one line without " #"`, 400);
        if ((meta[k] ?? null) === s) continue;
        raw = setFieldOf(raw, k, s);
        changes[k] = { before: meta[k] ?? null, after: s };
      }
      if (!Object.keys(changes).length) return item;
      const material = Object.keys(changes).some((k) => MATERIAL_FIELDS.has(k));
      const voids = material && meta.status === 'approved';
      if (voids) {
        // As queue.edit marks a draft changed after approval.
        for (const [k, val] of [
          ['status', 'edited'],
          ['edited', today()],
          ['edited_by', await queueName(plan, actor)],
        ]) {
          raw = setFieldOf(raw, k, val);
        }
      }
      await db.execute(
        sql`UPDATE plugin_plans_outreach SET raw = ${raw},
            approved_rev = CASE WHEN ${material} THEN NULL ELSE approved_rev END
            WHERE item_id = ${item.id}`,
      );
      await db.execute(sql`UPDATE plugin_plans_items SET updated_at = NOW() WHERE id = ${item.id}`);
      await log(
        plan,
        actor,
        surface,
        'outreach-fields',
        { changes },
        {
          phaseId: item.phase_id,
          itemId: item.id,
        },
      );
      if (material && (item.o_approved_rev !== null || voids)) {
        await log(
          plan,
          actor,
          surface,
          'send-approval-void',
          {
            why: 'where it goes changed after Kohl approved it',
            approvedRev: item.o_approved_rev === null ? null : Number(item.o_approved_rev),
            fields: Object.keys(changes).filter((k) => MATERIAL_FIELDS.has(k)),
          },
          { phaseId: item.phase_id, itemId: item.id },
        );
      }
      return (await itemFor(actor, item.id)).item;
    }

    async function reviseOutreach(
      plan: Plan,
      item: ItemRow,
      actor: Actor,
      surface: string,
      b: Record<string, unknown>,
    ) {
      if (b.kind !== undefined && b.kind !== 'outreach') {
        throw new PlanError('an outreach item stays outreach (decline it instead)', 400);
      }
      if (
        b.title !== undefined ||
        b.owner !== undefined ||
        b.phaseId !== undefined ||
        b.position !== undefined
      ) {
        // Title, owner, phase and order are the plan's business, not the draft's.
        const t = b.title !== undefined ? text(b.title, 'title', true) : item.title;
        const phaseId = b.phaseId !== undefined ? await phaseIn(plan, b.phaseId) : item.phase_id;
        const owner = b.owner !== undefined ? ownerOf(b.owner) : item.owner;
        const position =
          b.position !== undefined && Number.isInteger(b.position)
            ? (b.position as number)
            : Number(item.position);
        await db.execute(
          sql`UPDATE plugin_plans_items SET title = ${t}, phase_id = ${phaseId}, owner = ${owner},
              position = ${position}, updated_at = NOW() WHERE id = ${item.id}`,
        );
        await log(
          plan,
          actor,
          surface,
          'item-edited',
          {
            changes: { title: { before: item.title, after: t } },
          },
          { phaseId, itemId: item.id },
        );
      }
      if (b.fields !== undefined) item = await reviseHeader(plan, item, actor, surface, b.fields);
      if (b.body === undefined) return;
      const draft = text(b.body, 'raw', true);
      const rev = Number(item.o_rev);
      const seenRev = b.seenRev === undefined ? rev : Number(b.seenRev);
      if (!Number.isInteger(seenRev) || seenRev < 1 || seenRev > rev) {
        throw new PlanError('seenRev must be a revision of this draft', 400);
      }
      // Kohl's TUI runs locally on RoboKohl's token: its edits are claimed
      // as Kohl's but unverified until the TUI has Kohl's credentials. Kohl
      // (2026-10-28): lessons count them. No flag ever picks the actor.
      const claimed = isAgent(actor) && b.claimed === 'kohl' ? 'kohl' : null;
      const by = claimed ?? (await queueName(plan, actor));
      // queue.edit's rule, ported: an agent's email or Substack draft signs
      // off ☉ ⊖. Kohl's own edits are exempt.
      const head = split(item.o_raw as string).meta;
      if (by !== 'kohl' && needsSignoff(head.kind, head.to ?? '', head.room ?? '')) {
        const problem = signoffProblem(draft);
        if (problem) throw new PlanError(problem, 400);
      }
      let raw: string;
      try {
        raw = editDraft(item.o_raw as string, draft, by, today());
      } catch (e) {
        throw new PlanError((e as Error).message, 400);
      }
      if (claimed) raw = setFieldOf(raw, 'edited_unverified', 'true');
      if (raw === item.o_raw) return;
      const next = rev + 1;
      await addRevision(item.id, next, draftOf(raw), actor, surface, seenRev, causeOf(b), claimed);
      const kohl = await isKohl(plan, actor);
      const seen = kohl ? await revisionDraft(item.id, seenRev) : null;
      await saveOutreach(plan, item, actor, surface, raw, true);
      await log(
        plan,
        actor,
        surface,
        'outreach-revised',
        {
          rev: next,
          seenRev,
          before: item.body,
          after: draftOf(raw),
          // Kohl's red pen, against the text Kohl saw: the lesson.
          ...(seen !== null ? { kohlDiff: lineDiff(seen.trim(), draftOf(raw).trim()) } : {}),
          ...(causeOf(b) ? { causeMsg: causeOf(b) } : {}),
          ...(claimed ? { claimed, verified: false } : {}),
        },
        { phaseId: item.phase_id, itemId: item.id },
      );
    }

    // Kohl's decisions on a draft: approve it to send (that revision only),
    // veto it with a reason, or say it went out. Only the owner, as a person.
    fastify.post<{ Params: { id: string }; Body: Record<string, unknown> }>(
      '/items/:id/send',
      async (request, reply) => {
        try {
          const actor = me(request);
          const { plan, item } = await itemFor(actor, request.params.id);
          const b = request.body ?? {};
          const surface = surfaceOf(request.headers, actor);
          if (item.kind !== 'outreach' || item.o_raw === null) {
            throw new PlanError('only outreach items are sent', 400);
          }
          if (b.action === 'executed') {
            return await executed(plan, item, actor, surface, b);
          }
          if (!(await isKohl(plan, actor))) {
            throw new PlanError("only Kohl decides a send, from Kohl's own account", 403);
          }
          const action = b.action;
          const rev = Number(item.o_rev);
          const { meta } = split(item.o_raw);
          let raw: string;
          let detailOut: Record<string, unknown> = { rev, from: meta.status };
          let status: ItemStatus = item.status;
          if (action === 'approve') {
            if (Number(b.rev) !== rev) {
              throw new PlanError(
                'the draft changed since you read it: read it again, then approve',
                409,
              );
            }
            if (meta.status === 'sent') throw new PlanError('it already went out', 409);
            raw = decide(item.o_raw, 'approve', 'kohl', today());
            await db.execute(
              sql`UPDATE plugin_plans_outreach SET approved_rev = ${rev} WHERE item_id = ${item.id}`,
            );
            status = 'open';
          } else if (action === 'veto') {
            const reason = text(b.reason, 'text', true);
            raw = decide(item.o_raw, 'veto', 'kohl', today(), reason);
            await db.execute(
              sql`UPDATE plugin_plans_outreach SET approved_rev = NULL WHERE item_id = ${item.id}`,
            );
            detailOut = { ...detailOut, reason };
            status = 'declined';
          } else if (action === 'sent') {
            const outside = !(
              meta.status === 'approved' &&
              item.o_approved_rev !== null &&
              Number(item.o_approved_rev) === rev
            );
            raw = decide(item.o_raw, 'sent', 'kohl', today());
            if (outside) raw = setFieldOf(raw, 'sent_outside_queue', 'true');
            detailOut = { ...detailOut, outsideQueue: outside };
            status = 'done';
          } else if (action === 'hold') {
            // "Not now, leave it": nothing changes, approval included; the
            // event is the whole record (On-you shows it held until the next one).
            const note = b.note === undefined ? null : text(b.note, 'text');
            await log(
              plan,
              actor,
              surface,
              'send-hold',
              { rev, ...(note ? { note } : {}) },
              {
                phaseId: item.phase_id,
                itemId: item.id,
              },
            );
            return await detail(plan, actor);
          } else {
            throw new PlanError('action must be approve, veto, hold or sent', 400);
          }
          await saveOutreach(plan, item, actor, surface, raw, false);
          await db.execute(
            sql`UPDATE plugin_plans_items SET status = ${status} WHERE id = ${item.id}`,
          );
          await log(plan, actor, surface, `send-${action}`, detailOut, {
            phaseId: item.phase_id,
            itemId: item.id,
          });
          return await detail(plan, actor);
        } catch (err) {
          return fail(reply, err);
        }
      },
    );

    /**
     * An executor reports it carried out what Kohl approved. It decides
     * nothing: only the exact revision Kohl approved, still current and
     * still approved, can be recorded as sent this way, with a receipt of
     * where it went. Anything else is a 409; the executor stops and asks.
     */
    async function executed(
      plan: Plan,
      item: ItemRow,
      actor: Actor,
      surface: string,
      b: Record<string, unknown>,
    ) {
      const rev = Number(item.o_rev);
      const { meta } = split(item.o_raw as string);
      const approved = item.o_approved_rev === null ? null : Number(item.o_approved_rev);
      if (meta.status !== 'approved' || approved !== rev || Number(b.rev) !== rev) {
        throw new PlanError(
          `only the revision Kohl approved, still current, is executed (current rev ${rev}, approved ${approved ?? 'none'}, status ${meta.status})`,
          409,
        );
      }
      const r = (b.receipt ?? {}) as Record<string, unknown>;
      const line = (v: unknown, what: string) => {
        const t = text(v, 'title', true);
        if (/[\n#]/.test(t)) throw new PlanError(`receipt.${what} is one line, without #`, 400);
        return t;
      };
      const receipt = {
        where: line(r.where, 'where'),
        ref: line(r.ref, 'ref'),
        at: line(r.at, 'at'),
      };
      const by = actor.preferredUsername.toLowerCase();
      let raw = decide(item.o_raw as string, 'sent', by, today());
      raw = setFieldOf(raw, 'sent_via', `${receipt.where} ${receipt.ref}`);
      await saveOutreach(plan, item, actor, surface, raw, false);
      await db.execute(sql`UPDATE plugin_plans_items SET status = 'done' WHERE id = ${item.id}`);
      await log(
        plan,
        actor,
        surface,
        'send-executed',
        { rev, approvedRev: approved, receipt, by },
        { phaseId: item.phase_id, itemId: item.id },
      );
      return await detail(plan, actor);
    }

    fastify.get<{ Params: { id: string } }>('/items/:id/revisions', async (request, reply) => {
      try {
        const actor = me(request);
        const { item } = await itemFor(actor, request.params.id);
        const rows = (await db.execute(
          sql`SELECT rev, draft, actor_name, surface, seen_rev, cause_msg, verified, claimed, at
              FROM plugin_plans_revisions WHERE item_id = ${item.id} ORDER BY rev`,
        )) as unknown as {
          rev: number;
          draft: string;
          actor_name: string;
          surface: string;
          seen_rev: number | null;
          cause_msg: string | null;
          verified: boolean;
          claimed: string | null;
          at: string | Date;
        }[];
        return rows.map((r) => ({
          rev: Number(r.rev),
          draft: r.draft,
          by: r.actor_name,
          surface: r.surface,
          seenRev: r.seen_rev === null ? null : Number(r.seen_rev),
          causeMsg: r.cause_msg,
          verified: r.verified,
          claimed: r.claimed,
          at: iso(r.at),
        }));
      } catch (err) {
        return fail(reply, err);
      }
    });

    fastify.post<{ Params: { id: string }; Body: { status?: unknown; resolution?: unknown } }>(
      '/items/:id/status',
      async (request, reply) => {
        try {
          const actor = me(request);
          const { plan, item } = await itemFor(actor, request.params.id);
          const status = request.body?.status;
          if (!ITEM_STATUSES.includes(status as ItemStatus)) {
            throw new PlanError(`status must be one of ${ITEM_STATUSES.join(', ')}`, 400);
          }
          const resolution = text(request.body?.resolution, 'text', status === 'done');
          await kohlDecides(plan, item, actor);
          if (status === 'in_progress' && item.kind === 'build') {
            await sweepSilence();
            const rows = (await db.execute(
              sql`SELECT status FROM plugin_plans_phases WHERE id = ${item.phase_id}`,
            )) as unknown as { status: PhaseStatus }[];
            if (rows[0]?.status !== 'approved') {
              throw new PlanError('build work starts once its phase is approved', 409);
            }
          }
          await db.execute(
            sql`UPDATE plugin_plans_items SET status = ${status as string},
                resolution = ${resolution || item.resolution}, updated_at = NOW() WHERE id = ${item.id}`,
          );
          await log(
            plan,
            actor,
            surfaceOf(request.headers, actor),
            'item-status',
            { before: item.status, after: status, ...(resolution ? { resolution } : {}) },
            { phaseId: item.phase_id, itemId: item.id },
          );
          return await detail(plan, actor);
        } catch (err) {
          return fail(reply, err);
        }
      },
    );

    // ── the record ─────────────────────────────────────────────────────

    fastify.post<{
      Params: { slug: string };
      Body: { body?: unknown; phaseId?: unknown; itemId?: unknown };
    }>('/plans/:slug/comments', async (request, reply) => {
      try {
        const actor = me(request);
        const plan = await planFor(actor, request.params.slug);
        const body = text(request.body?.body, 'text', true);
        const phaseId = await phaseIn(plan, request.body?.phaseId);
        let itemId: string | null = null;
        if (request.body?.itemId !== undefined) {
          const { item } = await itemFor(actor, String(request.body.itemId));
          if (item.plan_id !== plan.id)
            throw new PlanError('itemId must be an item of this plan', 400);
          itemId = item.id;
        }
        // The plan's own thread is its discussion now (61201de1): a comment made
        // through the API (plans-work, the TUI, agents) lands there too, and the
        // event says so, so the plan page doesn't show it twice.
        let threaded = false;
        if (fastify.thingThreads) {
          try {
            await fastify.thingThreads.post(actor, plan.serverId, 'plan', plan.slug, body);
            threaded = true;
          } catch (err) {
            request.log.warn({ err }, 'plans: comment not posted to the plan thread');
          }
        }
        await log(
          plan,
          actor,
          surfaceOf(request.headers, actor),
          'comment',
          threaded ? { body, threaded } : { body },
          {
            phaseId,
            itemId,
          },
        );
        return reply.status(201).send({ ok: true });
      } catch (err) {
        return fail(reply, err);
      }
    });

    // ── pitches (11cc688f): a session asks Kohl to pick, by voice or on a screen ──

    type PitchRow = {
      id: string;
      plan_id: string;
      plan_slug: string;
      to_actor: string;
      created_by: string;
      created_by_name: string;
      question: string;
      options: string[];
      recommend: number;
      context: string;
      when_to: PitchWhen;
      state: PitchState;
      pick: number | null;
      asked_at: string | null;
      asked_drive: string | null;
      later_drive: string | null;
      answered_at: string | null;
      answered_surface: string | null;
      reverse_reason: string | null;
      created_at: string;
      updated_at: string;
    };
    const PITCH_SELECT = sql`SELECT t.*, p.slug AS plan_slug FROM plugin_plans_pitches t
      JOIN plugin_plans_plans p ON p.id = t.plan_id`;
    /** The same TTL as Babelr's /users/:id/driving: an old report isn't a drive. */
    const DRIVING_TTL_MS = 30 * 60 * 1000;

    const pitchCore = (r: PitchRow) => ({
      question: r.question,
      options: r.options,
      recommend: Number(r.recommend),
      from: r.created_by_name === 'daedalus' ? 'Daedalus' : r.created_by_name,
    });

    function toPitch(r: PitchRow, viewer: Actor) {
      return {
        forYou: r.to_actor === viewer.id,
        id: r.id,
        planSlug: r.plan_slug,
        question: r.question,
        options: r.options,
        recommend: Number(r.recommend),
        context: r.context,
        when: r.when_to,
        state: r.state,
        pick: r.pick === null ? null : Number(r.pick),
        chosen: r.pick === null ? null : r.options[Number(r.pick) - 1],
        from: { id: r.created_by, name: r.created_by_name },
        to: r.to_actor,
        spoken: speakPitch(pitchCore(r)),
        askedAt: r.asked_at ? iso(r.asked_at) : null,
        answeredAt: r.answered_at ? iso(r.answered_at) : null,
        answeredVia: r.answered_surface,
        reverseReason: r.reverse_reason,
        createdAt: iso(r.created_at),
        updatedAt: iso(r.updated_at),
      };
    }

    async function pitchFor(actor: Actor, id: string): Promise<{ plan: Plan; row: PitchRow }> {
      if (!UUID_RE.test(id)) throw new PlanError('pitch not found', 404);
      const rows = (await db.execute(
        sql`${PITCH_SELECT} WHERE t.id = ${id}`,
      )) as unknown as PitchRow[];
      if (!rows[0]) throw new PlanError('pitch not found', 404);
      return { plan: await planById(actor, rows[0].plan_id), row: rows[0] };
    }

    /** The current drive's start, or null when the person isn't driving. */
    async function driveOf(actorId: string): Promise<string | null> {
      const rows = (await db.execute(
        sql`SELECT properties->'driving' AS d FROM actors WHERE id = ${actorId}`,
      )) as unknown as { d: { on?: boolean; since?: string; at?: string } | null }[];
      const d = rows[0]?.d;
      if (!d || d.on !== true || typeof d.at !== 'string' || typeof d.since !== 'string')
        return null;
      return Date.now() - Date.parse(d.at) > DRIVING_TTL_MS ? null : d.since;
    }

    fastify.post<{ Params: { slug: string }; Body: Record<string, unknown> }>(
      '/plans/:slug/pitches',
      async (request, reply) => {
        try {
          const actor = me(request);
          const plan = await planFor(actor, request.params.slug);
          const b = request.body ?? {};
          const why = pitchProblem({
            question: b.question,
            options: b.options,
            recommend: b.recommend,
          });
          if (why) throw new PlanError(why, 400);
          const question = text(b.question, 'title', true).trim();
          const options = (b.options as string[]).map((o) => {
            wallCheck(o);
            return o.trim();
          });
          const context = text(b.context, 'text');
          const when: PitchWhen = b.when === 'now' ? 'now' : 'drive';
          const owner = (await db.execute(
            sql`SELECT properties->>'ownerId' AS id FROM actors WHERE id::text = ${plan.serverId}`,
          )) as unknown as { id: string | null }[];
          const to = owner[0]?.id;
          if (!to) throw new PlanError("this plan's server has no owner to ask", 400);
          const rows = (await db.execute(
            sql`INSERT INTO plugin_plans_pitches
                  (plan_id, to_actor, created_by, created_by_name, question, options, recommend, context, when_to)
                VALUES (${plan.id}, ${to}, ${actor.id}, ${actor.preferredUsername}, ${question},
                        ${JSON.stringify(options)}::jsonb, ${Number(b.recommend)}, ${context}, ${when})
                RETURNING id`,
          )) as unknown as { id: string }[];
          await log(plan, actor, surfaceOf(request.headers, actor), 'pitch-queued', {
            pitchId: rows[0].id,
            question,
            options,
            recommend: Number(b.recommend),
            when,
          });
          const { row } = await pitchFor(actor, rows[0].id);
          return reply.status(201).send(toPitch(row, actor));
        } catch (err) {
          return fail(reply, err);
        }
      },
    );

    fastify.get<{ Params: { slug: string } }>('/plans/:slug/pitches', async (request, reply) => {
      try {
        const actor = me(request);
        const plan = await planFor(actor, request.params.slug);
        const rows = (await db.execute(
          sql`${PITCH_SELECT} WHERE t.plan_id = ${plan.id} ORDER BY t.created_at DESC`,
        )) as unknown as PitchRow[];
        return rows.map((r) => toPitch(r, actor));
      } catch (err) {
        return fail(reply, err);
      }
    });

    /** Pitches waiting on me, across plans: for a screen's "on you" list. */
    fastify.get('/pitches/mine', async (request, reply) => {
      try {
        const actor = me(request);
        const rows = (await db.execute(
          sql`${PITCH_SELECT} WHERE t.to_actor = ${actor.id}
              AND t.state IN ('queued', 'asked', 'picked') ORDER BY t.created_at`,
        )) as unknown as PitchRow[];
        return rows.map((r) => toPitch(r, actor));
      } catch (err) {
        return fail(reply, err);
      }
    });

    /**
     * What the car asks now: the pitch in progress, else the next one that
     * may be asked (marked asked here). {pitch: null} when there's nothing.
     */
    fastify.get('/pitches/next', async (request, reply) => {
      try {
        const actor = me(request);
        const rows = (await db.execute(
          sql`${PITCH_SELECT} WHERE t.to_actor = ${actor.id}`,
        )) as unknown as PitchRow[];
        const drive = await driveOf(actor.id);
        const queued = rows.map((r) => ({
          row: r,
          id: r.id,
          state: r.state,
          when: r.when_to,
          createdAt: iso(r.created_at),
          askedDrive: r.asked_drive,
          laterDrive: r.later_drive,
        }));
        const n = nextPitch(queued, drive);
        if (!n) return { pitch: null, say: null };
        let row = n.row;
        if (row.state === 'queued') {
          await db.execute(
            sql`UPDATE plugin_plans_pitches SET state = 'asked', asked_at = NOW(), asked_drive = ${drive},
                updated_at = NOW() WHERE id = ${row.id}`,
          );
          const plan = await planById(actor, row.plan_id);
          await log(plan, actor, surfaceOf(request.headers, actor), 'pitch-asked', {
            pitchId: row.id,
          });
          row = (await pitchFor(actor, row.id)).row;
        }
        const core = pitchCore(row);
        const say =
          row.state === 'picked' && row.pick
            ? stepPitch({ ...core, state: 'picked', pick: Number(row.pick) }, { kind: 'unclear' })
                .say
            : speakPitch(core);
        return { pitch: toPitch(row, actor), say };
      } catch (err) {
        return fail(reply, err);
      }
    });

    fastify.get<{ Params: { id: string } }>('/pitches/:id', async (request, reply) => {
      try {
        const actor = me(request);
        return toPitch((await pitchFor(actor, request.params.id)).row, actor);
      } catch (err) {
        return fail(reply, err);
      }
    });

    /**
     * Kohl's answer: {text} as heard or typed, or {pick: n} / {later: true}
     * / {yes: true} / {no: true} from buttons. Only the person asked may
     * answer. A confirmed pick is the receipt: the 'pitch-confirmed' event.
     */
    fastify.post<{ Params: { id: string }; Body: Record<string, unknown> }>(
      '/pitches/:id/answer',
      async (request, reply) => {
        try {
          const actor = me(request);
          const { plan, row } = await pitchFor(actor, request.params.id);
          if (row.to_actor !== actor.id)
            throw new PlanError('only the person asked can answer', 403);
          const b = request.body ?? {};
          const core = pitchCore(row);
          let answer: PitchAnswer;
          if (typeof b.text === 'string') {
            if (b.text.length > 500) throw new PlanError('text up to 500 chars', 400);
            answer = parsePitchAnswer(b.text, core.options, core.recommend);
          } else if (Number.isInteger(b.pick)) {
            const n = Number(b.pick);
            if (n < 1 || n > core.options.length)
              throw new PlanError('pick is not one of the options', 400);
            answer = { kind: 'pick', n };
          } else if (b.later === true) answer = { kind: 'later' };
          else if (b.yes === true) answer = { kind: 'yes' };
          else if (b.no === true) answer = { kind: 'no' };
          else throw new PlanError('answer with text, pick, later, yes or no', 400);
          // Answered on a screen before the car asked: it's being asked now.
          const state: PitchState = row.state === 'queued' ? 'asked' : row.state;
          const s = stepPitch(
            { ...core, state, pick: row.pick === null ? null : Number(row.pick) },
            answer,
          );
          const surface = surfaceOf(request.headers, actor);
          if (s.state !== row.state || s.pick !== (row.pick === null ? null : Number(row.pick))) {
            const drive = s.state === 'queued' ? await driveOf(actor.id) : null;
            await db.execute(
              sql`UPDATE plugin_plans_pitches SET state = ${s.state}, pick = ${s.pick},
                    asked_at = COALESCE(asked_at, NOW()),
                    later_drive = CASE WHEN ${s.state} = 'queued' THEN ${drive} ELSE later_drive END,
                    answered_at = CASE WHEN ${s.state} = 'confirmed' THEN NOW() ELSE answered_at END,
                    answered_surface = ${surface}, updated_at = NOW()
                  WHERE id = ${row.id}`,
            );
            const chosen = s.pick ? core.options[s.pick - 1] : null;
            const action =
              s.state === 'confirmed'
                ? 'pitch-confirmed'
                : s.state === 'picked'
                  ? 'pitch-picked'
                  : s.state === 'queued'
                    ? 'pitch-later'
                    : 'pitch-unpicked';
            await log(plan, actor, surface, action, {
              pitchId: row.id,
              question: row.question,
              ...(chosen ? { pick: s.pick, option: chosen } : {}),
              ...(typeof b.text === 'string' ? { heard: b.text } : {}),
            });
          }
          return { pitch: toPitch((await pitchFor(actor, row.id)).row, actor), say: s.say };
        } catch (err) {
          return fail(reply, err);
        }
      },
    );

    /** Kohl takes a confirmed pick back, on a screen. The session sees 'reversed'. */
    fastify.post<{ Params: { id: string }; Body: { reason?: unknown } }>(
      '/pitches/:id/reverse',
      async (request, reply) => {
        try {
          const actor = me(request);
          const { plan, row } = await pitchFor(actor, request.params.id);
          if (row.to_actor !== actor.id)
            throw new PlanError('only the person asked can reverse it', 403);
          if (row.state !== 'confirmed')
            throw new PlanError('only a confirmed pick can be reversed', 409);
          const reason = text(request.body?.reason, 'text');
          await db.execute(
            sql`UPDATE plugin_plans_pitches SET state = 'reversed', reverse_reason = ${reason},
                updated_at = NOW() WHERE id = ${row.id}`,
          );
          await log(plan, actor, surfaceOf(request.headers, actor), 'pitch-reversed', {
            pitchId: row.id,
            question: row.question,
            option: row.pick ? row.options[Number(row.pick) - 1] : null,
            reason,
          });
          return toPitch((await pitchFor(actor, row.id)).row, actor);
        } catch (err) {
          return fail(reply, err);
        }
      },
    );

    /** The session that asked takes it back (decided another way, or no longer needed). */
    fastify.post<{ Params: { id: string } }>('/pitches/:id/withdraw', async (request, reply) => {
      try {
        const actor = me(request);
        const { plan, row } = await pitchFor(actor, request.params.id);
        if (row.created_by !== actor.id)
          throw new PlanError('only whoever asked can withdraw it', 403);
        if (!['queued', 'asked', 'picked'].includes(row.state))
          throw new PlanError(`it's already ${row.state}`, 409);
        await db.execute(
          sql`UPDATE plugin_plans_pitches SET state = 'withdrawn', updated_at = NOW() WHERE id = ${row.id}`,
        );
        await log(plan, actor, surfaceOf(request.headers, actor), 'pitch-withdrawn', {
          pitchId: row.id,
        });
        return toPitch((await pitchFor(actor, row.id)).row, actor);
      } catch (err) {
        return fail(reply, err);
      }
    });

    // Outreach items across every plan the caller can see; ?ref=0017 for one.
    fastify.get<{ Querystring: { ref?: string } }>('/outreach', async (request, reply) => {
      try {
        const actor = me(request);
        const { ref } = request.query;
        if (ref !== undefined && !/^\d{4}$/.test(ref)) {
          throw new PlanError('ref must be four digits', 400);
        }
        const rows = (await db.execute(
          ref !== undefined
            ? sql`${ITEM_SELECT} WHERE o.ref = ${ref}`
            : sql`${ITEM_SELECT} WHERE o.item_id IS NOT NULL ORDER BY o.ref NULLS LAST, i.created_at`,
        )) as unknown as ItemRow[];
        const plans = new Map<string, Plan | null>();
        const out: (PlanItem & { planSlug: string })[] = [];
        for (const r of rows) {
          if (!plans.has(r.plan_id)) {
            plans.set(
              r.plan_id,
              await planById(actor, r.plan_id).catch((e) => {
                if (e instanceof PlanError) return null;
                throw e;
              }),
            );
          }
          const plan = plans.get(r.plan_id);
          if (plan) out.push({ ...toItem(r), planSlug: plan.slug });
        }
        if (ref !== undefined && !out.length)
          throw new PlanError('no outreach item with that ref', 404);
        return out;
      } catch (err) {
        return fail(reply, err);
      }
    });

    // Every plan's events the caller can see, one cursor: seq is global.
    // `cursor` is the last seq read, shown or not, so a poller never rereads.
    fastify.get<{ Querystring: { after?: string } }>('/events', async (request, reply) => {
      try {
        const actor = me(request);
        const after = Number.parseInt(request.query.after ?? '0', 10) || 0;
        const rows = (await db.execute(
          sql`SELECT e.*, p.slug AS plan_slug, p.server_id AS server_id
              FROM plugin_plans_events e JOIN plugin_plans_plans p ON p.id = e.plan_id
              WHERE e.seq > ${after} ORDER BY e.seq LIMIT 1000`,
        )) as unknown as (EventRow & { plan_slug: string; server_id: string })[];
        const member = new Map<string, boolean>();
        const events: (PlanEvent & { planSlug: string })[] = [];
        for (const r of rows) {
          if (!member.has(r.server_id)) {
            member.set(r.server_id, await canAccess(fastify, actor, r.server_id));
          }
          if (!member.get(r.server_id)) continue;
          events.push({
            seq: Number(r.seq),
            planSlug: r.plan_slug,
            phaseId: r.phase_id,
            itemId: r.item_id,
            actor: { id: r.actor_id, name: r.actor_name },
            surface: r.surface,
            action: r.action,
            detail: json<Record<string, unknown>>(r.detail),
            at: iso(r.at),
          });
        }
        const cursor = rows.length ? Number(rows[rows.length - 1].seq) : after;
        return { events, cursor };
      } catch (err) {
        return fail(reply, err);
      }
    });

    fastify.get<{ Params: { slug: string }; Querystring: { after?: string } }>(
      '/plans/:slug/events',
      async (request, reply) => {
        try {
          const actor = me(request);
          const plan = await planFor(actor, request.params.slug);
          const after = Number.parseInt(request.query.after ?? '0', 10) || 0;
          const rows = (await db.execute(
            sql`SELECT * FROM plugin_plans_events WHERE plan_id = ${plan.id} AND seq > ${after}
                ORDER BY seq LIMIT 1000`,
          )) as unknown as EventRow[];
          return rows.map(
            (r): PlanEvent => ({
              seq: Number(r.seq),
              phaseId: r.phase_id,
              itemId: r.item_id,
              actor: { id: r.actor_id, name: r.actor_name },
              surface: r.surface,
              action: r.action,
              detail: json<Record<string, unknown>>(r.detail),
              at: iso(r.at),
            }),
          );
        } catch (err) {
          return fail(reply, err);
        }
      },
    );
  },
});
