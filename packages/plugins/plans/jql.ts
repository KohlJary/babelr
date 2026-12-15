// SPDX-License-Identifier: MIT
/**
 * JQL-lite: Jira's filter language, the part people actually type (Kohl,
 * 2026-12-14: "just fucking rip off jira. full stock.").
 *
 *   project = DC AND status = "In Progress" AND assignee = daedalus
 *   labels in (portfolio, outreach) OR text ~ "fellows" ORDER BY rank
 *
 * Clauses: field op value. Ops: = != ~ !~ in, not in, is empty,
 * is not empty. AND binds tighter than OR; parentheses group. Values are
 * bare words or "quoted". `currentUser()` is the caller. ORDER BY one or
 * more fields, ASC or DESC. Names and status labels are case-insensitive.
 *
 * Pure: parse() makes a tree, match() runs it on one issue, sort() orders.
 */

export interface Issue {
  key: string | null;
  project: string | null;
  status: string;
  /** item kind: build, research, decision, ask, outreach */
  type: string;
  assignee: string | null;
  reporter: string;
  labels: string[];
  /** The plan (epic): its slug and title both match. */
  epic: { slug: string; title: string };
  /** The phase (release / fix version), by title. */
  release: string | null;
  goal: string | null;
  title: string;
  body: string;
  rank: number | null;
  created: string;
  updated: string;
}

type Op = '=' | '!=' | '~' | '!~' | 'in' | 'not in' | 'is empty' | 'is not empty';
export type Node = { and: Node[] } | { or: Node[] } | { field: string; op: Op; values: string[] };
export interface Query {
  where: Node | null;
  orderBy: { field: string; desc: boolean }[];
}

export class JqlError extends Error {}

/** Status as people say it, to what Plans stores. */
export const STATUS_NAMES: Record<string, string> = {
  'to do': 'open',
  todo: 'open',
  open: 'open',
  backlog: 'open',
  'in progress': 'in_progress',
  in_progress: 'in_progress',
  'in review': 'review',
  review: 'review',
  done: 'done',
  closed: 'done',
  declined: 'declined',
  "won't do": 'declined',
};

export const FIELDS = [
  'key',
  'project',
  'status',
  'type',
  'assignee',
  'reporter',
  'labels',
  'epic',
  'release',
  'goal',
  'text',
  'summary',
  'rank',
  'created',
  'updated',
] as const;
const ALIASES: Record<string, string> = {
  label: 'labels',
  issuetype: 'type',
  kind: 'type',
  owner: 'assignee',
  plan: 'epic',
  'epic link': 'epic',
  fixversion: 'release',
  phase: 'release',
  initiative: 'goal',
  title: 'summary',
  issuekey: 'key',
};

type Tok = { t: 'word' | 'str' | 'op' | '(' | ')' | ','; v: string };

function lex(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) {
      i += 1;
    } else if (c === '(' || c === ')' || c === ',') {
      out.push({ t: c, v: c });
      i += 1;
    } else if (c === '"' || c === "'") {
      let j = i + 1;
      let s = '';
      while (j < src.length && src[j] !== c) {
        if (src[j] === '\\' && j + 1 < src.length) j += 1;
        s += src[j];
        j += 1;
      }
      if (j >= src.length) throw new JqlError('a quoted value is never closed');
      out.push({ t: 'str', v: s });
      i = j + 1;
    } else if (src.startsWith('!=', i) || src.startsWith('!~', i)) {
      out.push({ t: 'op', v: src.slice(i, i + 2) });
      i += 2;
    } else if (c === '=' || c === '~') {
      out.push({ t: 'op', v: c });
      i += 1;
    } else {
      let j = i;
      while (j < src.length && !/[\s()=,!~"']/.test(src[j])) j += 1;
      if (j === i) throw new JqlError(`unexpected "${c}"`);
      out.push({ t: 'word', v: src.slice(i, j) });
      i = j;
    }
  }
  return out;
}

export function parse(src: string): Query {
  const toks = lex(src.trim());
  let p = 0;
  const peek = () => toks[p];
  const kw = (w: string) => peek()?.t === 'word' && peek().v.toLowerCase() === w;
  const value = (): string => {
    const t = toks[p];
    if (!t || (t.t !== 'word' && t.t !== 'str')) throw new JqlError('expected a value');
    p += 1;
    // currentUser() lexes as word + ( + )
    if (t.t === 'word' && peek()?.t === '(' && toks[p + 1]?.t === ')') {
      p += 2;
      return `${t.v}()`;
    }
    return t.v;
  };
  const field = (): string => {
    const t = toks[p];
    if (!t || (t.t !== 'word' && t.t !== 'str')) throw new JqlError('expected a field');
    p += 1;
    let f = t.v.toLowerCase();
    if (t.t === 'word' && f === 'epic' && kw('link')) {
      p += 1;
      f = 'epic link';
    }
    f = ALIASES[f] ?? f;
    if (!(FIELDS as readonly string[]).includes(f)) {
      throw new JqlError(`unknown field "${t.v}" (try ${FIELDS.join(', ')})`);
    }
    return f;
  };
  const clause = (): Node => {
    if (peek()?.t === '(') {
      p += 1;
      const n = or();
      if (peek()?.t !== ')') throw new JqlError('a "(" is never closed');
      p += 1;
      return n;
    }
    const f = field();
    const t = peek();
    if (!t) throw new JqlError(`"${f}" needs an operator`);
    let op: Op;
    if (t.t === 'op') {
      op = t.v as Op;
      p += 1;
    } else if (kw('in')) {
      op = 'in';
      p += 1;
    } else if (kw('not')) {
      p += 1;
      if (!kw('in')) throw new JqlError('expected "not in"');
      p += 1;
      op = 'not in';
    } else if (kw('is')) {
      p += 1;
      if (kw('not')) {
        p += 1;
        op = 'is not empty';
      } else op = 'is empty';
      if (!(kw('empty') || kw('null'))) throw new JqlError('expected "is empty" or "is not empty"');
      p += 1;
      return { field: f, op, values: [] };
    } else throw new JqlError(`unknown operator "${t.v}"`);
    if (op === 'in' || op === 'not in') {
      if (peek()?.t !== '(') throw new JqlError(`"${op}" takes a list: (a, b)`);
      p += 1;
      const values = [value()];
      while (peek()?.t === ',') {
        p += 1;
        values.push(value());
      }
      if (peek()?.t !== ')') throw new JqlError('a list is never closed');
      p += 1;
      return { field: f, op, values };
    }
    return { field: f, op, values: [value()] };
  };
  const and = (): Node => {
    const parts = [clause()];
    while (kw('and')) {
      p += 1;
      parts.push(clause());
    }
    return parts.length === 1 ? parts[0] : { and: parts };
  };
  const or = (): Node => {
    const parts = [and()];
    while (kw('or')) {
      p += 1;
      parts.push(and());
    }
    return parts.length === 1 ? parts[0] : { or: parts };
  };

  let where: Node | null = null;
  if (toks.length && !kw('order')) where = or();
  const orderBy: Query['orderBy'] = [];
  if (kw('order')) {
    p += 1;
    if (!kw('by')) throw new JqlError('expected "order by"');
    p += 1;
    do {
      if (peek()?.t === ',') p += 1;
      const f = field();
      let desc = false;
      if (kw('desc')) {
        desc = true;
        p += 1;
      } else if (kw('asc')) p += 1;
      orderBy.push({ field: f, desc });
    } while (peek()?.t === ',');
  }
  if (p < toks.length) throw new JqlError(`unexpected "${toks[p].v}"`);
  return { where, orderBy };
}

const norm = (s: string | null | undefined) => (s ?? '').toLowerCase();

function valuesOf(issue: Issue, field: string): string[] {
  switch (field) {
    case 'key':
      return issue.key ? [issue.key] : [];
    case 'project':
      return issue.project ? [issue.project] : [];
    case 'status':
      return [issue.status];
    case 'type':
      return [issue.type];
    case 'assignee':
      return issue.assignee ? [issue.assignee] : [];
    case 'reporter':
      return [issue.reporter];
    case 'labels':
      return issue.labels;
    case 'epic':
      return [issue.epic.slug, issue.epic.title];
    case 'release':
      return issue.release ? [issue.release] : [];
    case 'goal':
      return issue.goal ? [issue.goal] : [];
    case 'summary':
      return [issue.title];
    case 'text':
      return [issue.title, issue.body];
    case 'rank':
      return issue.rank === null ? [] : [String(issue.rank)];
    case 'created':
      return [issue.created];
    case 'updated':
      return [issue.updated];
    default:
      return [];
  }
}

function want(field: string, v: string, me: string): string {
  if (v.toLowerCase() === 'currentuser()') return me.toLowerCase();
  if (field === 'status') return STATUS_NAMES[v.toLowerCase()] ?? v.toLowerCase();
  return v.toLowerCase();
}

export function match(n: Node, issue: Issue, me: string): boolean {
  if ('and' in n) return n.and.every((c) => match(c, issue, me));
  if ('or' in n) return n.or.some((c) => match(c, issue, me));
  const have = valuesOf(issue, n.field).map(norm);
  const wants = n.values.map((v) => want(n.field, v, me));
  switch (n.op) {
    case 'is empty':
      return have.length === 0 || have.every((h) => !h);
    case 'is not empty':
      return have.some((h) => !!h);
    case '=':
    case 'in':
      return wants.some((w) => have.includes(w));
    case '!=':
    case 'not in':
      return !wants.some((w) => have.includes(w));
    case '~':
      return wants.some((w) => have.some((h) => h.includes(w)));
    case '!~':
      return !wants.some((w) => have.some((h) => h.includes(w)));
  }
}

/** Jira's default order: rank (unranked last), then newest first. */
export function sort(issues: Issue[], orderBy: Query['orderBy']): Issue[] {
  const by = orderBy.length ? orderBy : [{ field: 'rank', desc: false }];
  const cmp = (a: Issue, b: Issue): number => {
    for (const { field, desc } of by) {
      let x: string | number | null;
      let y: string | number | null;
      if (field === 'rank') {
        x = a.rank;
        y = b.rank;
        if (x === null && y === null) continue;
        if (x === null) return 1;
        if (y === null) return -1;
      } else if (field === 'key') {
        x = a.project === b.project ? Number(a.key?.split('-')[1] ?? 0) : (a.key ?? '');
        y = a.project === b.project ? Number(b.key?.split('-')[1] ?? 0) : (b.key ?? '');
      } else {
        x = valuesOf(a, field)[0]?.toLowerCase() ?? '';
        y = valuesOf(b, field)[0]?.toLowerCase() ?? '';
      }
      if (x < y) return desc ? 1 : -1;
      if (x > y) return desc ? -1 : 1;
    }
    return b.created.localeCompare(a.created);
  };
  return [...issues].sort(cmp);
}

/** Parse and run: the issues that match, in order. */
export function run(src: string, issues: Issue[], me: string): Issue[] {
  const q = parse(src);
  const hit = q.where ? issues.filter((i) => match(q.where as Node, i, me)) : issues;
  return sort(hit, q.orderBy);
}
