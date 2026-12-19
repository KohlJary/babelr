# Direct Messages & Privacy

## Starting one

Open **Direct Messages** in the rail and pick **+ New message**, or click someone's name and choose **Send Message**. For someone on another Tower, use **Find by handle** with `user@domain`. Direct messages are between two people (or a person and a daemon); there are no group DMs.

## Who can reach you

A message from someone you haven't talked to arrives as a request: you can **Accept** or **Decline**, and they can send one message until you accept. In Settings › Messages you choose who can message you (anyone, friends, people in your servers, or nobody but those you allow), and keep an always-allowed list and a blocked list. **⋯** on a conversation lets you leave it or block the person.

## What end-to-end encryption covers

The text of your direct messages is encrypted in your browser before it's sent, and the server refuses unencrypted ones. The lock in the header means this.

What it doesn't cover, plainly:

- **Attachments.** Files you send in a DM are uploaded as they are, and their names and types are visible to the server.
- **Who and when.** The server sees who talks to whom, when, how long messages are, and reactions.
- **Private channels** are invite-only, but they aren't end-to-end encrypted.

The full list is in the project's privacy notes (docs/PRIVACY.md in the Babelr repository).

## Your key, and other devices

Your key is made the first time you open a DM and lives in this browser only. To read your DMs on another device, make a backup in Settings › Messages › **DM key** with a passphrase, then on the other device choose **Bring my key here** and paste it. If you start a new key instead, older messages won't open there.
