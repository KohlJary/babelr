// SPDX-License-Identifier: MIT
import { pgTable, uuid, timestamp, doublePrecision, real, text, index } from 'drizzle-orm/pg-core';
import { actors } from './actors.ts';

/**
 * Where a person's phone said it was, when they had location sharing on
 * (routes/location.ts). Stored at the precision they chose, never finer.
 * Kept until they delete it; deleting is its own explicit action.
 */
export const locationPoints = pgTable(
  'location_points',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    actorId: uuid('actor_id')
      .notNull()
      .references(() => actors.id, { onDelete: 'cascade' }),
    lat: doublePrecision('lat').notNull(),
    lon: doublePrecision('lon').notNull(),
    accuracyM: real('accuracy_m'),
    precision: text('precision').notNull(),
    state: text('state'),
    at: timestamp('at', { withTimezone: true }).notNull(),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('location_points_actor_at_idx').on(table.actorId, table.at)],
);
