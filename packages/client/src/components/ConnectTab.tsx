// SPDX-License-Identifier: MIT
import { useCallback, useEffect, useState } from 'react';
import type { AgentTokenView, AgentView } from '@babelr/shared';
import * as api from '../api';
import { useT } from '../i18n/I18nProvider';
import {
  CONNECT_APPS,
  agentsWithTokens,
  connectionFor,
  type ConnectApp,
  type Connection,
} from './connect-apps';

/** The command a local app connects with, run in the house's folder. */
const connectCommand = (app: ConnectApp) => `./house connect ${app.id}`;
const disconnectCommand = (app: ConnectApp) => `./house disconnect ${app.id}`;

function Command({ text }: { text: string }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  return (
    <div className="connect-command">
      <code>{text}</code>
      <button
        type="button"
        className="agents-edit"
        onClick={() => {
          void navigator.clipboard?.writeText(text).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          });
        }}
      >
        {copied ? t('connect.copied') : t('connect.copy')}
      </button>
    </div>
  );
}

/**
 * Settings › AI apps (Plans a1d5baeb). Which AI apps are in the house, how
 * to connect one, and Disconnect in one click. Connecting itself happens on
 * the house's machine (`./house connect`, or the desktop app's House menu):
 * Babelr runs in a container and can't write the app's config there.
 * Disconnect revokes the app's token here, at once.
 */
export function ConnectTab() {
  const t = useT();
  const [agents, setAgents] = useState<AgentView[] | null>(null);
  const [tokens, setTokens] = useState<Record<string, AgentTokenView[]>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [disconnected, setDisconnected] = useState<Set<string>>(new Set());

  const load = useCallback(async () => {
    try {
      const mine = await api.getMyAgents();
      const pairs = await Promise.all(
        agentsWithTokens(mine).map(async (a) => [a.id, await api.getAgentTokens(a.id)] as const),
      );
      setAgents(mine);
      setTokens(Object.fromEntries(pairs));
    } catch {
      setError(t('connect.loadFailed'));
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  const disconnect = async (app: ConnectApp, c: Connection) => {
    if (
      !window.confirm(
        t('connect.confirmDisconnect', { app: app.name, name: c.agent.preferredUsername }),
      )
    ) {
      return;
    }
    setBusy(app.id);
    setError(null);
    try {
      await api.revokeAgentToken(c.agent.id, c.token.id);
      setDisconnected((s) => new Set(s).add(app.id));
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="settings-tab-body agents-tab connect-tab">
      <h3>{t('connect.title')}</h3>
      <p className="settings-hint">{t('connect.hint')}</p>
      {error && (
        <p className="agents-error" role="alert">
          {error}
        </p>
      )}
      <ul className="agents-list">
        {CONNECT_APPS.map((app) => {
          const c = agents ? connectionFor(app.id, agents, tokens) : null;
          return (
            <li key={app.id} className="agents-row connect-row">
              <div className="agents-info">
                <span className="agents-name">{app.name}</span>
                <span className="agents-meta">
                  {app.where === 'cloud'
                    ? t('connect.cloudNotYet', { app: app.name })
                    : c
                      ? `${t('connect.connected', { name: c.agent.preferredUsername })} · ${
                          c.token.lastUsedAt
                            ? t('connect.lastUsed', {
                                when: new Date(c.token.lastUsedAt).toLocaleString(),
                              })
                            : t('connect.neverUsed')
                        }`
                      : t('connect.notConnected')}
                </span>
                {app.where === 'local' && agents && !c && (
                  <div className="connect-how">
                    {disconnected.has(app.id) ? (
                      <>
                        <p className="settings-hint">
                          {t('connect.disconnectedNote', { app: app.name })}
                        </p>
                        <Command text={disconnectCommand(app)} />
                      </>
                    ) : (
                      <>
                        <p className="settings-hint">{t('connect.howLocal')}</p>
                        <Command text={connectCommand(app)} />
                        <p className="settings-hint">
                          {t('connect.afterLocal', { app: app.name })}
                        </p>
                      </>
                    )}
                  </div>
                )}
              </div>
              {c && (
                <button
                  type="button"
                  className="agents-suspend"
                  disabled={busy === app.id}
                  onClick={() => void disconnect(app, c)}
                >
                  {t('connect.disconnect')}
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
