// SPDX-License-Identifier: MIT
import { useState, useEffect } from 'react';
import type { ActorProfile, OnboardingFacts, OnboardingStep, ServerView } from '@babelr/shared';
import {
  SUPPORTED_LANGUAGES,
  inviteCodeFrom,
  isDaemon,
  nextOnboardingStep,
  planOnboarding,
  previousOnboardingStep,
  resumeOnboarding,
} from '@babelr/shared';
import * as api from '../api';
import { useT } from '../i18n/I18nProvider';
import { nameFromUsername } from '../utils/names';
import { requestTutorialAfterOnboarding } from '../tutorial/store';

interface OnboardingWizardProps {
  actor: ActorProfile;
  onComplete: (actor: ActorProfile) => void;
}

type Step = OnboardingStep;

/** What the plan depends on: a daemon where they are, a server already. */
async function loadFacts(): Promise<OnboardingFacts> {
  const [house, servers] = await Promise.all([
    api.getHouse().catch(() => null),
    api.getServers().catch(() => []),
  ]);
  return { daemonHouse: !!house?.agents.some(isDaemon), hasServer: servers.length > 0 };
}

function detectBrowserLanguage(): string {
  const nav = navigator.language?.slice(0, 2).toLowerCase();
  if (nav && (SUPPORTED_LANGUAGES as readonly string[]).includes(nav)) return nav;
  return 'en';
}

export function OnboardingWizard({ actor, onComplete }: OnboardingWizardProps) {
  const t = useT();
  // Resumes where they left off (the server keeps the step), and the
  // steps come from what's true for them (planOnboarding), not a fixed list.
  const [facts, setFacts] = useState<OnboardingFacts | null>(null);
  const plan = planOnboarding(facts ?? { daemonHouse: false, hasServer: false });
  const [step, setStepState] = useState<Step>(() =>
    resumeOnboarding(
      planOnboarding({ daemonHouse: false, hasServer: false }),
      actor.onboardingStep,
    ),
  );
  const setStep = (next: Step) => {
    setStepState(next);
    void api.saveOnboardingStep(next).catch(() => {});
  };
  // Start from the username, written like a name ("barbara" -> "Barbara",
  // "mary_ann" -> "Mary Ann"): an empty field with the username as grey
  // placeholder looked filled in, and Next looked broken.
  const [displayName, setDisplayName] = useState(
    actor.displayName ?? nameFromUsername(actor.preferredUsername),
  );
  useEffect(() => {
    void loadFacts().then((f) => {
      setFacts(f);
      // A saved step this plan doesn't have: carry on from the next one it does.
      setStepState((s) => resumeOnboarding(planOnboarding(f), s));
    });
  }, []);
  const [language, setLanguage] = useState(actor.preferredLanguage || detectBrowserLanguage());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Server step state
  const [serverMode, setServerMode] = useState<'create' | 'join'>('create');
  const [serverName, setServerName] = useState('');
  const [discoverable, setDiscoverable] = useState<api.DiscoverableServer[]>([]);
  const [joiningId, setJoiningId] = useState<string | null>(null);
  // Skipping the server step leaves the user with nowhere to chat yet, so
  // the last step mustn't tell them their workspace is ready.
  const [skippedServer, setSkippedServer] = useState(false);

  const [currentActor, setCurrentActor] = useState(actor);
  const [inviteText, setInviteText] = useState('');
  // "Let the house get to know you": unticked by default, and unticked means
  // not answered (off), never a silent yes. Changeable in Settings.
  const [getToKnow, setGetToKnow] = useState(false);
  const [getToKnowLinks, setGetToKnowLinks] = useState('');

  useEffect(() => {
    if (step === 'server') {
      api
        .discoverServers()
        .then(setDiscoverable)
        .catch(() => {});
    }
  }, [step]);

  // Done: the server records it, so the wizard never comes back.
  const finish = async () => {
    try {
      onComplete(await api.finishOnboarding());
    } catch {
      onComplete(currentActor);
    }
  };
  const advance = (from: Step, inPlan = plan) => {
    const next = nextOnboardingStep(inPlan, from);
    if (next) setStep(next);
    else void finish();
  };
  const back = (from: Step) => {
    const prev = previousOnboardingStep(plan, from);
    if (prev) setStep(prev);
  };
  // In a server now (made, joined, or by invite): the plan changes (no server
  // step; maybe a daemon's house, whose intro is the tour), so re-plan.
  const joinedServer = async () => {
    setSkippedServer(false);
    const f = await loadFacts();
    setFacts(f);
    advance('server', planOnboarding(f));
  };

  const handleProfileNext = async () => {
    if (!displayName.trim()) {
      setError('Please enter a display name');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const updated = await api.updateProfile({ displayName: displayName.trim() });
      setCurrentActor(updated);
      if (getToKnow) {
        const links = getToKnowLinks
          .split(/[\s,]+/)
          .map((l) => l.trim())
          .filter(Boolean)
          .slice(0, 3);
        await api.setGetToKnow(true, links).catch(() => {});
      }
      advance('profile');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleLanguageNext = async () => {
    setSaving(true);
    setError(null);
    try {
      const updated = await api.updateProfile({ preferredLanguage: language });
      setCurrentActor(updated);
      advance('language');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleCreateServer = async () => {
    if (!serverName.trim()) {
      setError('Please enter a server name');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await api.createServer({ name: serverName.trim() });
      await joinedServer();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleJoinServer = async (server: ServerView) => {
    setJoiningId(server.id);
    setError(null);
    try {
      await api.joinServer(server.id);
      await joinedServer();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setJoiningId(null);
    }
  };

  // An invite code (or the whole link) someone sent them.
  const handleInvite = async () => {
    const code = inviteCodeFrom(inviteText);
    if (!code) {
      setError(t('onboarding.inviteBad'));
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const res = await api.joinViaInvite(code);
      if (!res.ok) throw new Error(t('onboarding.inviteBad'));
      await joinedServer();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const steps = plan;
  const stepIndex = steps.indexOf(step);

  return (
    <div className="onboarding-overlay">
      <div className="onboarding-card">
        <div className="onboarding-progress">
          {steps.map((s, i) => (
            <div key={s} className={`onboarding-progress-dot${i <= stepIndex ? ' active' : ''}`} />
          ))}
        </div>

        {step === 'profile' && (
          <div className="onboarding-step">
            <h2>{t('onboarding.welcome')}</h2>
            <p className="onboarding-subtitle">{t('onboarding.profileSubtitle')}</p>
            <label className="onboarding-field">
              <span>{t('onboarding.displayName')}</span>
              <input
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder={actor.preferredUsername}
                autoFocus
                maxLength={64}
              />
            </label>
            {facts?.daemonHouse && (
              <label className="onboarding-check">
                <input
                  type="checkbox"
                  checked={getToKnow}
                  onChange={(e) => setGetToKnow(e.target.checked)}
                />
                <span>
                  <b>{t('getToKnow.title')}</b>
                  <small>{t('getToKnow.hint')}</small>
                </span>
              </label>
            )}
            {facts?.daemonHouse && getToKnow && (
              <label className="onboarding-field">
                <span>{t('getToKnow.links')}</span>
                <input
                  type="text"
                  value={getToKnowLinks}
                  onChange={(e) => setGetToKnowLinks(e.target.value)}
                  placeholder={t('getToKnow.linksPlaceholder')}
                  maxLength={620}
                />
              </label>
            )}
            {error && <div className="onboarding-error">{error}</div>}
            <div className="onboarding-actions">
              <button
                type="button"
                className="onboarding-btn primary"
                disabled={saving || !displayName.trim()}
                onClick={() => void handleProfileNext()}
              >
                {saving ? t('onboarding.saving') : t('onboarding.next')}
              </button>
            </div>
          </div>
        )}

        {step === 'language' && (
          <div className="onboarding-step">
            <h2>{t('onboarding.chooseLanguage')}</h2>
            <p className="onboarding-subtitle">{t('onboarding.languageSubtitle')}</p>
            <select
              className="onboarding-language-select"
              value={language}
              onChange={(e) => setLanguage(e.target.value)}
            >
              {SUPPORTED_LANGUAGES.map((code) => (
                <option key={code} value={code}>
                  {t(`language.${code}` as 'language.en')}
                </option>
              ))}
            </select>
            {error && <div className="onboarding-error">{error}</div>}
            <div className="onboarding-actions">
              <button
                type="button"
                className="onboarding-btn secondary"
                onClick={() => back('language')}
              >
                {t('onboarding.back')}
              </button>
              <button
                type="button"
                className="onboarding-btn primary"
                disabled={saving}
                onClick={() => void handleLanguageNext()}
              >
                {saving ? t('onboarding.saving') : t('onboarding.next')}
              </button>
            </div>
          </div>
        )}

        {step === 'server' && (
          <div className="onboarding-step">
            <h2>{t('onboarding.setupServer')}</h2>
            <p className="onboarding-subtitle">{t('onboarding.serverSubtitle')}</p>

            <div className="onboarding-server-tabs">
              <button
                type="button"
                className={`onboarding-tab${serverMode === 'create' ? ' active' : ''}`}
                onClick={() => setServerMode('create')}
              >
                {t('onboarding.createServer')}
              </button>
              <button
                type="button"
                className={`onboarding-tab${serverMode === 'join' ? ' active' : ''}`}
                onClick={() => setServerMode('join')}
              >
                {t('onboarding.joinServer')}
              </button>
            </div>

            {serverMode === 'create' && (
              <div className="onboarding-server-form">
                <label className="onboarding-field">
                  <span>{t('onboarding.serverName')}</span>
                  <input
                    type="text"
                    value={serverName}
                    onChange={(e) => setServerName(e.target.value)}
                    placeholder={t('onboarding.serverNamePlaceholder')}
                    autoFocus
                    maxLength={100}
                  />
                </label>
                {error && <div className="onboarding-error">{error}</div>}
                <div className="onboarding-actions">
                  <button
                    type="button"
                    className="onboarding-btn secondary"
                    onClick={() => back('server')}
                  >
                    {t('onboarding.back')}
                  </button>
                  <button
                    type="button"
                    className="onboarding-btn primary"
                    disabled={saving || !serverName.trim()}
                    onClick={() => void handleCreateServer()}
                  >
                    {saving ? t('onboarding.creating') : t('onboarding.create')}
                  </button>
                </div>
              </div>
            )}

            {serverMode === 'join' && (
              <div className="onboarding-server-list">
                {discoverable.filter((s) => !s.joined).length === 0 ? (
                  <div className="onboarding-empty">{t('onboarding.noServersToJoin')}</div>
                ) : (
                  discoverable
                    .filter((s) => !s.joined)
                    .map((server) => (
                      <div key={server.id} className="onboarding-server-row">
                        <div className="onboarding-server-info">
                          <span className="onboarding-server-name">{server.name}</span>
                          {server.tagline && (
                            <span className="onboarding-server-tagline">{server.tagline}</span>
                          )}
                        </div>
                        <button
                          type="button"
                          className="onboarding-btn small"
                          disabled={joiningId === server.id}
                          onClick={() => void handleJoinServer(server)}
                        >
                          {joiningId === server.id ? t('onboarding.joining') : t('onboarding.join')}
                        </button>
                      </div>
                    ))
                )}
                {error && <div className="onboarding-error">{error}</div>}
                <div className="onboarding-actions">
                  <button
                    type="button"
                    className="onboarding-btn secondary"
                    onClick={() => back('server')}
                  >
                    {t('onboarding.back')}
                  </button>
                </div>
              </div>
            )}

            <form
              className="onboarding-invite"
              onSubmit={(e) => {
                e.preventDefault();
                void handleInvite();
              }}
            >
              <label className="onboarding-field">
                <span>{t('onboarding.inviteLabel')}</span>
                <input
                  type="text"
                  value={inviteText}
                  onChange={(e) => setInviteText(e.target.value)}
                  placeholder={t('onboarding.invitePlaceholder')}
                  maxLength={300}
                />
              </label>
              <button
                type="submit"
                className="onboarding-btn small"
                disabled={saving || !inviteText.trim()}
              >
                {t('onboarding.inviteJoin')}
              </button>
            </form>

            <button
              type="button"
              className="onboarding-skip"
              onClick={() => {
                setSkippedServer(true);
                advance('server');
              }}
            >
              {t('onboarding.skipForNow')}
            </button>
          </div>
        )}

        {step === 'embeds' && (
          <div className="onboarding-step">
            <h2>{t('onboarding.embedsTitle')}</h2>
            <p className="onboarding-subtitle">{t('onboarding.embedsSubtitle')}</p>

            <div className="onboarding-embed-examples">
              <div className="onboarding-embed-example">
                <code className="onboarding-embed-syntax">[[page:meeting-notes]]</code>
                <span className="onboarding-embed-desc">{t('onboarding.embedPage')}</span>
              </div>
              <div className="onboarding-embed-example">
                <code className="onboarding-embed-syntax">[[event:team-standup]]</code>
                <span className="onboarding-embed-desc">{t('onboarding.embedEvent')}</span>
              </div>
              <div className="onboarding-embed-example">
                <code className="onboarding-embed-syntax">[[task:fix-login-bug]]</code>
                <span className="onboarding-embed-desc">{t('onboarding.embedTask')}</span>
              </div>
              <div className="onboarding-embed-example">
                <code className="onboarding-embed-syntax">[[file:quarterly-report]]</code>
                <span className="onboarding-embed-desc">{t('onboarding.embedFile')}</span>
              </div>
            </div>

            <div className="onboarding-embed-note">
              <p>{t('onboarding.embedsHow')}</p>
              <p>{t('onboarding.embedsCrossTower')}</p>
            </div>

            <div className="onboarding-actions">
              <button
                type="button"
                className="onboarding-btn secondary"
                onClick={() => back('embeds')}
              >
                {t('onboarding.back')}
              </button>
              <button
                type="button"
                className="onboarding-btn primary"
                onClick={() => advance('embeds')}
              >
                {t('onboarding.next')}
              </button>
            </div>
          </div>
        )}

        {step === 'done' && (
          <div className="onboarding-step onboarding-done">
            <h2>{skippedServer ? t('onboarding.skippedTitle') : t('onboarding.allSet')}</h2>
            <p className="onboarding-subtitle">
              {skippedServer ? t('onboarding.skippedSubtitle') : t('onboarding.doneSubtitle')}
            </p>
            <div className="onboarding-actions">
              <button
                type="button"
                className="onboarding-btn primary"
                onClick={() => void finish()}
              >
                {t('onboarding.getStarted')}
              </button>
              <button
                type="button"
                className="onboarding-btn"
                onClick={() => {
                  requestTutorialAfterOnboarding();
                  void finish();
                }}
              >
                {t('tutorial.offer')}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
