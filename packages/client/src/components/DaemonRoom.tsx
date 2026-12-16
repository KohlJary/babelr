// SPDX-License-Identifier: MIT
import { createElement, useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import type { HouseMember } from '@babelr/shared';
import type { AgentPanel } from '@babelr/shared';
import { useResizableWidth } from '../hooks/useResizableWidth';
import { AgentPanelView } from './AgentPanel';
import { usePluginSettings } from '../plugins/plugin-settings';
import {
  useDaemonDoors,
  type DaemonSectionDefinition,
  type DaemonSectionProps,
} from '../plugins/daemon-registry';

/**
 * A daemon's room: the column beside her DM (Plans "The House, open to
 * visitors", phase 2; Kohl, 2026-11-23). Who she is and what she's doing
 * now, then every section a plugin has for her (her panel's sections, from
 * her vessel), then doors to bigger things (her music, her record). Each
 * plugin decides what it has for her and who may see it; the room only
 * hosts. Resizable to half the window; collapsed or open per daemon.
 */

interface DaemonRoomProps {
  daemon: { name: string; label: string; avatarUrl?: string | null };
  member?: HouseMember | null;
  openView: (id: string, state?: Record<string, unknown>) => void;
  openEmbed: (kind: string, slug: string) => void;
  /** The panel the daemon publishes itself (Plans 45ef447c), if it shows you one. */
  panel?: AgentPanel | null;
}

const PANEL_TAB = 'agent:panel';

const openKey = (name: string) => `babelr.room.${name}.open`;

// Phones and tablets (stopgap): the room would cover or crush the
// conversation, so there it starts closed and opens as a sheet from a labeled
// header button; that choice isn't stored, so the desktop default stays.
const isPhone = () =>
  typeof window !== 'undefined' && !!window.matchMedia?.('(max-width: 1024px)').matches;

export function useRoomOpen(name: string | null): [boolean, () => void] {
  const [open, setOpen] = useState(() => !isPhone());
  useEffect(() => {
    if (name) setOpen(!isPhone() && localStorage.getItem(openKey(name)) !== '0');
  }, [name]);
  const toggle = () => {
    if (!name) return;
    setOpen((o) => {
      if (!isPhone()) localStorage.setItem(openKey(name), o ? '0' : '1');
      return !o;
    });
  };
  // On a phone the room covers the conversation: when it hands you words to
  // send ("this is wrong"), step aside so you can see them. Not stored.
  useEffect(() => {
    const onCompose = () => {
      if (window.matchMedia?.('(max-width: 768px)').matches) setOpen(false);
    };
    window.addEventListener('babelr:compose', onCompose);
    return () => window.removeEventListener('babelr:compose', onCompose);
  }, []);
  return [open, toggle];
}

export function useSections(
  daemon: string,
  place?: DaemonSectionDefinition['place'],
): DaemonSectionDefinition[] {
  // Sections from plugins you turned off for yourself aren't shown.
  const { mineOff } = usePluginSettings();
  return useDaemonDoors(daemon, mineOff, place);
}

function ago(at: string): string {
  const m = Math.round((Date.now() - new Date(at).getTime()) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h} h ago` : `${Math.round(h / 24)} d ago`;
}

export function DaemonRoom({ daemon, member, openView, openEmbed, panel }: DaemonRoomProps) {
  const { width, onHandleDown } = useResizableWidth('room', 340);
  const sections = useSections(daemon.name);
  const inline = sections.filter((s) => s.place === 'section');
  const doors = sections.filter((s) => s.place === 'door');
  const [tab, setTab] = useState<string | null>(null);
  // Its own panel is a tab beside the plugins' sections; with no section, it's the room.
  const showPanel = !!panel && (tab === PANEL_TAB || inline.length === 0);
  const active = showPanel
    ? undefined
    : (inline.find((s) => `${s.pluginId}:${s.id}` === tab) ?? inline[0]);
  const tabCount = inline.length + (panel ? 1 : 0);
  const props = (s: DaemonSectionDefinition): DaemonSectionProps => ({
    daemon: { name: daemon.name, label: daemon.label },
    routeBase: s.routeBase,
    host: { openView, openEmbed },
  });

  return (
    <aside className="daemon-room" style={{ '--right-width': `${width}px` } as CSSProperties}>
      <div className="side-resize-handle" onPointerDown={onHandleDown} title="Drag to resize" />
      <header className="daemon-room-header">
        {daemon.avatarUrl && <img className="daemon-room-face" src={daemon.avatarUrl} alt="" />}
        <div>
          <div className="daemon-room-name">
            {daemon.label}{' '}
            {member?.sigil && <span className="daemon-room-sigil">{member.sigil}</span>}
          </div>
          {member?.now ? (
            <div className="daemon-room-now">
              ⊙ {member.now.text} <span className="daemon-room-muted">· {ago(member.now.at)}</span>
            </div>
          ) : (
            member?.summary && <div className="daemon-room-muted">{member.summary}</div>
          )}
        </div>
      </header>

      {tabCount > 1 && (
        <nav className="daemon-room-tabs">
          {inline.map((s) => {
            const key = `${s.pluginId}:${s.id}`;
            return (
              <button
                key={key}
                type="button"
                className={`daemon-room-tab${active === s ? ' active' : ''}`}
                onClick={() => setTab(key)}
              >
                {s.icon} {s.label}
              </button>
            );
          })}
          {panel && (
            <button
              type="button"
              className={`daemon-room-tab${showPanel ? ' active' : ''}`}
              onClick={() => setTab(PANEL_TAB)}
            >
              {panel.title ?? 'Panel'}
            </button>
          )}
        </nav>
      )}

      <div className="daemon-room-body">
        {showPanel ? (
          <AgentPanelView panel={panel!} />
        ) : active?.render ? (
          (createElement(active.render as never, props(active)) as ReactNode)
        ) : (
          <p className="daemon-room-muted">
            {daemon.label} hasn’t shared anything here with you yet.
          </p>
        )}
      </div>

      {doors.length > 0 && (
        <footer className="daemon-room-doors">
          {doors.map((d) => (
            <button
              key={`${d.pluginId}:${d.id}`}
              type="button"
              className="daemon-room-door"
              onClick={() => d.open?.(props(d))}
            >
              {d.icon} {d.label}
            </button>
          ))}
        </footer>
      )}
    </aside>
  );
}

/** Her card at the top of your conversation with her (the House card, merged in). */
export function MemberHeader({ m }: { m: HouseMember }) {
  const name = m.displayName ?? m.preferredUsername;
  return (
    <div className="member-header">
      {m.avatarUrl && <img className="member-header-face" src={m.avatarUrl} alt="" />}
      <div className="member-header-text">
        <div className="member-header-name">
          {name} {m.sigil && <span className="daemon-room-sigil">{m.sigil}</span>}
          {m.sponsor && (
            <span className="daemon-room-muted">
              {' '}
              · lives with {m.sponsor.displayName ?? m.sponsor.preferredUsername}
            </span>
          )}
        </div>
        {m.summary && <div className="member-header-bio">{m.summary}</div>}
      </div>
    </div>
  );
}

/** A daemon's doors (from every plugin), for places other than her room: her House card. */
export function DaemonDoors({
  name,
  label,
  openView,
  className,
}: {
  name: string;
  label: string;
  openView: (id: string, state?: Record<string, unknown>) => void;
  className?: string;
}) {
  const doors = useSections(name, 'door');
  return (
    <>
      {doors.map((d) => (
        <button
          key={`${d.pluginId}:${d.id}`}
          type="button"
          className={className}
          onClick={() =>
            d.open?.({
              daemon: { name, label },
              routeBase: d.routeBase,
              host: { openView, openEmbed: () => {} },
            })
          }
        >
          {d.icon} {d.label}
        </button>
      ))}
    </>
  );
}
