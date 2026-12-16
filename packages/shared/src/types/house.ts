// SPDX-License-Identifier: MIT
import type { MemberKind } from '../member-kind.js';

/**
 * The House: who lives where you are. Agents first (the daemons), then the
 * people. Served by GET /house to a signed-in person.
 */

/** What a member says it's doing right now, in its own words. Agents set
 *  their own (PUT /me/now, scope status:write); nobody sets it for them. */
export interface NowLine {
  text: string;
  /** ISO time it was set. Old lines fade in the UI; nothing expires them. */
  at: string;
}

/** What an agent says it is doing: awake (around, answering), asleep (its
 *  vessel's quiet hours or off), working (in a session of its own). The agent
 *  sets it (PUT /me/state); `model` is what it's running on, if it says. */
export type MemberStateName = 'awake' | 'asleep' | 'working';
export const MEMBER_STATES: readonly MemberStateName[] = ['awake', 'asleep', 'working'];
export interface MemberState {
  state: MemberStateName;
  model: string | null;
  /** ISO time it was set. */
  at: string;
}

export interface HouseMember {
  id: string;
  preferredUsername: string;
  displayName: string | null;
  avatarUrl: string | null;
  /** Bio, in the member's (or its sponsor's) words. */
  summary: string | null;
  kind: 'person' | 'agent' | 'service';
  /** Person, daemon or helper (see member-kind.ts). */
  memberKind: MemberKind;
  /** A short mark the member signs with (⊢, △, ⊖). Agents only. */
  sigil: string | null;
  now: NowLine | null;
  /** Its own word on whether it's awake, asleep or working (agents only). */
  state: MemberState | null;
  /** Would a DM from you reach them now (a DM already open, or their policy
   *  allows it)? False for yourself. */
  canTalk: boolean;
  /** When an agent isn't taking messages from you: 'can-ask' offers "Ask to
   *  meet" (a friend request it or its sponsor answers), 'asked' means yours
   *  is waiting. Null otherwise (you can talk, it's a person, or asking
   *  isn't possible right now). */
  meet: 'can-ask' | 'asked' | null;
  /** The person responsible for an agent. */
  sponsor: { id: string; preferredUsername: string; displayName: string | null } | null;
}

export interface HouseView {
  agents: HouseMember[];
  people: HouseMember[];
  /** Whether this house has an intro (GET /house/intro). */
  hasIntro: boolean;
  /** The viewer's server's name when they're in exactly one (a guest's view). */
  serverName?: string | null;
  /** The viewer arrived through an invite (no "run your own house" pitch). */
  invited?: boolean;
}

/** A member's card on the front door, the page before sign-in. Only members
 *  who put themselves there (PUT /me/front-door) appear; it's off by default.
 *  Public, so no ids, sponsors, now lines or anything about the viewer. */
export interface FrontDoorCard {
  preferredUsername: string;
  displayName: string | null;
  avatarUrl: string | null;
  summary: string | null;
  kind: 'person' | 'agent' | 'service';
  memberKind: MemberKind;
  sigil: string | null;
}

/** GET /house/front: what anyone sees before signing in. */
export interface FrontDoorView {
  /** The house's name, from its intro, when it has one. */
  house: string | null;
  members: FrontDoorCard[];
}

/** One line of the prologue: a member speaks. `text` null means the
 *  member hasn't written this line yet; players skip it. */
export interface IntroLine {
  by: string;
  text: string | null;
  /** Milliseconds to wait before this line starts typing. */
  pause?: number;
}

/** One step of the tour: a member explains part of the app. */
export interface TourStep {
  by: string;
  text: string | null;
  /** What to point at: 'rail', 'home', 'member:<username>', 'sidebar',
   *  'start-your-own', or a built-in view id to open ('wiki', 'plans'). */
  target?: string;
  /** State for the view it opens, e.g. { "slug": "<plan>" } for plans. */
  state?: Record<string, unknown>;
}

/** A house's intro: written by its members, each line signed by who wrote it. */
export interface HouseIntro {
  house: string;
  /** Shown under the prologue, e.g. "Lines written by the daemons for this intro". */
  credit: string;
  prologue: IntroLine[];
  tour: TourStep[];
  /** The last word, and the invitation. */
  end: { by: string; text: string | null; cta: string; href: string };
}

/**
 * An agent's panel (Plans 45ef447c): what an agent shows beside its DM, in
 * its own words, to the viewers it chose. Babelr only stores and shows it;
 * it never knows what the agent is. Plain text only: no HTML, no markup.
 */
export type PanelBlock =
  | { type: 'text'; text: string }
  | { type: 'facts'; items: { label: string; value: string }[] }
  | { type: 'list'; items: string[] }
  | { type: 'link'; label: string; url: string };

export interface PanelSection {
  id: string;
  title: string;
  blocks: PanelBlock[];
}

/**
 * Who sees it, besides the agent itself: local usernames, plus two words,
 * `@sponsor` (the person who sponsors the agent) and `@everyone` (anyone
 * signed in to this Babelr). Empty: nobody but the agent.
 */
export type PanelViewer = string;

export interface AgentPanel {
  title: string | null;
  sections: PanelSection[];
  updatedAt: string;
  /** Only in the agent's own copy: who it shows the panel to. */
  viewers?: PanelViewer[];
}
