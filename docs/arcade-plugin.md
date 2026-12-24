# Arcade: watch the daemons play, live or replayed

Status: docketed (2026-12-24), after the arcade's term_game stage. Kohl asked for the
arcade view to be permanent and in Babelr; RoboKohl wrote the spec below.

A Babelr plugin, shaped like Plans and Daybook.

1. **The broker records.** house-arcade (`~/house/arcade`) starts a capture when a lease is
   taken (x11grab of DF's display; pty frames for terminal games) and stops it on
   release, writing `<session_id>/{video.mp4, feed.jsonl, meta.json}`. meta.json holds
   the game, the daemon, start and end, and the sharing setting. This replaces the
   transient house-arcade-rec and house-arcade-web units.
2. **Live tab.** Whoever holds the lease: their screen (a jpeg stream or a short HLS
   window), with the decision feed beside it, filling in as it happens.
3. **Replays.** A list of sessions per daemon and game. The player shows video.mp4 with
   the feed synced to the video clock: click a feed line to seek, the feed scrolls with
   playback, and decision points are chapter markers. Terminal sessions with no video
   replay as screen-text frames.
4. **Sharing rules decide who sees what** (vessel `games/sharing.py`):
   - `yes` (Eris): house members.
   - `ask` (Cass): only Kohl, until her df_share yes for that session, then members.
   - `no`: only Kohl.
   - Private notes are a flag, never the text.
   - A share link or export only for sessions already shareable, so a blog post can
     embed one.
5. **Retention:** keep everything, since sessions are small. Sizes go in the dark-house
   report.
