// SPDX-License-Identifier: MIT
/**
 * The server's side of the DM key backup (docs/dm-key-login-backup.md): one opaque line per
 * person, encrypted in their browser with their password. The server checks its shape and
 * nothing more: the prefix, base64 after it, and a size cap. It never decodes it.
 */
import { eq, sql } from 'drizzle-orm';
import { actors } from './db/schema/actors.ts';
import { dmKeyBackups } from './db/schema/dm-key-backups.ts';
import type { createDb } from './db/index.ts';

export const KEY_BACKUP_PREFIX = 'babelr-dm-key-v1:';
export const KEY_BACKUP_MAX_BYTES = 8 * 1024;
/** Set in actors.properties when the person turned the backup off, so a sign-in doesn't make
 *  another one. Storing a backup again clears it. */
export const KEY_BACKUP_OFF = 'dmKeyBackupOff';

const SHAPE = /^babelr-dm-key-v1:[A-Za-z0-9+/]+={0,2}$/;

/** A backup line the server will store: prefix, base64, at most 8 KB. A JWK, or anything else
 *  in clear, doesn't fit the shape. */
export function isKeyBackupBlob(blob: unknown): blob is string {
  return (
    typeof blob === 'string' &&
    Buffer.byteLength(blob, 'utf8') <= KEY_BACKUP_MAX_BYTES &&
    SHAPE.test(blob)
  );
}

type Db = ReturnType<typeof createDb>;
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export function keyBackupOff(properties: unknown): boolean {
  return (properties as Record<string, unknown> | null)?.[KEY_BACKUP_OFF] === true;
}

/** Store (or replace) the person's backup and clear the "off" mark. */
export async function storeKeyBackup(db: Db | Tx, actorId: string, blob: string): Promise<void> {
  await db
    .insert(dmKeyBackups)
    .values({ actorId, blob, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: dmKeyBackups.actorId,
      set: { blob, updatedAt: new Date() },
    });
  await db
    .update(actors)
    .set({ properties: sql`coalesce(${actors.properties}, '{}'::jsonb) - ${KEY_BACKUP_OFF}` })
    .where(eq(actors.id, actorId));
}
