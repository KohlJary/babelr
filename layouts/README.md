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
- `plans-jira.oph` is behind the code: the Dashboard/Board/Backlog/Goals tabs are in the left rail,
  most of its ◆names aren't components (the real ones: OnYouView, Board, Backlog, IssueView,
  WorkPanel, GoalsList), and it fails `daedalus oph check` on widths. Redraw it from plugin-plans.

What drawing them turned up in the code (drawn as it is, not fixed): Files, Boards and the Room
plugin show "Loading..." for good when a load fails; failed mentions read as "No mentions yet";
the Manual shows New page / Edit / Delete to everyone; the panel plugin's `PanelSidebarSlot` is
never registered; Music, Panel and Daybook take an `onClose` they never use.
- `proposals/`: drawn, not built. A proposal moves up when it ships; one that's partly built says what is, at the top.

Draw separate boxes (`┌─┐` each); the parser doesn't read shared walls (`├ ┬ ┴`).
