// SPDX-License-Identifier: MIT
import { pgTable, uuid, text, timestamp } from 'drizzle-orm/pg-core';
import { actors } from './actors.ts';

/**
 * One person's DM keypair, encrypted in their browser with a key derived from their account
 * password (a `babelr-dm-key-v1:` line, crypto/backup.ts). A new device that signs in with the
 * password opens it and has their DMs. The server can't read it and never parses past the prefix
 * (routes/key-backup.ts). Turning the backup off deletes the row.
 */
export const dmKeyBackups = pgTable('dm_key_backups', {
  actorId: uuid('actor_id')
    .primaryKey()
    .references(() => actors.id, { onDelete: 'cascade' }),
  blob: text('blob').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
