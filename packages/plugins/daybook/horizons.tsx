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

export const HZ_STYLE = `
.dbk-hz-spend{display:flex;height:.6rem;border-radius:999px;overflow:hidden;background:rgba(148,163,184,.15);margin:.2rem 0 .35rem}
.dbk-hz-spend span{display:block;height:100%}
.dbk-hz-spend .plan{background:#a78bfa}.dbk-hz-spend .schedule{background:#38bdf8}.dbk-hz-spend .event{background:#fbbf24}.dbk-hz-spend .unknown{background:rgba(148,163,184,.4)}
.dbk-hz-legend{display:flex;flex-wrap:wrap;gap:.8rem;font-size:.75rem;color:var(--text-secondary,#94a3b8);margin-bottom:.8rem}
.dbk-hz-legend i{display:inline-block;width:.6rem;height:.6rem;border-radius:2px;margin-right:.3rem;vertical-align:-1px}
.dbk-hz-plans{display:grid;grid-template-columns:repeat(auto-fill,minmax(14rem,1fr));gap:.6rem;margin-bottom:1rem}
.dbk-hz-plan{text-align:left;padding:.7rem .8rem;border-radius:10px;border:1px solid rgba(148,163,184,.25);border-left:4px solid var(--hue,#a78bfa);background:rgba(148,163,184,.06);color:inherit;font:inherit;cursor:pointer}
.dbk-hz-plan[aria-pressed=true]{outline:2px solid var(--hue,#a78bfa)}
.dbk-hz-plan[data-dim=true]{opacity:.4}
.dbk-hz-plan b{display:block;font-size:.95rem;margin-bottom:.2rem}
.dbk-hz-plan small{display:block;color:var(--text-secondary,#94a3b8);font-size:.75rem}
.dbk-hz-done{display:flex;flex-direction:column;gap:.25rem;margin-bottom:1rem}
.dbk-hz-row{display:flex;gap:.5rem;align-items:baseline;text-align:left;padding:.3rem .5rem;border:none;border-radius:6px;border-left:3px solid var(--hue,#a78bfa);background:rgba(148,163,184,.06);color:inherit;font:inherit;font-size:.85rem;cursor:pointer}
.dbk-hz-row[data-dim=true]{opacity:.35}
.dbk-hz-row .t{color:var(--text-secondary,#94a3b8);font-variant-numeric:tabular-nums}
.dbk-hz-row .m{margin-left:auto;color:var(--text-secondary,#94a3b8);font-size:.75rem}
`;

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
                  <i className={`dbk-hz-spend ${k}`} style={{ display: 'inline-block' }} />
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
