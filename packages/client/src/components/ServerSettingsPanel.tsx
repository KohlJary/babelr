// SPDX-License-Identifier: MIT
import { useState, useEffect, useCallback } from 'react';
import type React from 'react';
import type { ServerView, AuditLogEntry } from '@babelr/shared';
import * as api from '../api';
import { useT } from '../i18n/I18nProvider';
import { RolesPanel } from './RolesPanel';
import { TabbedView } from './TabbedView';
import { LittleGuysTab } from './LittleGuysTab';
import { GuestCardsTab } from './GuestCardsTab';
import { ServerToolsTab } from '../plugins/ToolsSettings';
import { InviteQR } from './InviteQR';

interface ServerSettingsPanelProps {
  server: ServerView;
  onClose: () => void;
  onUpdated?: (server: ServerView) => void;
}

export function ServerSettingsPanel({ server, onClose, onUpdated }: ServerSettingsPanelProps) {
  const t = useT();

  const tabs = [
    { id: 'info', label: t('serverSettings.tabInfo') },
    { id: 'invites', label: t('serverSettings.tabInvites') },
    { id: 'guests', label: t('guests.tab') },
    { id: 'littleGuys', label: t('serverSettings.tabLittleGuys') },
    { id: 'tools', label: t('tools.tab') },
    { id: 'roles', label: t('serverSettings.tabRoles') },
    { id: 'audit', label: t('serverSettings.tabAudit') },
  ];

  return (
    <TabbedView
      title={t('serverSettings.title')}
      tabs={tabs}
      onClose={onClose}
      renderContent={(tabId) => {
        switch (tabId) {
          case 'info':
            return <InfoTab server={server} onUpdated={onUpdated} />;
          case 'invites':
            return <InvitesTab serverId={server.id} />;
          case 'guests':
            return <GuestCardsTab serverId={server.id} />;
          case 'littleGuys':
            return <LittleGuysTab serverId={server.id} />;
          case 'tools':
            return <ServerToolsTab serverId={server.id} />;
          case 'roles':
            return <RolesPanel serverId={server.id} />;
          case 'audit':
            return <AuditTab serverId={server.id} />;
          default:
            return null;
        }
      }}
    />
  );
}

function InfoTab({
  server,
  onUpdated,
}: {
  server: ServerView;
  onUpdated?: (server: ServerView) => void;
}) {
  const t = useT();
  const [name, setName] = useState(server.name);
  const [tagline, setTagline] = useState(server.tagline ?? '');
  const [longDescription, setLongDescription] = useState(server.longDescription ?? '');
  const [logoUrl, setLogoUrl] = useState(server.logoUrl ?? '');
  const [tags, setTags] = useState<string[]>(server.tags ?? []);
  const [isPublic, setIsPublic] = useState(server.isPublic === true);
  const [tagInput, setTagInput] = useState('');
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  const addTag = () => {
    const tag = tagInput.trim().toLowerCase();
    if (!tag) return;
    if (tag.length > 32) {
      setStatus(t('serverSettings.tagsTooLong'));
      return;
    }
    if (tags.includes(tag)) {
      setTagInput('');
      return;
    }
    if (tags.length >= 10) {
      setStatus(t('serverSettings.tagsTooMany'));
      return;
    }
    setTags((prev) => [...prev, tag]);
    setTagInput('');
    setStatus(null);
  };

  const removeTag = (tag: string) => {
    setTags((prev) => prev.filter((x) => x !== tag));
  };

  const handleTagKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      addTag();
    }
  };

  const handleLogoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    setStatus(null);
    try {
      const formData = new FormData();
      formData.append('file', file);
      const res = await fetch('/api/upload', {
        method: 'POST',
        credentials: 'include',
        body: formData,
      });
      if (!res.ok) throw new Error(t('serverSettings.uploadFailed'));
      const data = await res.json();
      setLogoUrl(data.url);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : t('serverSettings.uploadFailed'));
    } finally {
      setUploading(false);
    }
  };

  const handleSave = async () => {
    setSaving(true);
    setStatus(null);
    try {
      const updated = await api.updateServer(server.id, {
        name: name.trim(),
        tagline: tagline.trim() || null,
        longDescription: longDescription.trim() || null,
        logoUrl: logoUrl || null,
        tags,
        isPublic,
      });
      setStatus(t('common.saved'));
      onUpdated?.(updated);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : t('channelSettings.saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="settings-tab-content">
      <div className="settings-field">
        <label>{t('serverSettings.logo')}</label>
        <div className="server-logo-row">
          {logoUrl ? (
            <img src={logoUrl} alt={t('serverSettings.logo')} className="server-logo-preview" />
          ) : (
            <div className="server-logo-placeholder">{t('serverSettings.noLogo')}</div>
          )}
          <div className="server-logo-actions">
            <label className="auth-submit server-logo-upload-btn">
              {uploading ? t('common.uploading') : t('serverSettings.uploadImage')}
              <input
                type="file"
                accept="image/*"
                onChange={handleLogoUpload}
                disabled={uploading}
                style={{ display: 'none' }}
              />
            </label>
            {logoUrl && (
              <button className="friends-btn decline" onClick={() => setLogoUrl('')}>
                {t('serverSettings.removeLogo')}
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="settings-field">
        <label htmlFor="server-name">{t('serverSettings.name')}</label>
        <input
          id="server-name"
          className="modal-input"
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={100}
        />
      </div>

      <div className="settings-field">
        <label htmlFor="server-tagline">{t('serverSettings.tagline')}</label>
        <input
          id="server-tagline"
          className="modal-input"
          value={tagline}
          onChange={(e) => setTagline(e.target.value)}
          placeholder={t('serverSettings.taglinePlaceholder')}
          maxLength={140}
        />
        <p className="settings-hint">{t('serverSettings.taglineHint')}</p>
      </div>

      <div className="settings-field">
        <label htmlFor="server-long-description">{t('serverSettings.about')}</label>
        <textarea
          id="server-long-description"
          className="modal-input"
          value={longDescription}
          onChange={(e) => setLongDescription(e.target.value)}
          placeholder={t('serverSettings.aboutPlaceholder')}
          rows={6}
        />
      </div>

      <div className="settings-field">
        <label>{t('serverSettings.tags')}</label>
        <div className="server-tags-row">
          {tags.map((tag) => (
            <span key={tag} className="server-tag">
              {tag}
              <button
                className="server-tag-remove"
                onClick={() => removeTag(tag)}
                aria-label={`${t('common.remove')} ${tag}`}
              >
                ×
              </button>
            </span>
          ))}
        </div>
        <div style={{ display: 'flex', gap: '0.4rem' }}>
          <input
            className="modal-input"
            value={tagInput}
            onChange={(e) => setTagInput(e.target.value)}
            onKeyDown={handleTagKey}
            placeholder={t('serverSettings.tagPlaceholder')}
            maxLength={32}
            style={{ flex: 1 }}
          />
          <button className="friends-btn" onClick={addTag} disabled={!tagInput.trim()}>
            {t('common.add')}
          </button>
        </div>
        <p className="settings-hint">{t('serverSettings.tagsHint')}</p>
      </div>

      <div className="settings-field">
        <label className="settings-checkbox">
          <input
            type="checkbox"
            checked={isPublic}
            onChange={(e) => setIsPublic(e.target.checked)}
          />{' '}
          {t('serverSettings.public')}
        </label>
        <p className="settings-hint">{t('serverSettings.publicHint')}</p>
      </div>

      <div className="settings-divider" />

      <button className="auth-submit" onClick={handleSave} disabled={saving}>
        {saving ? t('common.saving') : t('common.saveChanges')}
      </button>
      {status && <p className="settings-hint">{status}</p>}
    </div>
  );
}

function InvitesTab({ serverId }: { serverId: string }) {
  const t = useT();
  const [invites, setInvites] = useState<api.InviteView[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [maxUses, setMaxUses] = useState('');
  const [expiresHours, setExpiresHours] = useState('');

  useEffect(() => {
    api
      .listServerInvites(serverId)
      .then(setInvites)
      .finally(() => setLoading(false));
  }, [serverId]);

  const createInvite = async () => {
    setCreating(true);
    try {
      const invite = await api.createServerInvite(serverId, {
        maxUses: maxUses ? parseInt(maxUses, 10) : undefined,
        expiresInHours: expiresHours ? parseInt(expiresHours, 10) : undefined,
      });
      setInvites((prev) => [
        ...prev,
        {
          code: invite.code,
          url: invite.url,
          maxUses: maxUses ? parseInt(maxUses, 10) : null,
          uses: 0,
          expiresAt: expiresHours
            ? new Date(Date.now() + parseInt(expiresHours, 10) * 3600000).toISOString()
            : null,
          createdAt: new Date().toISOString(),
        },
      ]);
      setMaxUses('');
      setExpiresHours('');
    } finally {
      setCreating(false);
    }
  };

  const copyLink = (url: string) => {
    navigator.clipboard.writeText(url);
  };

  return (
    <div className="settings-tab-content">
      <div className="settings-field">
        <label>{t('serverSettings.inviteLinks')}</label>
      </div>

      {loading ? (
        <div className="sidebar-empty">{t('common.loading')}</div>
      ) : (
        <>
          <div className="discover-list" style={{ maxHeight: '200px' }}>
            {invites.length === 0 && (
              <div className="sidebar-empty">{t('serverSettings.noInvites')}</div>
            )}
            {invites.map((inv) => (
              <div key={inv.code} className="discover-item">
                <div className="discover-info">
                  <span
                    className="discover-name"
                    style={{ fontFamily: 'monospace', fontSize: '0.85rem' }}
                  >
                    {inv.code}
                  </span>
                  <span className="discover-meta">
                    {inv.uses}
                    {inv.maxUses ? `/${inv.maxUses}` : ''} uses
                    {inv.expiresAt
                      ? ` \u00B7 expires ${new Date(inv.expiresAt).toLocaleDateString()}`
                      : ''}
                  </span>
                </div>
                <button className="discover-join-btn" onClick={() => copyLink(inv.url)}>
                  {t('common.copy')}
                </button>
                <InviteQR url={inv.url} />
              </div>
            ))}
          </div>

          <div className="settings-divider" />

          <div className="settings-field" style={{ gap: '0.5rem' }}>
            <label>{t('serverSettings.createInvite')}</label>
            <div style={{ display: 'flex', gap: '0.4rem' }}>
              <input
                className="modal-input"
                placeholder={t('serverSettings.maxUses')}
                type="number"
                value={maxUses}
                onChange={(e) => setMaxUses(e.target.value)}
                style={{ flex: 1 }}
              />
              <input
                className="modal-input"
                placeholder={t('serverSettings.expiresHours')}
                type="number"
                value={expiresHours}
                onChange={(e) => setExpiresHours(e.target.value)}
                style={{ flex: 1 }}
              />
            </div>
            <button className="auth-submit" onClick={createInvite} disabled={creating}>
              {creating ? '...' : t('serverSettings.createInviteBtn')}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

const AUDIT_CATEGORIES = ['server', 'channel', 'role', 'member', 'wiki', 'event', 'file'] as const;

function AuditTab({ serverId }: { serverId: string }) {
  const t = useT();
  const [entries, setEntries] = useState<AuditLogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [hasMore, setHasMore] = useState(false);
  const [cursor, setCursor] = useState<string | undefined>();
  const [category, setCategory] = useState<string | undefined>();
  // Why the log couldn't load, so a refusal or failure never reads as
  // "No audit log entries".
  const [loadError, setLoadError] = useState<'forbidden' | 'failed' | null>(null);

  const load = useCallback(
    async (cat?: string, cur?: string) => {
      setLoading(true);
      setLoadError(null);
      try {
        const res = await api.getAuditLog(serverId, cat, cur);
        if (cur) {
          setEntries((prev) => [...prev, ...res.entries]);
        } else {
          setEntries(res.entries);
        }
        setHasMore(res.hasMore);
        setCursor(res.cursor);
      } catch (err) {
        setLoadError(
          err instanceof api.ApiError && (err.status === 403 || err.status === 401)
            ? 'forbidden'
            : 'failed',
        );
      } finally {
        setLoading(false);
      }
    },
    [serverId],
  );

  useEffect(() => {
    void load(category);
  }, [load, category]);

  const handleCategoryChange = (cat: string | undefined) => {
    setCategory(cat);
    setEntries([]);
    setCursor(undefined);
  };

  return (
    <div className="settings-tab-body">
      <div className="audit-log-filters">
        <button
          className={`audit-cat-btn ${!category ? 'active' : ''}`}
          onClick={() => handleCategoryChange(undefined)}
        >
          {t('audit.allCategories')}
        </button>
        {AUDIT_CATEGORIES.map((cat) => (
          <button
            key={cat}
            className={`audit-cat-btn ${category === cat ? 'active' : ''}`}
            onClick={() => handleCategoryChange(cat)}
          >
            {t(`audit.category.${cat}` as Parameters<typeof t>[0])}
          </button>
        ))}
      </div>

      <div className="audit-log-list">
        {loadError === 'forbidden' && !loading && (
          <div className="sidebar-empty" role="alert">
            {t('audit.forbidden')}
          </div>
        )}
        {loadError === 'failed' && !loading && (
          <div className="sidebar-empty" role="alert">
            {t('audit.failed')}{' '}
            <button type="button" className="voice-control-btn" onClick={() => void load(category)}>
              {t('common.retry')}
            </button>
          </div>
        )}
        {entries.length === 0 && !loading && !loadError && (
          <div className="sidebar-empty">{t('audit.noEntries')}</div>
        )}
        {entries.map((entry) => (
          <div key={entry.id} className="audit-log-entry">
            <div className="audit-log-entry-header">
              <span className="audit-log-actor">{entry.actorName}</span>
              <span className="audit-log-action">{entry.action}</span>
              <span className="audit-log-time">{new Date(entry.createdAt).toLocaleString()}</span>
            </div>
            <div className="audit-log-summary">{entry.summary}</div>
          </div>
        ))}
        {loading && <div className="sidebar-empty">{t('common.loading')}</div>}
        {hasMore && !loading && (
          <button
            className="voice-control-btn audit-load-more"
            onClick={() => void load(category, cursor)}
          >
            {t('audit.loadMore')}
          </button>
        )}
      </div>
    </div>
  );
}
