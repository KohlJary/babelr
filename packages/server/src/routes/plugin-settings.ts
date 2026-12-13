// SPDX-License-Identifier: MIT
import type { FastifyInstance } from 'fastify';
import { and, eq } from 'drizzle-orm';
import { PERMISSIONS, type PluginCatalog, type ServerPluginSettings } from '@babelr/shared';
import { pluginSettings } from '../db/schema/plugin-settings.ts';
import { registeredPlugins } from '../plugins/registered.ts';
import { isServerMember } from '../plugins/plugin-loader.ts';
import { hasPermission } from '../permissions.ts';
import { writeAuditLog } from '../audit.ts';

/**
 * The plugin catalog (from the installed manifests) and who turned what
 * off. A plugin is on unless a row in plugin_settings says otherwise:
 *
 *   GET /plugin-catalog                         every plugin, on for you or not
 *   PUT /me/plugins/:pluginId {enabled}         your own choice
 *   GET /servers/:serverId/plugins              what this server turned off
 *   PUT /servers/:serverId/plugins/:pluginId    MANAGE_SERVER, audited
 *
 * Closed to agent tokens (not in agent-scopes): these are a person's
 * settings and a server admin's, not something a token does.
 */

type Scope = 'actor' | 'server';

const known = () => new Set(registeredPlugins.map((m) => m.id));

export default async function pluginSettingsRoutes(fastify: FastifyInstance) {
  const { db } = fastify;

  const offFor = async (scope: Scope, ownerId: string): Promise<string[]> => {
    const rows = await db
      .select({ pluginId: pluginSettings.pluginId })
      .from(pluginSettings)
      .where(
        and(
          eq(pluginSettings.scope, scope),
          eq(pluginSettings.ownerId, ownerId),
          eq(pluginSettings.enabled, false),
        ),
      );
    const ids = known();
    return rows.map((r) => r.pluginId).filter((id) => ids.has(id));
  };

  const set = async (
    scope: Scope,
    ownerId: string,
    pluginId: string,
    enabled: boolean,
    by: string,
  ) => {
    await db
      .insert(pluginSettings)
      .values({ scope, ownerId, pluginId, enabled, updatedBy: by })
      .onConflictDoUpdate({
        target: [pluginSettings.scope, pluginSettings.ownerId, pluginSettings.pluginId],
        set: { enabled, updatedBy: by, updatedAt: new Date() },
      });
  };

  fastify.get('/plugin-catalog', async (request, reply): Promise<PluginCatalog | void> => {
    const me = request.actor;
    if (!me) return reply.status(401).send({ error: 'Not authenticated' });
    const off = new Set(await offFor('actor', me.id));
    return {
      plugins: registeredPlugins.map((m) => ({
        id: m.id,
        name: m.name,
        version: m.version,
        description: m.description ?? null,
        on: !off.has(m.id),
      })),
    };
  });

  fastify.put<{ Params: { pluginId: string }; Body: { enabled?: unknown } }>(
    '/me/plugins/:pluginId',
    async (request, reply) => {
      const me = request.actor;
      if (!me) return reply.status(401).send({ error: 'Not authenticated' });
      const { pluginId } = request.params;
      if (!known().has(pluginId)) return reply.status(404).send({ error: 'No such plugin' });
      const enabled = request.body?.enabled;
      if (typeof enabled !== 'boolean')
        return reply.status(400).send({ error: 'enabled must be true or false' });
      await set('actor', me.id, pluginId, enabled, me.id);
      return { id: pluginId, on: enabled };
    },
  );

  fastify.get<{ Params: { serverId: string } }>(
    '/servers/:serverId/plugins',
    async (request, reply): Promise<ServerPluginSettings | void> => {
      const me = request.actor;
      if (!me) return reply.status(401).send({ error: 'Not authenticated' });
      const { serverId } = request.params;
      if (!(await isServerMember(fastify, me, serverId)))
        return reply.status(404).send({ error: 'Server not found' });
      return {
        off: await offFor('server', serverId),
        canManage: await hasPermission(db, serverId, me.id, PERMISSIONS.MANAGE_SERVER),
      };
    },
  );

  fastify.put<{ Params: { serverId: string; pluginId: string }; Body: { enabled?: unknown } }>(
    '/servers/:serverId/plugins/:pluginId',
    async (request, reply) => {
      const me = request.actor;
      if (!me) return reply.status(401).send({ error: 'Not authenticated' });
      const { serverId, pluginId } = request.params;
      if (!(await isServerMember(fastify, me, serverId)))
        return reply.status(404).send({ error: 'Server not found' });
      if (!(await hasPermission(db, serverId, me.id, PERMISSIONS.MANAGE_SERVER)))
        return reply.status(403).send({ error: 'Missing permission: MANAGE_SERVER' });
      const plugin = registeredPlugins.find((m) => m.id === pluginId);
      if (!plugin) return reply.status(404).send({ error: 'No such plugin' });
      const enabled = request.body?.enabled;
      if (typeof enabled !== 'boolean')
        return reply.status(400).send({ error: 'enabled must be true or false' });
      await set('server', serverId, pluginId, enabled, me.id);
      await writeAuditLog(db, {
        serverId,
        actorId: me.id,
        category: 'server',
        action: enabled ? 'plugin.enable' : 'plugin.disable',
        summary: `${enabled ? 'Turned on' : 'Turned off'} ${plugin.name}`,
        details: { pluginId },
      });
      return { id: pluginId, on: enabled };
    },
  );
}
