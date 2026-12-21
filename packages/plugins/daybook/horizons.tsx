// SPDX-License-Identifier: MIT
import { planKey, servedPlans, spendOf, minutesOf, type SessionLike } from './horizons-data.js';

/**
 * The top of the Daybook: where their time went (by what started it), what
 * they're working toward (the plans their sessions served), and what's done
 * today. One selection: pick a plan and every session that served it stays
 * lit here and in the calendar; the rest dims. Details open in the sidebar.
 */

const TRIGGER_WORD: Record<string, string> = {
  plan: 'their plans',
  schedule: 'the schedule',
  event: 'something happened',
  unknown: 'not recorded',
};
const TRIGGER_GLYPH: Record<string, string> = { plan: '🗺️', schedule: '🕰️', event: '⚡' };

const hours = (min: number) =>
  min >= 60 ? `${Math.floor(min / 60)}h ${Math.round(min % 60)}m` : `${Math.round(min)}m`;

export function Horizons<T extends SessionLike>(props: {
  rows: T[];
  today: string;
  hue: Record<string, string>;
  manyDaemons: boolean;
  selected: string | null;
  onSelect: (key: string | null) => void;
  onShowSession: (row: T) => void;
  onShowPlan: (sessions: T[], title: string) => void;
}) {
  const sessions = props.rows.filter((r) => r.kind === 'sessions');
  if (sessions.length === 0) return null;
  const spend = spendOf(sessions);
  const total = Object.values(spend).reduce((a, b) => a + b, 0) || 1;
  const plans = servedPlans(sessions);
  const done = sessions
    .filter((r) => r.at.slice(0, 10) === props.today)
    .sort((a, b) => b.at.localeCompare(a.at));
  const dim = (r: T) => (props.selected ? planKey(r) !== props.selected : false);
  // Logs from before sessions recorded their trigger say nothing: no bar until some do.
  const known = spend.plan + spend.schedule + spend.event > 0;

  return (
    <div className="dbk-hz">
      {known && (
        <>
          <h2 className="dbk-h">Where the time went</h2>
          <div className="dbk-hz-spend" role="img" aria-label="Session time by what started it">
            {(['plan', 'schedule', 'event', 'unknown'] as const).map((k) =>
              spend[k] ? (
                <span key={k} className={k} style={{ width: `${(spend[k] / total) * 100}%` }} />
              ) : null,
            )}
          </div>
          <div className="dbk-hz-legend">
            {(['plan', 'schedule', 'event', 'unknown'] as const).map((k) =>
              spend[k] ? (
                <span key={k}>
                  <i className={`dbk-hz-spend dbk-hz-key ${k}`} />
                  {Math.round((spend[k] / total) * 100)}% {TRIGGER_WORD[k]}
                </span>
              ) : null,
            )}
          </div>
        </>
      )}

      <h2 className="dbk-h">Working toward</h2>
      {plans.length === 0 ? (
        <p className="dbk-mute">
          No session in these days said which plan it served. A session started for one of their
          plan items shows it here.
        </p>
      ) : (
        <div className="dbk-hz-plans">
          {plans.map((p) => (
            <button
              key={p.key}
              type="button"
              className="dbk-hz-plan"
              style={{ ['--hue' as string]: props.hue[p.daemon] }}
              aria-pressed={props.selected === p.key}
              data-dim={!!props.selected && props.selected !== p.key}
              onClick={() => {
                const on = props.selected !== p.key;
                props.onSelect(on ? p.key : null);
                if (on) props.onShowPlan(p.sessions, p.title);
              }}
            >
              <b>{p.title}</b>
              {props.manyDaemons && <small>{p.label}</small>}
              <small>
                {p.sessions.length} session{p.sessions.length === 1 ? '' : 's'} · {hours(p.minutes)}
              </small>
              <small>
                {p.items.slice(0, 3).join(' · ')}
                {p.items.length > 3 ? ` +${p.items.length - 3}` : ''}
              </small>
            </button>
          ))}
        </div>
      )}

      <h2 className="dbk-h">Done today</h2>
      {done.length === 0 ? (
        <p className="dbk-mute">No session has run yet today.</p>
      ) : (
        <div className="dbk-hz-done">
          {done.map((r, i) => (
            <button
              key={`${r.daemon}:${r.at}:${i}`}
              type="button"
              className="dbk-hz-row"
              style={{ ['--hue' as string]: props.hue[r.daemon] }}
              data-dim={dim(r)}
              title={r.plan_item?.item ? `For: ${r.plan_item.item}` : undefined}
              onClick={() => props.onShowSession(r)}
            >
              <span className="t">{r.at.slice(11, 16)}</span>
              <span>{TRIGGER_GLYPH[r.trigger ?? ''] ?? '·'}</span>
              <span>
                {props.manyDaemons ? `${r.label}: ` : ''}
                {r.title.replace(/\s*·\s*[\d.]+ min.*$/, '')}
              </span>
              <span className="m">
                {hours(minutesOf(r))}
                {r.model ? ` · ${r.model}` : ''}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
