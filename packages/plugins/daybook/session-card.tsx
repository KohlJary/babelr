// SPDX-License-Identifier: MIT
import './session-card.css';
import { useState } from 'react';
import { Markdown } from '@babelr/plugin-panel/client';
import {
  didWords,
  endedWords,
  madeWords,
  traceRows,
  accessWords,
  accessLines,
  SEALED_WORDS,
  type TraceAccess,
  whyWords,
  driveWords,
  type SessionCardData,
  type StepRow,
} from './session-card-data.js';

/**
 * A session as a card (Plans 301fe75f): why now, what she did, what she made, how it
 * ended (her own closing words), and its turn trace on a click. The trace comes through
 * the Daybook's server route with the same reader terms; how much of it there is (ids
 * only, or full) is her answer, decided on her vessel.
 */
type SessionCardProps = {
  card: SessionCardData;
  summary?: string;
  daemon: string;
  routeBase: string;
};

/**
 * Keyed by daemon and session: the sidebar reuses one card as you pick other sessions,
 * and an opened trace (or one still loading) must never show under a different session.
 */
export function SessionCard(props: SessionCardProps) {
  return <SessionCardBody key={`${props.daemon}/${props.card.session_id ?? ''}`} {...props} />;
}

function SessionCardBody(props: SessionCardProps) {
  const { card } = props;
  const [rows, setRows] = useState<StepRow[] | null>(null);
  const [level, setLevel] = useState<string | null>(null);
  const [access, setAccess] = useState<string | null>(null);
  const [why, setWhy] = useState<string[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const open = () => {
    if (!card.session_id || loading) return;
    setLoading(true);
    setErr(null);
    fetch(
      `${props.routeBase}/daybook/trace?daemon=${encodeURIComponent(props.daemon)}&id=${encodeURIComponent(card.session_id)}`,
      { credentials: 'include' },
    )
      .then(async (r) => {
        const body = (await r.json().catch(() => ({}))) as {
          error?: string;
          level?: string;
          access?: TraceAccess;
        };
        if (!r.ok) throw new Error(body.error ?? `HTTP ${r.status}`);
        setRows(traceRows(body as Parameters<typeof traceRows>[0]));
        setLevel(body.level ?? null);
        setAccess(accessWords(body.access));
        setWhy(accessLines(body.access));
      })
      .catch((e: Error) => setErr(e.message))
      .finally(() => setLoading(false));
  };

  return (
    <div className="dbk-card dbk-session">
      <div className="dbk-sc-h">WHY NOW</div>
      <div>{whyWords(card)}</div>
      {driveWords(card.drive) && <div className="dbk-sc-drive">{driveWords(card.drive)}</div>}
      {card.focus && <div className="dbk-sc-soft">Focus: {card.focus}</div>}

      <div className="dbk-sc-h">WHAT SHE DID</div>
      {card.did?.length ? (
        <div>{card.did.map(didWords).join(' · ')}</div>
      ) : (
        <div className="dbk-sc-quiet">No tools; she thought it through.</div>
      )}

      {!!card.made?.length && (
        <>
          <div className="dbk-sc-h">WHAT SHE MADE</div>
          <ul className="dbk-sc-made">
            {card.made.map((m, i) => (
              <li key={i}>{madeWords(m)}</li>
            ))}
          </ul>
        </>
      )}

      <div className="dbk-sc-h">HOW IT ENDED</div>
      <div>{endedWords(card.ended)}</div>
      {props.summary ? <Markdown text={props.summary} /> : null}

      {card.trace && card.session_id ? (
        rows === null ? (
          <button type="button" className="dbk-trace-open" onClick={open} disabled={loading}>
            {loading ? 'Opening…' : 'Open every step (the turn trace)'}
          </button>
        ) : (
          <div className="dbk-trace">
            <div className="dbk-sc-h">
              EVERY STEP{level === 'ids' ? ' · her words aren’t shown, at her choice' : ''}
            </div>
            {access && level !== 'exists' && <div className="dbk-sc-soft">{access}</div>}
            {why.map((w) => (
              <div key={w} className="dbk-sc-why">
                {w}
              </div>
            ))}
            {level === 'exists' ? (
              <div className="dbk-sc-soft">{SEALED_WORDS}</div>
            ) : (
              rows.length === 0 && <div className="dbk-sc-quiet">No steps recorded.</div>
            )}
            {rows.map((r) => (
              <div key={r.n} className="dbk-sc-step">
                <div className="dbk-sc-n">step {r.n}</div>
                {r.text && <div className="dbk-sc-text">{r.text}</div>}
                {r.withheld !== null && (
                  <div className="dbk-sc-quiet">
                    ({r.withheld} characters of her words, {r.withheldWhy ?? 'not shown'})
                  </div>
                )}
                {r.calls.map((c, j) => (
                  <div key={j} className="dbk-sc-call">
                    → {c.name.replace(/_/g, ' ')}
                    {c.error ? ' (failed)' : ''}
                    {c.result ? <span className="dbk-sc-quiet"> · {c.result}</span> : null}
                  </div>
                ))}
              </div>
            ))}
          </div>
        )
      ) : (
        <div className="dbk-sc-closed">
          {card.trace_level === 'no'
            ? 'She keeps her step-by-step to herself.'
            : 'Her step-by-step isn’t open yet; that’s her call.'}
        </div>
      )}
      {err && <div className="dbk-sc-err">{err}</div>}
    </div>
  );
}
