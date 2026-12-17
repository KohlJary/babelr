// SPDX-License-Identifier: MIT
import { useEffect, useMemo, useRef, type CSSProperties } from 'react';
import type { SessionCardData } from './session-card-data.js';

/**
 * The Daybook as a calendar (Kohl, 2026-11-24: "I was kind of thinking a
 * calendar view type thing not just a list of events").
 *
 * Week: the seven days ending on the chosen one (today on the right), an hour
 * grid, one column a day, one lane a daemon. A session is a block
 * as long as it ran ("· N min" in its title); everything else that day (a
 * journal, a dream, self-model shifts) is a chip, one per daemon per hour, so a
 * flood of a hundred observations is one chip. Today's column carries what's
 * coming up, dashed. Month: a grid of days with a bar per daemon. Times are the
 * records' own wall-clock times, read from the string, never re-zoned.
 */

/** A session row also carries its card's fields (did, made, ended...). */
export interface CalRow extends SessionCardData {
  at: string;
  kind: string;
  title: string;
  detail?: string;
  source?: string;
  daemon: string;
  label: string;
  trigger?: string | null;
  model?: string | null;
  plan_item?: { plan?: string | null; plan_title?: string | null; item?: string | null } | null;
}
export interface CalUp {
  name: string;
  phase: string;
  starts_hour?: number | null;
  minutes?: number | null;
  daemon: string;
  label: string;
}

// Room to read (Kohl, 2026-11-24: "use more vertical space on the cal items").
export const HOUR_PX = 64;
// Tall enough for the time and a line of title (Kohl, 2026-11-25: short
// sessions read as a dotted line).
const MIN_BLOCK_PX = 40;
/** The activity rail down each lane's right edge, so nothing sits on a block. */
export const RAIL_PX = 8;

export const isoDay = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const asDate = (d: string) => new Date(`${d}T12:00:00`);
export const addDays = (d: string, n: number) => {
  const x = asDate(d);
  x.setDate(x.getDate() + n);
  return isoDay(x);
};
/** Monday of the week holding `d`. */
export const weekStart = (d: string) => {
  const x = asDate(d);
  return addDays(d, -((x.getDay() + 6) % 7));
};
export const minuteOfDay = (at: string) => {
  const h = Number(at.slice(11, 13));
  const m = Number(at.slice(14, 16));
  return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : 0;
};
export const sessionMinutes = (r: { title: string }) =>
  Number(/([\d.]+) min/.exec(r.title)?.[1] ?? 0);

export type Placed =
  | {
      type: 'block';
      top: number;
      height: number;
      lane: number;
      /** Side by side within the lane when sessions overlap: column `sub` of `subs`. */
      sub: number;
      subs: number;
      rows: CalRow[];
    }
  | { type: 'rail'; top: number; lane: number; rows: CalRow[] };

/**
 * A day's rows placed on the grid: sessions as blocks (overlapping ones side by
 * side in their lane), everything else as one rail mark per daemon per hour.
 */
export function place(rows: CalRow[], lanes: string[]): Placed[] {
  const out: Placed[] = [];
  const rail = new Map<string, CalRow[]>();
  const blocks: Extract<Placed, { type: 'block' }>[] = [];
  for (const r of rows) {
    const lane = Math.max(0, lanes.indexOf(r.daemon));
    const min = minuteOfDay(r.at);
    if (r.kind === 'sessions') {
      blocks.push({
        type: 'block',
        top: (min / 60) * HOUR_PX,
        height: Math.max(MIN_BLOCK_PX, (sessionMinutes(r) / 60) * HOUR_PX),
        lane,
        sub: 0,
        subs: 1,
        rows: [r],
      });
    } else {
      const k = `${lane}:${Math.floor(min / 60)}`;
      rail.set(k, [...(rail.get(k) ?? []), r]);
    }
  }
  // Overlaps: per lane, a run of blocks that touch shares columns.
  for (let lane = 0; lane < Math.max(1, lanes.length); lane++) {
    const mine = blocks.filter((b) => b.lane === lane).sort((a, b) => a.top - b.top);
    let cluster: typeof mine = [];
    let ends: number[] = [];
    let clusterEnd = -1;
    const close = () => {
      for (const b of cluster) b.subs = ends.length;
      cluster = [];
      ends = [];
    };
    for (const b of mine) {
      if (b.top >= clusterEnd) close();
      let col = ends.findIndex((e) => e <= b.top);
      if (col < 0) {
        col = ends.length;
        ends.push(0);
      }
      ends[col] = b.top + b.height;
      b.sub = col;
      cluster.push(b);
      clusterEnd = Math.max(clusterEnd, b.top + b.height);
    }
    close();
  }
  out.push(...blocks);
  for (const [k, rs] of rail) {
    const [lane, hour] = k.split(':').map(Number);
    out.push({ type: 'rail', top: hour * HOUR_PX, lane, rows: rs });
  }
  return out;
}

/** "a journal, 12 self-model changes": what a rail mark holds, in words. */
export function railLabel(rows: CalRow[], words: Record<string, string>) {
  const n = new Map<string, number>();
  for (const r of rows) n.set(r.kind, (n.get(r.kind) ?? 0) + 1);
  return [...n].map(([k, c]) => `${c} × ${words[k] ?? k}`).join(', ');
}

/** How dark a rail mark is: one thing is faint, dozens are solid. */
export const railStrength = (count: number) => Math.min(1, 0.25 + Math.log2(count + 1) / 7);

/** "📓 🌙 🪞12": one icon per kind, with a count past one. */
export function chipLabel(rows: CalRow[], icons: Record<string, string>) {
  const n = new Map<string, number>();
  for (const r of rows) n.set(r.kind, (n.get(r.kind) ?? 0) + 1);
  return [...n].map(([k, c]) => `${icons[k] ?? '•'}${c > 1 ? c : ''}`).join(' ');
}

export const CAL_STYLE = `
.dbk-cal-bar{display:flex;align-items:center;gap:.5rem;flex-wrap:wrap;margin-bottom:.8rem}
.dbk-cal-bar .ttl{font-weight:700;margin-right:auto}
.dbk-nav{border:1px solid var(--dbk-line);background:transparent;color:inherit;border-radius:8px;padding:.25rem .6rem;cursor:pointer;font:inherit}
.dbk-nav:disabled{opacity:.35;cursor:default}
.dbk-wk{border:1px solid var(--dbk-line);border-radius:14px;overflow:hidden;background:var(--dbk-bg)}
.dbk-wk-head{position:sticky;top:0;z-index:6;min-width:max-content;display:grid;grid-template-columns:3rem repeat(7,minmax(8rem,1fr));border-bottom:1px solid var(--dbk-line);background:var(--dbk-card)}
.dbk-wk-head div{padding:.45rem .5rem;font-size:.8rem;color:var(--dbk-mute);white-space:nowrap}
.dbk-wk-head div[data-today=true]{color:var(--text-primary,#fff);font-weight:700}
.dbk-wk-head b{font-size:1.05rem;margin-left:.25rem;color:var(--text-primary,#fff)}
.dbk-wk-scroll{max-height:min(48rem,75vh);overflow:auto}
.dbk-wk-grid{min-width:max-content;display:grid;grid-template-columns:3rem repeat(7,minmax(8rem,1fr));position:relative}
.dbk-wk-hours{position:sticky;left:0;z-index:5;background:var(--dbk-bg)}
.dbk-wk-head>div:first-child{position:sticky;left:0;z-index:7;background:var(--dbk-card)}
.dbk-wk-hours div{height:${HOUR_PX}px;font-size:.7rem;color:var(--dbk-mute);text-align:right;padding-right:.35rem;transform:translateY(-.45rem)}
.dbk-wk-col{position:relative;border-left:1px solid var(--dbk-line);
  background:repeating-linear-gradient(to bottom,transparent 0,transparent ${HOUR_PX - 1}px,var(--dbk-line) ${HOUR_PX - 1}px,var(--dbk-line) ${HOUR_PX}px)}
.dbk-wk-col[data-today=true]{background-color:color-mix(in srgb,var(--h0,#f472b6) 6%,transparent)}
.dbk-wk-col[data-out=true]{opacity:.4}
.dbk-blk{position:absolute;border-radius:6px;padding:.2rem .4rem;font-size:.78rem;line-height:1.25;overflow:hidden;white-space:normal;cursor:pointer;display:flex;flex-direction:column;align-items:flex-start;text-align:left;font-family:inherit;
  color:#111;background:color-mix(in srgb,var(--hue) 85%,transparent);border:1px solid var(--hue);box-shadow:0 2px 8px -4px var(--hue)}
.dbk-blk:hover,.dbk-rail:hover{filter:brightness(1.12);z-index:3}
.dbk-blk[aria-pressed=true],.dbk-rail[aria-pressed=true]{outline:2px solid var(--text-primary,#fff);z-index:4}
.dbk-blk[data-dim=true],.dbk-rail[data-dim=true]{opacity:.25}
.dbk-rail{position:absolute;border-radius:3px;padding:0;border:none;cursor:pointer;z-index:2;
  background:color-mix(in srgb,var(--hue) calc(var(--strength,.5) * 100%),transparent)}
.dbk-legend{display:flex;flex-wrap:wrap;gap:.4rem 1rem;padding:.55rem .8rem;border-top:1px solid var(--dbk-line);font-size:.75rem;color:var(--dbk-mute)}
.dbk-legend .sw{display:inline-block;width:.75rem;height:.75rem;border-radius:3px;margin-right:.3rem;vertical-align:-2px;background:var(--dbk-mute)}
.dbk-legend .sw.blk{background:color-mix(in srgb,var(--h0,#f472b6) 85%,transparent)}
.dbk-legend .sw.up{background:transparent;border:1px dashed var(--h0,#f472b6)}
.dbk-legend .sw.rail{width:.35rem;background:var(--h0,#f472b6)}
.dbk-blk .bt{font-size:.68rem;opacity:.75}
.dbk-blk .bn{overflow:hidden;text-overflow:ellipsis;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical}
.dbk-up-blk{position:absolute;border-radius:6px;padding:.2rem .4rem;font-size:.78rem;line-height:1.25;border:1px dashed var(--hue);color:var(--hue);background:transparent;overflow:hidden}
.dbk-now{position:absolute;left:0;right:0;height:2px;background:#ef4444;z-index:5}
.dbk-now::before{content:"";position:absolute;left:-4px;top:-3px;width:8px;height:8px;border-radius:50%;background:#ef4444}
.dbk-mo{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:4px}
.dbk-mo-h{font-size:.72rem;color:var(--dbk-mute);text-align:center;padding-bottom:.2rem}
.dbk-mo-d{min-height:5.2rem;border-radius:10px;background:var(--dbk-card);border:1px solid var(--dbk-line);padding:.35rem .4rem;text-align:left;cursor:pointer;color:inherit;font:inherit;display:flex;flex-direction:column;gap:.25rem}
.dbk-mo-d[data-other=true]{opacity:.35}
.dbk-mo-d[data-today=true]{border-color:var(--text-primary,#fff)}
.dbk-mo-d .n{font-size:.8rem;font-weight:700}
.dbk-mo-bar{height:6px;border-radius:3px;background:var(--hue)}
.dbk-mo-d .ic{font-size:.72rem;color:var(--dbk-mute);line-height:1.3}
.dbk-sel{margin-top:1rem;border:1px solid var(--dbk-line);border-radius:14px;padding:.9rem 1rem;background:var(--dbk-card)}
@media (max-width:640px){.dbk-mo-d{min-height:3.6rem}.dbk-mo-d .ic{display:none}}
`;

const DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export function WeekView(props: {
  start: string;
  today: string;
  earliest: string;
  byDay: Map<string, CalRow[]>;
  lanes: string[];
  hue: Record<string, string>;
  icons: Record<string, string>;
  comingUp: CalUp[];
  selected: CalRow[] | null;
  onSelect: (rows: CalRow[]) => void;
  /** With a plan selected: which rows served it (the rest dim). */
  lit?: (row: CalRow) => boolean;
  /** A session's colour (its plan's, when it served one); default its daemon's. */
  hueOf?: (row: CalRow) => string | undefined;
  /** Kind names for the rail's words and the legend. */
  words?: Record<string, string>;
  /** Colours the legend names (daemons, plans). */
  legend?: { hue: string; label: string }[];
}) {
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Open on the morning, not midnight, and on the latest day (a phone shows three).
    const s = scroller.current;
    if (s) {
      s.scrollTop = HOUR_PX * 6.5;
      s.scrollLeft = s.scrollWidth;
    }
  }, [props.start]);
  const days = useMemo(
    () => Array.from({ length: 7 }, (_, i) => addDays(props.start, i)),
    [props.start],
  );
  const n = Math.max(1, props.lanes.length);
  // A lane's blocks leave its right edge to the activity rail.
  const blockStyle = (lane: number, sub: number, subs: number) => ({
    left: `calc(${((lane + sub / subs) / n) * 100}% + 2px)`,
    width: `calc(${100 / n / subs}% - ${4 + RAIL_PX / subs}px)`,
  });
  const railStyle = (lane: number) => ({
    left: `calc(${((lane + 1) / n) * 100}% - ${RAIL_PX + 1}px)`,
    width: `${RAIL_PX}px`,
  });
  const words = props.words ?? {};
  const now = new Date();
  const nowTop = ((now.getHours() * 60 + now.getMinutes()) / 60) * HOUR_PX;

  return (
    <div className="dbk-wk">
      <div className="dbk-wk-scroll" ref={scroller}>
        <div className="dbk-wk-head">
          <div />
          {days.map((d) => (
            <div key={d} data-today={d === props.today}>
              {DOW[(new Date(`${d}T12:00:00`).getDay() + 6) % 7]}
              <b>{Number(d.slice(8))}</b>
            </div>
          ))}
        </div>
        <div className="dbk-wk-grid" style={{ height: HOUR_PX * 24 }}>
          <div className="dbk-wk-hours">
            {Array.from({ length: 24 }, (_, h) => (
              <div key={h}>{h === 0 ? '' : `${h}:00`}</div>
            ))}
          </div>
          {days.map((d) => (
            <div
              key={d}
              className="dbk-wk-col"
              data-today={d === props.today}
              data-out={d > props.today || d < props.earliest}
            >
              {place(props.byDay.get(d) ?? [], props.lanes).map((p, i) => {
                const r = p.rows[0];
                const pressed = !!props.selected && props.selected[0] === r;
                const dim = props.lit ? !p.rows.some(props.lit) : undefined;
                if (p.type === 'block') {
                  const style = {
                    '--hue': props.hueOf?.(r) ?? props.hue[r.daemon],
                    top: p.top,
                    height: p.height,
                    ...blockStyle(p.lane, p.sub, p.subs),
                  } as unknown as CSSProperties;
                  return (
                    <button
                      key={i}
                      type="button"
                      className="dbk-blk"
                      style={style}
                      aria-pressed={pressed}
                      data-dim={dim}
                      title={`${r.label} · ${r.at.slice(11, 16)} · ${r.title}${r.plan_item?.item ? ` · for ${r.plan_item.item}` : ''}`}
                      onClick={() => props.onSelect(p.rows)}
                    >
                      <span className="bt">{r.at.slice(11, 16)}</span>
                      <span className="bn">{r.title.replace(/\s*·\s*[\d.]+ min.*$/, '')}</span>
                    </button>
                  );
                }
                const style = {
                  '--hue': props.hue[r.daemon],
                  '--strength': railStrength(p.rows.length),
                  top: p.top + 2,
                  height: HOUR_PX - 4,
                  ...railStyle(p.lane),
                } as unknown as CSSProperties;
                const said = railLabel(p.rows, words);
                return (
                  <button
                    key={i}
                    type="button"
                    className="dbk-rail"
                    style={style}
                    aria-pressed={pressed}
                    data-dim={dim}
                    aria-label={`${r.label}, ${r.at.slice(11, 13)}:00: ${said}`}
                    title={`${r.label} · ${r.at.slice(11, 13)}:00 · ${said}`}
                    onClick={() => props.onSelect(p.rows)}
                  />
                );
              })}
              {d === props.today &&
                props.comingUp
                  .filter((c) => c.starts_hour != null && c.starts_hour * 60 > now.getHours() * 60)
                  .map((c, i, all) => {
                    // Several starting in the same hour, one daemon: side by side, not on top.
                    const same = all.filter(
                      (o) => o.daemon === c.daemon && o.starts_hour === c.starts_hour,
                    );
                    const k = same.indexOf(c);
                    const lane = Math.max(0, props.lanes.indexOf(c.daemon));
                    return (
                      <div
                        key={`up${i}`}
                        className="dbk-up-blk"
                        title={`Coming up · ${c.label} · ${c.name}`}
                        style={
                          {
                            '--hue': props.hue[c.daemon],
                            top: (c.starts_hour as number) * HOUR_PX,
                            height: Math.max(MIN_BLOCK_PX, ((c.minutes ?? 30) / 60) * HOUR_PX),
                            left: `calc(${((lane + k / same.length) / n) * 100}% + 2px)`,
                            width: `calc(${100 / n / same.length}% - 4px)`,
                          } as CSSProperties
                        }
                      >
                        {c.name}
                      </div>
                    );
                  })}
              {d === props.today && <div className="dbk-now" style={{ top: nowTop }} />}
            </div>
          ))}
        </div>
      </div>
      <div className="dbk-legend">
        <span>
          <i className="sw blk" /> a session, as long as it ran
        </span>
        <span>
          <i className="sw up" /> coming up today
        </span>
        <span>
          <i className="sw rail" /> everything else that hour (journals, dreams, self-model, the
          record): darker is more; hover for what
        </span>
        {(props.legend ?? []).map((l) => (
          <span key={l.label}>
            <i className="sw" style={{ background: l.hue }} /> {l.label}
          </span>
        ))}
      </div>
    </div>
  );
}

export function MonthView(props: {
  anchor: string;
  today: string;
  earliest: string;
  byDay: Map<string, CalRow[]>;
  lanes: string[];
  labels: Record<string, string>;
  hue: Record<string, string>;
  icons: Record<string, string>;
  onPick: (day: string) => void;
}) {
  const month = props.anchor.slice(0, 7);
  const first = weekStart(`${month}-01`);
  const cells = Array.from({ length: 42 }, (_, i) => addDays(first, i));
  const weeks = cells[35].slice(0, 7) === month ? 6 : 5;
  const peak = Math.max(
    1,
    ...cells.flatMap((d) =>
      props.lanes.map((l) => (props.byDay.get(d) ?? []).filter((r) => r.daemon === l).length),
    ),
  );
  return (
    <div className="dbk-mo">
      {DOW.map((d) => (
        <div key={d} className="dbk-mo-h">
          {d}
        </div>
      ))}
      {cells.slice(0, weeks * 7).map((d) => {
        const rows = props.byDay.get(d) ?? [];
        const kinds = [...new Set(rows.map((r) => r.kind))];
        return (
          <button
            key={d}
            type="button"
            className="dbk-mo-d"
            data-other={d.slice(0, 7) !== month || d > props.today || d < props.earliest}
            data-today={d === props.today}
            onClick={() => props.onPick(d)}
            title={props.lanes
              .map((l) => `${props.labels[l] ?? l}: ${rows.filter((r) => r.daemon === l).length}`)
              .join(' · ')}
          >
            <span className="n">{Number(d.slice(8))}</span>
            {props.lanes.map((l) => {
              const c = rows.filter((r) => r.daemon === l).length;
              return c ? (
                <span
                  key={l}
                  className="dbk-mo-bar"
                  style={
                    {
                      '--hue': props.hue[l],
                      width: `${Math.max(12, Math.round((Math.log1p(c) / Math.log1p(peak)) * 100))}%`,
                    } as CSSProperties
                  }
                />
              ) : null;
            })}
            {kinds.length > 0 && (
              <span className="ic">{kinds.map((k) => props.icons[k] ?? '•').join(' ')}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}
