// SPDX-License-Identifier: MIT
import { describe, it, expect } from 'vitest';
import {
  inviteCodeFrom,
  nextOnboardingStep,
  planOnboarding,
  previousOnboardingStep,
  resumeOnboarding,
} from '@babelr/shared';

describe('the setup wizard, planned from data', () => {
  const full = planOnboarding({ daemonHouse: false, hasServer: false });
  const inServer = planOnboarding({ daemonHouse: false, hasServer: true });
  const daemonHouse = planOnboarding({ daemonHouse: true, hasServer: true });

  it('asks for a server only of someone without one, and stops at language in a daemon house', () => {
    expect(full).toEqual(['profile', 'language', 'server', 'embeds', 'done']);
    expect(inServer).toEqual(['profile', 'language', 'embeds', 'done']);
    expect(daemonHouse).toEqual(['profile', 'language']);
  });

  it('moves on by the plan, even one that changed mid-way', () => {
    expect(nextOnboardingStep(full, 'language')).toBe('server');
    // Joined by invite on the server step: the plan lost that step.
    expect(nextOnboardingStep(inServer, 'server')).toBe('embeds');
    expect(nextOnboardingStep(daemonHouse, 'server')).toBeNull(); // finished
    expect(nextOnboardingStep(daemonHouse, 'language')).toBeNull();
    expect(previousOnboardingStep(inServer, 'embeds')).toBe('language');
    expect(previousOnboardingStep(full, 'profile')).toBeNull();
  });

  it('resumes at the saved step, or the next one this plan has', () => {
    expect(resumeOnboarding(full, 'server')).toBe('server');
    expect(resumeOnboarding(inServer, 'server')).toBe('embeds');
    expect(resumeOnboarding(daemonHouse, 'embeds')).toBe('language');
    expect(resumeOnboarding(full, null)).toBe('profile');
    expect(resumeOnboarding(full, 'nonsense')).toBe('profile');
  });

  it('reads an invite code from a code or a link', () => {
    expect(inviteCodeFrom('abc123')).toBe('abc123');
    expect(inviteCodeFrom(' https://babelr.example/invite/Xy_9-z ')).toBe('Xy_9-z');
    expect(inviteCodeFrom('https://babelr.example/invite/Xy_9-z/')).toBe('Xy_9-z');
    expect(inviteCodeFrom('not a code')).toBeNull();
    expect(inviteCodeFrom('')).toBeNull();
  });
});
