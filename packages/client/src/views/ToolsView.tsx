// SPDX-License-Identifier: MIT
import { useEffect } from 'react';
import { useT } from '../i18n/I18nProvider';
import { catalogItems, type CatalogItem } from '../plugins/catalog';
import { loadPluginCatalog, shownHere, usePluginSettings } from '../plugins/plugin-settings';
import { SlotList } from '../plugins/ToolsSettings';
import type { UIStringKey } from '@babelr/shared';
import { getView, type ViewHostContext, type ViewProps } from './registry';
import '../plugins/tools.css';

/**
 * The Tools gallery: every tool in one place, each saying what it is and
 * what it adds, with a way in. Built-in views first, then the plugins
 * (from the catalog, minus those you or this server turned off). A tool
 * whose view needs a server says so in a DM instead of hiding.
 */

// Built-in views that are tools, with what each is for.
const BUILT_IN = ['calendar', 'wiki', 'files', 'friends', 'mentions'] as const;

function OpenButtons({ views, host }: { views: string[]; host: ViewHostContext }) {
  const t = useT();
  const open = views.filter((id) => getView(id)?.isAvailable?.(host));
  if (open.length === 0) return null;
  return (
    <div className="tools-card-actions">
      {open.map((id) => (
        <button
          key={id}
          type="button"
          className="tools-open"
          onClick={() => host.navCtx.openView(id)}
        >
          {t('toolsGallery.open', { name: getView(id)!.label })}
        </button>
      ))}
    </div>
  );
}

/** Where a tool without an open button here is found instead. */
function whereToFind(item: CatalogItem, host: ViewHostContext): UIStringKey | null {
  const has = (kind: string) => item.slots.some((s) => s.kind === kind);
  const views = item.slots.filter((s) => s.kind === 'view');
  if (views.some((v) => getView(v.id)?.isAvailable?.(host))) return null;
  if (has('daemon-section')) return 'toolsGallery.inARoom';
  if (has('panel')) return 'toolsGallery.inSidebar';
  if (views.length) return 'toolsGallery.whenSomething';
  if (has('embed')) return 'toolsGallery.inAMessage';
  return null;
}

function PluginCard({ item, host }: { item: CatalogItem; host: ViewHostContext }) {
  const t = useT();
  const views = item.slots.filter((s) => s.kind === 'view').map((s) => s.id);
  const embed = item.slots.find((s) => s.kind === 'embed');
  const where = whereToFind(item, host);
  return (
    <li className="tools-card">
      <h3 className="tools-card-name">{item.name}</h3>
      {item.description && <p className="tools-description">{item.description}</p>}
      <SlotList slots={item.slots} />
      <OpenButtons views={views} host={host} />
      {where && (
        <p className="tools-elsewhere">{t(where, { kind: embed ? `[[${embed.id}:…]]` : '' })}</p>
      )}
    </li>
  );
}

export function ToolsView({ host }: ViewProps) {
  const t = useT();
  const { catalog } = usePluginSettings();
  useEffect(() => {
    void loadPluginCatalog();
  }, []);
  const serverId = host.selectedServer?.id ?? null;
  const all = catalogItems(catalog);
  const shown = all.filter((p) => shownHere(p.id, serverId));
  const hidden = all.length - shown.length;
  return (
    <div className="tools-gallery">
      <header className="tools-gallery-header">
        <h2>{t('toolsGallery.title')}</h2>
        <button
          type="button"
          className="tools-gallery-close"
          aria-label={t('common.close')}
          onClick={host.closeView}
        >
          ×
        </button>
      </header>
      <p className="tools-gallery-intro">{t('toolsGallery.intro')}</p>

      <h3 className="tools-gallery-section">{t('toolsGallery.builtIn')}</h3>
      <ul className="tools-cards">
        {BUILT_IN.filter((id) => getView(id)).map((id) => (
          <li key={id} className="tools-card">
            <h3 className="tools-card-name">{getView(id)!.label}</h3>
            <p className="tools-description">{t(`toolsGallery.about.${id}`)}</p>
            <OpenButtons views={[id]} host={host} />
          </li>
        ))}
      </ul>

      <h3 className="tools-gallery-section">{t('toolsGallery.plugins')}</h3>
      <ul className="tools-cards">
        {shown.map((item) => (
          <PluginCard key={item.id} item={item} host={host} />
        ))}
      </ul>

      <p className="tools-gallery-foot">
        {hidden > 0 ? t('toolsGallery.hidden', { count: hidden }) : t('toolsGallery.allOn')}{' '}
        <button
          type="button"
          className="tools-link"
          onClick={() => host.navCtx.openView('settings', { tab: 'tools' })}
        >
          {t('toolsGallery.settings')}
        </button>
      </p>
    </div>
  );
}
