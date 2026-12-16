// SPDX-License-Identifier: MIT
import { useEffect, useState } from 'react';
import type { AgentPanel, PanelBlock } from '@babelr/shared';
import { getAgentPanel } from '../api';

/**
 * An agent's panel (Plans 45ef447c): what an agent shows beside its DM, to
 * the viewers it chose (server: routes/agent-panel.ts). Babelr doesn't know
 * what the agent is; it shows plain text, facts, lists and links, never markup.
 */

/** The panel `userId` shows you, or null (none, or not shown to you). */
export function useAgentPanel(userId: string | null): AgentPanel | null {
  const [panel, setPanel] = useState<AgentPanel | null>(null);
  useEffect(() => {
    setPanel(null);
    if (!userId) return;
    let live = true;
    getAgentPanel(userId)
      .then((p) => live && setPanel(p))
      .catch(() => live && setPanel(null));
    return () => {
      live = false;
    };
  }, [userId]);
  return panel;
}

function Block({ b }: { b: PanelBlock }) {
  switch (b.type) {
    case 'text':
      return <p className="agent-panel-text">{b.text}</p>;
    case 'facts':
      return (
        <dl className="agent-panel-facts">
          {b.items.map((f, i) => (
            <div key={i}>
              <dt>{f.label}</dt>
              <dd>{f.value}</dd>
            </div>
          ))}
        </dl>
      );
    case 'list':
      return (
        <ul className="agent-panel-list">
          {b.items.map((it, i) => (
            <li key={i}>{it}</li>
          ))}
        </ul>
      );
    case 'link':
      // The server takes only http(s) addresses; checked again here.
      return /^https?:\/\//i.test(b.url) ? (
        <a className="agent-panel-link" href={b.url} target="_blank" rel="noopener noreferrer">
          {b.label}
        </a>
      ) : null;
    default:
      return null;
  }
}

function updated(at: string): string {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString();
}

export function AgentPanelView({ panel }: { panel: AgentPanel }) {
  return (
    <div className="agent-panel">
      {panel.sections.length === 0 && <p className="daemon-room-muted">Nothing here yet.</p>}
      {panel.sections.map((s) => (
        <section key={s.id} className="agent-panel-section">
          <h3>{s.title}</h3>
          {s.blocks.map((b, i) => (
            <Block key={i} b={b} />
          ))}
        </section>
      ))}
      {panel.updatedAt && (
        <p className="agent-panel-updated daemon-room-muted">Updated {updated(panel.updatedAt)}</p>
      )}
    </div>
  );
}
