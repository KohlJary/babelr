// SPDX-License-Identifier: MIT
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// workbox reads the worker global when it loads
vi.stubGlobal('self', globalThis);
// Worker-only globals node lacks, for running the strategy here
class ExtendableEvent {
  waitUntil(): void {}
}
vi.stubGlobal('ExtendableEvent', ExtendableEvent);
vi.stubGlobal('location', new URL('https://b.example/'));
vi.stubGlobal('FetchEvent', class FetchEvent extends ExtendableEvent {});
const nav = await import('./sw-navigation');
const { NetworkOnly } = await import('workbox-strategies');

afterEach(() => vi.restoreAllMocks());

async function load(fetchImpl: () => Promise<Response>): Promise<Response> {
  vi.spyOn(globalThis, 'fetch').mockImplementation(fetchImpl);
  const s = nav.navigationStrategy(async () => new Response('precached shell'));
  return s.handle({
    request: new Request('https://b.example/dm/abc'),
    event: new ExtendableEvent() as unknown as globalThis.ExtendableEvent,
  });
}

describe('a deploy is what a link opens', () => {
  it('a page load goes to the network, with the precached shell only as the fallback', async () => {
    expect(nav.navigationStrategy(async () => undefined)).toBeInstanceOf(NetworkOnly);
    expect(nav.NAVIGATION_TIMEOUT_S).toBeLessThanOrEqual(5);
    expect(await (await load(async () => new Response('fresh deploy'))).text()).toBe(
      'fresh deploy',
    );
    expect(await (await load(() => Promise.reject(new TypeError('offline')))).text()).toBe(
      'precached shell',
    );
    expect(nav.isAppNavigation({ mode: 'navigate' }, { pathname: '/' })).toBe(true);
    expect(nav.isAppNavigation({ mode: 'navigate' }, { pathname: '/dm/abc' })).toBe(true);
    expect(nav.isAppNavigation({ mode: 'navigate' }, { pathname: '/api/auth/me' })).toBe(false);
    expect(nav.isAppNavigation({ mode: 'cors' }, { pathname: '/' })).toBe(false);
  });

  it('the worker routes page loads before the precache does, and index.html stays precached for offline', () => {
    const sw = readFileSync(resolve(__dirname, 'sw.ts'), 'utf8');
    const route = sw.search(/registerRoute\(\s*new NavigationRoute\(\s*navigationStrategy\(/);
    expect(route).toBeGreaterThan(-1);
    expect(route).toBeLessThan(sw.indexOf('precacheAndRoute(self.__WB_MANIFEST)'));
    const config = readFileSync(resolve(__dirname, '../vite.config.ts'), 'utf8');
    expect(config.match(/globPatterns:\s*\[([^\]]*)\]/)![1]).toMatch(/html/);
  });
});
