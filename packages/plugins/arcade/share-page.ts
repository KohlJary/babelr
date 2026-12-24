// SPDX-License-Identifier: MIT
import type { ArcadeMeta } from './sharing.js';

/**
 * What a share link opens: one read-only replay (video, or screen-text frames, with the
 * decision feed on the same clock), for anyone holding the link, embeddable in a blog
 * post. No Babelr app, no login, no other session: the page reads only <token>/meta,
 * <token>/feed, <token>/frames and <token>/video.mp4, which serve what a house member
 * sees. The player is a static script (no inline script, so the page's CSP can say
 * script-src 'self').
 */

const esc = (s: unknown) =>
  String(s ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );

const GAMES: Record<string, string> = {
  df: 'Dwarf Fortress',
  dwarf_fortress: 'Dwarf Fortress',
  nethack: 'NetHack',
  dcss: 'Dungeon Crawl',
  crawl: 'Dungeon Crawl',
  cataclysm: 'Cataclysm: DDA',
  cdda: 'Cataclysm: DDA',
  angband: 'Angband',
};

export function sharePage(meta: ArcadeMeta): string {
  const when = meta.started ? meta.started.slice(0, 16).replace('T', ' ') : '';
  const who = meta.daemon ? meta.daemon[0].toUpperCase() + meta.daemon.slice(1) : '';
  const title = `${who} plays ${GAMES[meta.game?.toLowerCase()] ?? meta.game}`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(title)}</title>
<style>
  :root { color-scheme: dark; --bg:#101015; --card:#191921; --line:#2a2a36; --mute:#9a9aab; --fg:#ececf1;
          --look:#6aa6ff; --act:#5fd39a; --note:#f2c45a; --end:#d78cff; }
  * { box-sizing: border-box; }
  body { margin:0; background:var(--bg); color:var(--fg); font:14px/1.45 -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; }
  header { padding:12px 16px; border-bottom:1px solid var(--line); }
  h1 { margin:0; font-size:16px; }
  .sub { color:var(--mute); font-size:12px; }
  main { display:grid; grid-template-columns: minmax(0,1fr) 340px; gap:12px; padding:12px; height: calc(100vh - 58px); }
  .stage { min-width:0; display:flex; flex-direction:column; gap:8px; }
  video { width:100%; max-height:70vh; background:#000; border-radius:6px; }
  pre.screen { margin:0; padding:8px; background:#000; color:#d8d8d8; border-radius:6px; overflow:auto;
               font:12px/1.2 ui-monospace, Menlo, Consolas, monospace; white-space:pre; min-height:240px; }
  .bar { position:relative; height:14px; background:var(--card); border-radius:7px; cursor:pointer; }
  .bar .fill { position:absolute; inset:0 auto 0 0; background:#33334a; border-radius:7px; }
  .bar .mark { position:absolute; top:2px; width:3px; height:10px; background:var(--act); border-radius:1px; }
  .bar .mark.end { background:var(--end); }
  .controls { display:flex; gap:8px; align-items:center; }
  .controls button { background:var(--card); color:var(--fg); border:1px solid var(--line); border-radius:6px; padding:4px 10px; cursor:pointer; }
  .controls input { flex:1; }
  ol.feed { list-style:none; margin:0; padding:0; overflow:auto; border:1px solid var(--line); border-radius:6px; background:var(--card); }
  ol.feed li { padding:6px 10px; border-bottom:1px solid var(--line); cursor:pointer; border-left:3px solid transparent; }
  ol.feed li.on { background:#262636; }
  ol.feed li.past { opacity:.75; }
  .k { font-size:10px; text-transform:uppercase; letter-spacing:.06em; font-weight:700; margin-right:6px; }
  li.look { border-left-color:var(--look); } li.look .k { color:var(--look); }
  li.act { border-left-color:var(--act); } li.act .k { color:var(--act); }
  li.note { border-left-color:var(--note); } li.note .k { color:var(--note); }
  li.end { border-left-color:var(--end); } li.end .k { color:var(--end); }
  .t { color:var(--mute); font-size:11px; float:right; }
  .flag { color:var(--mute); font-style:italic; }
  .seen { color:var(--mute); font:11px/1.25 ui-monospace, monospace; white-space:pre-wrap; max-height:3.8em; overflow:hidden; }
  @media (max-width: 768px) {
    main { grid-template-columns: 1fr; height:auto; }
    ol.feed { max-height: 50vh; }
  }
</style>
</head>
<body>
<header>
  <h1>${esc(title)}</h1>
  <div class="sub">${esc(when)}${meta.how_it_ended ? ` · ${esc(meta.how_it_ended)}` : ''} · a replay from the house arcade</div>
</header>
<main>
  <section class="stage" id="stage" data-video="${meta.video ? '1' : ''}"></section>
  <ol class="feed" id="feed" aria-label="Decisions"></ol>
</main>
<script src="../share-player.js"></script>
</body>
</html>`;
}

/** The share page's player. Plain browser JS; indexAt is sync.ts's, kept in step by hand. */
export const SHARE_PLAYER_JS = `'use strict';
(function () {
  var token = location.pathname.replace(/\\/+$/, '').split('/').pop();
  var stage = document.getElementById('stage');
  var feedEl = document.getElementById('feed');
  var events = [], frames = [], items = [], marks = [], current = -2;
  var clockFn = function () { return 0; }, seekFn = function () {}, lengthFn = function () { return 0; };

  function indexAt(list, time) {
    if (!list.length || !(time >= list[0].t)) return -1;
    var lo = 0, hi = list.length - 1;
    while (lo < hi) { var mid = (lo + hi + 1) >> 1; if (list[mid].t <= time) lo = mid; else hi = mid - 1; }
    return lo;
  }
  function byClock(list) {
    return list.map(function (x, i) { return { x: x, i: i }; })
      .sort(function (a, b) { return (a.x.t - b.x.t) || (a.i - b.i); })
      .map(function (r) { return r.x; });
  }
  function clock(s) {
    s = Math.max(0, Math.floor(s || 0));
    var m = Math.floor(s / 60), ss = String(s % 60); if (ss.length < 2) ss = '0' + ss;
    return m + ':' + ss;
  }
  function el(tag, cls, text) {
    var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e;
  }
  function describe(e) {
    if (e.kind === 'note') {
      if (e.private) return { text: 'A private note (hers to keep)', flag: true };
      if (e.withheld) return { text: 'A note (its words aren\\'t shared)', flag: true };
      return { text: String(e.text || '') };
    }
    if (e.kind === 'act') {
      var a = e.action || {};
      var what = [a.action, a.keys ? '[' + a.keys + ']' : '', a.label || a.target || ''].filter(Boolean).join(' ');
      return { text: what + (a.why ? ' — ' + a.why : '') };
    }
    if (e.kind === 'end') return { text: e.summary ? String(e.summary) : 'Session over' };
    return { text: 'Looked at the screen', seen: e.seen ? String(e.seen) : '' };
  }
  function renderFeed() {
    feedEl.textContent = '';
    items = events.map(function (e, i) {
      var li = el('li', e.kind);
      li.appendChild(el('span', 't', clock(e.t)));
      li.appendChild(el('span', 'k', e.kind));
      var d = describe(e);
      li.appendChild(el('span', d.flag ? 'flag' : '', d.text));
      if (d.seen) li.appendChild(el('div', 'seen', d.seen));
      li.addEventListener('click', function () { seekFn(e.t); });
      feedEl.appendChild(li);
      return li;
    });
  }
  function renderBar(bar) {
    var len = lengthFn();
    bar.querySelectorAll('.mark').forEach(function (m) { m.remove(); });
    if (!len) return;
    events.forEach(function (e) {
      if (e.kind !== 'act' && e.kind !== 'end') return;
      var m = el('span', 'mark' + (e.kind === 'end' ? ' end' : ''));
      m.style.left = Math.min(100, (e.t / len) * 100) + '%';
      m.title = clock(e.t);
      bar.appendChild(m);
    });
  }
  function tick(bar, fill) {
    var t = clockFn(), i = indexAt(events, t), len = lengthFn();
    if (fill && len) fill.style.width = Math.min(100, (t / len) * 100) + '%';
    if (i !== current) {
      if (items[current]) items[current].classList.remove('on');
      items.forEach(function (li, k) { li.classList.toggle('past', k < i); });
      if (items[i]) {
        items[i].classList.add('on');
        var top = items[i].offsetTop - feedEl.offsetTop;
        if (top < feedEl.scrollTop || top > feedEl.scrollTop + feedEl.clientHeight - 40)
          feedEl.scrollTop = Math.max(0, top - feedEl.clientHeight / 3);
      }
      current = i;
    }
  }
  function getJson(p) { return fetch(token + '/' + p).then(function (r) { return r.ok ? r.json() : {}; }); }

  var video = stage.getAttribute('data-video') === '1';
  getJson('feed').then(function (f) {
    events = byClock(f.events || []);
    renderFeed();
    var bar = el('div', 'bar'), fill = el('span', 'fill');
    bar.appendChild(fill);
    if (video) {
      var v = el('video'); v.controls = true; v.preload = 'metadata'; v.playsInline = true; v.src = token + '/video.mp4';
      stage.appendChild(v); stage.appendChild(bar);
      clockFn = function () { return v.currentTime; };
      seekFn = function (t) { v.currentTime = t; };
      lengthFn = function () { return isFinite(v.duration) && v.duration > 0 ? v.duration : (events.length ? events[events.length - 1].t : 0); };
      v.addEventListener('loadedmetadata', function () { renderBar(bar); });
      v.addEventListener('timeupdate', function () { tick(bar, fill); });
      v.addEventListener('seeked', function () { tick(bar, fill); });
      bar.addEventListener('click', function (ev) {
        var r = bar.getBoundingClientRect(); seekFn(((ev.clientX - r.left) / r.width) * lengthFn());
      });
      renderBar(bar); tick(bar, fill);
      return;
    }
    getJson('frames').then(function (fr) {
      frames = byClock(fr.frames || []);
      var pre = el('pre', 'screen'), controls = el('div', 'controls');
      var btn = el('button', '', 'Play'), range = el('input'), label = el('span', 't', '0:00');
      range.type = 'range'; range.min = '0'; range.step = '0.1';
      controls.appendChild(btn); controls.appendChild(range); controls.appendChild(label);
      stage.appendChild(pre); stage.appendChild(bar); stage.appendChild(controls);
      var t = 0, playing = false, last = 0;
      var len = Math.max(frames.length ? frames[frames.length - 1].t : 0, events.length ? events[events.length - 1].t : 0);
      range.max = String(len);
      clockFn = function () { return t; };
      lengthFn = function () { return len; };
      function show() {
        var i = indexAt(frames, t);
        pre.textContent = i >= 0 ? frames[i].screen : (frames[0] ? frames[0].screen : '');
        range.value = String(t); label.textContent = clock(t) + ' / ' + clock(len);
        tick(bar, fill);
      }
      seekFn = function (s) { t = Math.max(0, Math.min(len, s)); show(); };
      function loop(now) {
        if (!playing) return;
        t += (now - last) / 1000; last = now;
        if (t >= len) { t = len; playing = false; btn.textContent = 'Play'; }
        show();
        if (playing) requestAnimationFrame(loop);
      }
      btn.addEventListener('click', function () {
        playing = !playing; btn.textContent = playing ? 'Pause' : 'Play';
        if (playing) { if (t >= len) t = 0; last = performance.now(); requestAnimationFrame(loop); }
      });
      range.addEventListener('input', function () { seekFn(Number(range.value)); });
      bar.addEventListener('click', function (ev) {
        var r = bar.getBoundingClientRect(); seekFn(((ev.clientX - r.left) / r.width) * len);
      });
      renderBar(bar); show();
    });
  });
})();
`;
