// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it } from 'vitest';

class MemStorage {
  private m = new Map<string, string>();
  getItem(k: string) {
    return this.m.has(k) ? this.m.get(k)! : null;
  }
  setItem(k: string, v: string) {
    this.m.set(k, v);
  }
  removeItem(k: string) {
    this.m.delete(k);
  }
  clear() {
    this.m.clear();
  }
  key() {
    return null;
  }
  get length() {
    return this.m.size;
  }
}

describe('tutorial store', () => {
  beforeEach(() => {
    (globalThis as { localStorage?: Storage }).localStorage =
      new MemStorage() as unknown as Storage;
  });

  it('walks forward and back, and finishing marks it seen and leaves a notice', async () => {
    const s = await import('./store');
    s.startTutorial();
    s.prevTutorialStep(); // nothing before the first step
    expect(s.tutorialState()).toEqual({ phase: 'tour', step: 0 });
    for (let i = 0; i < 6; i++) s.nextTutorialStep();
    expect(s.tutorialState().step).toBe(6);
    s.prevTutorialStep();
    expect(s.tutorialState().step).toBe(5);
    s.nextTutorialStep();
    expect(s.tutorialSeen()).toBe(false);
    s.nextTutorialStep(); // past the seventh
    expect(s.tutorialState().phase).toBe('notice');
    expect(s.tutorialSeen()).toBe(true);
    s.dismissNotice();
    expect(s.tutorialState().phase).toBe('idle');
  });

  it('an onboarding request is taken once', async () => {
    const s = await import('./store');
    expect(s.takePendingTutorial()).toBe(false);
    s.requestTutorialAfterOnboarding();
    expect(s.takePendingTutorial()).toBe(true);
    expect(s.takePendingTutorial()).toBe(false);
  });

  it('leaving early also marks it seen', async () => {
    const s = await import('./store');
    s.startTutorial();
    s.nextTutorialStep();
    s.endTutorial();
    expect(s.tutorialSeen()).toBe(true);
    expect(s.tutorialState()).toEqual({ phase: 'notice', step: 0 });
  });
});
