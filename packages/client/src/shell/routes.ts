// SPDX-License-Identifier: MIT
import type { ViewState } from '../views/registry';

/**
 * Babelr's links. Each place in the shell has a path, so you can link
 * straight to it, and the address bar follows where you are (Back and
 * Forward work):
 *
 *   /                       home (the House, or wherever you land)
 *   /home                   the House (not /house: that's the House API)
 *   /@<username>            a member's page on the House (a daemon, say)
 *   /dm/<id>                a DM (yours; the link grants nothing)
 *   /v/<view>#k=v&k2=v2     any view, built-in or a plugin's, with its state
 *   /deck/<slug>[/<n>]      a deck at a slide
 *   /invite/<code>          an invite (joins, then becomes /)
 *
 * View state rides in the hash: the server's page fallback treats any
 * path with a query string as an API miss, and a hash never reaches it.
 * Only strings and numbers go in a link; a view's other state stays out.
 */
export type Route =
  | { kind: 'home' }
  | { kind: 'house' }
  | { kind: 'member'; username: string }
  | { kind: 'dm'; dmId: string }
  | { kind: 'view'; id: string; state: Record<string, string | number> }
  | { kind: 'deck'; slug: string; n: number }
  | { kind: 'invite'; code: string };

const NAME = /^[A-Za-z0-9_]{1,64}$/;
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const VIEW = /^[a-z0-9][a-z0-9-]{0,63}$/;

function stateFromHash(hash: string): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  const params = new URLSearchParams(hash.replace(/^#/, ''));
  for (const [k, v] of params) {
    if (!/^[A-Za-z0-9_]{1,40}$/.test(k)) continue;
    out[k] = /^-?\d{1,9}$/.test(v) ? Number(v) : v;
  }
  return out;
}

function hashFromState(state: ViewState): string {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(state)) {
    if (typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v)))
      params.set(k, String(v));
  }
  const s = params.toString();
  return s ? `#${s}` : '';
}

export function parseRoute(pathname: string, hash = ''): Route {
  const path = pathname.replace(/\/+$/, '') || '/';
  if (path === '/') return { kind: 'home' };
  if (path === '/home') return { kind: 'house' };
  let m = path.match(/^\/@([^/]+)$/);
  if (m && NAME.test(m[1])) return { kind: 'member', username: m[1] };
  m = path.match(/^\/dm\/([^/]+)$/);
  if (m && ID.test(m[1])) return { kind: 'dm', dmId: m[1] };
  m = path.match(/^\/v\/([^/]+)$/);
  if (m && VIEW.test(m[1])) return { kind: 'view', id: m[1], state: stateFromHash(hash) };
  m = path.match(/^\/deck\/([a-z0-9][a-z0-9-]{0,63})(?:\/(\d{1,3}))?$/);
  if (m) return { kind: 'deck', slug: m[1], n: m[2] ? Number(m[2]) : 1 };
  m = path.match(/^\/invite\/([A-Za-z0-9_-]{1,32})$/);
  if (m) return { kind: 'invite', code: m[1] };
  return { kind: 'home' };
}

export function pathFor(route: Route): string {
  switch (route.kind) {
    case 'home':
      return '/';
    case 'house':
      return '/home';
    case 'member':
      return `/@${route.username}`;
    case 'dm':
      return `/dm/${route.dmId}`;
    case 'view':
      return `/v/${route.id}${hashFromState(route.state)}`;
    case 'deck':
      return route.n > 1 ? `/deck/${route.slug}/${route.n}` : `/deck/${route.slug}`;
    case 'invite':
      return `/invite/${route.code}`;
  }
}

/** Where the shell is, as a route (what the address bar should say). */
export function routeForShell(s: {
  dmMode: boolean;
  activeViewId: string | null;
  viewState: ViewState;
  selectedDMId: string | null;
}): Route {
  const v = s.activeViewId;
  if (v === 'house') {
    const member = s.viewState.member;
    return typeof member === 'string' && NAME.test(member)
      ? { kind: 'member', username: member }
      : { kind: 'house' };
  }
  if (v === 'deck' && typeof s.viewState.slug === 'string') {
    const n = Number(s.viewState.n);
    return { kind: 'deck', slug: s.viewState.slug, n: Number.isInteger(n) && n > 0 ? n : 1 };
  }
  if (v && VIEW.test(v)) {
    const state: Record<string, string | number> = {};
    for (const [k, val] of Object.entries(s.viewState))
      if (typeof val === 'string' || typeof val === 'number') state[k] = val;
    return { kind: 'view', id: v, state };
  }
  if (!v && s.dmMode && s.selectedDMId) return { kind: 'dm', dmId: s.selectedDMId };
  return { kind: 'home' };
}
