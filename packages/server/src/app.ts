// SPDX-License-Identifier: MIT
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { stripApiPrefix } from './api-prefix.ts';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import fp from 'fastify-plugin';
import './types.ts';
import { createDb } from './db/index.ts';
import { loadConfig } from './config.ts';
import authPlugin from './plugins/auth.ts';
import { rateLimitOptions } from './rate-limit.ts';
import wsPlugin from './plugins/ws.ts';
import seedPlugin from './plugins/seed.ts';
import i18nSeedPlugin from './plugins/i18n-seed.ts';
import healthRoutes from './routes/health.ts';
import authRoutes from './routes/auth.ts';
import pairingRoutes from './routes/pairing.ts';
import channelRoutes from './routes/channels.ts';
import messageRoutes from './routes/messages.ts';
import agentStatusRoutes from './routes/agent-status.ts';
import channelSettingsRoutes from './routes/channel-settings.ts';
import wsRoutes from './routes/ws.ts';
import translateRoutes from './routes/translate.ts';
import serverRoutes from './routes/servers.ts';
import dmRoutes from './routes/dms.ts';
import dmConsentRoutes from './routes/dm-consent.ts';
import welcomeRoutes from './routes/welcome.ts';
import guestCardRoutes from './routes/guest-cards.ts';
import welcomeTrigger from './plugins/welcome-trigger.ts';
import friendsRoutes from './routes/friends.ts';
import i18nRoutes from './routes/i18n.ts';
import eventRoutes from './routes/events.ts';
import wikiRoutes from './routes/wiki.ts';
import thingThreadRoutes from './routes/thing-threads.ts';
import roleRoutes from './routes/roles.ts';
import searchRoutes from './routes/search.ts';
import federationPlugin from './plugins/federation.ts';
import uploadRoutes from './routes/uploads.ts';

/** Applied to everything under /uploads/: no script, no plugins, no forms. */
export const UPLOADS_CSP =
  "sandbox; default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'";
import fileRoutes from './routes/files.ts';
import wikiSeedPlugin from './plugins/wiki-seed.ts';
import embedRoutes from './routes/embeds.ts';
import auditRoutes from './routes/audit.ts';
import agentRoutes from './routes/agents.ts';
import houseRoutes from './routes/house.ts';
import agentPanelRoutes from './routes/agent-panel.ts';
import pluginSettingsRoutes from './routes/plugin-settings.ts';
import locationRoutes from './routes/location.ts';
import serverAgentRoutes from './routes/server-agents.ts';
import ssoRoutes from './routes/sso.ts';
import voiceRoutes from './routes/voice.ts';
import { initSfu, shutdownSfu } from './voice/sfu.ts';
import pluginLoader from './plugins/plugin-loader.ts';

export async function buildApp() {
  const config = loadConfig();
  const db = createDb(config.databaseUrl);
  const isProduction = process.env.NODE_ENV === 'production';

  const app = Fastify({
    logger: {
      level: isProduction ? 'info' : 'debug',
    },
    trustProxy: config.trustProxy,
    rewriteUrl: (req) => stripApiPrefix(req.url ?? '/'),
  });

  app.log.info(
    { registration: config.registration, publicUrl: config.publicUrl ?? null },
    'Registration mode',
  );
  if (config.registration === 'open' && config.publicUrl) {
    app.log.warn(
      'REGISTRATION is open and PUBLIC_URL is set: anyone who finds that URL can make an account. Set REGISTRATION=invite to require an invite link.',
    );
  }

  // Production error handler — no stack traces leaked
  app.setErrorHandler((error, _request, reply) => {
    const err = error as { statusCode?: number; message?: string };
    const statusCode = err.statusCode ?? 500;
    if (statusCode >= 500) {
      app.log.error(error);
      reply.status(500).send({ error: 'Internal server error' });
    } else {
      reply.status(statusCode).send({ error: err.message ?? 'Error' });
    }
  });

  // Decorate with db and config
  app.register(
    fp(
      async (fastify) => {
        fastify.decorate('db', db);
        fastify.decorate('config', config);
      },
      { name: 'db' },
    ),
  );

  app.register(fp(async () => {}, { name: 'config-plugin' }));

  // CORS — locked to configured domain in production
  const allowedOrigins = isProduction
    ? [`https://${config.domain}`, `http://${config.domain}`]
    : true;

  await app.register(cookie);
  await app.register(cors, {
    origin: allowedOrigins,
    credentials: true,
  });

  // ActivityPub servers POST to inboxes with `application/activity+json`
  // (or `application/ld+json`). Fastify's built-in JSON parser only
  // claims `application/json`, so without this every inbox delivery
  // would 415 before reaching the handler. Reuse Fastify's own JSON
  // parser implementation so the parsed body shape is identical to
  // what `application/json` routes receive.
  const jsonParser = app.getDefaultJsonParser('ignore', 'ignore');
  app.addContentTypeParser('application/activity+json', { parseAs: 'string' }, jsonParser);
  app.addContentTypeParser('application/ld+json', { parseAs: 'string' }, jsonParser);

  // Security headers. CORP must be `cross-origin` so federation peers
  // can load user-uploaded avatars and attachments served from this
  // instance (an <img> on bob's instance pointing at alice's instance
  // gets blocked otherwise, regardless of CORS). Helmet's default is
  // `same-origin` which is too strict for a federating system.
  await app.register(helmet, {
    contentSecurityPolicy: false, // CSP handled by Tauri for desktop; web uses default
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  });

  // Rate limiting: per actor, after auth (see rate-limit.ts)
  await app.register(rateLimit, rateLimitOptions);

  // File handling
  await app.register(multipart, { limits: { fileSize: 10 * 1024 * 1024 } });

  // Uploads directory
  const uploadsDir = join(process.cwd(), isProduction ? 'uploads' : '../../uploads');
  await app.register(fastifyStatic, {
    root: uploadsDir,
    prefix: '/uploads/',
    decorateReply: false,
    // Uploads are whatever people (and agents) send, served from this
    // origin by extension. Helmet's CSP is off for the app, so without
    // this an uploaded .html or .svg would run script as the Tower.
    // A sandboxing CSP on every upload makes an opened file an opaque,
    // script-less document; <img>/<video> embeds are unaffected.
    setHeaders: (res) => {
      res.setHeader('Content-Security-Policy', UPLOADS_CSP);
    },
  });

  // Serve client build in production
  const clientDistDir = join(
    process.cwd(),
    isProduction ? '../client/dist' : '../../packages/client/dist',
  );
  if (existsSync(clientDistDir)) {
    await app.register(fastifyStatic, {
      root: clientDistDir,
      prefix: '/',
      // This one decorates reply.sendFile (the uploads one can't: only one may).
      // The SPA fallback below needs it, or every deep link (/invite/:code) 404s.
      wildcard: false,
    });
  }

  // Plugins
  await app.register(authPlugin);
  await app.register(wsPlugin);
  await app.register(welcomeTrigger);
  await app.register(seedPlugin);
  await app.register(i18nSeedPlugin);

  // Email transport (SMTP config from env)
  const { initEmail } = await import('./email.ts');
  initEmail(app);

  // Web push (VAPID config from env)
  const { initPush } = await import('./push.ts');
  initPush(app);

  // Routes
  await app.register(healthRoutes);
  await app.register(authRoutes);
  await app.register(pairingRoutes);
  await app.register(channelRoutes);
  await app.register(messageRoutes);
  await app.register(agentStatusRoutes);
  await app.register(houseRoutes);
  await app.register(agentPanelRoutes);
  await app.register(pluginSettingsRoutes);
  await app.register(locationRoutes);
  await app.register(channelSettingsRoutes);
  await app.register(wsRoutes);
  await app.register(translateRoutes);
  await app.register(serverRoutes);
  await app.register(dmRoutes);
  await app.register(dmConsentRoutes);
  await app.register(welcomeRoutes);
  await app.register(guestCardRoutes);
  await app.register(friendsRoutes);
  await app.register(i18nRoutes);
  await app.register(eventRoutes);
  await app.register(wikiRoutes);
  await app.register(thingThreadRoutes);
  await app.register(roleRoutes);
  await app.register(searchRoutes);
  await app.register(federationPlugin);
  await app.register(uploadRoutes);
  await app.register(fileRoutes);
  await app.register(embedRoutes);
  await app.register(auditRoutes);
  await app.register(agentRoutes);
  await app.register(serverAgentRoutes);
  await app.register(ssoRoutes);
  await app.register(voiceRoutes);
  const { default: pushRoutes } = await import('./routes/push.ts');
  await app.register(pushRoutes);
  await app.register(pluginLoader);
  await app.register(wikiSeedPlugin);

  // SPA fallback — serve index.html for all non-API paths
  if (existsSync(clientDistDir)) {
    app.setNotFoundHandler((request, reply) => {
      // Don't serve HTML for API/federation/upload paths
      const path = request.url;
      app.log.warn({ path, method: request.method }, 'notFound handler hit');
      if (
        path.startsWith('/auth/') ||
        path.startsWith('/servers') ||
        path.startsWith('/channels') ||
        path.startsWith('/dms') ||
        path.startsWith('/translate') ||
        path.startsWith('/upload') ||
        path.startsWith('/users/') ||
        path.startsWith('/groups/') ||
        path.startsWith('/objects/') ||
        path.startsWith('/inbox') ||
        path.startsWith('/ws') ||
        path.startsWith('/health') ||
        path.startsWith('/search') ||
        path.startsWith('/notifications') ||
        path.startsWith('/mentions') ||
        path.startsWith('/.well-known') ||
        path.startsWith('/plugins/') ||
        path.startsWith('/voice/') ||
        path.startsWith('/embeds/') ||
        path.startsWith('/agents')
      ) {
        return reply.status(404).send({ error: 'Not found' });
      }
      // Anything matching a route-like path (POST, or a prefix that
      // looks like an endpoint) also returns JSON rather than HTML.
      // Catches plugin routes, federation paths we forgot to list, etc.
      if (request.method !== 'GET' || path.includes('?') || path.startsWith('/api')) {
        return reply.status(404).send({ error: 'Not found', path });
      }
      // Safety: if sendFile isn't decorated (dev without static plugin),
      // fall back to JSON 404 rather than crashing the request.
      if (typeof (reply as unknown as { sendFile?: unknown }).sendFile !== 'function') {
        return reply.status(404).send({ error: 'Not found' });
      }
      return reply.sendFile('index.html', clientDistDir);
    });
  }

  await initSfu(config);
  app.addHook('onClose', async () => {
    await shutdownSfu();
  });

  return app;
}
