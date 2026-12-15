# Plugins on the client

How a plugin's client side plugs into the shell, with the Daybook (`packages/plugins/daybook`) as the
worked example. Paths are relative to `packages/` unless they say otherwise. Component names marked ◆ are
listed with their files in [components.oph](components.oph).

## Registration: from a plugin's files to the four registries

```oph
┌──────────────────────────────────────────────┐   ┌──────────────────────────────────────────────┐
│ █M01 plugins/<id>/                           │   │ █M02 plugin-sdk/src/types.ts                 │
│ manifest.ts      server manifest (node:fs)   │   │ PluginManifest  PluginClientApi              │
│ client-entry.ts  clientManifest, setupClient │   │ ClientViewDefinition  ClientEmbedDefinition  │
│ client.tsx       React UI, imported lazily   │   │ ClientSidebarSlotDefinition                  │
│                                              │   │ ClientDaemonSectionDefinition                │
│                                              │   │ types only on the client; props: unknown     │
└──────────────────────┬───────────────────────┘   └──────────────────────────────────────────────┘
                       │
                       ▼
┌──────────────────────────────────────────────┐
│ █M03 client/src/plugins/registered.ts        │
│ static list: { manifest, setupClient? } x13  │
│ (the server keeps its own list, █M09)        │
└──────────────────────┬───────────────────────┘
                       │
                       ▼
┌─────────────────────────────────────────────────────────────────────────────────────────────────┐
│ █M04 client/src/plugins/plugin-loader.ts  initPlugins(), called once from main.tsx, not awaited │
│ for each plugin, in list order: await setup(api), errors logged and skipped                     │
│ api = { registerEmbed, registerView, registerSidebarSlot, registerDaemonSection,                │
│         routeBase: '/api/plugins/<id>', dm: pluginDM (crypto/dm.ts),                            │
│         session (signed in?), availabilityChanged() }                                           │
│ every register* call also recordSlot()s into plugins/catalog.ts and redraws the view lists      │
└──────┬───────────────────────┬────────────────────────┬────────────────────────┬────────────────┘
       │                       │                        │                        │
       ▼                       ▼                        ▼                        ▼
┌─────────────────────┐ ┌──────────────────────┐ ┌──────────────────────┐ ┌───────────────────────┐
│ █M05 views/         │ │ █M06 embeds/         │ │ █M07 plugins/        │ │ █M08 plugins/         │
│ registry.ts         │ │ registry.ts          │ │ sidebar-registry.ts  │ │ daemon-registry.ts    │
│ render ─▶ View      │ │ renderInline ─▶      │ │ Component wrapped to │ │ adds pluginId,        │
│                     │ │   Inline             │ │ get this plugin's    │ │ routeBase; answers    │
│                     │ │ renderPreview ─▶     │ │ routeBase            │ │ cached 5 min per door │
│                     │ │   Preview            │ │                      │ │ and daemon; listeners │
└──────────┬──────────┘ └──────────┬───────────┘ └──────────┬───────────┘ └───────────┬───────────┘
           │                       │                        │                         │
           ▼                       ▼                        ▼                         ▼
┌─────────────────────┐ ┌──────────────────────┐ ┌──────────────────────┐ ┌───────────────────────┐
│ ChatView chat-panel │ │ render-with-embeds   │ │ ◆PluginSidebarSlots  │ │ ◆DaemonRoom beside a  │
│ via getView(id);    │ │ in messages, wiki;   │ │ in ◆ChannelSidebar's │ │ daemon's DM;          │
│ entry in the Things │ │ ◆EmbedSidebar        │ │ Things group: servers│ │ ◆DaemonDoors on her   │
│ group of            │ │ preview in the right │ │ and DMs, each by its │ │ page in ◆HouseView    │
│ ◆ChannelSidebar     │ │ column               │ │ own isAvailable      │ │                       │
└─────────────────────┘ └──────────────────────┘ └──────────────────────┘ └───────────────────────┘
█M01: packages/plugins/<id>/ (package.json exports ".", "./client-entry", "./client")
█M02: packages/plugin-sdk/src/types.ts
█M03: packages/client/src/plugins/registered.ts
█M04: packages/client/src/plugins/plugin-loader.ts
█M05: packages/client/src/views/registry.ts
█M06: packages/client/src/embeds/registry.ts
█M07: packages/client/src/plugins/sidebar-registry.ts, PluginSidebarSlots.tsx
█M08: packages/client/src/plugins/daemon-registry.ts
█M09: packages/server/src/plugins/registered.ts, mounted by server/src/plugins/plugin-loader.ts:295
```

A plugin's client side is a `setupClient(api)` function, found through a static import list
(`client/src/plugins/registered.ts`: twelve with a client entry, plus hello, whose manifest carries its
own). Each plugin gets its own `PluginClientApi` whose four `register*` calls write into the same
registries the built-ins use. The loader casts the SDK's loose definitions (`props: unknown`) to the
client's React types (`plugin-loader.ts:40-111`). The SDK package is types and server helpers as far as
the client is concerned; nothing on the client imports runtime code from it.

Since 5e167ae each registration is also recorded against its plugin (`plugins/catalog.ts`
`recordSlot`). That record is what the Tools gallery shows beside each plugin's manifest description,
and what the shell asks (`pluginOf`) before listing a view or panel: a plugin turned off by you, or by
the open server, stays out (`plugins/plugin-settings.ts` `shownHere`; `PluginSidebarSlots.tsx:18-22`).
Since 45efb58 the daemon registry is the only way to hang a door off a daemon; its `isAvailable` answers
are cached and shared by her room and her House card, and `availabilityChanged()` clears them
(`daemon-registry.ts:44-92`).

Plugins also reach into the client by relative path, past both the SDK and the client's public
`primitives.ts`. Polls, project-management and room import ten client modules this way: `ListDetailView`,
`T`, `E`, `MessageList` and `MessageInput` from `components/`, `useChat`, `useTranslation` and
`useTranslationSettings` from `hooks/`, and `plugins/ws-helper` (for example `plugins/polls/client.tsx`,
`plugins/project-management/client.tsx`, `plugins/project-management/components/TaskComments.tsx`).
`client/src/primitives.ts` is exported in `client/package.json` but nothing imports it.

## Worked example: the Daybook

```oph
┌───────────────────────────────────────────────────────────────────────────────────┐
│ █M10 plugins/daybook/client-entry.ts                                              │
│ clientManifest { id: 'daybook', name, version }  (same fields as manifest.ts)     │
│ setupClient(api):                                                                 │
│   await import('react'), './client.js', './shelf.js'                              │
│   api.registerEmbed({ kind: 'daybook', renderInline: () => null,                  │
│                       renderPreview: DaybookPreview, navigate: openView })        │
│   api.registerView({ id: 'daybook', label: 'Daybook', icon, everywhere: true,     │
│                      isAvailable: () => true,                                     │
│                      render: (props) => createElement(DaybookView,                │
│                        { routeBase, onClose: host.closeView,                      │
│                          openPreview: host.openEmbedPreview('daybook', ...) }) }) │
└─────────────────────────────────────────┬─────────────────────────────────────────┘
                                          │
                                          ▼
┌───────────────────────────────────────────────────────────────────────────────────┐
│ █M11 entry in ◆ChannelSidebar's Things group, in a server and in the House        │
│ click ─▶ openView('daybook') ─▶ ChatView mounts render as the View component      │
│ link: /v/daybook                                                                  │
└─────────────────────────────────────────┬─────────────────────────────────────────┘
                                          │
                                          ▼
┌───────────────────────────────────────────────────────────────────────────────────┐
│ █M12 plugins/daybook/client.tsx  ◆DaybookView({ routeBase, onClose, openPreview })│
│ fetch(routeBase + '/daybook?days=N')       ─▶ /api/plugins/daybook/daybook        │
│ fetch(routeBase minus /plugins/... + '/house')  ─▶ /api/house, for avatars        │
│ week / month / list views from calendar.tsx; Markdown from @babelr/plugin-panel   │
│ a click ─▶ openPreview(slug) ─▶ ◆EmbedSidebar shows DaybookPreview (shelf.tsx)    │
└─────────────────────────────────────────┬─────────────────────────────────────────┘
                                          │
                                          ▼
┌───────────────────────────────────────────────────────────────────────────────────┐
│ █M13 plugins/daybook/manifest.ts  serverRoutes: GET /daybook                      │
│ needs request.actor; readable() picks the daemons this viewer may read            │
│ per daemon: GET <vessel>/record/daybook?days=N with her record token              │
│ non-Kohl viewers get visibleEntries() only                                        │
└───────────────────────────────────────────────────────────────────────────────────┘
█M10: packages/plugins/daybook/client-entry.ts
█M11: packages/client/src/components/ChannelSidebar.tsx:109-122, 240, 364
█M12: packages/plugins/daybook/client.tsx:204-250, 326; packages/plugins/daybook/shelf.tsx
█M13: packages/plugins/daybook/manifest.ts:115-160
```

The Daybook uses two of the four extension points: a view and an embed. Its `render` is mounted as a
React component (`plugin-loader.ts:64` passes it as `View`), and inside it creates `DaybookView` with
`routeBase`, `closeView` and a preview opener; it ignores `viewState` and the rest of the host context.
The embed has no inline form; its preview is what the right column shows when you click something in
the Daybook. `DaybookView` talks to the server with plain `fetch`, not `client/src/api.ts`, and finds
the House endpoint by cutting `/plugins/...` off its own `routeBase` (`client.tsx:241`). It has no
WebSocket subscription; data refreshes when `days` changes or the view remounts. Its `clientManifest`
repeats the id, name and version that `manifest.ts` also declares, because the server manifest imports
`node:fs` and can't be bundled for the browser (`client-entry.ts:4`).

Plugin views now appear without waiting for a later render: `initPlugins()` is still not awaited
(`main.tsx:18`), but every registration calls `notifyViewsChanged()` through `recordSlot`, and
`ChatView` redraws on `babelr:views-changed` (`plugins/catalog.ts:24-31`, `ChatView.tsx:122-128`).
