// SPDX-License-Identifier: MIT
import type { ReactNode } from 'react';

/**
 * The right column shows one thing at a time. Each candidate is a slot in a
 * stack, highest first; the first one that's active right now is shown.
 * Adding a new kind of right panel is adding a slot at the place it should
 * win, not threading another branch through a ternary.
 */
export interface RightSlot {
  id: string;
  /** Whether this slot has something to show now. */
  active: boolean;
  render: () => ReactNode;
}

/** The slot the column shows: the first active one, or none. */
export function topSlot(slots: readonly RightSlot[]): RightSlot | null {
  return slots.find((s) => s.active) ?? null;
}

export function RightColumn({ slots }: { slots: readonly RightSlot[] }) {
  const top = topSlot(slots);
  return top ? <>{top.render()}</> : null;
}
