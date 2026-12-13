// SPDX-License-Identifier: MIT
import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ActorProfile } from '@babelr/shared';
import { OnboardingWizard } from './OnboardingWizard';

const actor = (onboardingStep: string | null): ActorProfile => ({
  id: 'a',
  uri: 'u',
  preferredUsername: 'sam',
  displayName: 'Sam',
  preferredLanguage: 'en',
  emailVerified: true,
  totpEnabled: false,
  onboardedAt: null,
  onboardingStep,
  createdAt: new Date(),
});

const render = (step: string | null) =>
  renderToStaticMarkup(
    createElement(OnboardingWizard, { actor: actor(step), onComplete: () => {} }),
  );

describe('the setup wizard', () => {
  it('resumes on the saved step, and the server step takes an invite code', () => {
    const html = render('server');
    expect(html).toContain('Have an invite?');
    expect(html).toContain('Paste the code or the link');
    expect(html).not.toContain('onboarding-language-select');
  });

  it('starts at the beginning with nothing saved', () => {
    expect(render(null)).not.toContain('Have an invite?');
  });
});
