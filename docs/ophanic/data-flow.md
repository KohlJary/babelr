# Data flow: a message, end to end

One channel message from the input box to the screen, then the same for a DM with its encryption step.
Paths are relative to `packages/` unless they say otherwise. Component names marked ◆ are listed with
their files in [components.oph](components.oph).

## A channel message

```oph
┌──────────────────────────────────────────────────────────────────────────────────────┐
│ █N01 ◆MessageInput  client/src/components/MessageInput.tsx:175                       │
│ await onSend(content, attachments)    (disabled unless a channel is open and the     │
│                                        WebSocket is connected, ChatView.tsx:925)     │
└──────────────────────────────────────────┬───────────────────────────────────────────┘
                                           │
                                           ▼
┌──────────────────────────────────────────────────────────────────────────────────────┐
│ █N02 useChat.sendMessage  client/src/hooks/useChat.ts:265-283                        │
│ properties.attachments; encryptForDM(content) passes it through outside a DM         │
│ api.sendMessage(channelId, content, isDM, properties); the response is not used      │
└──────────────────────────────────────────┬───────────────────────────────────────────┘
                                           │
                                           ▼
┌──────────────────────────────────────────────────────────────────────────────────────┐
│ █N03 api.ts sendMessage ─▶ apiFetch  client/src/api.ts:288-299                       │
│ POST /api/channels/:channelId/messages  { content, properties }  cookie session      │
└──────────────────────────────────────────┬───────────────────────────────────────────┘
                                           │
                                           ▼
┌──────────────────────────────────────────────────────────────────────────────────────┐
│ █N04 server route  server/src/routes/messages.ts:128-224                             │
│ auth; checkChannelAccess; SEND_MESSAGES, ATTACH_FILES; slow mode                     │
│ createMessageInChannel()  server/src/routes/channels.ts:51                           │
│   insert Note + Create activity in one transaction                                   │
│   broadcastToChannel(channelId, message:new)      channels.ts:166                    │
│   async: unfurl links ─▶ message:updated with linkPreviews; web push; federation     │
│ reply 201 with the message                                                           │
└──────────────────────────────────────────┬───────────────────────────────────────────┘
                                           │
                                           ▼
┌──────────────────────────────────────────────────────────────────────────────────────┐
│ █N05 server/src/plugins/ws.ts:253  broadcastToChannel                                │
│ sends to every socket subscribed to channelId; a socket joins when the client sends  │
│ channel:subscribe and checkChannelAccess allows it (useChat.ts:209-217,              │
│ routes/ws.ts:96-115)                                                                 │
└──────────────────────────────────────────┬───────────────────────────────────────────┘
                                           │
                                           ▼
┌──────────────────────────────────────────────────────────────────────────────────────┐
│ █N06 the tab's one socket  client/src/hooks/wsConnection.ts:84-104                   │
│ JSON.parse ─▶ every subscriber's handler (useWebSocket); window 'babelr:ws' once     │
└──────────────────────────────────────────┬───────────────────────────────────────────┘
                                           │
                                           ▼
┌──────────────────────────────────────────────────────────────────────────────────────┐
│ █N07 useChat.handleWsMessage  'message:new'  useChat.ts:46-160                       │
│ drop it if it's for another channel (line 58)                                        │
│ setMessages(prev => [...prev, payload]); clear that author's typing entry            │
│ desktop notification if the author isn't me; forward to useReactions, useAgentStatus │
└──────────────────────────────────────────┬───────────────────────────────────────────┘
                                           │
                                           ▼
┌──────────────────────────────────────────────────────────────────────────────────────┐
│ █N08 render  ChatView ─▶ ◆MessageList ─▶ ◆MessageItem ─▶ renderWithEmbeds            │
│ messages also feed useTranslation(messages, settings) for per-message translations   │
└──────────────────────────────────────────────────────────────────────────────────────┘
█N01: packages/client/src/components/MessageInput.tsx
█N02: packages/client/src/hooks/useChat.ts
█N03: packages/client/src/api.ts
█N04: packages/server/src/routes/messages.ts, packages/server/src/routes/channels.ts
█N05: packages/server/src/plugins/ws.ts, packages/server/src/routes/ws.ts
█N06: packages/client/src/hooks/wsConnection.ts, packages/client/src/hooks/useWebSocket.ts
█N07: packages/client/src/hooks/useChat.ts
█N08: packages/client/src/components/ChatView.tsx:870-905, MessageList.tsx, MessageItem.tsx
```

There is no optimistic insert: the sender sees their own message only when the server's `message:new`
comes back over the WebSocket, and the message returned by the POST is discarded (`useChat.ts:280`).
The store is plain React state in `useChat` (`messages`), re-created per open channel; history loads by
`GET /channels/:id/messages` when `channelId` changes (`useChat.ts:170-207`). Since the tab shares one
socket (aaeadf5), `handleWsMessage` checks the event's channel id against the open one, and the
subscription is ref-counted, so a channel another component also follows stays subscribed when one of
them unmounts (`wsConnection.ts:178-197`). The `useCallback` lists `[isDM, extraWsHandler, channelId]`
but not the notification context (`useChat.ts:160`), so a notification's title can still use the
channel and server names from an earlier render.

## A DM, with the encryption step

```oph
┌──────────────────────────────────────────────────────────────────────────────────────┐
│ █N01 useE2E() on ChatView mount  client/src/hooks/useE2E.ts:68-103                   │
│ loadKeyPair() from IndexedDB 'babelr-keys'; GET /auth/me; GET /users/:me/publickey   │
│ keySetup(local, onServer)  crypto/setup.ts                                           │
│   generate  nothing anywhere ─▶ make a P-256 ECDH pair, save, PUT /auth/publickey    │
│   publish   this device has one, the account none ─▶ publish ours                    │
│   ready     this device holds the account's key                                      │
│   missing   the account's key is elsewhere ─▶ not ready; nothing replaced            │
│   mismatch  this device's key is older ─▶ read with it (ready), but say so           │
│ ◆E2EKeyBanner on missing / mismatch: restore from a backup line, or start over       │
└──────────────────────────────────────────┬───────────────────────────────────────────┘
                                           │
                                           ▼
┌──────────────────────────────────────────────────────────────────────────────────────┐
│ █N02 ChatView passes { e2e, recipientId } to useChat only when dmMode, e2e.ready     │
│ and the other participant is known  (ChatView.tsx:272-303)                           │
└──────────────────────────────────────────┬───────────────────────────────────────────┘
                                           │
                                           ▼
┌──────────────────────────────────────────────────────────────────────────────────────┐
│ █N03 useChat.sendMessage ─▶ encryptForDM  useChat.ts:240-256                         │
│ not ready, or no recipient ─▶ throws "Encryption is not ready", nothing is sent      │
│ e2e.encrypt(content, recipientId)                                                    │
│   getSharedKey(recipient, fresh): sending always re-fetches GET /users/:id/publickey │
│     ─▶ importPublicKeyJWK ─▶ deriveSharedKey (ECDH ─▶ AES-GCM 256)   crypto/keys.ts  │
│   encryptMessage: fresh 12-byte IV, AES-GCM    crypto/encrypt.ts                     │
│ ─▶ { content: ciphertext, properties: { encrypted: true, iv } }                      │
└──────────────────────────────────────────┬───────────────────────────────────────────┘
                                           │
                                           ▼
┌──────────────────────────────────────────────────────────────────────────────────────┐
│ █N04 POST /api/dms/:dmId/messages  server/src/routes/dms.ts:310-328                  │
│ loadMyDM ─▶ createMessageInChannel: assertCanPostInDM (consent, blocks),             │
│ requireEncryptedInDM (plaintext refused, server/src/e2e-policy.ts:44)                │
│ stores ciphertext; broadcastToChannel(message:new); web push says "New message"      │
└──────────────────────────────────────────┬───────────────────────────────────────────┘
                                           │
                                           ▼
┌──────────────────────────────────────────────────────────────────────────────────────┐
│ █N05 useChat.handleWsMessage 'message:new'  useChat.ts:107-114                       │
│ isDM, e2e ready, properties.encrypted ─▶ e2e.decryptMsg(payload, recipientId)        │
│   cached partner key (5 min); on failure once more with a fresh key, else the        │
│   "Can't open this message on this device" text  ─▶ setMessages([...prev, msg])      │
│ desktop notification body = payload content, which is the ciphertext                 │
└──────────────────────────────────────────┬───────────────────────────────────────────┘
                                           │
                                           ▼
┌──────────────────────────────────────────────────────────────────────────────────────┐
│ █N06 render as for a channel; useDmPreviews decrypts each DM's lastMessage for the   │
│ sidebar; a DM opened from its URL reloads its history once E2E is ready              │
└──────────────────────────────────────────────────────────────────────────────────────┘
█N01: packages/client/src/hooks/useE2E.ts, crypto/setup.ts, crypto/store.ts, components/E2EKeyBanner.tsx
█N02: packages/client/src/components/ChatView.tsx
█N03: packages/client/src/hooks/useChat.ts, packages/client/src/hooks/useE2E.ts, packages/client/src/crypto/
█N04: packages/server/src/routes/dms.ts, packages/server/src/routes/channels.ts
█N05: packages/client/src/hooks/useChat.ts, packages/client/src/hooks/useE2E.ts:164-208
█N06: packages/client/src/hooks/useDmPreviews.ts, packages/client/src/hooks/useChat.ts:165-207
```

Since 7084d48 a device never replaces the account's key on its own. Before, a browser with no key pair
made one and published it over the account's, so the new device couldn't open anything older and the
old device stopped opening anything new (`crypto/setup.ts:2-10`). Now a second device is `missing`:
`e2e.ready` stays false, so DMs there don't decrypt and `encryptForDM` refuses to send, until
`E2EKeyBanner` either restores the key from a backup line or, after a confirm, starts over with
`claimKeyHere`, which makes this device's key the account's (`useE2E.ts:105-124`). The backup line is
made in Settings > Messages (`DMKeyBackup`): the key pair as JWKs, encrypted under a passphrase
(PBKDF2-SHA-256, 600,000 iterations, AES-GCM), and the server never sees it (`crypto/backup.ts`).
Settings also shows the key as a QR for the house phone app (`components/LinkPhone.tsx`).

Partner keys can change, so since f9eb1a7 a cached shared key is good for five minutes, sending always
re-checks the partner's current key, and a message that won't decrypt retries once with a fresh fetch
(`useE2E.ts:52-57`, `126-153`, `185-194`). One shared key per partner decrypts both sides of a 1:1 DM, so
the partner id, not the author id, is passed to `decryptMsg` (`useE2E.ts:24-27`). Edits and thread
replies go through the same `encryptForDM` with a new IV (`ChatView.tsx:509-553`). A DM's history loaded
before E2E was ready (a reload on `/dm/<id>`) used to stay ciphertext; the history effect now depends on
an `e2eKey` and reloads once it's ready (55e3ab8, `useChat.ts:165-207`). Plugins that read or write DMs
use a second implementation of the same key derivation, `pluginDM` in `client/src/crypto/dm.ts`, with
its own cache of shared keys.

Two things the diagram shows that a reader might not expect. The server's web push hides DM content
(`server/src/routes/channels.ts:227`), but the in-tab desktop notification in `useChat` passes the raw
`payload.message.content` for DMs too, so it shows base64 ciphertext (`client/src/hooks/useChat.ts:126-128`).
And because a received DM is appended only after its decryption promise resolves, two DMs arriving close
together could be appended in the order their decryptions finish rather than the order they were sent;
the code doesn't sort, and whether this happens in practice isn't something the code alone settles.
