// SPDX-License-Identifier: MIT
/**
 * The tutorial's steps (layouts/proposals/tutorial.oph): seven stops over the
 * real app, each lighting the element marked data-tour="<target>". The words
 * live in shared/src/i18n/strings.ts under tutorial.*, so they translate like
 * the rest of the UI.
 */

export interface TutorialStep {
  id: string;
  /** The data-tour mark this step lights. */
  target: string;
  /** Where it is when it isn't on screen (a phone with the drawer shut, no server yet). */
  elsewhere: 'drawer' | 'menu' | 'server';
  /** The guide docks at the bottom unless its target is there (the composer). */
  dock?: 'top';
}

export const TUTORIAL_STEPS: TutorialStep[] = [
  { id: 'rail', target: 'rail', elsewhere: 'drawer' },
  { id: 'sidebar', target: 'sidebar', elsewhere: 'drawer' },
  { id: 'composer', target: 'composer', elsewhere: 'server', dock: 'top' },
  { id: 'messages', target: 'messages', elsewhere: 'server' },
  { id: 'header', target: 'header', elsewhere: 'server' },
  { id: 'dms', target: 'dms', elsewhere: 'drawer' },
  { id: 'settings', target: 'settings', elsewhere: 'menu' },
];

export interface StepView {
  index: number;
  total: number;
  titleKey: string;
  textKey: string;
  /** null when the target isn't on screen: the guide says where it is instead of pointing at nothing. */
  target: string | null;
  whereKey: string | null;
  first: boolean;
  last: boolean;
  dock: 'top' | 'bottom';
}

/** What the guide shows for step `index`, given which targets are on screen. The drawer and
 *  menu hints are for a phone; on a wide screen a missing part means no room is open. */
export function stepView(
  index: number,
  onScreen: (target: string) => boolean,
  narrow = false,
): StepView | null {
  const s = TUTORIAL_STEPS[index];
  if (!s) return null;
  const here = onScreen(s.target);
  return {
    index,
    total: TUTORIAL_STEPS.length,
    titleKey: `tutorial.${s.id}.title`,
    textKey: `tutorial.${s.id}.text`,
    target: here ? s.target : null,
    whereKey: here ? null : `tutorial.where.${narrow ? s.elsewhere : 'server'}`,
    first: index === 0,
    last: index === TUTORIAL_STEPS.length - 1,
    dock: s.dock ?? 'bottom',
  };
}

/** Whether a data-tour target is on screen (rendered and not hidden by layout). */
export function targetOnScreen(target: string, doc: Document = document): boolean {
  for (const el of Array.from(
    doc.querySelectorAll<HTMLElement>(`[data-tour="${CSS.escape(target)}"]`),
  )) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) return true;
  }
  return false;
}
