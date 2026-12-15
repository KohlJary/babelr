// SPDX-License-Identifier: MIT
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useMediaQuery, NARROW } from '../hooks/useMediaQuery';
import { useT } from '../i18n/I18nProvider';

/**
 * The right column is a stack. Each open thing (a view beside the chat, an
 * embed, a thread, the glossary, pins, a daemon's room, the members list) is
 * a slot; opening one puts it on top and shows it, and nothing else closes.
 * With more than one open, tabs above say what's there and pick which shows;
 * closing the shown one shows the one opened before it.
 *
 * At 1024px and below the stack is a sheet (from the right on tablets, from
 * the bottom on phones). A slot marked narrowHidden (the members list beside
 * a channel: ambient, not asked for) stays out of the sheet.
 */
export interface RightSlot {
  id: string;
  /** Whether this slot has something to show now. */
  active: boolean;
  /** Its tab's name. */
  label: string;
  render: () => ReactNode;
  /** The tab's ×. Omit for a slot that closes itself some other way. */
  onClose?: () => void;
  /** Kept out of the narrow sheet (the members list unless asked for). */
  narrowHidden?: boolean;
  /** A wider column while this one shows (a view beside the chat). */
  wide?: boolean;
}

/** The stack's new order, oldest first: what's still open keeps its place;
 *  what just opened goes on top, in the order the slots are declared. */
export function stackOrder(prev: readonly string[], activeIds: readonly string[]): string[] {
  const open = new Set(activeIds);
  const kept = prev.filter((id) => open.has(id));
  const added = activeIds.filter((id) => !kept.includes(id));
  return [...kept, ...added];
}

/** Which slot shows: the one picked, if it's still open, else the top. */
export function shownSlot(order: readonly string[], picked: string | null): string | null {
  if (picked && order.includes(picked)) return picked;
  return order.length ? order[order.length - 1] : null;
}

export function RightColumn({
  slots,
  fallback,
  front,
}: {
  slots: readonly RightSlot[];
  /** What the column holds with nothing open (a daemon's room rail). */
  fallback?: () => ReactNode;
  /** Bring a slot that may already be open to the front: a new seq shows id. */
  front?: { id: string; seq: number };
}) {
  const t = useT();
  const narrow = useMediaQuery(NARROW);
  const visible = slots.filter((s) => s.active && !(narrow && s.narrowHidden));
  const activeIds = visible.map((s) => s.id);
  const key = activeIds.join(' ');
  const [order, setOrder] = useState<string[]>(activeIds);
  const [picked, setPicked] = useState<string | null>(null);
  const prevKey = useRef(key);
  const orderRef = useRef(order);

  useEffect(() => {
    if (prevKey.current === key) return;
    prevKey.current = key;
    const prev = orderRef.current;
    const next = stackOrder(prev, key ? key.split(' ') : []);
    const opened = next.filter((id) => !prev.includes(id));
    orderRef.current = next;
    setOrder(next);
    // Something just opened: it shows.
    if (opened.length) setPicked(opened[opened.length - 1]);
  }, [key]);

  useEffect(() => {
    if (front?.seq) setPicked(front.id);
  }, [front?.id, front?.seq]);

  // The frame something opens, before the effect catches up: order from what's open now.
  const current = stackOrder(order, activeIds);
  const fresh = current.filter((id) => !order.includes(id));
  const shownId = fresh.length ? fresh[fresh.length - 1] : shownSlot(current, picked);
  const shown = visible.find((s) => s.id === shownId) ?? null;
  if (!shown) return fallback ? <>{fallback()}</> : null;
  const byId = new Map(visible.map((s) => [s.id, s]));
  const tabs = [...current].reverse().map((id) => byId.get(id)!);

  return (
    <div
      className={`right-stack${shown.wide ? ' right-stack-wide' : ''}${
        tabs.length > 1 ? ' right-stack-tabbed' : ''
      }`}
      data-shown={shown.id}
    >
      {tabs.length > 1 && (
        <div className="right-stack-tabs" role="tablist" aria-label={t('rightStack.label')}>
          {tabs.map((s) => (
            <span
              key={s.id}
              className={`right-stack-tab${s.id === shown.id ? ' active' : ''}`}
              data-slot={s.id}
            >
              <button
                type="button"
                role="tab"
                aria-selected={s.id === shown.id}
                className="right-stack-tab-pick"
                onClick={() => setPicked(s.id)}
              >
                {s.label}
              </button>
              {s.onClose && (
                <button
                  type="button"
                  className="right-stack-tab-close"
                  aria-label={t('rightStack.close', { name: s.label })}
                  onClick={s.onClose}
                >
                  ×
                </button>
              )}
            </span>
          ))}
        </div>
      )}
      <div className="right-stack-body">{shown.render()}</div>
    </div>
  );
}
