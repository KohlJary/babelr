// SPDX-License-Identifier: MIT
import { pgTable, uuid, text, boolean, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import { actors } from './actors.ts';

/**
 * Which plugins are on, per server and per person. A plugin is on unless a
 * row here turns it off: `scope` 'server' (a server's admins chose; the
 * owner is the server's actor) or 'actor' (a person chose for themselves).
 * Turning one off hides its views and panels there; its data stays.
 */
export const pluginSettings = pgTable(
  'plugin_settings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    scope: text('scope').notNull(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => actors.id, { onDelete: 'cascade' }),
    pluginId: text('plugin_id').notNull(),
    enabled: boolean('enabled').notNull(),
    updatedBy: uuid('updated_by').references(() => actors.id, { onDelete: 'set null' }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('plugin_settings_owner_idx').on(table.scope, table.ownerId, table.pluginId),
  ],
);
