// SPDX-License-Identifier: MIT

/**
 * The setup wizard's steps, planned from what's true for this person
 * rather than hard-coded. Shared so the server can check a saved step.
 */
export const ONBOARDING_STEPS = ['profile', 'language', 'server', 'embeds', 'done'] as const;
export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];

export function isOnboardingStep(v: unknown): v is OnboardingStep {
  return typeof v === 'string' && (ONBOARDING_STEPS as readonly string[]).includes(v);
}

export interface OnboardingFacts {
  /** A daemon lives in a server they're in: the house's own intro is the tour. */
  daemonHouse: boolean;
  /** Already in a server (an invite, or a house made one): no server step. */
  hasServer: boolean;
}

/** The steps this person goes through, in order. */
export function planOnboarding(f: OnboardingFacts): OnboardingStep[] {
  if (f.daemonHouse) return ['profile', 'language'];
  if (f.hasServer) return ['profile', 'language', 'embeds', 'done'];
  return ['profile', 'language', 'server', 'embeds', 'done'];
}

/** The step after `from` in this plan (null: finished). Plans can change
 *  mid-way (joining a server drops the server step), so this goes by the
 *  canonical order, not by position in an old plan. */
export function nextOnboardingStep(
  plan: readonly OnboardingStep[],
  from: OnboardingStep,
): OnboardingStep | null {
  const at = ONBOARDING_STEPS.indexOf(from);
  return plan.find((s) => ONBOARDING_STEPS.indexOf(s) > at) ?? null;
}

/** The step before `from` in this plan (null: it's the first). */
export function previousOnboardingStep(
  plan: readonly OnboardingStep[],
  from: OnboardingStep,
): OnboardingStep | null {
  const at = ONBOARDING_STEPS.indexOf(from);
  return [...plan].reverse().find((s) => ONBOARDING_STEPS.indexOf(s) < at) ?? null;
}

/** Where to resume: the saved step if this plan still has it, else the
 *  next one the plan has after it, else the start. */
export function resumeOnboarding(plan: readonly OnboardingStep[], saved: unknown): OnboardingStep {
  if (!isOnboardingStep(saved)) return plan[0] ?? 'profile';
  if (plan.includes(saved)) return saved;
  return nextOnboardingStep(plan, saved) ?? plan[plan.length - 1] ?? 'profile';
}

/** The code in an invite link or a pasted code (".../invite/abc", "abc"). */
export function inviteCodeFrom(text: string): string | null {
  const t = text.trim();
  const m = t.match(/\/invite\/([A-Za-z0-9_-]{1,32})\/?$/) ?? t.match(/^([A-Za-z0-9_-]{1,32})$/);
  return m ? m[1] : null;
}
