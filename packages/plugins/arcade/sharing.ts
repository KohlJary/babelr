// SPDX-License-Identifier: MIT

/**
 * Who sees which game session, and how much of it (docs/arcade-plugin.md, section 4).
 * The arcade serves everything to its reader; these rules run in Babelr before
 * anything leaves the server. They follow the daemon's one up-front choice
 * (cass-vessel games/sharing.py):
 *
 *   yes  house members see the session; a private note is a flag, never its text
 *   ask  only Kohl, until her yes for that session (meta.share_ok === true), then members
 *   no   only Kohl
 *
 * A daemon always sees her own sessions. Kohl sees an ask session's notes before her
 * yes, each marked as not shareable until she says yes; nobody else ever gets that mark,
 * or those words. A share link sees what a house member sees, and exists only for a
 * session already shareable to members.
 */

export type Sharing = 'yes' | 'ask' | 'no';

/** A recording's meta.json, as the arcade serves it (arcade-rec contract). */
export interface ArcadeMeta {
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
}

/** One feed line: {t, at, kind: look|act|note|end, ...}. */
export interface ArcadeEvent {
  t: number;
  at?: string;
  kind: string;
  [k: string]: unknown;
}

/** Who is asking, before we know which session. */
export type Viewer =
  | { kind: 'owner'; name: string }
  | { kind: 'daemon'; name: string }
  | { kind: 'member'; name: string }
  | { kind: 'link' }
  | { kind: 'none' };

/** Who the viewer is to one session. */
export type Role = 'owner' | 'self' | 'member' | 'none';

/** The house as the panel plugin's config names it (~/.config/house-panel/config.json). */
export interface HouseConf {
  daemons: Record<string, unknown>;
  kohl: string[];
  agents: string[];
  house: string[];
}

/**
 * Kohl's accounts (signed in, not through an agent token) are the owner. The house's
 * daemons, its agents and its people (the panel's "house" audience) are members.
 * Anyone else signed in, and anyone not signed in, is nobody here.
 */
export function viewerOf(
  actor: { preferredUsername: string } | undefined,
  viaAgentToken: boolean,
  cfg: HouseConf,
): Viewer {
  if (!actor) return { kind: 'none' };
  const name = actor.preferredUsername.toLowerCase();
  if (!viaAgentToken && cfg.kohl.includes(name)) return { kind: 'owner', name };
  if (Object.prototype.hasOwnProperty.call(cfg.daemons, name)) return { kind: 'daemon', name };
  if (cfg.kohl.includes(name) || cfg.agents.includes(name) || cfg.house.includes(name))
    return { kind: 'member', name };
  return { kind: 'none' };
}

export function roleFor(viewer: Viewer, meta: Pick<ArcadeMeta, 'daemon'>): Role {
  switch (viewer.kind) {
    case 'owner':
      return 'owner';
    case 'daemon':
      return viewer.name === String(meta.daemon ?? '').toLowerCase() ? 'self' : 'member';
    case 'member':
    case 'link':
      return 'member';
    default:
      return 'none';
  }
}

/** Her choice, read strictly: anything that isn't yes or ask is no. */
export function sharingOf(meta: Pick<ArcadeMeta, 'sharing'>): Sharing {
  return meta.sharing === 'yes' || meta.sharing === 'ask' ? meta.sharing : 'no';
}

/** Whether house members (and so a share link) may see this session. */
export function shareableToMembers(meta: Pick<ArcadeMeta, 'sharing' | 'share_ok'>): boolean {
  const s = sharingOf(meta);
  return s === 'yes' || (s === 'ask' && meta.share_ok === true);
}

/** Whether this viewer may see this session at all: its meta, feed, frames, video, screen. */
export function mayWatch(meta: ArcadeMeta, viewer: Viewer): boolean {
  const role = roleFor(viewer, meta);
  if (role === 'owner' || role === 'self') return true;
  if (role === 'member') return shareableToMembers(meta);
  return false;
}

/** Whether this viewer may mint (and list, and revoke) share links for this session. */
export function mayShare(meta: ArcadeMeta, viewer: Viewer): boolean {
  if (viewer.kind === 'link') return false;
  const role = roleFor(viewer, meta);
  return (role === 'owner' || role === 'self') && shareableToMembers(meta);
}

/**
 * One feed line as this role may see it. Never returns a private note's text to anyone
 * (there is none in the contract; this holds even if one arrived). Kohl and the daemon
 * herself see an ask session's words before her yes, marked pending_yes; a member gets
 * a note's words only when the session's notes are shareable, and never the mark.
 */
export function visibleEvent(e: ArcadeEvent, meta: ArcadeMeta, role: Role): ArcadeEvent | null {
  if (role === 'none') return null;
  const s = sharingOf(meta);
  const memberWords = shareableToMembers(meta);
  if (e.kind === 'note') {
    const base: ArcadeEvent = { t: e.t, at: e.at, kind: 'note' };
    if (e.private) return { ...base, private: true };
    const { pending_yes, ...rest } = e;
    const pending = pending_yes === true;
    if (role === 'owner' || role === 'self') {
      // After her yes the words are shareable: the mark goes.
      return pending && meta.share_ok !== true ? { ...rest, pending_yes: true } : rest;
    }
    if (!memberWords) return { ...base, withheld: true };
    // A pending note under anything but ask was never offered to her for a yes.
    if (pending && s !== 'ask') return { ...base, withheld: true };
    return rest;
  }
  if (e.kind === 'end' && role === 'member' && !memberWords) {
    const rest = { ...e };
    delete rest.summary;
    return rest;
  }
  return e;
}

export function visibleEvents(events: ArcadeEvent[], meta: ArcadeMeta, role: Role): ArcadeEvent[] {
  const out: ArcadeEvent[] = [];
  for (const e of events) {
    const v = visibleEvent(e, meta, role);
    if (v) out.push(v);
  }
  return out;
}

/** A recording id is only ever an id: no slashes, no dot-dot. */
export const REC_ID = /^(?!.*\.\.)[A-Za-z0-9_][A-Za-z0-9_.:-]{0,119}$/;
