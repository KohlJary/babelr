# Client diagrams

Ophanic (box-drawing) diagrams of Babelr's web client, `packages/client/src`, and the client side of
plugins. They were drawn from the code on 2026-11-24 and checked against it again on 2026-12-14; every
fact in them has a file path beside it, so check the code when the two disagree. Lint them with `daedalus oph check docs/ophanic`.

| File | Diagrams | What it answers |
|---|---|---|
| [overview.md](overview.md) | boot and screen gate; links (the router); the ChatView shell; where state lives; how it reaches the server; service worker and push | What runs first, what decides the screen, what a link opens, where data is held, and which paths go to the server over REST and WebSocket |
| [views.md](views.md) | view dispatch; built-in views; plugin views | What can fill the main panel, where each is opened from, and what it is made of |
| [plugins.md](plugins.md) | registration into the four registries; the Daybook end to end | How a plugin's client code gets into the shell and where its UI mounts |
| [data-flow.md](data-flow.md) | a channel message; a DM with its encryption step and its key setup | What happens between pressing send and seeing the message, where encryption fits, and what a device does with its DM key |
| [components.oph](components.oph) | none | Which file defines each ◆Name in the diagrams (it is also what the lint resolves ◆ references against) |

`docs/ARCHITECTURE.md` disagrees with the code in two places these diagrams touch. It says translation
happens entirely in the client and the server never sees translated content (line 11), but the Anthropic
and OpenAI providers post to the server's `/api/translate` (`translation/anthropic-provider.ts:20`,
`translation/openai-provider.ts:27`); its own line 75 says only Ollama keeps the server out of the path.
And it says a click on a `#wiki/<slug>` link opens the WikiPanel (line 120); `ChatView` opens the embed
sidebar preview instead (`components/ChatView.tsx:609-621`).
