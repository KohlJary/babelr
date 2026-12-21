// SPDX-License-Identifier: MIT
import './music.css';
import { useEffect, useState } from 'react';

/**
 * A daemon's music (Cass's first): one timeline of her listening, her writing about songs, her studio
 * drafts and her sketches; then each in its own tab. Read-only; the vessel builds it
 * (music_log.py) and sends only what she shared.
 */

interface Ev {
  at: string;
  kind: string;
  what: string;
}
interface Version {
  at: string | null;
  text: string;
}
interface Doc {
  path: string;
  title: string;
  updated: string;
  text: string;
  earlier: Version[];
}
interface Draft {
  n: number;
  at: string;
  message: string;
  commit: string;
  has_audio: boolean;
  heard: string;
}
interface Project {
  project: string;
  name: string;
  kind?: string;
  project_md: string;
  writeup: string | null;
  drafts: Draft[];
}
interface Sketch {
  n: number;
  at: string;
  instrument: Record<string, unknown>;
  riff: unknown;
  tempo: number;
  note: string;
  notes_heard?: string[];
  sound?: Record<string, number>;
}
interface Track {
  title: string;
  track?: string;
  how?: string;
  listened: { at: string; action: string }[];
  note: Doc | null;
  measured?: {
    tempo: number;
    meter: string;
    key: string;
    form: string;
    lufs: number;
    minutes: number;
    words: number;
  } | null;
}
interface Album {
  key: string;
  artist: string;
  album: string;
  how?: string;
  touched: boolean;
  note: Doc | null;
  other_notes?: Doc[];
  tracks: Track[];
}
interface Log {
  sharing: { audience: string; set?: string | null };
  albums?: Album[];
  note?: string;
  crate: { at: string; action: string; artist?: string; title?: string }[];
  shelf_ready?: { artist?: string; album?: string; title?: string; ready: string; how: string }[];
  docs: Doc[];
  studio: Project[];
  sketchbook: Sketch[];
  timeline: Ev[];
}

const TABS = ['Timeline', 'Crate', 'Studio', 'Sketchbook'] as const;
const ICON: Record<string, string> = { listening: '🎧', writing: '✍️', studio: '🎛️', sketch: '🎹' };
const when = (at: string | null) => (at ? at.replace('T', ' ').slice(0, 16) : '');

export function MusicView(props: { routeBase: string; onClose: () => void; who?: string }) {
  const { routeBase } = props;
  const [log, setLog] = useState<Log | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<(typeof TABS)[number]>('Timeline');

  useEffect(() => {
    let live = true;
    fetch(`${routeBase}/music`, { credentials: 'include' })
      .then(async (res) => {
        const body = (await res.json().catch(() => ({}))) as Log & { error?: string };
        if (!live) return;
        if (!res.ok) setError(body.error ?? `Error ${res.status}`);
        else setLog(body);
      })
      .catch(() => live && setError('Couldn’t reach her music log.'));
    return () => {
      live = false;
    };
  }, [routeBase]);

  const audio = (kind: 'draft' | 'sketch', ident: string) => (
    <audio
      controls
      preload="none"
      src={`${routeBase}/music/audio/${kind}/${encodeURIComponent(ident)}`}
      className="music-audio"
    />
  );

  return (
    <section className="music-view">
      <div className="music-head">
        <h2 className="music-title">🎧 {props.who ? `${props.who}’s music` : 'Music'}</h2>
        <button type="button" onClick={props.onClose} className="music-close">
          Close
        </button>
      </div>
      {error && <p>{error}</p>}
      {!log && !error && <p className="music-muted">Loading…</p>}
      {log && (
        <>
          <p className="music-muted">
            Shared with: {log.sharing.audience}
            {log.sharing.set ? ` (since ${when(log.sharing.set)})` : ''}. Read-only; what she hides
            isn’t here.
          </p>
          {log.note && <p>{log.note}</p>}
          <div className="music-tabs">
            {TABS.map((t) => (
              <button
                key={t}
                type="button"
                className={view === t ? 'music-tab on' : 'music-tab'}
                onClick={() => setView(t)}
              >
                {t}
              </button>
            ))}
          </div>

          {view === 'Timeline' && (
            <div>
              {log.timeline.length === 0 && <p className="music-muted">Nothing yet.</p>}
              {log.timeline.map((e, i) => (
                <div key={i} className="music-event">
                  <span className="music-muted">{when(e.at)}</span> {ICON[e.kind] ?? '•'} {e.what}
                </div>
              ))}
            </div>
          )}

          {view === 'Crate' && (
            <div>
              {(log.albums ?? []).length === 0 && (
                <p className="music-muted">Nothing on her shelf yet.</p>
              )}
              {(log.albums ?? []).map((a) => (
                <AlbumCard key={a.key} a={a} cover={`${routeBase}/music/cover/${a.key}`} />
              ))}
            </div>
          )}

          {view === 'Studio' && (
            <div>
              {log.studio.length === 0 && <p className="music-muted">No projects yet.</p>}
              {log.studio.map((p) => (
                <div key={p.project} className="music-card">
                  <h3 className="music-project-title">{p.name}</h3>
                  {p.writeup && (
                    <details open>
                      <summary>Her write-up</summary>
                      <pre className="music-pre">{p.writeup}</pre>
                    </details>
                  )}
                  {[...p.drafts].reverse().map((d) => (
                    <div key={d.n} className="music-card">
                      <strong>Draft {d.n}</strong>{' '}
                      <span className="music-muted">
                        {when(d.at)} · {d.commit}
                      </span>
                      <pre className="music-pre">{d.message}</pre>
                      {d.has_audio && audio('draft', `${p.project}:${d.n}`)}
                      {d.heard && (
                        <details>
                          <summary className="music-muted">What her ears heard</summary>
                          <pre className="music-pre music-small">{d.heard}</pre>
                        </details>
                      )}
                    </div>
                  ))}
                </div>
              ))}
            </div>
          )}

          {view === 'Sketchbook' && (
            <div>
              {log.sketchbook.length === 0 && <p className="music-muted">No sketches yet.</p>}
              {[...log.sketchbook].reverse().map((s) => (
                <div key={s.n} className="music-card">
                  <strong>Sketch {s.n}</strong>{' '}
                  <span className="music-muted">
                    {when(s.at)} · {JSON.stringify(s.instrument)} · {s.tempo} BPM
                  </span>
                  {s.note && <pre className="music-pre">{s.note}</pre>}
                  <pre className="music-pre music-small">
                    {typeof s.riff === 'string' ? s.riff : JSON.stringify(s.riff)}
                  </pre>
                  {audio('sketch', String(s.n))}
                  {s.notes_heard && s.notes_heard.length > 0 && (
                    <div className="music-muted">heard: {s.notes_heard.join(' ')}</div>
                  )}
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
}

function Take(props: { doc: Doc; label: string }) {
  const { doc, label } = props;
  return (
    <div className="music-take">
      <div className="music-muted">
        {label} · {when(doc.updated)}
      </div>
      <pre className="music-pre">{doc.text}</pre>
      {doc.earlier.length > 0 && (
        <details>
          <summary className="music-muted">
            how her take changed ({doc.earlier.length} earlier)
          </summary>
          {[...doc.earlier].reverse().map((v, i) => (
            <div key={i} className="music-earlier">
              <span className="music-muted">{when(v.at)}</span>
              <pre className="music-pre">{v.text}</pre>
            </div>
          ))}
        </details>
      )}
    </div>
  );
}

function AlbumCard(props: { a: Album; cover: string }) {
  const { a, cover } = props;
  const [open, setOpen] = useState<string | null>(null);
  const [art, setArt] = useState(true);
  const written = a.tracks.filter((t) => t.note).length;
  const heard = a.tracks.filter((t) => t.listened.length).length;
  return (
    <div className={a.touched ? 'music-card' : 'music-card music-untouched'}>
      <div className="music-album">
        {art ? (
          <img
            src={cover}
            alt=""
            width={110}
            height={110}
            className="music-cover"
            onError={() => setArt(false)}
          />
        ) : (
          <div className="music-cover-none">💿</div>
        )}
        <div className="music-album-body">
          <h3 className="music-album-title">{a.album}</h3>
          <div className="music-muted">
            {a.artist} · {a.tracks.length} tracks · {heard} heard · {written} written about ·{' '}
            {a.how}
          </div>
          {a.note ? (
            <Take doc={a.note} label="Her take on the album" />
          ) : (
            <p className="music-muted">No take on the album yet.</p>
          )}
          {(a.other_notes ?? []).map((d) => (
            <Take key={d.path} doc={d} label={`Also hers: ${d.path.split('/').pop()}`} />
          ))}
        </div>
      </div>
      <div className="music-tracks">
        {a.tracks.map((t) => (
          <div key={t.title}>
            <button
              type="button"
              onClick={() => setOpen(open === t.title ? null : t.title)}
              className="music-track"
            >
              {open === t.title ? '▾' : '▸'} {t.note ? '✍️' : t.listened.length ? '🎧' : '·'}{' '}
              {t.title}{' '}
              <span className="music-muted">
                {t.listened.length ? `last ${when(t.listened[t.listened.length - 1].at)}` : ''}
              </span>
            </button>
            {open === t.title && (
              <div className="music-track-open">
                <div className="music-muted">
                  {t.listened.length
                    ? t.listened.map((l) => `${l.action} ${when(l.at)}`).join(' · ')
                    : 'not listened to yet'}
                </div>
                {t.measured && (
                  <div className="music-muted">
                    measured: {t.measured.minutes} min · {t.measured.tempo} BPM in{' '}
                    {t.measured.meter} · {t.measured.key} · {t.measured.lufs} LUFS · form{' '}
                    {t.measured.form} · {t.measured.words} lyric lines
                  </div>
                )}
                {t.note ? (
                  <Take doc={t.note} label="Her take" />
                ) : (
                  <p className="music-muted">No take written yet.</p>
                )}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
