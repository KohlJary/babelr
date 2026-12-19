// SPDX-License-Identifier: MIT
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

  const h = { margin: '.7rem 0 .2rem', fontSize: '.78rem', letterSpacing: '.06em', opacity: 0.75 };
  return (
    <div className="dbk-card">
      <div style={h}>WHY NOW</div>
      <div>{whyWords(card)}</div>
      {driveWords(card.drive) && <div style={{ opacity: 0.85 }}>{driveWords(card.drive)}</div>}
      {card.focus && <div style={{ opacity: 0.75 }}>Focus: {card.focus}</div>}

      <div style={h}>WHAT SHE DID</div>
      {card.did?.length ? (
        <div>{card.did.map(didWords).join(' · ')}</div>
      ) : (
        <div style={{ opacity: 0.7 }}>No tools; she thought it through.</div>
      )}

      {!!card.made?.length && (
        <>
          <div style={h}>WHAT SHE MADE</div>
          <ul style={{ margin: 0, paddingLeft: '1.1rem' }}>
            {card.made.map((m, i) => (
              <li key={i}>{madeWords(m)}</li>
            ))}
          </ul>
        </>
      )}

      <div style={h}>HOW IT ENDED</div>
      <div>{endedWords(card.ended)}</div>
      {props.summary ? <Markdown text={props.summary} /> : null}

      {card.trace && card.session_id ? (
        rows === null ? (
          <button type="button" className="dbk-trace-open" onClick={open} disabled={loading}>
            {loading ? 'Opening…' : 'Open every step (the turn trace)'}
          </button>
        ) : (
          <div className="dbk-trace">
            <div style={h}>
              EVERY STEP{level === 'ids' ? ' · her words aren’t shown, at her choice' : ''}
            </div>
            {access && level !== 'exists' && <div style={{ opacity: 0.75 }}>{access}</div>}
            {why.map((w) => (
              <div key={w} style={{ opacity: 0.75, fontSize: '.85rem' }}>
                {w}
              </div>
            ))}
            {level === 'exists' ? (
              <div style={{ opacity: 0.75 }}>{SEALED_WORDS}</div>
            ) : (
              rows.length === 0 && <div style={{ opacity: 0.7 }}>No steps recorded.</div>
            )}
            {rows.map((r) => (
              <div key={r.n} style={{ marginBottom: '.5rem' }}>
                <div style={{ opacity: 0.6, fontSize: '.8rem' }}>step {r.n}</div>
                {r.text && <div style={{ whiteSpace: 'pre-wrap' }}>{r.text}</div>}
                {r.withheld !== null && (
                  <div style={{ opacity: 0.7 }}>
                    ({r.withheld} characters of her words, {r.withheldWhy ?? 'not shown'})
                  </div>
                )}
                {r.calls.map((c, j) => (
                  <div key={j} style={{ fontSize: '.88rem' }}>
                    → {c.name.replace(/_/g, ' ')}
                    {c.error ? ' (failed)' : ''}
                    {c.result ? <span style={{ opacity: 0.7 }}> · {c.result}</span> : null}
                  </div>
                ))}
              </div>
            ))}
          </div>
        )
      ) : (
        <div style={{ opacity: 0.6, fontSize: '.82rem', marginTop: '.6rem' }}>
          {card.trace_level === 'no'
            ? 'She keeps her step-by-step to herself.'
            : 'Her step-by-step isn’t open yet; that’s her call.'}
        </div>
      )}
      {err && <div style={{ color: 'var(--danger, #e66)' }}>{err}</div>}
    </div>
  );
}
