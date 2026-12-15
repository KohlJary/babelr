# Client overview

The web client's top-level structure: how it boots, what decides which screen shows, where state
lives, and how it reaches the server. Paths are relative to `packages/client/src/` unless they say
otherwise.

## Boot and the screen gate

```oph
┌───────────────────────────────────────────────────────────────────┐
│ █M01 main.tsx                                                     │
│ registerBuiltinEmbeds()   6 kinds: message, event, file, image,   │
│                           page, manual                            │
│ registerBuiltinViews()    11 views: house, calendar, tools, ...   │
│ void initPlugins()        async, not awaited                      │
│ createRoot(#root).render(<App/>)                                  │
└─────────────────────────────────┬─────────────────────────────────┘
                                  │
                                  ▼
┌───────────────────────────────────────────────────────────────────┐
│ █M02 App.tsx                                                      │
│ useAuth(): GET /auth/me on mount, holds `actor`                   │
│ loading ▶ RateLimitBanner + "Loading..." (outside the provider)   │
│ ┌─ ◆I18nProvider  lang = actor.preferredLanguage ───────────────┐ │
│ │ RateLimitBanner (while the server is refusing with 429)       │ │
│ │ 2FA challenge pending          ▶ ◆TwoFactorChallenge          │ │
│ │ no actor, "Come in" not hit    ▶ ◆FrontDoor                   │ │
│ │ no actor                       ▶ ◆AuthForm                    │ │
│ │ actor, no onboardedAt          ▶ ◆OnboardingWizard            │ │
│ │ otherwise                      ▶ ◆ChatView (key: recoveries)  │ │
│ └───────────────────────────────────────────────────────────────┘ │
└───────────────────────────────────────────────────────────────────┘
█M01: packages/client/src/main.tsx
█M02: packages/client/src/App.tsx
```

`App.tsx` picks one of five screens from auth state; everything after login is `ChatView`. Signed-out
visitors see the front door first (`house/FrontDoor.tsx`: the pitch, and the cards members chose to put
there, from `GET /house/front`), except on an `/invite/` link, which starts past it and goes straight
to sign-up (`App.tsx:18`). The wizard resumes until `actor.onboardedAt` is set. `ChatView` is keyed on
the rate limiter's recovery count, so it remounts and reloads everything once a limited window passes
(`App.tsx:61-68`).

## Links: the router

```oph
┌────────────────────────────────────────────────────────────────────────────┐
│ █M09 shell/routes.ts   parseRoute(pathname, hash)  ⇄  pathFor(route)       │
│ /                     home: the House, or wherever you land                │
│ /home                 the House (/house is the House API)                  │
│ /@<username>          a member's card on the House                         │
│ /dm/<id>              a DM (yours; the link grants nothing)                │
│ /v/<view>#k=v         any view, built-in or a plugin's, with its state     │
│ /deck/<slug>[/<n>]    a deck at a slide                                    │
│ /invite/<code>        joins the server, then becomes /                     │
└─────────────────────────────────────┬──────────────────────────────────────┘
                                      │
                                      ▼
┌────────────────────────────────────────────────────────────────────────────┐
│ █M10 ChatView applyRoute()                                                 │
│ on mount: the opening link, if it isn't home, chooses the landing          │
│ popstate: Back/Forward re-apply the route                                  │
│ after that the address bar follows the shell: routeForShell(dmMode,        │
│   activeViewId, viewState, selectedDMId) ─▶ replaceState / pushState       │
└────────────────────────────────────────────────────────────────────────────┘
█M09: packages/client/src/shell/routes.ts
█M10: packages/client/src/components/ChatView.tsx:394-500
```

View state rides in the hash, and only strings and numbers go in a link (`shell/routes.ts:17-19`). A
link only says where to look: the House, the DM, the view and the invite each check who may see or use
it. A `/dm/<id>` that isn't yours says so and lands on the House once the DM list loads
(`ChatView.tsx:479-489`); a plugin view that isn't registered yet shows the House and opens when the
view turns up, for up to ten seconds (`ChatView.tsx:433-443`). An invite joins without a reload and
lands on the joined server with a notice (`ChatView.tsx:445-461`).

## The ChatView shell (desktop)

```oph
┌─ ◆ChatView  components/ChatView.tsx ─────────────────────────────────────────────────────────────┐
│ ◆VerificationBanner (email not verified)   ◆E2EKeyBanner (DM key missing or mismatched)          │
│ app notice (invite joined / failed, a linked DM that isn't yours)   ◆ArrivalConsent              │
├─────────────────┬─────────────────────┬──────────────────────────────┬───────────────────────────┤
│ ◆ServerSidebar  │ ◆ChannelSidebar     │ chat-panel                   │ ◆RightColumn: first       │
│ the House       │ mode: channels, dms │ activeViewId set:            │ active slot wins          │
│ house daemons   │ dms: The House      │   ◆PhoneViewBar (not house)  │ 1 ◆EmbedSidebar           │
│ (their faces)   │   People (state),   │   getView(id).View           │ 2 ◆ThreadPanel            │
│ servers         │   Things            │ activeViewId null:           │ 3 ◆GlossaryEditor         │
│ + create server │ channels: People,   │   ◆ChannelHeader             │ 4 ◆PinnedPanel            │
│ manual          │   Rooms, Things,    │   ◆CallView (voice, joined)  │ 5 ◆DaemonRoom (daemon DM) │
│                 │   Admin             │   or ◆DMConsentBar           │ 6 ◆MemberList (server)    │
│                 │ Things holds view   │      ◆MemberHeader           │                           │
│                 │ entries and         │      ◆VoiceJoinBar           │                           │
│                 │ ◆PluginSidebarSlots │      ◆MessageList            │                           │
│                 │                     │      ◆TypingIndicator        │                           │
│                 │                     │      ◆MessageInput           │                           │
├─────────────────┴─────────────────────┴──────────────────────────────┴───────────────────────────┤
│ ◆ShellModals: CreateServer, CreateChannel, NewDM, Search, ChannelInvite                          │
│ ◆FloatingVoice (in a call you aren't viewing); ◆IntroOverlay (the House intro and tour)          │
└──────────────────────────────────────────────────────────────────────────────────────────────────┘
```

`ChatView` is still the whole post-login app (1,082 lines), but since b69441a it is mostly wiring.
What the shell shows lives in one reducer, `shell/shellState.ts`: DMs or a server, the view in the main
pane and its state, the right column's toggles, which modal is up, the phone drawer and the notice.
Its rules are tested (`shell/shell.test.ts`): opening the House means DMs however it opens, opening a
view closes the drawer, landing on the House never replaces an open view, and putting members in front
clears the rest of the column (`shellState.ts:74-109`). Six `useState`s remain in `ChatView` (the
thread, the highlighted message, muted channels, arrivals settled).

The main panel is "routed" by `activeViewId`: null shows the conversation, any other id is looked up
in the view registry and mounted with `createElement` (`ChatView.tsx:792-797`). The right column is a
slot stack (`shell/RightColumn.tsx`): six slots in order, and the first active one renders
(`ChatView.tsx:936-1056`). Everyone lands on the House (`landHouse`, `ChatView.tsx:138-149`) unless a
link chose the landing, or a newcomer has a fresh welcome DM, which opens instead
(`ChatView.tsx:207-228`). A new message from an agent in the open DM that carries an embed this client
knows opens that embed in the right column, expanded (`ChatView.tsx:311-329`).

## Where state lives

```oph
┌───────────────────────────────┐ ┌───────────────────────────────┐ ┌──────────────────────────┐
│ █N01 hooks inside ChatView    │ │ █N02 module singletons        │ │ █N03 browser storage     │
│ useShellState (the reducer)   │ │ house/store.ts                │ │ localStorage             │
│ useServers  useChannels       │ │   useSyncExternalStore        │ │   translation settings   │
│ useDMs      useChat           │ │ views/registry.ts             │ │   translation cache      │
│ useE2E      useDmPreviews     │ │ embeds/registry.ts            │ │   babelr:server-url      │
│ useMembers  usePresence       │ │ plugins/sidebar-registry.ts   │ │   room open, widths      │
│ useReactions useAgentStatus   │ │ plugins/daemon-registry.ts    │ │   intro seen             │
│ useVoice useVoiceJoin usePins │ │ plugins/catalog.ts            │ │ IndexedDB babelr-keys    │
│ useTranslationSettings        │ │ plugins/plugin-settings.ts    │ │   the ECDH key pair      │
│ useTranslation useUnreadBadges│ │ hooks/wsConnection.ts         │ │                          │
│ + 6 useState in ChatView      │ │ session.ts, crypto/dm.ts      │ │                          │
└───────────────────────────────┘ └───────────────────────────────┘ └──────────────────────────┘
█N01: React state owned by ChatView, passed down as props, and the shell reducer (shell/shellState.ts)
█N02: plain Maps and listener sets at module scope
█N03: per-browser; the key pair is per browser, not per account (crypto/store.ts KEY_ID)
```

Data is React state in hooks called by `ChatView` and handed down as props. Three React contexts
exist, and none carries server data: `I18nProvider` (UI strings), `EmbedHostProvider`
(`components/E.tsx`, the actor and an "open preview" callback) and `ViewHostProvider`
(`shell/ViewHost.tsx`, the one `ViewHostContext` the shell builds each render). Panels that need their
own data call their own hooks (`WikiPanel`, `FilesPanel` and `CallView` each call `useChat`), so the
same kind of state can exist in several places at once. Which plugins are on, for you and per server,
is a module store read with `useSyncExternalStore` (`plugins/plugin-settings.ts`); daemon doors'
answers are cached per door and daemon in `plugins/daemon-registry.ts` (`house/doors.ts` is gone,
45efb58).

## How it reaches the server

```oph
┌─────────────────────────────┐ ┌─────────────────────────────┐ ┌──────────────────────────────┐
│ █M03 api.ts  apiFetch()     │ │ █M04 hooks/wsConnection.ts  │ │ █M05 raw fetch elsewhere     │
│ base: localStorage          │ │ one WebSocket('/ws') per    │ │ push.ts, I18nProvider,       │
│   babelr:server-url or /api │ │ tab, held open while any    │ │ translation/*-provider.ts,   │
│ cookies; retries 429        │ │ useWebSocket is enabled;    │ │ uploads, AuthForm, plugin    │
│ ~150 exports                │ │ backoff; channel:subscribe  │ │ clients                      │
│                             │ │ ref-counted; 'babelr:ws'    │ │ base hard-coded '/api'       │
└──────────────┬──────────────┘ └──────────────┬──────────────┘ └──────────────┬───────────────┘
               │                               │                               │
               ▼                               ▼                               ▼
┌──────────────────────────────────────────────────────────────────────────────────────────────┐
│ █M06 server  packages/server/src                                                             │
│ REST: api-prefix.ts strips /api, then routes/*.ts      WS: routes/ws.ts, plugins/ws.ts       │
│ client sends: channel:subscribe/unsubscribe, typing:start, presence:heartbeat, voice:*       │
│ server sends: message:new/updated/deleted, typing, reactions, pins, presence, dm:*, plugin:* │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
█M03: packages/client/src/api.ts
█M04: packages/client/src/hooks/wsConnection.ts, hooks/useWebSocket.ts
█M05: packages/client/src/push.ts:3, i18n/I18nProvider.tsx:46, translation/anthropic-provider.ts:20
█M06: packages/server/src/api-prefix.ts, routes/ws.ts, plugins/ws.ts
```

REST goes through `api.ts` for core features, but several modules call `fetch` themselves with a
fixed `/api` base (push, i18n, the translation providers, uploads in `MessageInput` and the settings
panels, `AuthForm`'s config lookups, plugin clients), so the `babelr:server-url` override in
`api.ts:33-34` and its 429 retry don't apply to them. Since aaeadf5 the tab shares one socket:
`useWebSocket` subscribes to the connection in `hooks/wsConnection.ts`, which opens while at least one
caller is enabled, hands every message to each subscriber, re-fires it once as the window event
`babelr:ws` for plugins, and counts `channel:subscribe` per channel so one component unmounting doesn't
unsubscribe a channel another still follows (`wsConnection.ts:178-197`). Because the socket carries
every followed channel, `useChat` drops channel events meant for other channels
(`hooks/useChat.ts:48-58`). Two hooks subscribe to channels: `useChat` (the open channel or DM) and
`useDMs` (every DM, for the live list, `hooks/useDMs.ts:123-134`). `useVoice` still opens its own
socket for voice signalling (`hooks/useVoice.ts:203`).

## Service worker and push

```oph
┌────────────────────────────────────┐        ┌────────────────────────────────────┐
│ █M07 push.ts                       │        │ █M08 sw.ts                         │
│ subscribeToPush() on ChatView mount│        │ built by vite-plugin-pwa           │
│ Notification.requestPermission     │        │ (injectManifest, autoUpdate)       │
│ GET /api/push/vapid-key            │        │ skipWaiting + clientsClaim         │
│ pushManager.subscribe              │        │ precache app shell                 │
│ POST /api/push/subscribe           │        │ 'push': notify unless a window     │
│ showDesktopNotification() for      │        │   is focused                       │
│   in-tab WS messages (useChat)     │        │ 'notificationclick': focus a       │
│                                    │        │   window, or open /?channel=<id>   │
└────────────────────────────────────┘        └────────────────────────────────────┘
█M07: packages/client/src/push.ts
█M08: packages/client/src/sw.ts, packages/client/vite.config.ts
```

Two notification paths run side by side: server web push, shown by the service worker when no
window is focused, and in-tab `new Notification(...)` from `useChat` when this tab isn't focused
(`hooks/useChat.ts:116-129`, `push.ts:82`). The service worker opens `/?channel=<id>`, but the router
reads only the path and hash, so that URL parses as home and lands on the House; when a window already
exists it is only focused, not navigated (`sw.ts:53-65`, `shell/routes.ts:54-69`).
