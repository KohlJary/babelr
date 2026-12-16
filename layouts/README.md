# Layouts

Ophanic drawings of Babelr's interface: box-drawing text an LLM can read and write, parsed by
`ophanic parse`. They're the map of the UI. Change the drawing with the code, in the same commit.

- `chat-view.oph`: the chat view as it is (desktop channel, a DM, an open view, the House, phone, a view on a phone).
- Each built-in view, as built (2026-12-16, Plans 2706749d): `house-view`, `calendar-view`, `wiki-view`,
  `files-view`, `tools-view`, `manual-view`, `settings-view`, `server-settings-view`,
  `channel-settings-view`, `friends-view`, `mentions-view`, and `daemon-room` (a daemon's room and an
  agent's own panel beside a DM).
- Each plugin with a UI, every place it shows (a view, a sidebar slot, a room section or door, an
  embed): `plugin-blinds`, `plugin-daybook`, `plugin-deck`, `plugin-music`, `plugin-panel`,
  `plugin-polls`, `plugin-project-management`, `plugin-record`, `plugin-remembers`, `plugin-review`,
  `plugin-room`, and `plugin-plans` (what `plans-jira.oph` doesn't cover). `hello` has no UI.
- `plans-jira.oph` is the Jira-style Plans view (redrawn from jira.tsx 12-16; passes `daedalus oph
  check`). It ends with a one-line `## ◆Name` section per component, which the checker reads
  across the folder.
- `proposals/`: drawn, not built. A proposal moves up when it ships; one that's partly built says what is, at the top.

What drawing them turned up in the code is fixed: Files, Boards, the Room plugin and Mentions say
when a load fails (dc48bd5); Music, Panel and Daybook have a Close, the Manual offers no writes,
and the dead `PanelSidebarSlot` is gone (31772f3); an open file fills the pane on a phone (e37bdc3).

Draw separate boxes (`┌─┐` each); the parser doesn't read shared walls (`├ ┬ ┴`).
