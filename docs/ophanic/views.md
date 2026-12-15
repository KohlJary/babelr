# Views

What fills the main panel, and what each view is made of. Paths are relative to
`packages/client/src/` unless they say otherwise. Component names marked ◆ are listed with their files in
[components.oph](components.oph).

## How a view gets on screen

```oph
┌───────────────────────────────────────┐     ┌───────────────────────────────────────┐
│ █M01 views/register-builtin.ts        │     │ █M02 plugins/plugin-loader.ts         │
│ registerView() x11 at boot            │     │ api.registerView() for each plugin;   │
│                                       │     │ recordSlot() notes whose view it is   │
└───────────────────┬───────────────────┘     └───────────────────┬───────────────────┘
                    │                                             │
                    ▼                                             ▼
┌─────────────────────────────────────────────────────────────────────────────────────┐
│ █M03 views/registry.ts   Map<id, ViewDefinition> + registration order               │
│ { id, label, icon?, isAvailable?(host), everywhere?, View }   last write wins       │
└──────────────────────────────────────────┬──────────────────────────────────────────┘
                                           │
                                           ▼
┌─────────────────────────────────────────────────────────────────────────────────────┐
│ █M04 components/ChatView.tsx                                                        │
│ viewHost = ViewHostContext, built once per render: actor, selectedServer,           │
│   callerRole, channels, navCtx, openEmbedPreview, closeView, onActorUpdate,         │
│   startDM, openDrawer, startConversation, findServers                               │
│ listViews() ─▶ isAvailable(viewHost) and shownHere(plugin, server)                  │
│   ─▶ ◆ChannelSidebar Things group ─▶ openView(id, state)                            │
│ activeViewId + viewState ─▶ createElement(getView(id).View, { host, viewState })    │
│ links: /v/<id>#k=v, /home, /@name, /deck/<slug> open views too (overview.md)        │
└─────────────────────────────────────────────────────────────────────────────────────┘
█M01: packages/client/src/views/register-builtin.ts
█M02: packages/client/src/plugins/plugin-loader.ts:56-66
█M03: packages/client/src/views/registry.ts
█M04: packages/client/src/components/ChatView.tsx:634-647, 751-762, 792-797
```

Every main-panel surface other than the conversation is a registered view. Built-ins register first in
`main.tsx`, then plugins, so a plugin could replace a built-in by reusing its id (`views/registry.ts:93-96`
is last-write-wins). Since b69441a `ChatView` builds one `ViewHostContext` per render; every view gets it
as its `host` prop and through `ViewHostProvider` (`shell/ViewHost.tsx`), and every `isAvailable` check
sees the same object. Selecting a channel or a DM calls `closeView()`, which returns the panel to the
conversation. When a plugin's `isAvailable` answer changes, or a plugin registers after the first
render, `notifyViewsChanged()` fires `babelr:views-changed` and `ChatView` redraws the list
(`session.ts`, `ChatView.tsx:122-128`).

The sidebar lists views in its Things group (`components/ChannelSidebar.tsx:109-122`): with a server
selected, every view whose `isAvailable(host)` is true (line 364); in DM mode, only views marked
`everywhere` (line 240). Either way a plugin's view is left out if you or this server turned the plugin
off in Settings > Tools (`plugins/plugin-settings.ts` `shownHere`). The group's "All tools" link opens
the `tools` gallery. A view with `isAvailable: () => false` never gets an entry and is opened by code or
a link: house, tools, manual, settings, server-settings and channel-settings among the built-ins.

## Built-in views

```oph
┌──────────────────────────────────────────────────────────────────────────────────────────────────┐
│ views/register-builtin.ts: built-in views                                                        │
├──────────────────┬─────────────────────┬───────────────────────┬─────────────────────────────────┤
│ view id          │ opened from         │ mounts                │ composes                        │
├──────────────────┼─────────────────────┼───────────────────────┼─────────────────────────────────┤
│ house            │ the landing for     │ ◆HouseView            │ mast, member cards, helpers and │
│                  │ everyone; rail      │                       │ people rows, empty state, "run  │
│                  │ House button; /home │                       │ your own"; a member's page with │
│                  │ and /@name links    │                       │ ◆DaemonDoors; house/store.ts    │
├──────────────────┼─────────────────────┼───────────────────────┼─────────────────────────────────┤
│ calendar         │ Tools, in a server  │ ◆EventsPanel, scope   │ ◆EventsWeekView                 │
│                  │ and in the House    │ user in DMs, server   │ ◆EventsMonthView                │
│                  │                     │ otherwise             │ ◆EventDetailPanel (own useChat) │
│                  │                     │                       │ ◆CreateEventModal; useEvents    │
├──────────────────┼─────────────────────┼───────────────────────┼─────────────────────────────────┤
│ wiki             │ server Tools; "to   │ ◆WikiPanel            │ useWikiPages                    │
│                  │ wiki" on a message  │                       │ useWikiTranslation, own         │
│                  │                     │                       │ useWebSocket subscriber, own    │
│                  │                     │                       │ useChat + ◆MessageList          │
│                  │                     │                       │ ◆MessageInput                   │
├──────────────────┼─────────────────────┼───────────────────────┼─────────────────────────────────┤
│ files            │ server Tools        │ ◆FilesPanel           │ useFileTranslation, own useChat │
│                  │                     │                       │ + ◆MessageList ◆MessageInput    │
├──────────────────┼─────────────────────┼───────────────────────┼─────────────────────────────────┤
│ tools            │ "All tools" in the  │ ◆ToolsView            │ built-in tools with what each   │
│                  │ Things group;       │                       │ is for, then the plugin catalog │
│                  │ /v/tools            │                       │ (plugins/catalog.ts) with what  │
│                  │                     │                       │ each adds and a way in          │
├──────────────────┼─────────────────────┼───────────────────────┼─────────────────────────────────┤
│ manual           │ ServerSidebar       │ ◆WikiPanel isManual   │ fetches the manual server id    │
│                  │                     │                       │ first                           │
├──────────────────┼─────────────────────┼───────────────────────┼─────────────────────────────────┤
│ settings         │ ChannelHeader;      │ ◆SettingsPanel        │ ◆TabbedView: profile            │
│                  │ /v/settings#tab=... │                       │ translation account messages    │
│                  │                     │                       │ agents tools; ◆TwoFactorSettings│
│                  │                     │                       │ ◆LinkPhone ◆DMSettingsTab       │
│                  │                     │                       │ (◆DMKeyBackup) ◆AgentsTab       │
├──────────────────┼─────────────────────┼───────────────────────┼─────────────────────────────────┤
│ server-settings  │ ChannelSidebar      │ ◆ServerSettingsPanel  │ ◆TabbedView: info invites       │
│                  │ Admin, owner or     │                       │ guests littleGuys tools roles   │
│                  │ admin               │                       │ audit; ◆GuestCardsTab           │
│                  │                     │                       │ ◆RolesPanel ◆LittleGuysTab      │
├──────────────────┼─────────────────────┼───────────────────────┼─────────────────────────────────┤
│ channel-settings │ ChannelSidebar edit │ ◆ChannelSettingsPanel │ ◆TabbedView: general            │
├──────────────────┼─────────────────────┼───────────────────────┼─────────────────────────────────┤
│ friends          │ server Tools; DM    │ ◆FriendsPanel         │ useFriends (a useWebSocket      │
│                  │ sidebar Friends     │                       │ subscriber)                     │
│                  │ button              │                       │                                 │
├──────────────────┼─────────────────────┼───────────────────────┼─────────────────────────────────┤
│ mentions         │ server Tools;       │ ◆MentionsPanel        │ ◆ScrollListView                 │
│                  │ ChannelHeader       │                       │                                 │
└──────────────────┴─────────────────────┴───────────────────────┴─────────────────────────────────┘
```

`house/doors.ts` and `registerMemberDoor` are gone (45efb58); a member's page on the House shows the
same doors as her room, from the one plugin registry, through `DaemonDoors` in
`components/DaemonRoom.tsx` (`house/HouseView.tsx:206-216`). With no daemon in any server you're in,
the House shows an empty state with "Find a server" and "Start a conversation" (`HouseView.tsx:320-350`).
Three views run their own `useChat` (`WikiPanel.tsx:159`, `FilesPanel.tsx:79`, and the calendar through
`EventDetailPanel.tsx:65`), as does `CallView.tsx:90`, which is not a registered view but replaces the
message list for a voice channel you've joined. They no longer open sockets of their own: every
`useChat` subscribes to the tab's one connection (`hooks/wsConnection.ts`).

The wrappers in `views/register-builtin.ts` adapt `ViewProps` to each panel's own props. Two still don't
use the host as the other views do: `ServerSettingsView` returns early before calling `useState` and
`useEffect` (lines 109-117), and `FriendsView` calls `api.startDM` and throws the result away instead of
using `host.startDM`, so starting a DM from the Friends panel doesn't open it (lines 126-129).

## Plugin views

```oph
┌─────────────────────────────────────────────────────────────────────────────────────────────────┐
│ plugin views (registered by each plugin's client-entry.ts)                                      │
├────────────────────┬──────────────────────────────┬─────────────────────────────────────────────┤
│ view id            │ listed where                 │ plugin, other client registrations          │
├────────────────────┼──────────────────────────────┼─────────────────────────────────────────────┤
│ blinds             │ Tools, in a server and the   │ blinds; 1 embed                             │
│                    │ House, when isAvailable says │                                             │
│                    │ so (something to grade)      │                                             │
├────────────────────┼──────────────────────────────┼─────────────────────────────────────────────┤
│ daybook            │ Tools, in a server and the   │ daybook; 1 embed (preview only, opens in    │
│                    │ House                        │ the right column; the worked example in     │
│                    │                              │ plugins.md)                                 │
├────────────────────┼──────────────────────────────┼─────────────────────────────────────────────┤
│ deck               │ Tools, in a server and the   │ deck; 1 embed; /deck/<slug>[/<n>] links     │
│                    │ House, when there are decks  │                                             │
│                    │ or you're owner or admin     │                                             │
├────────────────────┼──────────────────────────────┼─────────────────────────────────────────────┤
│ plans              │ Tools, in a server and the   │ plans; 1 embed                              │
│                    │ House                        │                                             │
├────────────────────┼──────────────────────────────┼─────────────────────────────────────────────┤
│ review             │ Tools, in a server and the   │ review                                      │
│                    │ House, when something waits  │                                             │
├────────────────────┼──────────────────────────────┼─────────────────────────────────────────────┤
│ polls              │ not listed: opened by its    │ polls; 1 embed, 1 sidebar slot (server      │
│                    │ sidebar slot                 │ only, by its own isAvailable)               │
├────────────────────┼──────────────────────────────┼─────────────────────────────────────────────┤
│ project-management │ not listed: opened by its    │ project-management; 2 embeds, 1 sidebar     │
│                    │ sidebar slot                 │ slot (server only, by its own isAvailable)  │
├────────────────────┼──────────────────────────────┼─────────────────────────────────────────────┤
│ music, panel,      │ not listed: music, record,   │ music, record, room: 1 door each; panel: 1  │
│ record, room       │ room open from a door in a   │ room section (work) and 1 embed             │
│                    │ daemon's room or House card; │                                             │
│                    │ panel from its embed         │                                             │
├────────────────────┼──────────────────────────────┼─────────────────────────────────────────────┤
│ (none)             │                              │ hello: 1 embed, from manifest.setupClient;  │
│                    │                              │ remembers: 1 room section                   │
└────────────────────┴──────────────────────────────┴─────────────────────────────────────────────┘
```

Counts come from `registerView`, `registerEmbed`, `registerSidebarSlot` and `registerDaemonSection`
calls in each `packages/plugins/<id>/client-entry.ts` (hello registers its embed in `manifest.ts`). Each
call is also recorded in `plugins/catalog.ts`, which is how the Tools gallery says what a plugin adds
and how the shell knows whose view or panel it is before listing it. How those calls reach the
registries is in [plugins.md](plugins.md).
