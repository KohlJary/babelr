// SPDX-License-Identifier: MIT
import { useEffect, useState } from 'react';
import { useT } from '../i18n/I18nProvider';
import { catalogItems, type CatalogItem, type PluginSlot } from './catalog';
import {
  loadPluginCatalog,
  loadServerPlugins,
  setMyPlugin,
  setServerPlugin,
  usePluginSettings,
} from './plugin-settings';
import './tools.css';

/**
 * The plugin catalog in settings: every installed tool, what it is (from
 * its manifest) and what it adds, with a switch. Settings > Tools is your
 * own (off hides it for you everywhere); Server settings > Tools is the
 * server's (off hides it for everyone there; only MANAGE_SERVER changes it).
 */

export function SlotList({ slots }: { slots: PluginSlot[] }) {
  const t = useT();
  if (slots.length === 0) return <p className="tools-adds">{t('tools.addsNothing')}</p>;
  const by = (kind: PluginSlot['kind']) => slots.filter((s) => s.kind === kind);
  const parts: string[] = [];
  const views = by('view');
  if (views.length)
    parts.push(t('tools.addsViews', { names: views.map((s) => s.label).join(', ') }));
  if (by('panel').length) parts.push(t('tools.addsPanel'));
  const embeds = by('embed');
  if (embeds.length)
    parts.push(t('tools.addsEmbeds', { kinds: embeds.map((s) => `[[${s.id}:…]]`).join(', ') }));
  const rooms = by('daemon-section');
  if (rooms.length)
    parts.push(t('tools.addsRoom', { names: rooms.map((s) => s.label).join(', ') }));
  return <p className="tools-adds">{parts.join(' · ')}</p>;
}

function ToolRow({
  item,
  on,
  disabled,
  onToggle,
}: {
  item: CatalogItem;
  on: boolean;
  disabled: boolean;
  onToggle: (on: boolean) => void;
}) {
  return (
    <li className="tools-row">
      <div className="tools-text">
        <span className="tools-name">{item.name}</span>
        {item.description && <p className="tools-description">{item.description}</p>}
        <SlotList slots={item.slots} />
      </div>
      <input
        type="checkbox"
        className="tools-switch"
        role="switch"
        aria-label={item.name}
        checked={on}
        disabled={disabled}
        onChange={(e) => onToggle(e.target.checked)}
      />
    </li>
  );
}

function useAct() {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const act = (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    fn()
      .catch(() => setError(t('tools.saveFailed')))
      .finally(() => setBusy(false));
  };
  return { busy, error, act };
}

/** Settings > Tools: your own switches. */
export function MyToolsTab() {
  const t = useT();
  const { catalog } = usePluginSettings();
  const { busy, error, act } = useAct();
  useEffect(() => {
    void loadPluginCatalog();
  }, []);
  return (
    <div className="settings-tab-body tools-tab">
      <h3>{t('tools.title')}</h3>
      <p className="settings-hint">{t('tools.mineHint')}</p>
      {error && (
        <p className="agents-error" role="alert">
          {error}
        </p>
      )}
      <ul className="tools-list">
        {catalogItems(catalog).map((item) => (
          <ToolRow
            key={item.id}
            item={item}
            on={item.on}
            disabled={busy || !catalog}
            onToggle={(on) => act(() => setMyPlugin(item.id, on))}
          />
        ))}
      </ul>
    </div>
  );
}

/** Server settings > Tools: the server's switches. */
export function ServerToolsTab({ serverId }: { serverId: string }) {
  const t = useT();
  const { catalog, servers } = usePluginSettings();
  const { busy, error, act } = useAct();
  useEffect(() => {
    void loadPluginCatalog();
    void loadServerPlugins(serverId);
  }, [serverId]);
  const here = servers.get(serverId);
  const canManage = here?.canManage ?? false;
  return (
    <div className="settings-tab-body tools-tab">
      <h3>{t('tools.title')}</h3>
      <p className="settings-hint">
        {canManage ? t('tools.serverHint') : t('tools.serverReadOnly')}
      </p>
      {error && (
        <p className="agents-error" role="alert">
          {error}
        </p>
      )}
      <ul className="tools-list">
        {catalogItems(catalog).map((item) => (
          <ToolRow
            key={item.id}
            item={item}
            on={!here?.off.has(item.id)}
            disabled={busy || !here || !canManage}
            onToggle={(on) => act(() => setServerPlugin(serverId, item.id, on))}
          />
        ))}
      </ul>
    </div>
  );
}
