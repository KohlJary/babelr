// SPDX-License-Identifier: MIT
import { useCallback, useEffect, useState } from 'react';
import type { ActorProfile, AgentView, FriendshipView } from '@babelr/shared';
import * as api from '../api';
import { useT } from '../i18n/I18nProvider';
import { ProfilePanel } from './ProfilePanel';
import { KindBadge } from './KindBadge';

/** The profile panel's shape for an agent (it has no email or 2FA). */
function asProfile(a: AgentView): ActorProfile {
  return {
    id: a.id,
    uri: '',
    preferredUsername: a.preferredUsername,
    displayName: a.displayName,
    summary: a.summary,
    avatarUrl: a.avatarUrl,
    preferredLanguage: 'en',
    emailVerified: false,
    totpEnabled: false,
    createdAt: new Date(a.createdAt),
  };
}

/** People asking to meet one agent, answered here by its sponsor. Hidden
 *  when nobody's waiting. */
function MeetRequests({ agent }: { agent: AgentView }) {
  const t = useT();
  const [requests, setRequests] = useState<FriendshipView[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api
      .getMeetRequests(agent.id)
      .then(setRequests)
      .catch(() => {});
  }, [agent.id]);
  if (requests.length === 0) return null;
  const name = agent.displayName ?? agent.preferredUsername;
  const answer = async (r: FriendshipView, a: 'accept' | 'decline') => {
    setBusy(r.id);
    setError(null);
    try {
      await api.answerMeetRequest(agent.id, r.id, a);
      setRequests((list) => list.filter((x) => x.id !== r.id));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };
  return (
    <section className="agents-meet">
      <h4>{t('agents.meetRequests', { name })}</h4>
      <p className="settings-hint">{t('agents.meetHint', { name })}</p>
      {error && (
        <p className="agents-error" role="alert">
          {error}
        </p>
      )}
      <ul className="agents-list">
        {requests.map((r) => (
          <li key={r.id} className="agents-row">
            <div className="agents-info">
              <span className="agents-name">
                {r.other.displayName ?? r.other.preferredUsername}
              </span>
              <span className="agents-meta">@{r.other.preferredUsername}</span>
            </div>
            <button
              type="button"
              className="agents-edit"
              disabled={busy === r.id}
              onClick={() => void answer(r, 'accept')}
            >
              {t('agents.meetYes')}
            </button>
            <button
              type="button"
              className="agents-suspend"
              disabled={busy === r.id}
              onClick={() => void answer(r, 'decline')}
            >
              {t('agents.meetNo')}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * The kill switch: every agent and service this person sponsors, each
 * with one Suspend button. Big tap targets so it works from a phone.
 * Suspending revokes all the agent's tokens on the server at once.
 */
export function AgentsTab() {
  const t = useT();
  const [agents, setAgents] = useState<AgentView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState<AgentView | null>(null);

  const load = useCallback(() => {
    api
      .getMyAgents()
      .then(setAgents)
      .catch(() => setError(t('agents.loadFailed')));
  }, [t]);

  useEffect(load, [load]);

  const toggle = async (agent: AgentView) => {
    if (
      !agent.suspendedAt &&
      !window.confirm(t('agents.confirmSuspend', { name: agent.preferredUsername }))
    ) {
      return;
    }
    setBusy(agent.id);
    setError(null);
    try {
      const updated = agent.suspendedAt
        ? await api.unsuspendAgent(agent.id)
        : (await api.suspendAgent(agent.id)).agent;
      setAgents((list) => list?.map((a) => (a.id === updated.id ? updated : a)) ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  // Daemon or helper: what it is in the house, the sponsor's call.
  const setKind = async (a: AgentView, memberKind: AgentView['memberKind']) => {
    setBusy(a.id);
    setError(null);
    try {
      const updated = await api.updateAgentProfile(a.id, { memberKind });
      setAgents((list) => list?.map((x) => (x.id === updated.id ? updated : x)) ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="settings-tab-body agents-tab">
      <h3>{t('agents.title')}</h3>
      <p className="settings-hint">{t('agents.hint')}</p>
      {error && (
        <p className="agents-error" role="alert">
          {error}
        </p>
      )}
      {agents && agents.length === 0 && <p className="settings-hint">{t('agents.none')}</p>}
      <ul className="agents-list">
        {agents?.map((a) => (
          <li key={a.id} className={`agents-row${a.suspendedAt ? ' agents-row-suspended' : ''}`}>
            <div className="agents-info">
              <span className="agents-name">
                {a.displayName ?? a.preferredUsername}{' '}
                <KindBadge kind={a.kind} memberKind={a.memberKind} />
              </span>
              <span className="agents-meta">
                @{a.preferredUsername} ·{' '}
                {a.suspendedAt
                  ? t('agents.suspended')
                  : t('agents.activeTokens', { count: a.activeTokens })}
              </span>
            </div>
            <select
              className="agents-member-kind"
              aria-label={t('agents.memberKind')}
              value={a.memberKind}
              disabled={busy === a.id}
              onChange={(e) => void setKind(a, e.target.value as AgentView['memberKind'])}
            >
              <option value="daemon">{t('agents.memberKindDaemon')}</option>
              <option value="helper">{t('agents.memberKindHelper')}</option>
            </select>
            <button type="button" className="agents-edit" onClick={() => setEditing(a)}>
              {t('agents.editProfile')}
            </button>
            <button
              type="button"
              className={a.suspendedAt ? 'agents-unsuspend' : 'agents-suspend'}
              disabled={busy === a.id}
              onClick={() => void toggle(a)}
            >
              {a.suspendedAt ? t('agents.unsuspend') : t('agents.suspend')}
            </button>
          </li>
        ))}
      </ul>
      {agents?.map((a) => (
        <MeetRequests key={`meet-${a.id}`} agent={a} />
      ))}
      {editing && (
        <ProfilePanel
          actor={asProfile(editing)}
          title={t('agents.profileTitle', { name: editing.preferredUsername })}
          save={async (fields) => {
            const updated = await api.updateAgentProfile(editing.id, fields);
            setAgents((list) => list?.map((x) => (x.id === updated.id ? updated : x)) ?? null);
            return asProfile(updated);
          }}
          onUpdate={() => {}}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}
