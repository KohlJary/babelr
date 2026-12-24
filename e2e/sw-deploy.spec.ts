// SPDX-License-Identifier: MIT
/**
 * A deploy over an installed service worker, on production builds (the dev server runs no
 * injectManifest worker). Each scenario installs one build's worker, swaps the served dist for
 * another build, and opens a page the way a phone does: a new tab on a scanned link.
 *
 * Needs built dists in BABELR_SW_BUILDS/<name>/ (packages/client/dist copies, each layered over the
 * last the way the tower's dist accumulates, emptyOutDir false):
 *   A0  a build from before #link-key capture (0c16585^), html precached
 *   A   main before the network-first change (455bfaa), html precached
 *   A2  A with a trivial change to the index bundle
 *   B   this branch
 *   B2  this branch with a trivial change to the index bundle
 * Run: BABELR_SW_BUILDS=... npx playwright test -c playwright.sw-deploy.config.ts
 * SW_RED=1 adds the red checks, which fail: they are the old worker's behavior.
 *
 * What no worker change can fix: the first load after a deploy is answered by the worker the
 * phone already has. A worker from before network-first (A0, A) answers with its own precached
 * page, so a link scanned over a pre-capture worker (A0) opens the old build once; the next load
 * is the new one. That case is here as an expected failure.
 */
import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { startDeployServer, type DeployServer } from './sw-deploy/static-server';

const BUILDS = process.env.BABELR_SW_BUILDS ?? '';
const LINE = 'babelr-dm-key-v1:e2e-fixed-test-line-not-a-real-key';
const LINK = `/#link-key=${encodeURIComponent(LINE)}`;

// SW_MAP=B=Borig,B2=Borig2 runs the same scenarios on other builds (e.g. an earlier attempt).
const MAP = Object.fromEntries(
  (process.env.SW_MAP ?? '')
    .split(',')
    .filter(Boolean)
    .map((kv) => kv.split('=')),
) as Record<string, string>;
const dir = (name: string) => join(BUILDS, MAP[name] ?? name);
const bundleOf = (html: string) => html.match(/assets\/index-[\w-]+\.js/)?.[0] ?? '?';
const bundle = (name: string) => bundleOf(readFileSync(join(dir(name), 'index.html'), 'utf8'));

test.skip(!BUILDS || !existsSync(dir('B')), 'set BABELR_SW_BUILDS to the built dists');

let srv: DeployServer;
test.beforeEach(async () => {
  srv = await startDeployServer();
});
test.afterEach(async () => {
  await srv.close();
});

/** Load the app with this build deployed and wait until its worker controls the page, idle. */
async function install(ctx: BrowserContext, build: string): Promise<void> {
  srv.deploy(dir(build));
  const page = await ctx.newPage();
  await page.goto(srv.origin + '/');
  // Not waitForFunction: an async predicate's promise is truthy at once.
  const ok = await page.evaluate(async () => {
    for (let i = 0; i < 80; i++) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (navigator.serviceWorker.controller && reg?.active && !reg.installing && !reg.waiting)
        return true;
      await new Promise((r) => setTimeout(r, 250));
    }
    return false;
  });
  expect(ok, `${build}'s worker controls the page`).toBe(true);
  await page.close();
}

interface Visit {
  page: Page;
  /** The index bundle each full document load ran, in order. */
  loads: string[];
  errors: string[];
}

/** Open a new tab at path, and wait until no document has loaded for quietMs (max 25 s). */
async function visit(ctx: BrowserContext, path: string, quietMs = 4_000): Promise<Visit> {
  const page = await ctx.newPage();
  const loads: string[] = [];
  const errors: string[] = [];
  let last = Date.now();
  page.on('response', (res) => {
    if (res.request().isNavigationRequest() && res.frame() === page.mainFrame()) {
      last = Date.now();
      const i = loads.push(res.fromServiceWorker() ? '(sw)' : '(net)') - 1;
      void res.text().then(
        (t) => (loads[i] = bundleOf(t) + ' ' + loads[i]),
        () => {},
      );
    }
  });
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('load', () => (last = Date.now()));
  await page.goto(srv.origin + path).catch((e) => errors.push('goto: ' + String(e)));
  const end = Date.now() + 25_000;
  while (Date.now() < end && Date.now() - last < quietMs) await page.waitForTimeout(250);
  return { page, loads, errors };
}

async function rendered(page: Page): Promise<boolean> {
  return page
    .evaluate(() => (document.getElementById('root')?.childElementCount ?? 0) > 0)
    .catch(() => false);
}

async function captured(page: Page) {
  return page.evaluate(() => ({
    hash: location.hash,
    stored: sessionStorage.getItem('babelr-link-key'),
  }));
}

function scenarioLinkAfterDeploy(from: string, to: string, knownLimit?: string) {
  test(`a scanned link after a deploy ${from} -> ${to} opens, settles, and captures the key`, async ({
    browser,
  }, info) => {
    test.fail(Boolean(knownLimit), knownLimit);
    test.setTimeout(90_000);
    const ctx = await browser.newContext();
    await install(ctx, from);
    srv.deploy(dir(to));
    const v = await visit(ctx, LINK);
    const c = await captured(v.page);
    info.annotations.push({ type: 'loads', description: JSON.stringify(v.loads) });
    info.annotations.push({ type: 'errors', description: JSON.stringify(v.errors) });
    console.log(
      `[${info.project.name}] ${from}->${to} loads=${JSON.stringify(v.loads)} hash=${c.hash.slice(0, 20)} stored=${Boolean(c.stored)} errors=${v.errors.length}`,
    );
    expect(v.loads.length, 'document loads (a reload loop shows here)').toBeLessThanOrEqual(2);
    expect(await rendered(v.page), 'the app rendered').toBe(true);
    expect(c.hash, 'the fragment left the address bar').not.toContain('link-key');
    expect(c.stored, 'the line is kept for the prompt').toBe(LINE);
    await ctx.close();
  });
}

scenarioLinkAfterDeploy('A', 'B');
scenarioLinkAfterDeploy('B', 'B2');
scenarioLinkAfterDeploy('A0', 'B', 'a pre-capture worker answers the first load with its own page');
if (process.env.SW_RED) scenarioLinkAfterDeploy('A0', 'A'); // the 2026-12-24 bug

function scenarioFreshDeploy(from: string, to: string) {
  test(`a deploy ${from} -> ${to}: the first load after it is ${to}`, async ({ browser }, info) => {
    test.setTimeout(90_000);
    const ctx = await browser.newContext();
    await install(ctx, from);
    srv.deploy(dir(to));
    const v = await visit(ctx, '/');
    console.log(
      `[${info.project.name}] ${from}->${to} loads=${JSON.stringify(v.loads)} want ${bundle(to)} errors=${v.errors.length}`,
    );
    expect(v.loads.length).toBeGreaterThanOrEqual(1);
    expect(v.loads.length, 'at most one reload').toBeLessThanOrEqual(2);
    expect(v.loads[0], 'the first load').toContain(bundle(to));
    expect(v.loads.at(-1)).toContain(bundle(to));
    expect(await rendered(v.page)).toBe(true);
    await ctx.close();
  });
}

scenarioFreshDeploy('B', 'B2');
if (process.env.SW_RED) scenarioFreshDeploy('A', 'A2'); // html precached: the old build opens

for (const loadsBefore of [1, 2]) {
  test(`offline after B is installed (${loadsBefore} online load${loadsBefore > 1 ? 's' : ''}): the shell still loads`, async ({
    browser,
  }, info) => {
    test.setTimeout(90_000);
    const ctx = await browser.newContext();
    await install(ctx, 'B');
    if (loadsBefore > 1) await (await visit(ctx, '/', 1_500)).page.close();
    await ctx.setOffline(true);
    const v = await visit(ctx, '/dm/abc', 2_000);
    console.log(
      `[${info.project.name}] offline(${loadsBefore}) loads=${JSON.stringify(v.loads)} errors=${JSON.stringify(v.errors).slice(0, 300)}`,
    );
    expect(v.loads[0] ?? '', 'served by the worker').toContain('(sw)');
    expect(await rendered(v.page), 'the app rendered offline').toBe(true);
    await ctx.close();
  });
}
