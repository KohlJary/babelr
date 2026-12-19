// SPDX-License-Identifier: MIT
import { useSyncExternalStore } from 'react';
import { TUTORIAL_STEPS } from './steps';

/**
 * The tutorial's state, apart from the house intro's (house/store.ts) so the
 * two never stack: a tour offered while a house intro is running waits for it
 * to end. "Seen" is remembered per browser, like the intro: no server setting
 * yet (the per-account choice is on Plans 8eb53ffb).
 */

export type TutorialPhase = 'idle' | 'tour' | 'notice';

export interface TutorialState {
  phase: TutorialPhase;
  step: number;
}

const SEEN_KEY = 'babelr.tutorial.seen';
const PENDING_KEY = 'babelr.tutorial.pending';

let state: TutorialState = { phase: 'idle', step: 0 };
const listeners = new Set<() => void>();
function set(next: Partial<TutorialState>) {
  state = { ...state, ...next };
  listeners.forEach((l) => l());
}

/** The current state, outside React (tests, and anything that isn't a component). */
export function tutorialState(): TutorialState {
  return state;
}

export function useTutorial(): TutorialState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
  );
}

function store(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function tutorialSeen(): boolean {
  return store()?.getItem(SEEN_KEY) === '1';
}

function markSeen() {
  try {
    store()?.setItem(SEEN_KEY, '1');
  } catch {
    /* a convenience only */
  }
}

export function startTutorial() {
  set({ phase: 'tour', step: 0 });
}

export function nextTutorialStep() {
  if (state.step + 1 >= TUTORIAL_STEPS.length) endTutorial();
  else set({ step: state.step + 1 });
}

export function prevTutorialStep() {
  if (state.step > 0) set({ step: state.step - 1 });
}

/** Finished or left early: remembered, then a one-line notice saying where it lives. */
export function endTutorial() {
  markSeen();
  set({ phase: 'notice', step: 0 });
}

export function dismissNotice() {
  if (state.phase === 'notice') set({ phase: 'idle' });
}

/** Onboarding's "Take the 2-minute tour": the app isn't on screen yet, so ask for it to start
 *  once it is (takePendingTutorial). Survives the reload onboarding can cause. */
export function requestTutorialAfterOnboarding() {
  try {
    store()?.setItem(PENDING_KEY, '1');
  } catch {
    startTutorial();
  }
}

/** True once if a tour was asked for before the app was showing; clears the request. */
export function takePendingTutorial(): boolean {
  const s = store();
  if (s?.getItem(PENDING_KEY) !== '1') return false;
  s.removeItem(PENDING_KEY);
  return true;
}
