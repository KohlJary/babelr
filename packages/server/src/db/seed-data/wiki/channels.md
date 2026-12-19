# Channels & Messaging

## Channel types

- **Text** (#): chat with markdown, reactions, threads and embeds
- **Voice** (🔊): calls with audio, video and screen sharing ([[man:voice]])
- **Private** (🔒): invite-only; only members see it

Making channels takes the server's Manage channels permission, which moderators and admins have. The **+ Create channel** button shows for everyone, but the server only lets those roles through.

Each channel has a bell to **mute** it (no unread badge, no push notifications) and, for moderators, ⚙ **Channel settings**: name, category, topic, description and slow mode. The **Glossary** holds terms the translator should know.

## Writing

- **Enter** sends, **Shift+Enter** starts a new line.
- Markdown works: **bold**, *italic*, `code`, lists, links and fenced code blocks with highlighting.
- **@** starts a mention; pick with the arrow keys and Enter or Tab.
- Attach files with **+**, by dragging them in, or by pasting an image. Each file can be up to 10 MB.

## On a message

Hover over a message (on a phone, tap it) for:

- **Reply**: opens the thread beside the chat, so replies don't crowd the channel
- **Add reaction**
- **Edit** and **Delete** your own messages (moderators can delete others'; deleting can't be undone)
- **📌 Pin**: needs Manage messages, so in practice moderators and admins
- **New wiki page from message** (in a server channel)
- **Copy reference**: puts `[[msg:...]]` on your clipboard to embed the message elsewhere

## Finding things

- **📌** in the header lists the channel's pinned messages.
- **@** in the header lists every message that mentions you.
- **🔍 Search** looks through messages. Narrow it with `from:user`, `in:channel`, `before:2026-01-31`, `after:...` and `has:file`, `has:link` or `has:image`. Direct messages can't be searched, because the server can't read them.

## Embeds

Any `[[kind:slug]]` in a message shows as a live card: `[[wiki:...]]`, `[[msg:...]]`, `[[event:...]]`, `[[file:...]]`, `[[img:...]]`, and the tools' own kinds like `[[poll:...]]` and `[[plan:...]]`. See [[man:embedding]].

## Direct messages

Direct messages are one to one and end-to-end encrypted, with limits worth knowing: see [[man:dms]].
