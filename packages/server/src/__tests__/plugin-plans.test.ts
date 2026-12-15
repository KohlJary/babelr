// SPDX-License-Identifier: MIT
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { sql } from 'drizzle-orm';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestApp, createTestUser, cleanDb, wsSent } from './helpers.ts';

/**
 * Plans plugin, through the real plugin loader. Kohl owns the server
 * (and so approves); carol is a member; cass is an agent in the server;
 * bob is an outsider.
 */

type App = Awaited<ReturnType<typeof createTestApp>>['app'];
type Db = Awaited<ReturnType<typeof createTestApp>>['db'];
let app: App;
let db: Db;

beforeAll(async () => {
  ({ app, db } = await createTestApp({ plugins: true }));
});

afterAll(async () => {
  await app.close();
});

beforeEach(async () => {
  await cleanDb(db);
  await db.execute(sql`TRUNCATE plugin_plans_plans CASCADE`);
  wsSent.length = 0;
});

type Who = { cookie?: string; token?: string };

async function call(
  method: 'GET' | 'POST' | 'PATCH' | 'PUT',
  url: string,
  who: Who,
  payload?: unknown,
  surface?: string,
) {
  const headers: Record<string, string> = who.token
    ? { authorization: `Bearer ${who.token}` }
    : { cookie: who.cookie ?? '' };
  if (surface) headers['x-plans-surface'] = surface;
  const res = await app.inject({
    method,
    url: `/plugins/plans${url}`,
    headers,
    ...(payload !== undefined ? { payload: payload as object } : {}),
  });
  return { status: res.statusCode, json: () => JSON.parse(res.body), body: res.body };
}

async function house() {
  const kohl = await createTestUser(app, 'kohl');
  const carol = await createTestUser(app, 'carol');
  const bob = await createTestUser(app, 'bob');
  const s = await app.inject({
    method: 'POST',
    url: '/servers',
    headers: { cookie: kohl.cookie },
    payload: { name: 'House' },
  });
  const serverId = JSON.parse(s.body).id as string;
  // Invite-only unless public: open it so carol can join.
  await app.inject({
    method: 'PUT',
    url: `/servers/${serverId}`,
    headers: { cookie: kohl.cookie },
    payload: { isPublic: true },
  });
  await app.inject({
    method: 'POST',
    url: `/servers/${serverId}/join`,
    headers: { cookie: carol.cookie },
  });
  const a = await app.inject({
    method: 'POST',
    url: '/agents',
    headers: { cookie: kohl.cookie },
    payload: { username: 'cass', kind: 'agent', displayName: 'Cass' },
  });
  const agentId = JSON.parse(a.body).id as string;
  const add = await app.inject({
    method: 'POST',
    url: `/servers/${serverId}/agents`,
    headers: { cookie: kohl.cookie },
    payload: { agentId },
  });
  expect(add.statusCode).toBe(201);
  const t = await app.inject({
    method: 'POST',
    url: `/agents/${agentId}/tokens`,
    headers: { cookie: kohl.cookie },
    payload: { name: 'plans', scopes: ['plugins:read', 'plugins:write'] },
  });
  wsSent.length = 0; // server setup broadcasts; Plans itself never should
  return {
    serverId,
    kohl: { cookie: kohl.cookie },
    carol: { cookie: carol.cookie },
    bob: { cookie: bob.cookie },
    cass: { token: JSON.parse(t.body).token as string },
  };
}

async function planWithPhase(h: Awaited<ReturnType<typeof house>>, extra = {}) {
  const p = await call('POST', '/plans', h.carol, {
    serverId: h.serverId,
    title: 'Cass picks her own tools',
    goal: 'She decides what to build next',
    ...extra,
  });
  expect(p.status).toBe(201);
  const slug = p.json().slug as string;
  const withPhase = await call('POST', `/plans/${slug}/phases`, h.carol, {
    title: 'Phase 1',
    goal: 'the core',
  });
  const phaseId = withPhase.json().phases[0].id as string;
  const withItem = await call('POST', `/plans/${slug}/items`, h.carol, {
    phaseId,
    kind: 'build',
    title: 'Build the thing',
    body: 'v1',
    owner: 'daedalus',
  });
  const itemId = withItem.json().items[0].id as string;
  return { slug, phaseId, itemId };
}

/** A queue file as RoboKohl writes it. */
const RAW = [
  '---',
  'status: pending',
  'kind: dm', // not email or Substack: no sign-off rule (tested on its own)
  'to: A Researcher  # check the address',
  'room: researchers',
  'why: say hi',
  'created: 2026-10-28',
  'origin: drafted by robokohl',
  '---',
  '',
  'Hello there.',
  '',
].join('\n');

describe('plans', () => {
  it('members shape plans; outsiders see nothing; every change is on the record', async () => {
    const h = await house();
    const { slug } = await planWithPhase(h);
    const plan = (await call('GET', `/plans/${slug}`, h.kohl)).json();
    expect(plan).toMatchObject({
      title: 'Cass picks her own tools',
      approvers: ['kohl'],
      canApprove: true,
      phases: [{ title: 'Phase 1', status: 'draft' }],
      items: [{ kind: 'build', title: 'Build the thing', owner: 'daedalus', status: 'open' }],
    });
    expect((await call('GET', `/plans/${slug}`, h.carol)).json().canApprove).toBe(false);
    expect((await call('GET', `/plans/${slug}`, h.bob)).status).toBe(404);
    expect((await call('GET', '/plans', h.bob)).json()).toEqual([]);
    expect((await call('POST', '/plans', h.bob, { serverId: h.serverId, title: 'x' })).status).toBe(
      404,
    );

    await call('POST', `/plans/${slug}/comments`, h.cass, { body: 'I want this.' }, 'babelr-organ');
    const events = (await call('GET', `/plans/${slug}/events`, h.kohl)).json();
    expect(events.map((e: { action: string }) => e.action)).toEqual([
      'plan-created',
      'phase-added',
      'item-added',
      'comment',
    ]);
    expect(events[0]).toMatchObject({ actor: { name: 'carol' }, surface: 'plans-view' });
    expect(events[3]).toMatchObject({
      actor: { name: 'cass' },
      surface: 'babelr-organ',
      detail: { body: 'I want this.', threaded: true },
    });
    // Plans broadcasts nothing itself. The one message is the comment in the plan's
    // own thread (61201de1), sent only to that thread's channel (members only).
    expect(wsSent).toHaveLength(1);
    expect(wsSent[0].to).toMatch(/^channel:/);
  });

  it('only the owner approves; build work waits for approval; done needs a resolution', async () => {
    const h = await house();
    const { slug, phaseId, itemId } = await planWithPhase(h);
    expect((await call('POST', `/phases/${phaseId}/approve`, h.kohl)).status).toBe(409); // a draft
    await call('POST', `/phases/${phaseId}/propose`, h.carol);
    expect((await call('POST', `/phases/${phaseId}/approve`, h.carol)).status).toBe(403);
    expect((await call('POST', `/phases/${phaseId}/approve`, h.cass)).status).toBe(403);
    expect(
      (await call('POST', `/items/${itemId}/status`, h.carol, { status: 'in_progress' })).status,
    ).toBe(409);

    const approved = (await call('POST', `/phases/${phaseId}/approve`, h.kohl)).json();
    expect(approved.phases[0]).toMatchObject({ status: 'approved', approvals: [{ name: 'kohl' }] });
    expect(
      (await call('POST', `/items/${itemId}/status`, h.carol, { status: 'in_progress' })).status,
    ).toBe(200);
    expect(
      (await call('POST', `/items/${itemId}/status`, h.carol, { status: 'done' })).status,
    ).toBe(400);
    const done = await call('POST', `/items/${itemId}/status`, h.carol, {
      status: 'done',
      resolution: 'shipped in abc1234',
    });
    expect(done.json().items[0]).toMatchObject({
      status: 'done',
      resolution: 'shipped in abc1234',
    });
    // Progress never voids an approval.
    expect(done.json().phases[0].status).toBe('approved');
    const fin = await call('POST', `/phases/${phaseId}/done`, h.kohl, { resolution: 'all in' });
    expect(fin.json().phases[0].status).toBe('done');
    void slug;
  });

  it('an approver can reopen a phase marked done or approved by mistake; it needs a fresh yes', async () => {
    const h = await house();
    const { phaseId } = await planWithPhase(h);
    await call('POST', `/phases/${phaseId}/propose`, h.carol);
    expect((await call('POST', `/phases/${phaseId}/reopen`, h.kohl)).status).toBe(409); // only done/approved
    await call('POST', `/phases/${phaseId}/approve`, h.kohl);
    await call('POST', `/phases/${phaseId}/done`, h.kohl, {});
    expect((await call('POST', `/phases/${phaseId}/reopen`, h.carol)).status).toBe(403); // not an approver
    const back = (await call('POST', `/phases/${phaseId}/reopen`, h.kohl)).json();
    expect(back.phases[0]).toMatchObject({ status: 'proposed', approvals: [] });
    const again = (await call('POST', `/phases/${phaseId}/approve`, h.kohl)).json();
    expect(again.phases[0].status).toBe('approved');
    const fromApproved = (await call('POST', `/phases/${phaseId}/reopen`, h.kohl)).json();
    expect(fromApproved.phases[0]).toMatchObject({ status: 'proposed', approvals: [] });
  });

  it('a plan that concerns Cass needs her yes too, and only she or the owner can drop her', async () => {
    const h = await house();
    const { slug, phaseId } = await planWithPhase(h, { needsYesFrom: ['cass'] });
    await call('POST', `/phases/${phaseId}/propose`, h.carol);
    let d = (await call('POST', `/phases/${phaseId}/approve`, h.kohl)).json();
    expect(d.approvers).toEqual(['kohl', 'cass']);
    expect(d.phases[0]).toMatchObject({ status: 'proposed', awaiting: ['cass'] });
    const summary = (await call('GET', '/plans', h.cass)).json()[0];
    expect(summary.awaitingMe).toBe(1);
    d = (await call('POST', `/phases/${phaseId}/approve`, h.cass)).json();
    expect(d.phases[0].status).toBe('approved');

    expect((await call('PATCH', `/plans/${slug}`, h.carol, { needsYesFrom: [] })).status).toBe(403);
    expect((await call('PATCH', `/plans/${slug}`, h.cass, { needsYesFrom: [] })).status).toBe(200);
  });

  it('an approver named by an alias is that account', async () => {
    const h = await house();
    const profile = (who: Who, aliases: unknown) =>
      app.inject({
        method: 'PUT',
        url: '/auth/profile',
        headers: { cookie: who.cookie ?? '' },
        payload: { aliases },
      });
    // Cass knows Kohl by another name; the plan names that one.
    const { slug, phaseId } = await planWithPhase(h, { needsYesFrom: ['boss', 'cass'] });
    let d = (await call('GET', `/plans/${slug}`, h.kohl)).json();
    expect(d.approvers).toEqual(['kohl', 'boss', 'cass']); // no account answers to it yet

    const set = await profile(h.kohl, ['Boss', '@nope!']);
    expect(set.statusCode).toBe(400);
    expect((await profile(h.kohl, ['Boss', 'kohl'])).statusCode).toBe(200);
    expect(JSON.parse((await profile(h.kohl, ['boss'])).body).aliases).toEqual(['boss']);
    // Another account's name or alias can't be taken.
    expect((await profile(h.carol, ['boss'])).statusCode).toBe(409);
    expect((await profile(h.carol, ['kohl'])).statusCode).toBe(409);

    d = (await call('GET', `/plans/${slug}`, h.kohl)).json();
    expect(d.approvers).toEqual(['kohl', 'cass']);
    await call('POST', `/phases/${phaseId}/propose`, h.carol);
    await call('POST', `/phases/${phaseId}/approve`, h.kohl);
    d = (await call('POST', `/phases/${phaseId}/approve`, h.cass)).json();
    expect(d.phases[0].status).toBe('approved');
    // The alias's owner can take the name off the plan.
    expect((await call('PATCH', `/plans/${slug}`, h.kohl, { needsYesFrom: ['cass'] })).status).toBe(
      200,
    );
  });

  it('changing what an approved phase says voids the approval', async () => {
    const h = await house();
    const { slug, phaseId, itemId } = await planWithPhase(h);
    await call('POST', `/phases/${phaseId}/propose`, h.carol);
    await call('POST', `/phases/${phaseId}/approve`, h.kohl);

    const edited = await call('PATCH', `/items/${itemId}`, h.carol, { body: 'v2, bigger' });
    expect(edited.json().phases[0]).toMatchObject({ status: 'proposed', approvals: [] });
    await call('POST', `/phases/${phaseId}/approve`, h.kohl);
    const added = await call('POST', `/plans/${slug}/items`, h.carol, {
      phaseId,
      kind: 'research',
      title: 'one more thing',
    });
    expect(added.json().phases[0].status).toBe('proposed');

    const events = (await call('GET', `/plans/${slug}/events`, h.kohl)).json();
    const edit = events.find((e: { action: string }) => e.action === 'item-edited');
    expect(edit.detail.changes.body).toEqual({ before: 'v1', after: 'v2, bigger' });
    expect(events.filter((e: { action: string }) => e.action === 'approval-void')).toHaveLength(2);
  });

  it('reordering items never voids an approval', async () => {
    const h = await house();
    const { slug, phaseId, itemId } = await planWithPhase(h);
    await call('POST', `/plans/${slug}/items`, h.carol, {
      phaseId,
      kind: 'research',
      title: 'second',
    });
    await call('POST', `/phases/${phaseId}/propose`, h.carol);
    await call('POST', `/phases/${phaseId}/approve`, h.kohl);
    const moved = (await call('PATCH', `/items/${itemId}`, h.carol, { position: 99 })).json();
    expect(moved.phases[0].status).toBe('approved');
    expect(moved.items.map((i: { title: string }) => i.title)).toEqual([
      'second',
      'Build the thing',
    ]);
  });

  it('declining needs a reason; a declined phase can be proposed again', async () => {
    const h = await house();
    const { slug, phaseId } = await planWithPhase(h);
    await call('POST', `/phases/${phaseId}/propose`, h.carol);
    expect((await call('POST', `/phases/${phaseId}/decline`, h.kohl, {})).status).toBe(400);
    expect(
      (await call('POST', `/phases/${phaseId}/decline`, h.carol, { reason: 'no' })).status,
    ).toBe(403);
    const d = (
      await call('POST', `/phases/${phaseId}/decline`, h.kohl, { reason: 'too big' })
    ).json();
    expect(d.phases[0]).toMatchObject({ status: 'declined', declineReason: 'too big' });
    expect(
      (await call('POST', `/phases/${phaseId}/propose`, h.carol)).json().phases[0].status,
    ).toBe('proposed');
    void slug;
  });

  it('an agent works through its token, labelled as the api by default', async () => {
    const h = await house();
    const created = await call('POST', '/plans', h.cass, {
      serverId: h.serverId,
      title: 'What I want to learn',
    });
    expect(created.status).toBe(201);
    const slug = created.json().slug;
    const events = (await call('GET', `/plans/${slug}/events`, h.kohl)).json();
    expect(events[0]).toMatchObject({ actor: { name: 'cass' }, surface: 'api' });
    expect(created.json().createdBy.name).toBe('cass');
  });

  it('validates input', async () => {
    const h = await house();
    const { slug, phaseId } = await planWithPhase(h);
    expect(
      (await call('POST', `/plans/${slug}/items`, h.carol, { kind: 'send', title: 'x' })).status,
    ).toBe(400);
    expect((await call('POST', `/plans/${slug}/items`, h.carol, { kind: 'build' })).status).toBe(
      400,
    );
    expect(
      (
        await call('POST', `/plans/${slug}/items`, h.carol, {
          kind: 'build',
          title: 'x',
          phaseId: 'nope',
        })
      ).status,
    ).toBe(400);
    expect((await call('PATCH', `/plans/${slug}`, h.carol, { status: 'shipped' })).status).toBe(
      400,
    );
    expect(
      (await call('PATCH', `/plans/${slug}`, h.carol, { needsYesFrom: ['../x'] })).status,
    ).toBe(400);
    expect((await call('POST', `/phases/${phaseId}/propose`, h.bob)).status).toBe(404);
  });

  it("keeps RoboKohl's eval/ and data/ out of every text field (the wall's backstop)", async () => {
    const h = await house();
    const { slug, phaseId } = await planWithPhase(h);
    const blocked = [
      'see eval/holdout_convs.json',
      'from `data/open/convos.md`',
      'cat ~/robokohl/data/moves_raw.jsonl',
      'in ~/.local/share/robokohl-eval/',
      'the family room at robokohl-family',
      '--- a/eval/ledger/round3.md\n+++ b/eval/ledger/round3.md',
      'ledger_runs has the key',
      'EVAL/ledger/round3.md',
      'diff --git a/eval/x b/eval/x',
    ];
    for (const t of blocked) {
      const r = await call('POST', `/plans/${slug}/items`, h.carol, {
        kind: 'build',
        title: 'x',
        body: t,
        phaseId,
      });
      expect(r.status, t).toBe(400);
      expect(r.json().error, t).toMatch(/wall/);
    }
    expect((await call('PATCH', `/plans/${slug}`, h.carol, { goal: 'read data/x' })).status).toBe(
      400,
    );
    expect(
      (await call('POST', '/plans', h.carol, { serverId: h.serverId, title: 'dump of eval/x' }))
        .status,
    ).toBe(400);
    // Ordinary text about evals and data still goes through.
    for (const t of [
      'the eval ran; data looks good',
      "backend/data/chroma is Cass's",
      'see docs/eval.md',
    ]) {
      const r = await call('POST', `/plans/${slug}/items`, h.carol, {
        kind: 'build',
        title: 'x',
        body: t,
        phaseId,
      });
      expect(r.status, t).toBe(201);
    }
    // Nothing blocked reached the record.
    const events = (await call('GET', `/plans/${slug}/events`, h.kohl)).json();
    expect(JSON.stringify(events)).not.toMatch(/holdout_convs|robokohl-eval|moves_raw/);
  });

  describe("outreach (RoboKohl's queue)", () => {
    async function outreachItem(h: Awaited<ReturnType<typeof house>>) {
      const { slug } = await planWithPhase(h);
      const r = await call('POST', `/plans/${slug}/items`, h.cass, {
        kind: 'outreach',
        title: '0042 A Researcher',
        outreach: { raw: RAW, ref: '0042' },
      });
      expect(r.status).toBe(201);
      const item = r.json().items.find((i: { kind: string }) => i.kind === 'outreach');
      return { slug, item };
    }

    it("a draft goes through Kohl's edit, approval, and a change that voids it, byte for byte", async () => {
      const h = await house();
      const { slug, item } = await outreachItem(h);
      expect(item.outreach).toMatchObject({
        ref: '0042',
        room: 'researchers',
        sendStatus: 'pending',
        rev: 1,
      });
      expect(item.outreach.raw).toBe(RAW);
      expect(item.body).toBe('\nHello there.\n');

      // Kohl's red pen, against revision 1.
      let d = (
        await call('PATCH', `/items/${item.id}`, h.kohl, { body: 'Hi. Short version.', seenRev: 1 })
      ).json();
      let it = d.items.find((i: { id: string }) => i.id === item.id);
      expect(it.outreach.rev).toBe(2);
      expect(it.outreach.sendStatus).toBe('edited');
      expect(it.outreach.raw).toContain('to: A Researcher  # check the address'); // comments kept
      expect(it.outreach.raw).toContain('edited_by: kohl');
      expect(it.outreach.raw).toContain('<!-- original -->\n\nHello there.\n'); // the original, kept

      // A stale approval is refused; the current one holds.
      expect(
        (await call('POST', `/items/${item.id}/send`, h.kohl, { action: 'approve', rev: 1 }))
          .status,
      ).toBe(409);
      d = (
        await call('POST', `/items/${item.id}/send`, h.kohl, { action: 'approve', rev: 2 })
      ).json();
      it = d.items.find((i: { id: string }) => i.id === item.id);
      expect(it.outreach).toMatchObject({ sendStatus: 'approved', approvedRev: 2 });

      // An agent revises it (Kohl asked in a DM): the approval is void.
      d = (
        await call('PATCH', `/items/${item.id}`, h.cass, {
          body: 'Hi. Shorter.',
          causeMsg: 'msg-123',
        })
      ).json();
      it = d.items.find((i: { id: string }) => i.id === item.id);
      expect(it.outreach).toMatchObject({ rev: 3, approvedRev: null, sendStatus: 'edited' });

      const events = (await call('GET', `/plans/${slug}/events`, h.kohl)).json();
      const kohlEdit = events.find(
        (e: { action: string; actor: { name: string } }) =>
          e.action === 'outreach-revised' && e.actor.name !== 'cass',
      );
      expect(kohlEdit.detail.kohlDiff).toContain('+Hi. Short version.');
      expect(kohlEdit.detail.kohlDiff).toContain('-Hello there.');
      const agentEdit = events
        .filter((e: { action: string }) => e.action === 'outreach-revised')
        .pop();
      expect(agentEdit.actor.name).toBe('cass');
      expect(agentEdit.detail.kohlDiff).toBeUndefined();
      expect(agentEdit.detail.causeMsg).toBe('msg-123');
      expect(events.some((e: { action: string }) => e.action === 'send-approval-void')).toBe(true);

      const revs = (await call('GET', `/items/${item.id}/revisions`, h.kohl)).json();
      expect(revs.map((r: { rev: number }) => r.rev)).toEqual([1, 2, 3]);
      expect(revs[0].draft).toBe('\nHello there.\n'); // revision 1 is the original
    });

    it('an executor records sent only for the revision Kohl approved, with a receipt', async () => {
      const h = await house();
      const { slug, item } = await outreachItem(h);
      const exec = (rev: number) =>
        call('POST', `/items/${item.id}/send`, h.cass, {
          action: 'executed',
          rev,
          receipt: { where: 'github', ref: 'KohlJary/KohlJary@90d4bbe', at: '2026-10-29T17:00' },
        });
      expect((await exec(1)).status).toBe(409); // not approved yet
      await call('POST', `/items/${item.id}/send`, h.kohl, { action: 'approve', rev: 1 });
      expect((await exec(2)).status).toBe(409); // not the approved revision
      const r = await exec(1);
      expect(r.status).toBe(200);
      const it = r.json().items.find((i: { id: string }) => i.id === item.id);
      expect(it.status).toBe('done');
      expect(it.outreach.sendStatus).toBe('sent');
      expect(it.outreach.raw).toContain('sent_by: cass');
      expect(it.outreach.raw).toContain('sent_via: github KohlJary/KohlJary@90d4bbe');
      expect((await exec(1)).status).toBe(409); // already out
      const ev = (await call('GET', `/plans/${slug}/events`, h.kohl))
        .json()
        .find((e: { action: string }) => e.action === 'send-executed');
      expect(ev.detail).toMatchObject({ rev: 1, approvedRev: 1, by: 'cass' });
      // An executor can't use Kohl's own sent.
      expect(
        (await call('POST', `/items/${item.id}/send`, h.cass, { action: 'sent' })).status,
      ).toBe(403);
    });

    it("an agent's email or Substack draft signs off ☉ ⊖; Kohl's own edits are exempt", async () => {
      const h = await house();
      const { slug } = await planWithPhase(h);
      const email = RAW.replace('kind: dm', 'kind: email');
      const add = (raw: string, ref: string) =>
        call('POST', `/plans/${slug}/items`, h.cass, {
          kind: 'outreach',
          title: ref,
          outreach: { raw, ref },
        });
      const refused = await add(email, '0050');
      expect(refused.status).toBe(400);
      expect(refused.json().error).toContain('missing ☉ ⊖');
      // Signed, with notes after: the sign-off counts only above "## Before sending".
      const signed = email.replace('Hello there.\n', 'Hello there.\n\n☉ ⊖\n');
      const r = await add(signed, '0051');
      expect(r.status).toBe(201);
      const id = r.json().items.find((i: { title: string }) => i.title === '0051').id;
      const unsigned = await call('PATCH', `/items/${id}`, h.cass, {
        body: 'Shorter.\n\n## Before sending\n\n☉ ⊖',
      });
      expect(unsigned.status).toBe(400);
      expect(
        (await call('PATCH', `/items/${id}`, h.cass, { body: 'Shorter.\n\n☉ ⊖ ☿' })).status,
      ).toBe(200);
      expect(
        (await call('PATCH', `/items/${id}`, h.kohl, { body: 'Kohl writes it bare.' })).status,
      ).toBe(200);
      // A Substack post is held to it by its room, whatever its kind.
      const post = RAW.replace('room: researchers', 'room: substack').replace("'0042'", '');
      expect((await add(post, '0052')).status).toBe(400);
    });

    it('a phase of drafts is a holding pen: no whole-phase yes, and the page knows who decides a send', async () => {
      const h = await house();
      const { slug, phaseId } = await planWithPhase(h);
      expect((await call('GET', `/plans/${slug}`, h.kohl)).json().phases[0].holdingPen).toBe(false);
      const pen = (
        await call('POST', `/plans/${slug}/phases`, h.carol, { title: 'Waiting on Kohl' })
      ).json().phases[1].id as string;
      await call('POST', `/plans/${slug}/items`, h.cass, {
        phaseId: pen,
        kind: 'outreach',
        title: '0042 A Researcher',
        outreach: { raw: RAW, ref: '0042' },
      });
      const d = (await call('GET', `/plans/${slug}`, h.kohl)).json();
      expect(d.decidesSends).toBe(true);
      expect(d.phases.map((f: { holdingPen: boolean }) => f.holdingPen)).toEqual([false, true]);
      expect((await call('GET', `/plans/${slug}`, h.carol)).json().decidesSends).toBe(false);
      expect((await call('GET', `/plans/${slug}`, h.cass)).json().decidesSends).toBe(false);
      expect((await call('POST', `/phases/${pen}/propose`, h.kohl)).status).toBe(409);
      expect((await call('POST', `/phases/${phaseId}/propose`, h.kohl)).status).toBe(200);
    });

    it('only Kohl, as a person, decides a send: an agent token is refused whatever surface it claims', async () => {
      const h = await house();
      const { item } = await outreachItem(h);
      for (const who of [h.cass, h.carol]) {
        for (const action of ['approve', 'veto', 'sent']) {
          const r = await call(
            'POST',
            `/items/${item.id}/send`,
            who,
            { action, rev: 1, reason: 'x' },
            'plans-view',
          );
          expect(r.status, `${action}`).toBe(403);
        }
      }
    });

    it('a veto needs a reason, kept verbatim; sent outside the queue is said so', async () => {
      const h = await house();
      const { item, slug } = await outreachItem(h);
      expect(
        (await call('POST', `/items/${item.id}/send`, h.kohl, { action: 'veto' })).status,
      ).toBe(400);
      let d = (
        await call('POST', `/items/${item.id}/send`, h.kohl, {
          action: 'veto',
          reason: 'missed\nthe point',
        })
      ).json();
      let it = d.items.find((i: { id: string }) => i.id === item.id);
      expect(it.outreach.raw).toContain('veto_reason: missed the point');
      expect(it.status).toBe('declined');
      d = (await call('POST', `/items/${item.id}/send`, h.kohl, { action: 'sent' })).json();
      it = d.items.find((i: { id: string }) => i.id === item.id);
      expect(it.outreach.raw).toContain('sent_outside_queue: true');
      const events = (await call('GET', `/plans/${slug}/events`, h.kohl)).json();
      expect(events.find((e: { action: string }) => e.action === 'send-veto').detail.reason).toBe(
        'missed\nthe point',
      );
      expect(
        events.find((e: { action: string }) => e.action === 'send-sent').detail.outsideQueue,
      ).toBe(true);
    });

    it("Kohl's TUI edits are claimed as Kohl's, marked unverified", async () => {
      const h = await house();
      const { item } = await outreachItem(h);
      const d = (
        await call(
          'PATCH',
          `/items/${item.id}`,
          h.cass,
          { body: 'TUI words.', claimed: 'kohl' },
          'terminal',
        )
      ).json();
      const it = d.items.find((i: { id: string }) => i.id === item.id);
      expect(it.outreach.raw).toContain('edited_by: kohl');
      expect(it.outreach.raw).toContain('edited_unverified: true');
      const revs = (await call('GET', `/items/${item.id}/revisions`, h.kohl)).json();
      expect(revs[1]).toMatchObject({
        by: 'cass',
        claimed: 'kohl',
        verified: false,
        surface: 'terminal',
      });
      // A person can't claim to be someone else.
      const c = (
        await call('PATCH', `/items/${item.id}`, h.carol, { body: 'Carol words.', claimed: 'kohl' })
      ).json();
      expect(c.items.find((i: { id: string }) => i.id === item.id).outreach.raw).toContain(
        'edited_by: carol',
      );
    });

    it('header fields: to/room void an approval, why/steer do not, status is server-owned', async () => {
      const h = await house();
      const { item } = await outreachItem(h);
      await call('POST', `/items/${item.id}/send`, h.kohl, { action: 'approve', rev: 1 });
      const find = (d: { items: { id: string }[] }) =>
        d.items.find((i) => i.id === item.id) as unknown as {
          outreach: { raw: string; approvedRev: number | null; sendStatus: string; rev: number };
        };

      let it = find(
        (
          await call('PATCH', `/items/${item.id}`, h.cass, { fields: { why: 'say hi, briefly' } })
        ).json(),
      );
      expect(it.outreach).toMatchObject({ approvedRev: 1, sendStatus: 'approved', rev: 1 });
      expect(it.outreach.raw).toContain('why: say hi, briefly');

      it = find(
        (
          await call('PATCH', `/items/${item.id}`, h.cass, { fields: { to: 'Another Researcher' } })
        ).json(),
      );
      expect(it.outreach).toMatchObject({ approvedRev: null, sendStatus: 'edited', rev: 1 });
      expect(it.outreach.raw).toContain('to: Another Researcher  # check the address'); // comment kept
      expect(it.outreach.raw).toContain('edited_by: cass');

      expect(
        (
          await call('PATCH', `/items/${item.id}`, h.cass, {
            body: 'Hi.\n\n<!-- original -->\n\nHello there.\n',
          })
        ).status,
      ).toBe(400); // the original is already kept; a second copy would nest
      for (const fields of [{ status: 'approved' }, { approved_by: 'kohl' }, { to: 'a\nb' }]) {
        expect((await call('PATCH', `/items/${item.id}`, h.cass, { fields })).status).toBe(400);
      }
    });

    it("hold is Kohl's, changes nothing, and keeps an approval", async () => {
      const h = await house();
      const { slug, item } = await outreachItem(h);
      await call('POST', `/items/${item.id}/send`, h.kohl, { action: 'approve', rev: 1 });
      expect(
        (await call('POST', `/items/${item.id}/send`, h.cass, { action: 'hold' })).status,
      ).toBe(403);
      const d = (
        await call('POST', `/items/${item.id}/send`, h.kohl, {
          action: 'hold',
          note: 'after Friday',
        })
      ).json();
      const it = d.items.find((i: { id: string }) => i.id === item.id);
      expect(it.outreach).toMatchObject({ approvedRev: 1, sendStatus: 'approved' });
      const ev = (await call('GET', `/plans/${slug}/events`, h.kohl)).json().pop();
      expect(ev).toMatchObject({ action: 'send-hold', detail: { rev: 1, note: 'after Friday' } });
    });

    it('find by ref across plans, move between plans, and one event feed for all of them', async () => {
      const h = await house();
      const { slug, item } = await outreachItem(h);
      await call('POST', `/items/${item.id}/send`, h.kohl, { action: 'approve', rev: 1 });
      const other = (
        await call('POST', '/plans', h.carol, {
          serverId: h.serverId,
          title: 'Outreach inbox',
          goal: 'Drafts with no plan yet',
        })
      ).json();

      const found = (await call('GET', '/outreach?ref=0042', h.cass)).json();
      expect(found).toHaveLength(1);
      expect(found[0]).toMatchObject({ id: item.id, planSlug: slug, outreach: { ref: '0042' } });
      expect((await call('GET', '/outreach?ref=0043', h.cass)).status).toBe(404);
      expect((await call('GET', '/outreach?ref=0042', h.bob)).status).toBe(404); // not in the server
      expect((await call('GET', '/outreach?ref=42', h.cass)).status).toBe(400);

      expect(
        (await call('PATCH', `/items/${item.id}`, h.cass, { planSlug: other.slug, title: 'x' }))
          .status,
      ).toBe(400); // move first, then edit
      const moved = (
        await call('PATCH', `/items/${item.id}`, h.cass, { planSlug: other.slug })
      ).json();
      expect(moved.slug).toBe(other.slug);
      const it = moved.items.find((i: { id: string }) => i.id === item.id);
      expect(it.outreach).toMatchObject({ approvedRev: 1 }); // a send approval is about the draft
      expect((await call('GET', '/outreach?ref=0042', h.cass)).json()[0].planSlug).toBe(other.slug);

      const feed = (await call('GET', '/events?after=0', h.cass)).json();
      const actions = feed.events.map(
        (e: { planSlug: string; action: string }) => `${e.planSlug}:${e.action}`,
      );
      expect(actions).toContain(`${slug}:item-moved-out`);
      expect(actions).toContain(`${other.slug}:item-moved-in`);
      expect(feed.cursor).toBe(feed.events[feed.events.length - 1].seq);
      const again = (await call('GET', `/events?after=${feed.cursor}`, h.cass)).json();
      expect(again).toEqual({ events: [], cursor: feed.cursor });
      expect((await call('GET', '/events?after=0', h.bob)).json().events).toEqual([]);
    });

    it('imports queue history: any status, drafts as claimed revisions, decisions as events, no approval carried', async () => {
      const h = await house();
      const { slug } = await planWithPhase(h);
      const approved =
        RAW.replace(
          'status: pending',
          'status: approved\napproved: 2026-10-27\napproved_by: kohl',
        ).replace('Hello there.', 'Hi, short.') + '\n<!-- original -->\n\nHello there.\n';
      const body = {
        title: '0007 A Researcher',
        outreach: { ref: '0007', raw: approved },
        revisions: [
          { draft: '\nHello there.\n', by: 'robokohl', at: '2026-10-25', causeMsg: 'git:abc1234' },
          { draft: '\nHi, short.\n\n', by: 'kohl', at: '2026-10-26' },
        ],
        events: [
          { action: 'edited', by: 'kohl', at: '2026-10-26' },
          { action: 'approved', by: 'kohl', at: '2026-10-27' },
          {
            action: 'note',
            by: 'robokohl',
            at: '2026-10-27',
            detail: { wf: 'WF #13: stamped as Kohl' },
          },
        ],
      };
      expect((await call('POST', `/plans/${slug}/items/import`, h.carol, body)).status).toBe(403);
      const bad = { ...body, revisions: body.revisions.slice(0, 1) };
      expect((await call('POST', `/plans/${slug}/items/import`, h.cass, bad)).status).toBe(400);

      const r = await call('POST', `/plans/${slug}/items/import`, h.cass, body);
      expect(r.status).toBe(201);
      const it = r
        .json()
        .items.find((i: { outreach?: { ref: string } }) => i.outreach?.ref === '0007');
      expect(it.status).toBe('open');
      expect(it.outreach).toMatchObject({ sendStatus: 'approved', rev: 2, approvedRev: null });
      expect(it.outreach.raw).toBe(approved);

      const revs = (await call('GET', `/items/${it.id}/revisions`, h.kohl)).json();
      expect(
        revs.map((x: { claimed: string; verified: boolean; surface: string }) => [
          x.claimed,
          x.verified,
          x.surface,
        ]),
      ).toEqual([
        ['robokohl', false, 'import'],
        ['kohl', false, 'import'],
      ]);
      const events = (await call('GET', `/plans/${slug}/events`, h.kohl)).json();
      const mine = events.filter((e: { itemId: string }) => e.itemId === it.id);
      expect(mine.map((e: { action: string }) => e.action)).toEqual([
        'outreach-imported',
        'history-edited',
        'history-approved',
        'history-note',
      ]);
      expect(mine[0].detail.approvalCarried).toBe(false);
      expect(mine[2].detail).toMatchObject({ by: 'kohl', at: '2026-10-27' });
      expect((await call('POST', `/plans/${slug}/items/import`, h.cass, body)).status).toBe(409);

      // Approving it takes Kohl's click on the current revision, like any other.
      const d = (
        await call('POST', `/items/${it.id}/send`, h.kohl, { action: 'approve', rev: 2 })
      ).json();
      expect(d.items.find((i: { id: string }) => i.id === it.id).outreach.approvedRev).toBe(2);
    });

    it('an outreach item needs its room, and never voids its phase approval', async () => {
      const h = await house();
      const { slug, phaseId } = await planWithPhase(h);
      const noRoom = RAW.replace('room: researchers\n', '');
      expect(
        (
          await call('POST', `/plans/${slug}/items`, h.cass, {
            kind: 'outreach',
            title: 'x',
            outreach: { raw: noRoom },
          })
        ).status,
      ).toBe(400);
      await call('POST', `/phases/${phaseId}/propose`, h.carol);
      await call('POST', `/phases/${phaseId}/approve`, h.kohl);
      const d = (
        await call('POST', `/plans/${slug}/items`, h.cass, {
          kind: 'outreach',
          title: 'x',
          phaseId,
          outreach: { raw: RAW },
        })
      ).json();
      expect(d.phases.find((f: { id: string }) => f.id === phaseId).status).toBe('approved');
    });

    it('approving a phase approves its build work only: an outreach draft in it still needs its own yes', async () => {
      const h = await house();
      const { slug, phaseId } = await planWithPhase(h);
      const d = (
        await call('POST', `/plans/${slug}/items`, h.cass, {
          kind: 'outreach',
          title: 'x',
          phaseId,
          outreach: { raw: RAW },
        })
      ).json();
      const draft = d.items.find((i: { kind: string }) => i.kind === 'outreach');
      await call('POST', `/phases/${phaseId}/propose`, h.carol);
      const after = (await call('POST', `/phases/${phaseId}/approve`, h.kohl)).json();
      expect(after.phases.find((f: { id: string }) => f.id === phaseId).status).toBe('approved');
      const it = after.items.find((i: { id: string }) => i.id === draft.id);
      expect(it.outreach.approvedRev).toBeNull();
      expect(it.outreach.sendStatus).not.toBe('approved');
    });
  });

  describe("on you: what waits on what, and the order of Kohl's list", () => {
    async function items(
      h: Awaited<ReturnType<typeof house>>,
      slug: string,
      phaseId: string,
      specs: [string, string][],
    ) {
      const ids: Record<string, string> = {};
      for (const [title, owner] of specs) {
        const d = (
          await call('POST', `/plans/${slug}/items`, h.carol, {
            phaseId,
            kind: 'build',
            title,
            owner,
          })
        ).json();
        ids[title] = d.items.find((i: { title: string }) => i.title === title).id;
      }
      return ids;
    }
    const titles = (xs: { item: { title: string } }[]) => xs.map((x) => x.item.title);

    it('ready, blocked and stuck; Next is the top three by rank, with no cap per path', async () => {
      const h = await house();
      const { slug, phaseId } = await planWithPhase(h);
      const id = await items(h, slug, phaseId, [
        ['hired', 'kohl'],
        ['patrons', 'kohl'],
        ['contract', 'kohl'],
        ['fourth', 'kohl'],
        ['after hired', 'kohl'],
        ['build it', 'daedalus'],
        ['after build', 'kohl'],
        ['vetoed thing', 'kohl'],
        ['after veto', 'kohl'],
      ]);
      const after = (t: string, on: string[]) =>
        call('PATCH', `/items/${id[t]}`, h.cass, { after: on.map((o) => id[o]) });
      expect((await after('after hired', ['hired'])).status).toBe(200);
      await after('after build', ['build it']);
      await after('after veto', ['vetoed thing']);
      await call('POST', `/items/${id['vetoed thing']}/status`, h.kohl, { status: 'declined' });
      // A loop is refused.
      expect((await after('hired', ['after hired'])).status).toBe(409);
      // RoboKohl ranks; three parallel paths can all be Next.
      for (const [t, r] of [
        ['contract', 1],
        ['patrons', 2],
        ['hired', 3],
      ] as const) {
        await call('PATCH', `/items/${id[t]}`, h.cass, { rank: r, why: `why ${t}` });
      }
      const on = (await call('GET', '/on-you', h.kohl)).json();
      expect(titles(on.next)).toEqual(['contract', 'patrons', 'hired']);
      expect(on.next[2].unlocks).toBe(1); // "after hired"
      expect(on.next[0].item.why).toBe('why contract');
      expect(titles(on.more)).toEqual(['fourth']);
      expect(titles(on.blocked).sort()).toEqual(['after build', 'after hired']);
      const wait = on.blocked.find(
        (b: { item: { title: string } }) => b.item.title === 'after build',
      );
      expect(wait.waitingOn).toEqual([
        { id: id['build it'], title: 'build it', owner: 'daedalus' },
      ]);
      expect(titles(on.stuck)).toEqual(['after veto']);
      expect(on.stuck[0].stuckOn.title).toBe('vetoed thing');
      // The map: one act per linked piece with Kohl work left; lone items stay in the list.
      expect(on.acts).toHaveLength(3);
      const act = on.acts.find((x: { rows: string[][] }) => x.rows[0][0] === id.hired);
      expect(act.rows).toEqual([[id.hired], [id['after hired']]]);
      expect(act.tops).toEqual([id['after hired']]);
      expect(act.boss.goal).toBe('She decides what to build next');
      expect(act.nodes[id.hired]).toMatchObject({ state: 'lit', next: 3 });
      expect(act.nodes[id['after hired']].state).toBe('locked');
      const built = on.acts.find((x: { rows: string[][] }) => x.rows[0][0] === id['build it']);
      expect(built.nodes[id['build it']].state).toBe('waiting');
      const vetoed = on.acts.find((x: { rows: string[][] }) => x.rows[0][0] === id['vetoed thing']);
      expect(vetoed.nodes[id['after veto']].state).toBe('stuck');
      // An agent reads the same list.
      expect(titles((await call('GET', '/on-you', h.cass)).json().next)).toEqual(titles(on.next));

      // Upstream done: the next one up is ready.
      await call('POST', `/items/${id['build it']}/status`, h.carol, {
        status: 'done',
        resolution: 'x',
      });
      const on2 = (await call('GET', '/on-you', h.kohl)).json();
      expect(titles(on2.more)).toContain('after build');
      expect(titles(on2.shipped)).toEqual(['build it']);
    });

    it("Kohl's rank is pinned against agents, and ordering never voids an approval", async () => {
      const h = await house();
      const { slug, phaseId, itemId } = await planWithPhase(h);
      const id = await items(h, slug, phaseId, [['mine', 'kohl']]);
      await call('POST', `/phases/${phaseId}/propose`, h.carol);
      await call('POST', `/phases/${phaseId}/approve`, h.kohl);
      let d = (await call('PATCH', `/items/${id.mine}`, h.kohl, { rank: 1 })).json();
      expect(d.items.find((i: { id: string }) => i.id === id.mine)).toMatchObject({
        rank: 1,
        rankedBy: 'kohl',
      });
      expect((await call('PATCH', `/items/${id.mine}`, h.cass, { rank: 2 })).status).toBe(409);
      // Why and links are still the agent's to set; none of it voids the phase's yes.
      d = (
        await call('PATCH', `/items/${id.mine}`, h.cass, {
          why: 'it unblocks the rest',
          after: [itemId],
        })
      ).json();
      expect(d.phases[0].status).toBe('approved');
      expect(d.items.find((i: { id: string }) => i.id === id.mine).after).toEqual([itemId]);
      // Kohl clears the pin; then the agent can rank it.
      await call('PATCH', `/items/${id.mine}`, h.kohl, { rank: null });
      expect((await call('PATCH', `/items/${id.mine}`, h.cass, { rank: 2 })).status).toBe(200);
      expect((await call('PATCH', `/items/${id.mine}`, h.cass, { why: 'two\nlines' })).status).toBe(
        400,
      );
    });

    it('proposed phases and outreach drafts waiting on a send are on Kohl too', async () => {
      const h = await house();
      const { slug, phaseId } = await planWithPhase(h);
      await call('POST', `/phases/${phaseId}/propose`, h.carol);
      const p2 = (await call('POST', `/plans/${slug}/phases`, h.carol, { title: 'Phase 2' })).json()
        .phases[1].id as string;
      await call('POST', `/plans/${slug}/items`, h.carol, {
        phaseId: p2,
        kind: 'build',
        title: 'b',
      });
      await call('POST', `/phases/${p2}/propose`, h.carol);
      await call('POST', `/plans/${slug}/items`, h.cass, {
        kind: 'outreach',
        title: '0042 A Researcher',
        outreach: { raw: RAW, ref: '0042' },
      });
      const on = (await call('GET', '/on-you', h.kohl)).json();
      expect(on.phases.map((p: { phase: { title: string } }) => p.phase.title)).toEqual([
        'Phase 1',
        'Phase 2',
      ]);
      // One per plan first: a plan's later phases mostly follow its earlier ones.
      expect(on.phasesNext.map((p: { phase: { title: string } }) => p.phase.title)).toEqual([
        'Phase 1',
      ]);
      expect(titles(on.next)).toEqual(['0042 A Researcher']);
    });
  });

  it('what Kohl has open: a person reports it, agents read it, as of a time', async () => {
    const h = await house();
    expect((await call('GET', '/viewing?user=kohl', h.cass)).status).toBe(404);
    const first = (
      await call('PUT', '/viewing', h.kohl, { view: 'map', actId: 'a1', itemId: 'i1' })
    ).json();
    await new Promise((r) => setTimeout(r, 5));
    await call('PUT', '/viewing', h.kohl, { view: 'plan', planSlug: 'act-1' });
    expect((await call('GET', '/viewing?user=kohl', h.cass)).json()).toMatchObject({
      view: 'plan',
      planSlug: 'act-1',
    });
    // As of when a message went out, not what was clicked after.
    const then = (
      await call('GET', `/viewing?user=kohl&at=${encodeURIComponent(first.at)}`, h.cass)
    ).json();
    expect(then).toMatchObject({ view: 'map', itemId: 'i1' });
    expect((await call('GET', '/viewing', h.kohl)).json().view).toBe('plan');
    expect((await call('GET', '/viewing?user=kohl', h.carol)).status).toBe(403);
    expect((await call('PUT', '/viewing', h.cass, { view: 'map' })).status).toBe(403);
    expect((await call('PUT', '/viewing', h.kohl, { view: 'nope' })).status).toBe(400);
  });
});

describe('pitches: a session asks Kohl to pick, by voice or on a screen', () => {
  const PITCH = {
    question: 'Where should driving state live?',
    options: ['On the actor, like DND', 'A table of its own', 'Only in the car app'],
    recommend: 1,
  };
  const drive = (who: Who, driving: boolean) =>
    app.inject({
      method: 'PUT',
      url: '/auth/driving',
      headers: { cookie: who.cookie ?? '' },
      payload: { driving },
    });
  const events = async (action: string) =>
    (await db.execute(
      sql`SELECT detail FROM plugin_plans_events WHERE action = ${action} ORDER BY at`,
    )) as unknown as { detail: Record<string, unknown> }[];

  it('queued by an agent, asked in a drive, read back, confirmed, and reversed on a screen', async () => {
    const h = await house();
    const { slug } = await planWithPhase(h);
    const made = await call('POST', `/plans/${slug}/pitches`, h.cass, PITCH);
    expect(made.status).toBe(201);
    const id = made.json().id as string;
    expect(made.json()).toMatchObject({ state: 'queued', when: 'drive', recommend: 1 });

    // Not driving: a drive pitch waits.
    expect((await call('GET', '/pitches/next', h.kohl)).json().pitch).toBeNull();
    await drive(h.kohl, true);
    const asked = (await call('GET', '/pitches/next', h.kohl, undefined, 'car')).json();
    expect(asked.pitch).toMatchObject({ id, state: 'asked' });
    expect(asked.say).toContain("I'd go with one.");

    // Only Kohl answers (carol is a member who can see the plan, cass asked it).
    expect((await call('POST', `/pitches/${id}/answer`, h.carol, { text: 'two' })).status).toBe(
      403,
    );
    expect((await call('POST', `/pitches/${id}/answer`, h.cass, { text: 'two' })).status).toBe(403);

    const picked = (
      await call('POST', `/pitches/${id}/answer`, h.kohl, { text: 'two' }, 'car')
    ).json();
    expect(picked.pitch).toMatchObject({ state: 'picked', pick: 2 });
    expect(picked.say).toBe('You picked two: A table of its own. Say yes to go ahead, or no.');
    // The car asks again: the read-back, not the pitch.
    expect((await call('GET', '/pitches/next', h.kohl)).json().say).toContain('You picked two');

    const done = (
      await call('POST', `/pitches/${id}/answer`, h.kohl, { text: 'yes' }, 'car')
    ).json();
    expect(done.pitch).toMatchObject({
      state: 'confirmed',
      chosen: 'A table of its own',
      answeredVia: 'car',
    });
    const receipt = await events('pitch-confirmed');
    expect(receipt[0].detail).toMatchObject({
      pitchId: id,
      option: 'A table of its own',
      heard: 'yes',
    });

    // The session reads the outcome.
    expect((await call('GET', `/pitches/${id}`, h.cass)).json().state).toBe('confirmed');
    expect((await call('GET', `/pitches/${id}`, h.cass)).json().forYou).toBe(false);
    expect((await call('GET', `/pitches/${id}`, h.kohl)).json().forYou).toBe(true);
    expect((await call('POST', `/pitches/${id}/reverse`, h.cass, {})).status).toBe(403);
    const back = await call('POST', `/pitches/${id}/reverse`, h.kohl, {
      reason: 'changed my mind',
    });
    expect(back.json()).toMatchObject({ state: 'reversed', reverseReason: 'changed my mind' });
    expect((await call('GET', `/pitches/${id}`, h.cass)).json().state).toBe('reversed');
  });

  it('later puts it back until the next drive; a now pitch goes out off-drive; the asker can withdraw', async () => {
    const h = await house();
    const { slug } = await planWithPhase(h);
    const id = (await call('POST', `/plans/${slug}/pitches`, h.cass, PITCH)).json().id as string;
    await drive(h.kohl, true);
    expect((await call('GET', '/pitches/next', h.kohl)).json().pitch.id).toBe(id);
    const later = (
      await call('POST', `/pitches/${id}/answer`, h.kohl, { text: 'ask me later' })
    ).json();
    expect(later.pitch.state).toBe('queued');
    expect((await call('GET', '/pitches/next', h.kohl)).json().pitch).toBeNull(); // not again this drive
    await drive(h.kohl, false);

    const now = await call('POST', `/plans/${slug}/pitches`, h.cass, { ...PITCH, when: 'now' });
    expect((await call('GET', '/pitches/next', h.kohl)).json().pitch.id).toBe(now.json().id);
    // Answered on a screen with buttons.
    const p = (await call('POST', `/pitches/${now.json().id}/answer`, h.kohl, { pick: 3 })).json();
    expect(p.pitch).toMatchObject({ state: 'picked', pick: 3 });
    expect((await call('GET', '/pitches/mine', h.kohl)).json()).toHaveLength(2);

    expect((await call('POST', `/pitches/${id}/withdraw`, h.kohl)).status).toBe(403);
    expect((await call('POST', `/pitches/${id}/withdraw`, h.cass)).json().state).toBe('withdrawn');
  });

  it('refuses a pitch that will not fit in the ear', async () => {
    const h = await house();
    const { slug } = await planWithPhase(h);
    const four = await call('POST', `/plans/${slug}/pitches`, h.cass, {
      ...PITCH,
      options: ['a', 'b', 'c', 'd'],
    });
    expect(four.status).toBe(400);
    const long = await call('POST', `/plans/${slug}/pitches`, h.cass, {
      ...PITCH,
      question: 'word '.repeat(45).trim(),
    });
    expect(long.json().error).toMatch(/too long to hear/);
  });

  describe('default go (whole-plan yes, silence, holds)', () => {
    type Phase = {
      id: string;
      title: string;
      status: string;
      approvals: { name: string; how: string }[];
      hold: { by: string; reason: string } | null;
      unseen: string | null;
    };
    const phaseOf = (d: { phases: Phase[] }, id: string) => d.phases.find((f) => f.id === id)!;
    const setSilence = (h: Awaited<ReturnType<typeof house>>, hours: unknown) =>
      app.inject({
        method: 'PUT',
        url: `/servers/${h.serverId}`,
        headers: { cookie: h.kohl.cookie ?? '' },
        payload: { silenceApproves: hours },
      });
    const backdate = (phaseId: string, hours: number) =>
      db.execute(
        sql`UPDATE plugin_plans_phases SET proposed_at = NOW() - make_interval(hours => ${hours})
            WHERE id = ${phaseId}`,
      );

    it("one yes approves every phase, now and later; changes stay approved and land in Kohl's digest", async () => {
      const h = await house();
      const { slug, phaseId, itemId } = await planWithPhase(h);
      const two = (
        await call('POST', `/plans/${slug}/phases`, h.carol, { title: 'Phase 2', goal: 'more' })
      ).json().phases[1].id as string;
      await call('POST', `/phases/${two}/propose`, h.carol);

      // Nobody but an approver says yes to a plan.
      expect((await call('POST', `/plans/${slug}/approve`, h.carol)).status).toBe(403);
      expect((await call('POST', `/plans/${slug}/approve`, h.cass)).status).toBe(403);

      let d = (await call('POST', `/plans/${slug}/approve`, h.kohl)).json();
      expect(d.approvedWhole).toBe(true);
      expect(d.wholeYes.map((y: { name: string }) => y.name)).toEqual(['kohl']);
      for (const id of [phaseId, two]) {
        expect(phaseOf(d, id)).toMatchObject({
          status: 'approved',
          approvals: [{ name: 'kohl', how: 'whole' }],
          unseen: null,
        });
      }
      // Build work can start: the yes covers it.
      expect(
        (await call('POST', `/items/${itemId}/status`, h.cass, { status: 'in_progress' })).status,
      ).toBe(200);

      // A phase added later is approved, and flagged for the digest.
      d = (await call('POST', `/plans/${slug}/phases`, h.carol, { title: 'Phase 3' })).json();
      const three = d.phases[2].id as string;
      expect(phaseOf(d, three)).toMatchObject({ status: 'approved', unseen: 'added' });
      // A change to an approved phase keeps it approved, changed under the yes.
      d = (await call('PATCH', `/items/${itemId}`, h.carol, { body: 'v2, bigger' })).json();
      expect(phaseOf(d, phaseId)).toMatchObject({
        status: 'approved',
        unseen: 'changed',
        approvals: [{ name: 'kohl', how: 'whole' }],
      });
      const events = (await call('GET', `/plans/${slug}/events`, h.kohl)).json();
      expect(events.map((e: { action: string }) => e.action)).toEqual(
        expect.arrayContaining(['plan-yes', 'plan-approved', 'changed-under-yes']),
      );
      expect(events.some((e: { action: string }) => e.action === 'approval-void')).toBe(false);

      let onYou = (await call('GET', '/on-you', h.kohl)).json();
      expect(onYou.unseen.map((u: { phase: Phase }) => u.phase.id).sort()).toEqual(
        [phaseId, three].sort(),
      );
      expect((await call('POST', `/phases/${three}/seen`, h.carol)).status).toBe(403);
      await call('POST', `/phases/${three}/seen`, h.kohl);
      onYou = (await call('GET', '/on-you', h.kohl)).json();
      expect(onYou.unseen.map((u: { phase: Phase }) => u.phase.id)).toEqual([phaseId]);

      // Revoke: every unfinished phase goes back to proposed; done stays done.
      await call('POST', `/phases/${two}/done`, h.cass, { resolution: 'shipped' });
      expect((await call('POST', `/plans/${slug}/revoke`, h.carol)).status).toBe(403);
      d = (await call('POST', `/plans/${slug}/revoke`, h.kohl, { reason: 'wait' })).json();
      expect(d.approvedWhole).toBe(false);
      expect(phaseOf(d, phaseId)).toMatchObject({
        status: 'proposed',
        approvals: [],
        unseen: null,
      });
      expect(phaseOf(d, three)).toMatchObject({ status: 'proposed', approvals: [] });
      expect(phaseOf(d, two).status).toBe('done');
      expect((await call('POST', `/plans/${slug}/revoke`, h.kohl)).status).toBe(409);
      // After revoking, a change voids approvals again as before.
      await call('POST', `/phases/${phaseId}/approve`, h.kohl);
      d = (await call('PATCH', `/items/${itemId}`, h.carol, { body: 'v3' })).json();
      expect(phaseOf(d, phaseId)).toMatchObject({ status: 'proposed', approvals: [] });
    });

    it("the whole plan's yes needs every approver the plan names", async () => {
      const h = await house();
      const { slug, phaseId } = await planWithPhase(h, { needsYesFrom: ['cass'] });
      let d = (await call('POST', `/plans/${slug}/approve`, h.kohl)).json();
      expect(d.approvedWhole).toBe(false);
      expect(phaseOf(d, phaseId).status).toBe('draft');
      d = (await call('POST', `/plans/${slug}/approve`, h.cass)).json();
      expect(d.approvedWhole).toBe(true);
      expect(
        phaseOf(d, phaseId)
          .approvals.map((a) => `${a.name}:${a.how}`)
          .sort(),
      ).toEqual(['cass:whole', 'kohl:whole']);
    });

    it('a hold is a veto: the whole yes skips it, and only its holder or the owner lifts it', async () => {
      const h = await house();
      const { slug, phaseId } = await planWithPhase(h, { needsYesFrom: ['cass'] });
      await call('POST', `/phases/${phaseId}/propose`, h.carol);
      expect((await call('POST', `/phases/${phaseId}/hold`, h.carol)).status).toBe(403);
      let d = (await call('POST', `/phases/${phaseId}/hold`, h.cass, { reason: 'not yet' })).json();
      expect(phaseOf(d, phaseId).hold).toMatchObject({ by: 'cass', reason: 'not yet' });
      await call('POST', `/plans/${slug}/approve`, h.kohl);
      d = (await call('POST', `/plans/${slug}/approve`, h.cass)).json();
      expect(d.approvedWhole).toBe(true);
      expect(phaseOf(d, phaseId).status).toBe('proposed');
      // Kohl's click can't get past cass's hold.
      expect((await call('POST', `/phases/${phaseId}/approve`, h.kohl)).status).toBe(409);
      expect((await call('POST', `/phases/${phaseId}/lift`, h.carol)).status).toBe(403);
      // The owner can lift anyone's hold; under the whole yes it's approved then.
      d = (await call('POST', `/phases/${phaseId}/lift`, h.kohl)).json();
      expect(phaseOf(d, phaseId)).toMatchObject({ status: 'approved', hold: null });
      // A hold after approval takes it back to proposed.
      d = (await call('POST', `/phases/${phaseId}/hold`, h.kohl)).json();
      expect(phaseOf(d, phaseId)).toMatchObject({ status: 'proposed', approvals: [] });
      expect(phaseOf(d, phaseId).hold?.by).toBe('kohl');
      // Its holder saying yes lifts it.
      d = (await call('POST', `/phases/${phaseId}/approve`, h.kohl)).json();
      expect(phaseOf(d, phaseId).hold).toBe(null);
    });

    it("silence is yes after the server's hours, unless someone holds it; the record says so", async () => {
      const h = await house();
      const { slug, phaseId } = await planWithPhase(h);
      await call('POST', `/phases/${phaseId}/propose`, h.carol);
      await backdate(phaseId, 100);
      // Off by default: silence approves nothing.
      expect(phaseOf((await call('GET', `/plans/${slug}`, h.kohl)).json(), phaseId).status).toBe(
        'proposed',
      );

      expect((await setSilence(h, -1)).statusCode).toBe(400);
      expect((await setSilence(h, 'soon')).statusCode).toBe(400);
      const set = await setSilence(h, 24);
      expect(set.statusCode).toBe(200);
      expect(JSON.parse(set.body).silenceApproves).toBe(24);
      const carolSets = await app.inject({
        method: 'PUT',
        url: `/servers/${h.serverId}`,
        headers: { cookie: h.carol.cookie ?? '' },
        payload: { silenceApproves: 1 },
      });
      expect(carolSets.statusCode).toBe(403);

      // Not long enough yet.
      await backdate(phaseId, 23);
      let d = (await call('GET', `/plans/${slug}`, h.kohl)).json();
      expect(d.silenceHours).toBe(24);
      expect(phaseOf(d, phaseId).status).toBe('proposed');

      // Held: silence never says yes over a hold.
      await call('POST', `/phases/${phaseId}/hold`, h.kohl);
      await backdate(phaseId, 25);
      d = (await call('GET', `/plans/${slug}`, h.kohl)).json();
      expect(phaseOf(d, phaseId).status).toBe('proposed');
      // Lifting restarts the clock.
      d = (await call('POST', `/phases/${phaseId}/lift`, h.kohl)).json();
      expect(phaseOf(d, phaseId).status).toBe('proposed');

      await backdate(phaseId, 25);
      d = (await call('GET', `/plans/${slug}`, h.carol)).json();
      expect(phaseOf(d, phaseId)).toMatchObject({
        status: 'approved',
        unseen: 'silence',
        approvals: [{ name: 'kohl', how: 'silence' }],
      });
      const events = (await call('GET', `/plans/${slug}/events`, h.kohl)).json();
      const yes = events.find(
        (e: { action: string; detail: { how?: string } }) =>
          e.action === 'phase-approved' && e.detail.how === 'silence',
      );
      expect(yes.actor.name).toBe('silence');
      expect(yes.detail.note).toBe('approved by silence after 24h; kohl could hold it');
      const onYou = (await call('GET', '/on-you', h.kohl)).json();
      expect(onYou.unseen.map((u: { phase: Phase }) => u.phase.unseen)).toEqual(['silence']);

      // Kohl can still decline after silence said yes.
      d = (await call('POST', `/phases/${phaseId}/decline`, h.kohl, { reason: 'no' })).json();
      expect(phaseOf(d, phaseId).status).toBe('declined');
    });

    it('never decides a decision item, never approves a send, and nobody names themselves approver', async () => {
      const h = await house();
      await setSilence(h, 24);
      const { slug, phaseId } = await planWithPhase(h);
      const decision = (
        await call('POST', `/plans/${slug}/items`, h.carol, {
          phaseId,
          kind: 'decision',
          title: 'Which city?',
          owner: 'kohl',
        })
      )
        .json()
        .items.find((i: { kind: string }) => i.kind === 'decision');
      const out = (
        await call('POST', `/plans/${slug}/items`, h.cass, {
          phaseId,
          kind: 'outreach',
          title: '0042 A Researcher',
          outreach: { raw: RAW, ref: '0042' },
        })
      )
        .json()
        .items.find((i: { kind: string }) => i.kind === 'outreach');
      await call('POST', `/phases/${phaseId}/propose`, h.carol);
      await backdate(phaseId, 30);
      let d = (await call('GET', `/plans/${slug}`, h.kohl)).json();
      expect(phaseOf(d, phaseId).status).toBe('approved');
      await call('POST', `/plans/${slug}/approve`, h.kohl);
      d = (await call('GET', `/plans/${slug}`, h.kohl)).json();
      const dec = d.items.find((i: { id: string }) => i.id === decision.id);
      const send = d.items.find((i: { id: string }) => i.id === out.id);
      expect(dec.status).toBe('open');
      expect(send.outreach).toMatchObject({ approvedRev: null });
      expect(send.outreach.sendStatus).not.toBe('approved');

      // A holding pen (only drafts) is never approved by the whole yes or silence.
      const pen = (await call('POST', `/plans/${slug}/phases`, h.carol, { title: 'Pen' })).json();
      const penId = pen.phases[1].id as string;
      // Under the whole yes a new phase is approved at once; take it back and fill it with a draft.
      await call('POST', `/plans/${slug}/revoke`, h.kohl);
      await call('PATCH', `/items/${out.id}`, h.cass, { phaseId: penId });
      await db.execute(
        sql`UPDATE plugin_plans_phases SET status = 'proposed', proposed_at = NOW() - interval '30 hours'
            WHERE id = ${penId}`,
      );
      d = (await call('GET', `/plans/${slug}`, h.kohl)).json();
      expect(phaseOf(d, penId).status).toBe('proposed');

      // Self-grant: refused for members and agents, on create and on edit.
      const mine = await call('POST', '/plans', h.carol, {
        serverId: h.serverId,
        title: 'Mine',
        needsYesFrom: ['carol'],
      });
      expect(mine.status).toBe(403);
      expect(
        (await call('PATCH', `/plans/${slug}`, h.cass, { needsYesFrom: ['cass'] })).status,
      ).toBe(403);
      expect(
        (await call('PATCH', `/plans/${slug}`, h.carol, { needsYesFrom: ['carol'] })).status,
      ).toBe(403);
      // Naming someone else is still fine.
      expect(
        (await call('PATCH', `/plans/${slug}`, h.carol, { needsYesFrom: ['cass'] })).status,
      ).toBe(200);
    });
  });
});

describe('a plan discussion is the plan thread (61201de1)', () => {
  it('a comment made through the API lands in the plan thread, and its event says so', async () => {
    const h = await house();
    const { slug } = await planWithPhase(h);
    await call('POST', `/plans/${slug}/comments`, h.cass, { body: 'Thread me.' }, 'babelr-organ');
    const open = await app.inject({
      method: 'POST',
      url: `/servers/${h.serverId}/things/plan/${slug}/thread`,
      headers: { cookie: h.kohl.cookie },
    });
    const { chatId } = JSON.parse(open.body);
    const msgs = await app.inject({
      method: 'GET',
      url: `/channels/${chatId}/messages`,
      headers: { cookie: h.carol.cookie },
    });
    expect(msgs.body).toContain('Thread me.');
    const events = (await call('GET', `/plans/${slug}/events`, h.kohl)).json();
    expect(events.at(-1)).toMatchObject({
      action: 'comment',
      detail: { body: 'Thread me.', threaded: true },
    });
    // Bob isn't in the server: the thread is closed to him.
    const bob = await app.inject({
      method: 'GET',
      url: `/channels/${chatId}/messages`,
      headers: { cookie: h.bob.cookie },
    });
    expect(bob.statusCode).toBe(403);
  });

  describe('goals above plans (Kohl approves only the go)', () => {
    type Phase = { id: string; status: string; approvals: { name: string; how: string }[] };
    const phaseOf = (d: { phases: Phase[] }, id: string) => d.phases.find((f) => f.id === id)!;

    async function goalAndPlan(h: Awaited<ReturnType<typeof house>>) {
      const g = await call('POST', '/goals', h.cass, {
        serverId: h.serverId,
        title: 'Get Kohl hired',
        doneMeans: 'income that lets Kohl quit the day job',
        summary: 'four plans: doors, people, portfolio, grants',
        escalation: 'anything sent as Kohl',
        owner: 'cass',
      });
      expect(g.status).toBe(201);
      const goal = g.json();
      const p = await call('POST', '/plans', h.cass, {
        serverId: h.serverId,
        title: 'Doors that are open now',
        goalSlug: goal.slug,
      });
      expect(p.status).toBe(201);
      const slug = p.json().slug as string;
      const d = (
        await call('POST', `/plans/${slug}/phases`, h.cass, { title: 'Sweep', goal: 'weekly' })
      ).json();
      return { goal, slug, phaseId: d.phases[0].id as string };
    }

    it("a goal waits on Kohl's go; then its plans are approved as they're filed", async () => {
      const h = await house();
      const { goal, slug, phaseId } = await goalAndPlan(h);
      expect(goal).toMatchObject({ status: 'proposed', owner: 'cass', go: null });

      // Before the go: proposed phases wait, and silence never speaks for a goal's plan.
      await call('POST', `/phases/${phaseId}/propose`, h.cass);
      await app.inject({
        method: 'PUT',
        url: `/servers/${h.serverId}`,
        headers: { cookie: h.kohl.cookie ?? '' },
        payload: { silenceApproves: 24 },
      });
      await db.execute(
        sql`UPDATE plugin_plans_phases SET proposed_at = NOW() - interval '48 hours' WHERE id = ${phaseId}`,
      );
      let d = (await call('GET', `/plans/${slug}`, h.kohl)).json();
      expect(phaseOf(d, phaseId).status).toBe('proposed');
      expect(d.underGoal).toMatchObject({ slug: goal.slug, status: 'proposed', owner: 'cass' });
      // No plan yes under a goal.
      expect((await call('POST', `/plans/${slug}/approve`, h.kohl)).status).toBe(409);

      // Kohl's list shows the goal, not the plan.
      let onYou = (await call('GET', '/on-you', h.kohl)).json();
      expect(onYou.goals.map((g: { slug: string }) => g.slug)).toEqual([goal.slug]);
      expect(onYou.phases).toEqual([]);
      expect((await call('GET', '/on-you', h.cass)).json().goals).toEqual([]);

      // Only Kohl, as a person, gives the go.
      expect((await call('POST', `/goals/${goal.slug}/go`, h.cass)).status).toBe(403);
      expect((await call('POST', `/goals/${goal.slug}/go`, h.carol)).status).toBe(403);
      const go = (await call('POST', `/goals/${goal.slug}/go`, h.kohl)).json();
      expect(go).toMatchObject({ status: 'approved', go: { by: 'kohl' } });
      expect((await call('POST', `/goals/${goal.slug}/go`, h.kohl)).status).toBe(409);

      d = (await call('GET', `/plans/${slug}`, h.kohl)).json();
      expect(d.approvers).toEqual(['kohl', 'cass']);
      expect(
        phaseOf(d, phaseId)
          .approvals.map((a) => `${a.name}:${a.how}`)
          .sort(),
      ).toEqual(['cass:goal', 'kohl:goal']);
      expect(phaseOf(d, phaseId).status).toBe('approved');
      onYou = (await call('GET', '/on-you', h.kohl)).json();
      expect(onYou.goals).toEqual([]);

      // A phase filed later is approved when it's filed, and edits keep it approved.
      d = (await call('POST', `/plans/${slug}/phases`, h.cass, { title: 'Applications' })).json();
      const later = d.phases[1].id as string;
      expect(phaseOf(d, later).status).toBe('approved');
      d = (await call('PATCH', `/phases/${later}`, h.cass, { goal: 'one paste each' })).json();
      expect(phaseOf(d, later).status).toBe('approved');
      expect(d.phases.find((f: { id: string }) => f.id === later).unseen).toBe(null);
      // A new plan under it starts approved too.
      const p2 = (
        await call('POST', '/plans', h.cass, {
          serverId: h.serverId,
          title: 'The portfolio is the pitch',
          goalSlug: goal.slug,
        })
      ).json();
      d = (await call('POST', `/plans/${p2.slug}/phases`, h.cass, { title: 'Flagship' })).json();
      expect(d.phases[0].status).toBe('approved');

      const events = (await call('GET', `/plans/${slug}/events`, h.kohl)).json();
      const yes = events.find(
        (e: { action: string; detail: { how?: string } }) =>
          e.action === 'phase-approved' && e.detail.how === 'goal',
      );
      expect(yes.detail.note).toBe('approved under goal "Get Kohl hired" by cass');

      // Revoke: every unfinished approved phase under it goes back to proposed.
      expect((await call('POST', `/goals/${goal.slug}/revoke`, h.cass)).status).toBe(403);
      const rev = (
        await call('POST', `/goals/${goal.slug}/revoke`, h.kohl, { reason: 'later' })
      ).json();
      expect(rev.status).toBe('proposed');
      d = (await call('GET', `/plans/${slug}`, h.kohl)).json();
      expect(d.phases.map((f: Phase) => f.status)).toEqual(['proposed', 'proposed']);
      expect(d.approvers).toEqual(['kohl']);
      const g = (await call('GET', `/goals/${goal.slug}`, h.kohl)).json();
      expect(g.events.map((e: { action: string }) => e.action)).toEqual([
        'goal-created',
        'goal-go',
        'goal-revoked',
      ]);
      expect(g.plans.map((p: { title: string }) => p.title)).toEqual([
        'Doors that are open now',
        'The portfolio is the pitch',
      ]);
    });

    it("a goal's go speaks for Kohl and its owner, not for anyone else a plan names", async () => {
      const h = await house();
      const { goal, slug, phaseId } = await goalAndPlan(h);
      await call('PATCH', `/plans/${slug}`, h.cass, { needsYesFrom: ['carol'] });
      await call('POST', `/goals/${goal.slug}/go`, h.kohl);
      let d = (await call('GET', `/plans/${slug}`, h.kohl)).json();
      expect(phaseOf(d, phaseId).status).toBe('proposed');
      expect(d.phases[0].awaiting).toEqual(['carol']);
      d = (await call('POST', `/phases/${phaseId}/approve`, h.carol)).json();
      expect(phaseOf(d, phaseId).status).toBe('approved');
    });

    it("only the goal's owner or Kohl files plans under it, and moving out undoes what it approved", async () => {
      const h = await house();
      const { goal, slug, phaseId } = await goalAndPlan(h);
      await call('POST', `/goals/${goal.slug}/go`, h.kohl);
      const theirs = await call('POST', '/plans', h.carol, {
        serverId: h.serverId,
        title: 'Sneaky',
        goalSlug: goal.slug,
      });
      expect(theirs.status).toBe(403);
      const loose = (
        await call('POST', '/plans', h.carol, { serverId: h.serverId, title: 'Loose' })
      ).json();
      expect(
        (await call('PATCH', `/plans/${loose.slug}`, h.carol, { goalSlug: goal.slug })).status,
      ).toBe(403);
      expect((await call('PATCH', `/plans/${slug}`, h.carol, { goalSlug: null })).status).toBe(403);
      // Kohl files carol's plan under it: approved.
      await call('POST', `/plans/${loose.slug}/phases`, h.carol, { title: 'One' });
      let d = (await call('PATCH', `/plans/${loose.slug}`, h.kohl, { goalSlug: goal.slug })).json();
      expect(d.phases[0].status).toBe('approved');
      // Out of the goal: back to proposed.
      d = (await call('PATCH', `/plans/${slug}`, h.cass, { goalSlug: null })).json();
      expect(d.underGoal).toBe(null);
      expect(phaseOf(d, phaseId)).toMatchObject({ status: 'proposed', approvals: [] });
    });

    it("once it has a go, what a goal covers is Kohl's to change; its owner keeps the summary", async () => {
      const h = await house();
      const { goal } = await goalAndPlan(h);
      // Before the go, its owner shapes it; others can't.
      expect((await call('PATCH', `/goals/${goal.slug}`, h.carol, { doneMeans: 'x' })).status).toBe(
        403,
      );
      expect(
        (await call('PATCH', `/goals/${goal.slug}`, h.cass, { escalation: 'less' })).status,
      ).toBe(200);
      await call('POST', `/goals/${goal.slug}/go`, h.kohl);
      expect(
        (await call('PATCH', `/goals/${goal.slug}`, h.cass, { escalation: 'nothing' })).status,
      ).toBe(403);
      expect((await call('PATCH', `/goals/${goal.slug}`, h.cass, { owner: 'carol' })).status).toBe(
        403,
      );
      expect((await call('PATCH', `/goals/${goal.slug}`, h.cass, { status: 'done' })).status).toBe(
        403,
      );
      const sum = await call('PATCH', `/goals/${goal.slug}`, h.cass, { summary: 'week 1: 3 sent' });
      expect(sum.status).toBe(200);
      expect(sum.json().summary).toBe('week 1: 3 sent');
      const k = await call('PATCH', `/goals/${goal.slug}`, h.kohl, {
        escalation: 'interviews too',
      });
      expect(k.json().escalation).toBe('interviews too');
    });

    it("a decision that's Kohl's is decided by Kohl alone, under a goal or not", async () => {
      const h = await house();
      const { goal, slug, phaseId } = await goalAndPlan(h);
      await call('POST', `/goals/${goal.slug}/go`, h.kohl);
      const d = (
        await call('POST', `/plans/${slug}/items`, h.cass, {
          phaseId,
          kind: 'decision',
          title: 'Relocate?',
          owner: 'kohl',
        })
      ).json();
      const id = d.items.find((i: { kind: string }) => i.kind === 'decision').id as string;
      expect(
        (await call('POST', `/items/${id}/status`, h.cass, { status: 'done', resolution: 'yes' }))
          .status,
      ).toBe(403);
      expect((await call('PATCH', `/items/${id}`, h.cass, { owner: 'cass' })).status).toBe(403);
      expect((await call('PATCH', `/items/${id}`, h.cass, { kind: 'research' })).status).toBe(403);
      expect(
        (await call('POST', `/items/${id}/status`, h.kohl, { status: 'done', resolution: 'no' }))
          .status,
      ).toBe(200);
    });
  });

  describe("a phase's own approvers (Kohl only)", () => {
    it('Kohl takes Cass off one phase; nobody else can; the record says who was taken off', async () => {
      const h = await house();
      const { slug, phaseId } = await planWithPhase(h, { needsYesFrom: ['cass'] });
      const two = (
        await call('POST', `/plans/${slug}/phases`, h.carol, { title: 'Histories' })
      ).json().phases[1].id as string;
      await call('POST', `/phases/${phaseId}/propose`, h.carol);
      await call('POST', `/phases/${two}/propose`, h.carol);
      let d = (await call('POST', `/phases/${two}/approve`, h.kohl)).json();
      expect(d.phases[1]).toMatchObject({ status: 'proposed', awaiting: ['cass'] });

      for (const who of [h.cass, h.carol]) {
        expect(
          (await call('PUT', `/phases/${two}/approvers`, who, { needsYesFrom: [] })).status,
        ).toBe(403);
      }
      // Kohl's yes was already in: with cass off, it's approved.
      d = (await call('PUT', `/phases/${two}/approvers`, h.kohl, { needsYesFrom: [] })).json();
      expect(d.phases[1]).toMatchObject({
        status: 'approved',
        needsYesFrom: [],
        approvers: ['kohl'],
      });
      // The other phase still inherits the plan's list.
      expect(d.phases[0]).toMatchObject({ needsYesFrom: null, approvers: ['kohl', 'cass'] });
      // Cass can no longer approve, hold or decline that phase.
      expect((await call('POST', `/phases/${two}/hold`, h.cass)).status).toBe(403);

      const events = (await call('GET', `/plans/${slug}/events`, h.cass)).json();
      const ev = events.find((e: { action: string }) => e.action === 'phase-approvers');
      expect(ev.detail).toMatchObject({ removed: ['cass'], added: [], approvers: ['kohl'] });
      expect(ev.actor.name).toBe('kohl');

      // Adding someone to an approved phase takes it back: their yes is their own.
      d = (
        await call('PUT', `/phases/${two}/approvers`, h.kohl, { needsYesFrom: ['carol'] })
      ).json();
      expect(d.phases[1]).toMatchObject({ status: 'proposed', approvers: ['kohl', 'carol'] });
      // Back to the plan's list.
      d = (await call('PUT', `/phases/${two}/approvers`, h.kohl, { needsYesFrom: null })).json();
      expect(d.phases[1]).toMatchObject({ needsYesFrom: null, approvers: ['kohl', 'cass'] });
    });
  });

  describe('deep links (agents cite links, never "phase 2")', () => {
    it('every plan, phase, item, goal and waiting row carries its stable link', async () => {
      const h = await house();
      const { slug, phaseId, itemId } = await planWithPhase(h);
      await call('POST', `/phases/${phaseId}/propose`, h.carol);
      const d = (await call('GET', `/plans/${slug}`, h.kohl)).json();
      expect(d.link).toBe(`/v/plans#slug=${slug}`);
      expect(d.phases[0].link).toBe(`/v/plans#slug=${slug}&phase=${phaseId}`);
      const list = (await call('GET', '/plans', h.kohl)).json();
      expect(list[0].link).toBe(`/v/plans#slug=${slug}`);
      const g = (
        await call('POST', '/goals', h.cass, {
          serverId: h.serverId,
          title: 'A goal',
          owner: 'cass',
        })
      ).json();
      expect(g.link).toBe(`/v/plans#goal=${g.slug}`);
      await call('PATCH', `/items/${itemId}`, h.carol, { owner: 'kohl' });
      const onYou = (await call('GET', '/on-you', h.kohl)).json();
      expect(onYou.phases[0].link).toBe(`/v/plans#slug=${slug}&phase=${phaseId}`);
      expect(onYou.goals[0].link).toBe(`/v/plans#goal=${g.slug}`);
      const mine = [...onYou.next, ...onYou.more, ...onYou.blocked].find(
        (e: { item: { id: string } }) => e.item.id === itemId,
      );
      expect(mine.link).toBe(`/v/plans#slug=${slug}&item=${itemId}`);
    });
  });

  describe('the work ledger on issues (owner and named readers; share links for researchers)', () => {
    function ledger(itemId: string) {
      const dir = mkdtempSync(join(tmpdir(), 'work-ledger-'));
      const span = (over: Record<string, unknown>) => ({
        item: itemId,
        title: 'Build the thing',
        agent: 'daedalus',
        session: 's1',
        cwd: '/home/someone/private/babelr',
        transcript: '/home/someone/.claude/projects/x/s1.jsonl',
        start_ts: '2026-12-15T01:00:00.000Z',
        end_ts: '2026-12-15T02:00:00.000Z',
        outcome: 'done',
        wall_s: 3600,
        active_s: 1800,
        turns: 40,
        tokens: { input: 10, cache_write: 100, cache_read: 1000, output: 50, thinking: 5 },
        tokens_total: 1160,
        models: { 'claude-opus-5-5': 40 },
        tools: { Bash: 12, Edit: 3 },
        subagents: 1,
        commands: ['curl -H "Authorization: Bearer sk-abcdefghijklmnopqrstuv" https://x'],
        files: ['/home/someone/private/notes.md'],
        commits: ['4ea4265', 'not-a-sha'],
        ...over,
      });
      writeFileSync(join(dir, 'spans.jsonl'), JSON.stringify(span({})) + '\n{torn');
      writeFileSync(
        join(dir, 'spans-scanned.jsonl'),
        [
          // the same session's work, seen again by the scan: the hook's record wins
          span({ item: itemId.slice(0, 8), source: 'scan', wall_s: 99999 }),
          // another session, closed in a batch with another item: counted once
          span({
            session: 's2',
            item: itemId.slice(0, 8),
            cwd: null,
            start_ts: '2026-12-15T03:00:00.000Z',
            batch: 'b1',
            wall_s: 60,
            active_s: 60,
            commits: ['6f2be59'],
          }),
          span({ session: 's2', item: 'ffffffff', batch: 'b1', wall_s: 60, active_s: 60 }),
        ]
          .map((r) => JSON.stringify(r))
          .join('\n'),
      );
      process.env.WORK_LEDGER_DIR = dir;
    }
    afterAll(() => {
      delete process.env.WORK_LEDGER_DIR;
    });

    it('the owner and named readers see an issue’s spans, redacted; members and agents do not', async () => {
      const h = await house();
      const { slug, itemId } = await planWithPhase(h);
      ledger(itemId);

      const w = (who: Who, q = 'scope=item&ref=HS-1') => call('GET', `/work?${q}`, who);
      const mine = await w(h.kohl);
      expect(mine.status).toBe(200);
      const x = mine.json();
      expect(x.issues).toHaveLength(1);
      expect(x.issues[0]).toMatchObject({ key: 'HS-1', title: 'Build the thing' });
      expect(x.issues[0].spans).toHaveLength(2);
      expect(x.totals).toMatchObject({
        spans: 2,
        wallSeconds: 3660,
        activeSeconds: 1860,
        commits: ['4ea4265', '6f2be59'],
        agents: ['daedalus'],
      });
      expect(x.issues[0].spans[0]).toMatchObject({ repo: 'babelr', source: 'hook' });
      for (const leak of [
        '"commands"',
        '"files"',
        '"transcript"',
        '"session"',
        '/home/someone',
        'sk-abc',
        'not-a-sha',
        '"s1"',
      ]) {
        expect(mine.body).not.toContain(leak);
      }
      expect((await w(h.kohl, `scope=item&ref=${itemId}`)).json().issues[0].key).toBe('HS-1');
      expect((await w(h.kohl, `scope=plan&ref=${slug}`)).json().totals.spans).toBe(2);

      expect((await w(h.carol)).status).toBe(403);
      expect((await w(h.cass)).status).toBe(403);
      expect((await w(h.bob)).status).toBe(404);
      let access = (await call('GET', `/work/access?serverId=${h.serverId}`, h.carol)).json();
      expect(access).toEqual({ read: false, share: false });

      expect(
        (await call('PUT', '/work/readers', h.carol, { serverId: h.serverId, readers: ['carol'] }))
          .status,
      ).toBe(403);
      expect(
        (await call('PUT', '/work/readers', h.cass, { serverId: h.serverId, readers: ['cass'] }))
          .status,
      ).toBe(403);
      expect(
        (await call('PUT', '/work/readers', h.kohl, { serverId: h.serverId, readers: 'cass' }))
          .status,
      ).toBe(400);
      expect(
        (
          await call('PUT', '/work/readers', h.kohl, { serverId: h.serverId, readers: ['Cass'] })
        ).json(),
      ).toEqual({ readers: ['cass'] });
      expect((await w(h.cass)).status).toBe(200);
      expect((await w(h.carol)).status).toBe(403);
      access = (await call('GET', `/work/access?serverId=${h.serverId}`, h.cass)).json();
      expect(access).toEqual({ read: true, share: false });
      access = (await call('GET', `/work/access?serverId=${h.serverId}`, h.kohl)).json();
      expect(access).toEqual({ read: true, share: true, readers: ['cass'] });

      const md = await w(h.cass, 'scope=item&ref=HS-1&format=md&download=1');
      expect(md.status).toBe(200);
      expect(md.body).toContain('# Work ledger: HS-1 Build the thing');
      expect(md.body).toContain('Commits: 4ea4265');
      expect(md.body).not.toContain('sk-abc');
    });

    it('only the owner mints a share link; it opens without login until it expires or is revoked', async () => {
      const h = await house();
      const { itemId } = await planWithPhase(h);
      ledger(itemId);
      await call('PUT', '/work/readers', h.kohl, { serverId: h.serverId, readers: ['cass'] });

      const mint = (who: Who, body: Record<string, unknown>) =>
        call('POST', '/work/shares', who, { scope: 'item', ref: 'HS-1', ...body });
      expect((await mint(h.cass, {})).status).toBe(403);
      expect((await mint(h.carol, {})).status).toBe(403);
      expect((await mint(h.kohl, { hours: 0 })).status).toBe(400);
      expect((await mint(h.kohl, { hours: 721 })).status).toBe(400);
      expect((await mint(h.kohl, { scope: 'server' })).status).toBe(400);
      const made = await mint(h.kohl, { hours: 24, note: 'for a researcher' });
      expect(made.status).toBe(201);
      const { id, url } = made.json();
      expect(url).toMatch(/^\/plugins\/plans\/work\/shared\/[A-Za-z0-9_-]{32}$/);

      const open = async (u: string) => {
        const res = await app.inject({ method: 'GET', url: u });
        return { status: res.statusCode, body: res.body, type: res.headers['content-type'] };
      };
      let r = await open(url);
      expect(r.status).toBe(200);
      expect(r.type).toContain('text/markdown');
      expect(r.body).toContain('HS-1 Build the thing');
      r = await open(`${url}?format=json`);
      expect(JSON.parse(r.body).totals.spans).toBe(2);
      expect((await open(`${url}x`)).status).toBe(404);

      const shares = (await call('GET', `/work/shares?serverId=${h.serverId}`, h.kohl)).json();
      expect(shares[0]).toMatchObject({
        id,
        scope: 'item',
        opened: 2,
        note: 'for a researcher',
        revokedAt: null,
      });
      expect((await call('GET', `/work/shares?serverId=${h.serverId}`, h.cass)).status).toBe(403);
      expect((await call('POST', `/work/shares/${id}/revoke`, h.cass)).status).toBe(404);
      expect((await call('POST', `/work/shares/${id}/revoke`, h.kohl)).status).toBe(200);
      expect((await open(url)).status).toBe(404);

      const again = (await mint(h.kohl, {})).json();
      await db.execute(
        sql`UPDATE plugin_plans_work_shares SET expires_at = NOW() - INTERVAL '1 minute' WHERE id::text = ${again.id}`,
      );
      expect((await open(again.url)).status).toBe(404);
    });
  });

  describe('issues: keys, projects, labels, search (Jira)', () => {
    it('issues get keys in their plan’s project; moving the plan re-keys them and old keys resolve', async () => {
      const h = await house();
      const { slug, itemId } = await planWithPhase(h);
      let d = (await call('GET', `/plans/${slug}`, h.carol)).json();
      expect(d.projectKey).toBe('HS');
      expect(d.items[0].key).toBe('HS-1');
      const two = (
        await call('POST', `/plans/${slug}/items`, h.carol, { kind: 'research', title: 'Look' })
      ).json().items[1];
      expect(two.key).toBe('HS-2');

      expect(
        (await call('POST', '/projects', h.carol, { serverId: h.serverId, key: 'd', name: 'x' }))
          .status,
      ).toBe(400);
      expect(
        (
          await call('POST', '/projects', h.carol, {
            serverId: h.serverId,
            key: 'DC',
            name: 'daemon-core',
          })
        ).status,
      ).toBe(201);
      expect(
        (
          await call('POST', '/projects', h.carol, {
            serverId: h.serverId,
            key: 'DC',
            name: 'again',
          })
        ).status,
      ).toBe(409);
      d = (await call('PATCH', `/plans/${slug}`, h.carol, { projectKey: 'DC' })).json();
      expect(d.items.map((i: { key: string }) => i.key)).toEqual(['DC-1', 'DC-2']);

      const byNew = await call('GET', '/issues/dc-1', h.carol);
      expect(byNew.json()).toMatchObject({
        key: 'DC-1',
        planSlug: slug,
        link: '/v/plans#key=DC-1',
      });
      expect(byNew.json().item.id).toBe(itemId);
      expect((await call('GET', '/issues/HS-1', h.carol)).json().item.id).toBe(itemId);
      expect((await call('GET', '/issues/DC-1', h.bob)).status).toBe(404);
      expect((await call('GET', '/issues/DC-99', h.carol)).status).toBe(404);
      const projects = (await call('GET', `/projects?serverId=${h.serverId}`, h.carol)).json();
      expect(projects.map((p: { key: string }) => p.key)).toEqual(['DC', 'HS']);
    });

    it('labels, In Review, and JQL-lite search over what you can see', async () => {
      const h = await house();
      const { slug, phaseId, itemId } = await planWithPhase(h);
      expect(
        (await call('PATCH', `/items/${itemId}`, h.carol, { labels: ['Bad Label'] })).status,
      ).toBe(400);
      let d = (
        await call('PATCH', `/items/${itemId}`, h.carol, { labels: ['Portfolio', 'demo'] })
      ).json();
      expect(d.items[0].labels).toEqual(['portfolio', 'demo']);
      await call('POST', `/phases/${phaseId}/propose`, h.carol);
      await call('POST', `/phases/${phaseId}/approve`, h.kohl);
      d = (await call('POST', `/items/${itemId}/status`, h.cass, { status: 'review' })).json();
      expect(d.items[0].status).toBe('review');
      await call('POST', `/plans/${slug}/items`, h.carol, {
        kind: 'research',
        title: 'Other',
        owner: 'carol',
      });

      const q = (jql: string, who = h.carol) =>
        call('GET', `/issues?serverId=${h.serverId}&q=${encodeURIComponent(jql)}`, who);
      let r = (
        await q('status = "In Review" AND labels = portfolio AND assignee = daedalus')
      ).json();
      expect(r.map((i: { key: string }) => i.key)).toEqual(['HS-1']);
      expect(r[0]).toMatchObject({
        planSlug: slug,
        phaseTitle: 'Phase 1',
        link: '/v/plans#key=HS-1',
      });
      r = (await q('assignee = currentUser()')).json();
      expect(r.map((i: { item: { title: string } }) => i.item.title)).toEqual(['Other']);
      expect((await q('colour = red')).status).toBe(400);
      expect((await q('project = HS', h.bob)).json()).toEqual([]);
      const events = (await call('GET', `/plans/${slug}/events`, h.kohl)).json();
      expect(events.some((e: { action: string }) => e.action === 'item-labels')).toBe(true);
    });
  });
});
