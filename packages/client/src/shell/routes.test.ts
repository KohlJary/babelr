// SPDX-License-Identifier: MIT
import { describe, it, expect } from 'vitest';
import { parseRoute, pathFor, routeForShell, type Route } from './routes';

describe('routes', () => {
  it('reads every kind of link', () => {
    expect(parseRoute('/')).toEqual({ kind: 'home' });
    expect(parseRoute('/home/')).toEqual({ kind: 'house' });
    expect(parseRoute('/@cass')).toEqual({ kind: 'member', username: 'cass' });
    expect(parseRoute('/dm/3f2a-9b')).toEqual({ kind: 'dm', dmId: '3f2a-9b' });
    expect(parseRoute('/v/plans', '#slug=babelr-daemon-first&tab=2')).toEqual({
      kind: 'view',
      id: 'plans',
      state: { slug: 'babelr-daemon-first', tab: 2 },
    });
    expect(parseRoute('/deck/intro/3')).toEqual({ kind: 'deck', slug: 'intro', n: 3 });
    expect(parseRoute('/deck/intro')).toEqual({ kind: 'deck', slug: 'intro', n: 1 });
    expect(parseRoute('/invite/AbC_12')).toEqual({ kind: 'invite', code: 'AbC_12' });
  });

  it("treats what it doesn't know, or anything odd, as home", () => {
    for (const p of ['/nope', '/@', '/@a/b', '/dm/', '/v/Bad View', '/v/../x', '/dm/a%2Fb'])
      expect(parseRoute(p)).toEqual({ kind: 'home' });
    // Odd keys in the hash are dropped, not passed to the view.
    expect(parseRoute('/v/wiki', '#slug=x&bad key=1')).toEqual({
      kind: 'view',
      id: 'wiki',
      state: { slug: 'x' },
    });
  });

  it('writes the path each route reads back as', () => {
    const routes: Route[] = [
      { kind: 'home' },
      { kind: 'house' },
      { kind: 'member', username: 'eris' },
      { kind: 'dm', dmId: 'abc-123' },
      { kind: 'view', id: 'wiki', state: { slug: 'how-we-work', n: 2 } },
      { kind: 'deck', slug: 'intro', n: 4 },
      { kind: 'invite', code: 'xyz' },
    ];
    for (const r of routes) {
      const [path, hash = ''] = pathFor(r).split('#');
      expect(parseRoute(path, hash ? `#${hash}` : '')).toEqual(r);
    }
  });

  it('never writes a path the server answers itself (a reload must get the app)', () => {
    // API routes are mounted at the root too: GET /house is the House API.
    const api = [
      '/house',
      '/auth/',
      '/servers',
      '/channels',
      '/dms',
      '/users/',
      '/agents',
      '/plugins/',
    ];
    const kinds: Route[] = [
      { kind: 'house' },
      { kind: 'member', username: 'cass' },
      { kind: 'dm', dmId: 'x' },
      { kind: 'view', id: 'servers', state: { a: 1 } },
      { kind: 'deck', slug: 'd', n: 2 },
    ];
    for (const r of kinds) {
      const p = pathFor(r);
      expect(p.includes('?')).toBe(false);
      for (const a of api)
        expect(p === a || p.startsWith(a + (a.endsWith('/') ? '' : '/'))).toBe(false);
    }
  });

  it('says where the shell is', () => {
    const base = { dmMode: false, activeViewId: null, viewState: {}, selectedDMId: null };
    expect(routeForShell(base)).toEqual({ kind: 'home' });
    expect(routeForShell({ ...base, activeViewId: 'house', dmMode: true })).toEqual({
      kind: 'house',
    });
    expect(
      routeForShell({ ...base, activeViewId: 'house', viewState: { member: 'cass' } }),
    ).toEqual({ kind: 'member', username: 'cass' });
    expect(routeForShell({ ...base, dmMode: true, selectedDMId: 'd1' })).toEqual({
      kind: 'dm',
      dmId: 'd1',
    });
    expect(
      routeForShell({ ...base, activeViewId: 'plans', viewState: { slug: 'p', fn: () => 1 } }),
    ).toEqual({ kind: 'view', id: 'plans', state: { slug: 'p' } });
    expect(
      routeForShell({ ...base, activeViewId: 'deck', viewState: { slug: 'intro', n: 2 } }),
    ).toEqual({ kind: 'deck', slug: 'intro', n: 2 });
  });
});
