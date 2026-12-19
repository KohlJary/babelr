// SPDX-License-Identifier: MIT
import { useEffect, useRef, useState } from 'react';
import type { UIStringKey } from '@babelr/shared';
import { useT } from '../i18n/I18nProvider';
import { useHouseStore } from '../house/store';
import { NARROW, useMediaQuery } from '../hooks/useMediaQuery';
import { stepView, targetOnScreen, TUTORIAL_STEPS } from './steps';
import {
  dismissNotice,
  endTutorial,
  nextTutorialStep,
  prevTutorialStep,
  startTutorial,
  takePendingTutorial,
  useTutorial,
} from './store';
import './tutorial.css';

/**
 * The tutorial (layouts/proposals/tutorial.oph): a guide docked at the bottom
 * of the real app, lighting one part at a time with the house intro's
 * .tour-lit. A step whose part isn't on screen says where it is instead.
 * Never starts on its own: only from onboarding's last step (if chosen) or
 * the manual's front page. A house intro that's running goes first.
 */

const STEPS_ON_CHAT = new Set(['composer', 'messages', 'header', 'settings']);

function reducedMotion() {
  return (
    typeof window !== 'undefined' &&
    !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  );
}

export function TutorialGuide({ showChat }: { showChat: () => void }) {
  const t = useT();
  const { phase, step } = useTutorial();
  const house = useHouseStore();
  const introRunning = house.phase !== 'idle';
  const narrow = useMediaQuery(NARROW);
  const [, setTick] = useState(0);
  const show = useRef(showChat);
  show.current = showChat;

  // A tour asked for during onboarding starts once the app is here and no intro is playing.
  useEffect(() => {
    if (phase === 'idle' && !introRunning && takePendingTutorial()) startTutorial();
  }, [phase, introRunning]);

  const id = TUTORIAL_STEPS[step]?.target;
  useEffect(() => {
    if (phase !== 'tour' || !id) return;
    if (STEPS_ON_CHAT.has(id)) show.current();
    const lit = () => {
      document.querySelectorAll('.tour-lit').forEach((el) => el.classList.remove('tour-lit'));
      document.querySelectorAll(`[data-tour="${CSS.escape(id)}"]`).forEach((el) => {
        el.classList.add('tour-lit');
        el.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'nearest' });
      });
      setTick((n) => n + 1); // re-read what's on screen now the view has rendered
    };
    const timer = setTimeout(lit, 120);
    return () => {
      clearTimeout(timer);
      document.querySelectorAll('.tour-lit').forEach((el) => el.classList.remove('tour-lit'));
    };
  }, [phase, id]);

  useEffect(() => {
    if (phase !== 'notice') return;
    const timer = setTimeout(dismissNotice, 8000);
    return () => clearTimeout(timer);
  }, [phase]);

  if (introRunning) return null;
  if (phase === 'notice')
    return (
      <div className="tutorial-notice" role="status">
        <span>{t('tutorial.notice')}</span>
        <button type="button" className="house-link" onClick={dismissNotice}>
          {t('common.close')}
        </button>
      </div>
    );
  if (phase !== 'tour') return null;
  const v = stepView(step, (target) => targetOnScreen(target), narrow);
  if (!v) return null;
  return (
    <div
      className={`tour-guide tutorial-guide${v.dock === 'top' ? ' tutorial-guide-top' : ''}`}
      role="region"
      aria-label={t('tutorial.title')}
      aria-live="polite"
    >
      <p className="tutorial-step">
        {t('tutorial.stepOf', { n: v.index + 1, total: v.total })} ·{' '}
        <b>{t(v.titleKey as UIStringKey)}</b>
      </p>
      <p className="tour-text">{t(v.textKey as UIStringKey)}</p>
      {v.whereKey && <p className="tour-text tutorial-where">{t(v.whereKey as UIStringKey)}</p>}
      <div className="tour-actions">
        {!v.first && (
          <button type="button" className="house-btn" onClick={prevTutorialStep}>
            {t('tutorial.back')}
          </button>
        )}
        <button
          type="button"
          className="house-btn house-btn-solid"
          onClick={nextTutorialStep}
          autoFocus
        >
          {v.last ? t('house.finish') : t('house.next')}
        </button>
        <button type="button" className="house-link" onClick={endTutorial}>
          {t('house.leaveTour')}
        </button>
      </div>
    </div>
  );
}
