# Tutorial (proposal)

Plans 8eb53ffb, the tutorial half. Drawn in `tutorial.oph`; built in `packages/client/src/tutorial/`.

A short guided tour of the real app, for any server, not only houses. It reuses the house
intro's tour machinery (`house/IntroOverlay.tsx`: a guide docked at the bottom, each step lighting
the elements marked `data-tour="..."`), with its own steps defined in the client instead of a
house's intro config.

## The steps

1. **The rail** (`data-tour="rail"`): your servers, Direct Messages, + to make or join one, ? for the manual.
2. **The sidebar**: People, Rooms (channels), Things (the tools).
3. **The composer**: Enter sends, Shift+Enter is a new line, @ mentions, + or paste to attach.
4. **A message**: hover (tap on a phone) to reply in a thread, react, edit, copy a reference.
5. **The header**: search with `from:` and `in:`, pins, mentions.
6. **Direct messages**: the lock, what it covers and what it doesn't (links `[[man:dms]]`).
7. **Settings and ?**: your language, two-factor sign-in, and the manual.

Each step names a target that's on screen; a step whose target isn't (no server joined yet, a
phone with the drawer shut) opens the drawer or says where it would be, never points at nothing.

## When it's offered

- Once, from onboarding's last step ("Take the 2-minute tour"), only if the person chooses it.
- Any time from the manual's front page.
- In a house with an intro, the intro runs first, and the tutorial is offered after, not stacked on it.

## What building it needs

- `data-tour` attributes on the seven targets (the intro already marks some).
- A tour source for the guide that isn't the house intro, and the steps' strings in
  `shared/src/i18n/strings.ts` so they translate like the rest of the UI.
- "Seen" is remembered per browser (localStorage, as the intro does). Per account would be a
  server setting and a migration; that's still Kohl's call, and nothing else changes if it moves.

## As built, beyond the drawing

- On a wide screen a part that isn't showing means no room is open, so the drawer and menu
  hints are only given on a phone.
- The composer step docks the guide at the top, so it doesn't cover what it's describing.
