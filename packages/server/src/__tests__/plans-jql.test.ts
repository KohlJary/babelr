// SPDX-License-Identifier: MIT
import { describe, it, expect } from 'vitest';
import { parseJql as parse, runJql as run, JqlError } from '@babelr/plugin-plans';
import type { JqlIssue as Issue } from '@babelr/plugin-plans';

const base: Issue = {
  key: 'DC-1',
  project: 'DC',
  status: 'open',
  type: 'build',
  assignee: 'daedalus',
  reporter: 'robokohl',
  labels: [],
  epic: { slug: 'a-stranger-can-run-a-daemon-x1', title: 'A stranger can run a daemon' },
  release: 'Undeniable',
  goal: 'Get Kohl hired',
  title: 'Installer',
  body: 'one command',
  rank: null,
  created: '2026-12-01T00:00:00.000Z',
  updated: '2026-12-01T00:00:00.000Z',
};
const issues: Issue[] = [
  base,
  { ...base, key: 'DC-2', status: 'in_progress', rank: 2, title: 'Docs', labels: ['portfolio'] },
  { ...base, key: 'DC-3', status: 'review', assignee: 'kohl', rank: 1, title: 'Demo video' },
  {
    ...base,
    key: 'BB-7',
    project: 'BB',
    status: 'done',
    assignee: null,
    labels: ['outreach', 'portfolio'],
    title: 'Fellows form',
    body: 'Anthropic Fellows',
    created: '2026-12-05T00:00:00.000Z',
  },
];
const keys = (q: string, me = 'daedalus') => run(q, issues, me).map((i) => i.key);

describe('JQL-lite', () => {
  it("the spec's example", () => {
    expect(keys('project = DC AND status = "In Progress" AND assignee = daedalus')).toEqual([
      'DC-2',
    ]);
  });

  it('status names as people say them, case-insensitive fields and values', () => {
    expect(keys('STATUS = "to do"')).toEqual(['DC-1']);
    expect(keys('status in ("In Review", Done)')).toEqual(['DC-3', 'BB-7']);
    expect(keys('status not in (done, "in review") ORDER BY key')).toEqual(['DC-1', 'DC-2']);
  });

  it('labels, text search, empty, currentUser(), OR and parentheses', () => {
    expect(keys('labels = portfolio')).toEqual(['DC-2', 'BB-7']);
    expect(keys('label in (outreach)')).toEqual(['BB-7']);
    expect(keys('text ~ fellows')).toEqual(['BB-7']);
    expect(keys('assignee is empty')).toEqual(['BB-7']);
    expect(keys('assignee = currentUser()', 'kohl')).toEqual(['DC-3']);
    expect(keys('project = BB OR (project = DC AND assignee = kohl)')).toEqual(['DC-3', 'BB-7']);
    expect(keys('epic = "A stranger can run a daemon" AND fixVersion = undeniable').length).toBe(4);
  });

  it('orders by rank by default (unranked last, newest first), or as asked', () => {
    expect(keys('')).toEqual(['DC-3', 'DC-2', 'BB-7', 'DC-1']);
    expect(keys('order by created desc, key asc')[0]).toBe('BB-7');
  });

  it('says what is wrong', () => {
    expect(() => parse('colour = red')).toThrow(JqlError);
    expect(() => parse('status = "open')).toThrow(/never closed/);
    expect(() => parse('status in done')).toThrow(/takes a list/);
    expect(() => parse('status = open banana')).toThrow(/unexpected "banana"/);
  });
});
