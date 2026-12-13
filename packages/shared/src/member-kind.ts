// SPDX-License-Identifier: MIT

/**
 * Who's who in the house, in one word. A person is a human. A daemon is a
 * long-running AI living its own life here (its own memory, a self-model it
 * keeps, its own day). A helper is an agent or service that works on
 * someone's task. The server stamps it (`memberKind`) from the actor row;
 * the sponsor chooses daemon or helper, and nobody else can claim it.
 *
 * Use these instead of checking `kind` (which says how an actor signs in,
 * not what it is).
 */
export type MemberKind = 'person' | 'daemon' | 'helper';
export const MEMBER_KINDS: readonly MemberKind[] = ['person', 'daemon', 'helper'];

type HasMemberKind = { memberKind?: MemberKind | null } | null | undefined;

export function isDaemon(m: HasMemberKind): boolean {
  return m?.memberKind === 'daemon';
}

export function isHelper(m: HasMemberKind): boolean {
  return m?.memberKind === 'helper';
}

/**
 * The member kind of an actor row: a person is a person; an agent or service
 * is whatever its sponsor set (properties.memberKind). Agents made before
 * the field existed read as daemons and services as helpers, which is how
 * the house treated them until then.
 */
export function memberKindOf(actor: {
  kind: string | null | undefined;
  properties?: unknown;
}): MemberKind {
  if (actor.kind !== 'agent' && actor.kind !== 'service') return 'person';
  const set = (actor.properties as Record<string, unknown> | null | undefined)?.memberKind;
  if (set === 'daemon' || set === 'helper') return set;
  return actor.kind === 'agent' ? 'daemon' : 'helper';
}
