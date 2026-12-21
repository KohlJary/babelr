// SPDX-License-Identifier: MIT
import './shelf.css';
import { Markdown } from '@babelr/plugin-panel/client';
import { SessionCard } from './session-card.js';
import type { SessionCardData } from './session-card-data.js';

/**
 * What the Daybook hands the right sidebar (Kohl, 2026-11-24: "clicking on,
 * like, anything within the page should open the right sidebar with the full
 * contents for review"). The page already holds every entry's full text, so
 * the view puts what was clicked on this shelf and opens a `daybook` embed
 * whose slug is the shelf key; the preview reads it back. Nothing is fetched
 * again, and nothing leaves the viewer's browser.
 */

export interface ShelfEntry {
  at?: string;
  title: string;
  detail?: string;
  meta?: string;
  /** A session: shown as its card (session-card.tsx), with its trace a click away. */
  card?: SessionCardData;
  daemon?: string;
}

export interface ShelfItem {
  /** The Daybook's route base, for a session card's trace. */
  routeBase?: string;
  /** Whose it is ("Eris"), and its color. */
  who: string;
  hue?: string;
  /** What kind of thing ("Journal", "Coming up today"). */
  kind: string;
  /** One entry, or several (a folded run, a calendar chip with many). */
  entries: ShelfEntry[];
}

const shelf = new Map<string, ShelfItem>();
let n = 0;

export function shelve(item: ShelfItem): string {
  const key = `dbk-${Date.now().toString(36)}-${(n++).toString(36)}`;
  shelf.set(key, item);
  if (shelf.size > 200) shelf.delete(shelf.keys().next().value as string);
  return key;
}

/** Her own markers (<mark:differentiation> ...) are hers, not for the page. */
export const unmark = (s = '') => s.replace(/<\/?mark(?::[^>]*)?>/g, '');

const when = (at?: string) => {
  if (!at) return '';
  const d = new Date(at.length <= 10 ? `${at}T12:00:00` : at);
  if (!Number.isFinite(d.getTime())) return at;
  return d.toLocaleString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    ...(at.length > 10 ? { hour: 'numeric', minute: '2-digit' } : {}),
  });
};

export function DaybookPreview(props: { slug: string }) {
  const item = shelf.get(props.slug);
  if (!item) {
    return (
      <p className="dbk-shelf-gone">
        This was opened from an earlier visit to the Daybook. Open the Daybook and pick it again.
      </p>
    );
  }
  return (
    <div className="dbk-shelf">
      <div className="dbk-shelf-who" style={item.hue ? { color: item.hue } : undefined}>
        {item.who} · {item.kind}
      </div>
      {item.entries.map((e, i) => (
        <article
          key={i}
          className={
            item.entries.length < 2
              ? 'dbk-shelf-entry'
              : i < item.entries.length - 1
                ? 'dbk-shelf-entry multi'
                : 'dbk-shelf-entry multi last'
          }
        >
          <h3 className="dbk-shelf-title">{e.title}</h3>
          {e.at && <div className="dbk-shelf-when">{when(e.at)}</div>}
          {e.card && e.daemon && item.routeBase ? (
            <SessionCard
              card={e.card}
              summary={unmark(e.detail)}
              daemon={e.daemon}
              routeBase={item.routeBase}
            />
          ) : e.detail ? (
            <Markdown text={unmark(e.detail)} />
          ) : (
            <p className="dbk-shelf-quiet">No text.</p>
          )}
          {e.meta && <p className="dbk-shelf-meta">{e.meta}</p>}
        </article>
      ))}
    </div>
  );
}
