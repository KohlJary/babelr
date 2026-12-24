// SPDX-License-Identifier: MIT
import type { FastifyInstance } from 'fastify';
import * as argon2 from 'argon2';
import { eq, and, ne, sql } from 'drizzle-orm';
import '../types.ts';
import { actors } from '../db/schema/actors.ts';
import { collectionItems } from '../db/schema/collections.ts';
import { serverRoles, serverRoleAssignments } from '../db/schema/roles.ts';
import type { RegisterInput, LoginInput, ActorProfile } from '@babelr/shared';
import { isOnboardingStep } from '@babelr/shared';
import { lookupActorByHandle } from '../federation/resolve.ts';
import { broadcastActorUpdate } from '../federation/delivery.ts';
import { randomUUID, randomBytes } from 'crypto';
import { sendVerificationEmail, isEmailEnabled } from '../email.ts';
import * as OTPAuth from 'otpauth';
import QRCode from 'qrcode';
import { actorLikeType } from '../actor-kind.ts';
import { checkInvite, consumeInvite, isEmptyInstance, registrationInfo } from '../registration.ts';
import { INVITE_LOOKUP_RATE_LIMIT, LOGIN_RATE_LIMIT, REGISTER_RATE_LIMIT } from '../rate-limit.ts';
import { dmKeyBackups } from '../db/schema/dm-key-backups.ts';
import { KEY_BACKUP_OFF, isKeyBackupBlob, keyBackupOff, storeKeyBackup } from '../key-backup.ts';

/** Thrown inside the register transaction when the invite's last use
 *  went to someone else between the check and the insert. */
class InviteSpentError extends Error {}

const USERNAME_RE = /^[a-zA-Z0-9_]{3,32}$/;
const SKIP_EMAIL_VERIFICATION = process.env.SKIP_EMAIL_VERIFICATION === 'true';
const VERIFICATION_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;

interface PendingChallenge {
  actorId: string;
  expires: Date;
}
const pending2faChallenges = new Map<string, PendingChallenge>();

function generateRecoveryCodes(): string[] {
  return Array.from({ length: 10 }, () => randomBytes(4).toString('hex').toUpperCase());
}

function toProfile(actor: typeof actors.$inferSelect): ActorProfile {
  const props = actor.properties as Record<string, unknown> | null;
  return {
    id: actor.id,
    uri: actor.uri,
    preferredUsername: actor.preferredUsername,
    displayName: actor.displayName,
    preferredLanguage: actor.preferredLanguage ?? 'en',
    emailVerified: actor.emailVerified ?? false,
    totpEnabled: actor.totpEnabled ?? false,
    avatarUrl: (props?.avatarUrl as string) ?? null,
    summary: actor.summary,
    aliases: Array.isArray(props?.aliases) ? (props.aliases as string[]) : [],
    onboardedAt: typeof props?.onboardedAt === 'string' ? props.onboardedAt : null,
    onboardingStep: typeof props?.onboardingStep === 'string' ? props.onboardingStep : null,
    createdAt: actor.createdAt,
  };
}

export default async function authRoutes(fastify: FastifyInstance) {
  const db = fastify.db;
  const domain = fastify.config.domain;

  // What the sign-up form needs to know before anyone is signed in.
  // The base for links meant to be opened on another device (the DM key QR): PUBLIC_URL, or null.
  // A browser on localhost (the host machine) can't hand a phone a localhost link (Kohl, 2026-12-24).
  fastify.get('/auth/link-base', async () => ({ publicUrl: fastify.config.publicUrl ?? null }));

  fastify.get('/auth/registration', async () => {
    const mode = fastify.config.registration;
    return registrationInfo(mode, mode !== 'open' && (await isEmptyInstance(db)));
  });

  // Preview an invite link for someone not signed in yet: where it
  // leads and whether it still works. Says nothing about a code that
  // doesn't exist beyond "invalid", and is rate limited by IP.
  fastify.get<{ Params: { code: string } }>(
    '/invites/:code',
    { config: { rateLimit: INVITE_LOOKUP_RATE_LIMIT } },
    async (request, reply) => {
      const check = await checkInvite(db, request.params.code);
      if (!check.ok) return reply.status(check.status).send({ valid: false, error: check.error });
      // Who invited you, by name. Never the invite's `for` label or seeds:
      // those are the inviter's notes to the house (welcome.ts).
      const [inviter] = await db
        .select({ preferredUsername: actors.preferredUsername, displayName: actors.displayName })
        .from(actors)
        .where(eq(actors.id, check.invite.createdBy))
        .limit(1);
      return {
        valid: true,
        server: {
          id: check.server.id,
          name: check.server.displayName ?? check.server.preferredUsername,
        },
        ...(inviter
          ? { invitedBy: { name: inviter.displayName ?? inviter.preferredUsername } }
          : {}),
      };
    },
  );

  fastify.post<{ Body: RegisterInput }>(
    '/auth/register',
    { config: { rateLimit: REGISTER_RATE_LIMIT } },
    async (request, reply) => {
      const { username, email, password, preferredLanguage, inviteCode } = request.body ?? {};
      const mode = fastify.config.registration;

      // The first person on an empty instance may always register:
      // someone has to be able to make the first invite.
      const firstPerson = mode !== 'open' && (await isEmptyInstance(db));
      if (mode === 'closed' && !firstPerson) {
        return reply.status(403).send({ error: 'Registration is closed on this server' });
      }
      if (mode === 'invite' && !firstPerson && !inviteCode) {
        return reply.status(403).send({
          error: 'Registration on this server needs an invite link',
          inviteRequired: true,
        });
      }

      // An invite, when given, has to work in every mode: it's what joins
      // the new account to the server it came from. Checked before the
      // username and email, so a made-up code can't probe which emails
      // have accounts here.
      let invited: Extract<Awaited<ReturnType<typeof checkInvite>>, { ok: true }> | null = null;
      if (inviteCode) {
        const check = await checkInvite(db, inviteCode);
        if (!check.ok) {
          return reply.status(check.status).send({ error: check.error });
        }
        invited = check;
      }

      if (!USERNAME_RE.test(username)) {
        return reply.status(400).send({
          error: 'Username must be 3-32 characters, alphanumeric and underscores only',
        });
      }

      if (!email || !email.includes('@')) {
        return reply.status(400).send({ error: 'Valid email is required' });
      }

      if (!password || password.length < 12) {
        return reply.status(400).send({ error: 'Password must be at least 12 characters' });
      }

      // Check username uniqueness among local actors
      const [existing] = await db
        .select({ id: actors.id })
        .from(actors)
        .where(and(eq(actors.preferredUsername, username), eq(actors.local, true)))
        .limit(1);

      if (existing) {
        return reply.status(409).send({ error: 'Username already taken' });
      }

      // Check email uniqueness
      const [existingEmail] = await db
        .select({ id: actors.id })
        .from(actors)
        .where(eq(actors.email, email))
        .limit(1);

      if (existingEmail) {
        return reply.status(409).send({ error: 'Email already registered' });
      }

      const passwordHash = await argon2.hash(password);
      const protocol = fastify.config.secureCookies ? 'https' : 'http';
      const baseUri = `${protocol}://${domain}/users/${username}`;

      const skipVerification = SKIP_EMAIL_VERIFICATION || !isEmailEnabled();
      const token = skipVerification ? null : randomUUID();
      const tokenExpires = token ? new Date(Date.now() + VERIFICATION_TOKEN_TTL_MS) : null;

      // The account, the invite's use and the membership land together
      // or not at all.
      let actor: typeof actors.$inferSelect;
      try {
        actor = await db.transaction(async (tx) => {
          const [created] = await tx
            .insert(actors)
            .values({
              type: 'Person',
              preferredUsername: username,
              email,
              passwordHash,
              preferredLanguage: preferredLanguage ?? 'en',
              emailVerified: skipVerification,
              verificationToken: token,
              verificationTokenExpires: tokenExpires,
              uri: baseUri,
              inboxUri: `${baseUri}/inbox`,
              outboxUri: `${baseUri}/outbox`,
              followersUri: `${baseUri}/followers`,
              followingUri: `${baseUri}/following`,
              local: true,
            })
            .returning();

          if (invited) {
            if (!(await consumeInvite(tx, invited.invite.id))) throw new InviteSpentError();
            await tx
              .insert(collectionItems)
              .values({
                collectionUri: invited.server.followersUri!,
                itemUri: created.uri,
                itemId: created.id,
              })
              .onConflictDoNothing();
          }
          return created;
        });
      } catch (err) {
        if (err instanceof InviteSpentError) {
          return reply.status(410).send({ error: 'Invite has been used up' });
        }
        throw err;
      }

      if (invited) {
        fastify.log.info(
          { username: actor.preferredUsername, serverId: invited.server.id },
          'Registered through an invite',
        );
      }

      if (token) {
        void sendVerificationEmail(email, token, fastify.config).catch((err) =>
          fastify.log.error({ err }, 'Failed to send verification email'),
        );
      }

      // First user becomes instance admin
      const [userCount] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(actors)
        .where(and(eq(actors.type, 'Person'), eq(actors.kind, 'person'), eq(actors.local, true)));

      if (userCount.count === 1) {
        const currentProps = (actor.properties as Record<string, unknown>) ?? {};
        await db
          .update(actors)
          .set({ properties: { ...currentProps, instanceAdmin: true } })
          .where(eq(actors.id, actor.id));

        // Auto-join default server as owner
        const [defaultServer] = await db
          .select()
          .from(actors)
          .where(and(eq(actors.type, 'Group'), eq(actors.local, true)))
          .limit(1);

        if (defaultServer?.followersUri) {
          await db
            .insert(collectionItems)
            .values({
              collectionUri: defaultServer.followersUri,
              itemUri: actor.uri,
              itemId: actor.id,
              properties: { role: 'owner' },
            })
            .onConflictDoNothing();
          // ...and holds its Admin role, as a server's creator does.
          const [adminRole] = await db
            .select({ id: serverRoles.id })
            .from(serverRoles)
            .where(and(eq(serverRoles.serverId, defaultServer.id), eq(serverRoles.name, 'Admin')))
            .limit(1);
          if (adminRole) {
            await db
              .insert(serverRoleAssignments)
              .values({ serverId: defaultServer.id, actorId: actor.id, roleId: adminRole.id })
              .onConflictDoNothing();
          }
        }

        fastify.log.info(
          { username: actor.preferredUsername },
          'First user registered as instance admin',
        );
      }

      await fastify.createSession(actor.id, reply);

      return reply.status(201).send(toProfile(actor));
    },
  );

  fastify.post<{ Body: LoginInput }>(
    '/auth/login',
    { config: { rateLimit: LOGIN_RATE_LIMIT } },
    async (request, reply) => {
      const { email, password } = request.body ?? {};

      if (!email || !password) {
        return reply.status(400).send({ error: 'Email and password are required' });
      }

      const [actor] = await db
        .select()
        .from(actors)
        .where(and(eq(actors.email, email), eq(actors.local, true)))
        .limit(1);

      if (!actor || !actor.passwordHash) {
        return reply.status(401).send({ error: 'Invalid credentials' });
      }

      const valid = await argon2.verify(actor.passwordHash, password);
      if (!valid) {
        return reply.status(401).send({ error: 'Invalid credentials' });
      }

      // If 2FA is enabled, don't create a session yet — return a
      // challenge token so the client can prompt for the TOTP code.
      if (actor.totpEnabled) {
        const challengeToken = randomUUID();
        const expires = new Date(Date.now() + 5 * 60 * 1000);
        pending2faChallenges.set(challengeToken, {
          actorId: actor.id,
          expires,
        });
        return { twoFactorRequired: true, challengeToken };
      }

      // Destroy any existing session before creating a new one (rotation)
      await fastify.destroySession(request, reply);
      await fastify.createSession(actor.id, reply);

      return toProfile(actor);
    },
  );

  // Change password. `keyBackup` is this device's DM key wrapped with the new password
  // (docs/dm-key-login-backup.md): the hash and the backup change in one transaction, so the
  // backup is never left under a password that no longer signs in.
  fastify.put<{ Body: { currentPassword: string; newPassword: string; keyBackup?: unknown } }>(
    '/auth/password',
    async (request, reply) => {
      if (!request.actor) {
        return reply.status(401).send({ error: 'Not authenticated' });
      }

      const { currentPassword, newPassword, keyBackup } = request.body ?? {};

      if (!currentPassword || !newPassword) {
        return reply.status(400).send({ error: 'Current and new passwords are required' });
      }

      if (newPassword.length < 12) {
        return reply.status(400).send({ error: 'New password must be at least 12 characters' });
      }

      if (!request.actor.passwordHash) {
        return reply.status(400).send({ error: 'No password set for this account' });
      }

      const valid = await argon2.verify(request.actor.passwordHash, currentPassword);
      if (!valid) {
        return reply.status(403).send({ error: 'Current password is incorrect' });
      }

      if (keyBackup !== undefined && !isKeyBackupBlob(keyBackup)) {
        return reply.status(400).send({ error: 'keyBackup must be a DM key backup line' });
      }

      const actorId = request.actor.id;
      const newHash = await argon2.hash(newPassword);
      // A person who turned the backup off keeps it off, whatever a client sends.
      const storeBackup = typeof keyBackup === 'string' && !keyBackupOff(request.actor.properties);
      await db.transaction(async (tx) => {
        await tx.update(actors).set({ passwordHash: newHash }).where(eq(actors.id, actorId));
        if (storeBackup) await storeKeyBackup(tx, actorId, keyBackup);
      });

      return { ok: true, keyBackupStored: storeBackup };
    },
  );

  // The DM key backup: the person's keypair, wrapped in their browser with their password.
  // Their own session only: agent tokens never reach these (they aren't in the scope map, and
  // each route refuses a token itself too).
  fastify.get('/auth/key-backup', async (request, reply) => {
    if (!request.actor) return reply.status(401).send({ error: 'Not authenticated' });
    if (request.agentScopes) return reply.status(403).send({ error: 'Only the person reads this' });
    const [row] = await db
      .select({ blob: dmKeyBackups.blob })
      .from(dmKeyBackups)
      .where(eq(dmKeyBackups.actorId, request.actor.id))
      .limit(1);
    if (!row) {
      return reply
        .status(404)
        .send({ error: 'No DM key backup', off: keyBackupOff(request.actor.properties) });
    }
    return { blob: row.blob };
  });

  // `currentPassword` is optional: Settings sends it when turning the backup on, so a mistyped
  // password can't leave a backup that won't open. Sign-in has just checked it.
  fastify.put<{ Body: { blob?: unknown; currentPassword?: unknown } }>(
    '/auth/key-backup',
    async (request, reply) => {
      if (!request.actor) return reply.status(401).send({ error: 'Not authenticated' });
      if (request.agentScopes)
        return reply.status(403).send({ error: 'Only the person sets this' });
      const blob = request.body?.blob;
      if (!isKeyBackupBlob(blob)) {
        return reply
          .status(400)
          .send({ error: 'blob must be a babelr-dm-key-v1: line of at most 8 KB' });
      }
      const currentPassword = request.body?.currentPassword;
      if (currentPassword !== undefined) {
        const hash = request.actor.passwordHash;
        if (
          typeof currentPassword !== 'string' ||
          !hash ||
          !(await argon2.verify(hash, currentPassword))
        ) {
          return reply.status(403).send({ error: 'That password is incorrect' });
        }
      }
      await storeKeyBackup(db, request.actor.id, blob);
      return { ok: true };
    },
  );

  // Is this the account's current password? Checks only, writes nothing: "Open my saved copy"
  // asks before it treats a copy that won't open as made with an older password, so a typo
  // isn't mistaken for a password change. Rate limited like sign-in.
  fastify.post<{ Body: { password?: unknown } }>(
    '/auth/password/check',
    { config: { rateLimit: LOGIN_RATE_LIMIT } },
    async (request, reply) => {
      if (!request.actor) return reply.status(401).send({ error: 'Not authenticated' });
      if (request.agentScopes)
        return reply.status(403).send({ error: 'Only the person checks this' });
      const password = request.body?.password;
      if (typeof password !== 'string' || !password) {
        return reply.status(400).send({ error: 'password is required' });
      }
      const hash = request.actor.passwordHash;
      if (!hash || !(await argon2.verify(hash, password))) {
        return reply.status(403).send({ error: 'That password is incorrect' });
      }
      return { ok: true };
    },
  );

  fastify.delete('/auth/key-backup', async (request, reply) => {
    if (!request.actor) return reply.status(401).send({ error: 'Not authenticated' });
    if (request.agentScopes) return reply.status(403).send({ error: 'Only the person sets this' });
    const actorId = request.actor.id;
    await db.transaction(async (tx) => {
      await tx.delete(dmKeyBackups).where(eq(dmKeyBackups.actorId, actorId));
      await tx
        .update(actors)
        .set({
          properties: sql`coalesce(${actors.properties}, '{}'::jsonb) || ${JSON.stringify({ [KEY_BACKUP_OFF]: true })}::jsonb`,
        })
        .where(eq(actors.id, actorId));
    });
    return { ok: true };
  });

  fastify.post('/auth/logout', async (request, reply) => {
    await fastify.destroySession(request, reply);
    return { ok: true };
  });

  fastify.get('/auth/me', async (request, reply) => {
    if (!request.actor) {
      return reply.status(401).send({ error: 'Not authenticated' });
    }
    return toProfile(request.actor);
  });

  // List other users (for starting DMs)
  fastify.get('/users', async (request, reply) => {
    if (!request.actor) {
      return reply.status(401).send({ error: 'Not authenticated' });
    }

    const users = await db
      .select()
      .from(actors)
      .where(
        and(actorLikeType(actors.type), eq(actors.local, true), ne(actors.id, request.actor.id)),
      );

    return users.map((u) => ({
      id: u.id,
      preferredUsername: u.preferredUsername,
      displayName: u.displayName,
    }));
  });

  // Toggle DND mode
  fastify.put<{ Body: { dnd: boolean } }>('/auth/dnd', async (request, reply) => {
    if (!request.actor) return reply.status(401).send({ error: 'Not authenticated' });
    const { dnd } = request.body ?? {};
    const props = (request.actor.properties as Record<string, unknown>) ?? {};
    await db
      .update(actors)
      .set({ properties: { ...props, dnd: !!dnd }, updatedAt: new Date() })
      .where(eq(actors.id, request.actor.id));

    // Broadcast presence change
    fastify.broadcastToAllSubscribers({
      type: 'presence:update',
      payload: { actorId: request.actor.id, status: dnd ? 'dnd' : 'online' },
    });

    return { dnd: !!dnd };
  });

  // Configure quiet hours
  fastify.put<{
    Body: { enabled: boolean; startHour?: number; endHour?: number };
  }>('/auth/quiet-hours', async (request, reply) => {
    if (!request.actor) return reply.status(401).send({ error: 'Not authenticated' });
    const { enabled, startHour, endHour } = request.body ?? {};
    const props = (request.actor.properties as Record<string, unknown>) ?? {};
    await db
      .update(actors)
      .set({
        properties: {
          ...props,
          quietHours: {
            enabled: !!enabled,
            startHour: startHour ?? 22,
            endHour: endHour ?? 8,
          },
        },
        updatedAt: new Date(),
      })
      .where(eq(actors.id, request.actor.id));

    return {
      quietHours: { enabled: !!enabled, startHour: startHour ?? 22, endHour: endHour ?? 8 },
    };
  });

  // Get DND + quiet hours state
  fastify.get('/auth/dnd', async (request, reply) => {
    if (!request.actor) return reply.status(401).send({ error: 'Not authenticated' });
    const props = (request.actor.properties as Record<string, unknown>) ?? {};
    return {
      dnd: props.dnd === true,
      quietHours: (props.quietHours as Record<string, unknown>) ?? {
        enabled: false,
        startHour: 22,
        endHour: 8,
      },
    };
  });

  // Driving: whether the person's phone is connected to their car (the
  // house car app reports Android Auto's connection state; no location).
  // The app refreshes it while connected; a report older than
  // DRIVING_TTL_MS counts as not driving, so a phone that died in the car
  // doesn't leave it on. Only the person sets it, with their own session.
  fastify.put<{ Body: { driving?: unknown } }>('/auth/driving', async (request, reply) => {
    if (!request.actor) return reply.status(401).send({ error: 'Not authenticated' });
    if (request.agentScopes) return reply.status(403).send({ error: 'Only the person sets this' });
    const { driving } = request.body ?? {};
    if (typeof driving !== 'boolean') {
      return reply.status(400).send({ error: 'driving must be true or false' });
    }
    const [fresh] = await db
      .select({ properties: actors.properties })
      .from(actors)
      .where(eq(actors.id, request.actor.id))
      .limit(1);
    const props = (fresh?.properties as Record<string, unknown>) ?? {};
    const prev = props.driving as { on?: boolean; since?: string } | undefined;
    const now = new Date().toISOString();
    // `since` is when this state began; `at` is the latest report.
    const since = prev?.on === driving && prev.since ? prev.since : now;
    await db
      .update(actors)
      .set({
        properties: { ...props, driving: { on: driving, since, at: now } },
        updatedAt: new Date(),
      })
      .where(eq(actors.id, request.actor.id));
    return { driving, since };
  });

  // Read by the person and by the agents they sponsor (their house), so a
  // daemon or a Daedalus session can hold a pitch until a drive. Nobody else.
  fastify.get<{ Params: { userId: string } }>('/users/:userId/driving', async (request, reply) => {
    if (!request.actor) return reply.status(401).send({ error: 'Not authenticated' });
    const { userId } = request.params;
    if (request.actor.id !== userId && request.actor.sponsorId !== userId) {
      return reply.status(404).send({ error: 'Not found' });
    }
    const [user] = await db
      .select({ properties: actors.properties })
      .from(actors)
      .where(eq(actors.id, userId))
      .limit(1);
    if (!user) return reply.status(404).send({ error: 'Not found' });
    return drivingView((user.properties as Record<string, unknown>)?.driving);
  });

  // Look up a user by handle (supports remote via WebFinger)
  fastify.post<{ Body: { handle: string } }>('/users/lookup', async (request, reply) => {
    if (!request.actor) {
      return reply.status(401).send({ error: 'Not authenticated' });
    }

    const raw = (request.body?.handle ?? '').trim().replace(/^@/, '');
    if (!raw) return reply.status(400).send({ error: 'handle is required' });

    // Local username (no @domain) or @user@domain matching this instance
    const atIndex = raw.indexOf('@');
    if (atIndex === -1 || raw.slice(atIndex + 1) === domain) {
      const username = atIndex === -1 ? raw : raw.slice(0, atIndex);
      const [local] = await db
        .select()
        .from(actors)
        .where(
          and(
            eq(actors.preferredUsername, username),
            eq(actors.local, true),
            actorLikeType(actors.type),
          ),
        )
        .limit(1);
      if (!local) return reply.status(404).send({ error: 'User not found' });
      return {
        id: local.id,
        preferredUsername: local.preferredUsername,
        displayName: local.displayName,
        uri: local.uri,
      };
    }

    // Remote lookup via WebFinger
    const remote = await lookupActorByHandle(db, raw);
    if (!remote) return reply.status(404).send({ error: 'Remote user not found' });
    return {
      id: remote.id,
      preferredUsername: remote.preferredUsername,
      displayName: remote.displayName,
      uri: remote.uri,
    };
  });

  // The setup wizard: the step they're on (so it resumes there), or done.
  // A person's own session only; tokens never reach it (agents don't onboard).
  fastify.put<{ Body: { step?: unknown; done?: unknown } }>(
    '/auth/onboarding',
    async (request, reply) => {
      const me = request.actor;
      if (!me) return reply.status(401).send({ error: 'Not authenticated' });
      if (request.agentScopes || me.kind !== 'person') {
        return reply.status(403).send({ error: 'Only a person goes through setup' });
      }
      const { step, done } = request.body ?? {};
      if (done !== undefined && done !== true) {
        return reply.status(400).send({ error: 'done must be true' });
      }
      if (step !== undefined && !isOnboardingStep(step)) {
        return reply.status(400).send({ error: 'Unknown step' });
      }
      const props = { ...((me.properties as Record<string, unknown>) ?? {}) };
      if (step !== undefined) props.onboardingStep = step;
      if (done === true) {
        props.onboardedAt = new Date().toISOString();
        delete props.onboardingStep;
      }
      const [updated] = await db
        .update(actors)
        .set({ properties: props })
        .where(eq(actors.id, me.id))
        .returning();
      return toProfile(updated);
    },
  );

  // Update profile (displayName, summary/bio, avatarUrl, preferredLanguage)
  fastify.put<{
    Body: {
      displayName?: string;
      summary?: string;
      avatarUrl?: string;
      preferredLanguage?: string;
      aliases?: unknown;
    };
  }>('/auth/profile', async (request, reply) => {
    if (!request.actor) {
      return reply.status(401).send({ error: 'Not authenticated' });
    }

    const { displayName, summary, avatarUrl, preferredLanguage, aliases } = request.body;
    const updates: Record<string, unknown> = {};
    const nextProps: Record<string, unknown> = {
      ...((request.actor.properties as Record<string, unknown>) ?? {}),
    };

    if (displayName !== undefined) updates.displayName = displayName || null;
    if (summary !== undefined) updates.summary = summary || null;
    if (preferredLanguage !== undefined) updates.preferredLanguage = preferredLanguage;

    if (avatarUrl !== undefined) {
      nextProps.avatarUrl = avatarUrl || null;
      updates.properties = nextProps;
    }

    // Other names this account answers to (Plans resolves an approver named by
    // an alias to this account). Local usernames and other accounts' aliases
    // can't be taken.
    if (aliases !== undefined) {
      const want = Array.isArray(aliases) ? aliases : null;
      if (
        !want ||
        want.length > 8 ||
        !want.every((n) => typeof n === 'string' && /^[a-zA-Z0-9_]{3,32}$/.test(n))
      ) {
        return reply
          .status(400)
          .send({ error: 'aliases must be up to 8 names (letters, digits, _; 3-32 long)' });
      }
      const mine = request.actor.preferredUsername.toLowerCase();
      const list = [...new Set((want as string[]).map((n) => n.toLowerCase()))].filter(
        (n) => n !== mine,
      );
      for (const n of list) {
        const taken = (await db.execute(
          sql`SELECT 1 FROM actors WHERE local = true AND id <> ${request.actor.id}
              AND (lower(preferred_username) = ${n}
                   OR properties->'aliases' @> ${JSON.stringify([n])}::jsonb) LIMIT 1`,
        )) as unknown as unknown[];
        if (taken.length) {
          return reply.status(409).send({ error: `${n} is another account's name` });
        }
      }
      nextProps.aliases = list;
      updates.properties = nextProps;
    }

    const federatableFieldsTouched =
      displayName !== undefined || summary !== undefined || avatarUrl !== undefined;

    if (Object.keys(updates).length > 0) {
      await db.update(actors).set(updates).where(eq(actors.id, request.actor.id));
    }

    // Return updated profile
    const [updated] = await db
      .select()
      .from(actors)
      .where(eq(actors.id, request.actor.id))
      .limit(1);

    // Fan out Update(Actor) to every remote friend's inbox so
    // cross-instance friend lists reflect the new profile. Fire and
    // forget — federation failure shouldn't block the HTTP
    // response, and the delivery queue handles retries.
    if (federatableFieldsTouched) {
      broadcastActorUpdate(fastify, updated).catch((err) =>
        fastify.log.error({ err }, 'Actor update federation enqueue failed'),
      );
    }

    return toProfile(updated);
  });

  const B64URL_32 = /^[A-Za-z0-9_-]{43}$/; // 32-byte coordinate, base64url
  function isP256PublicJwk(k: unknown): boolean {
    if (!k || typeof k !== 'object' || Array.isArray(k)) return false;
    const j = k as Record<string, unknown>;
    return (
      j.kty === 'EC' &&
      j.crv === 'P-256' &&
      typeof j.x === 'string' &&
      B64URL_32.test(j.x) &&
      typeof j.y === 'string' &&
      B64URL_32.test(j.y) &&
      !('d' in j)
    );
  }

  function stripPrivate(k: unknown): unknown {
    if (!k || typeof k !== 'object' || Array.isArray(k)) return k;
    const rest = { ...(k as Record<string, unknown>) };
    delete rest.d;
    return rest;
  }

  // Store own public key for E2E encryption
  fastify.put<{ Body: { publicKey: JsonWebKey } }>('/auth/publickey', async (request, reply) => {
    if (!request.actor) {
      return reply.status(401).send({ error: 'Not authenticated' });
    }

    const { publicKey } = request.body ?? {};
    if (!publicKey) {
      return reply.status(400).send({ error: 'publicKey is required' });
    }
    // An ECDH P-256 public key and nothing else. A JWK with `d` is a
    // private key: refuse it rather than publish it to everyone.
    if (!isP256PublicJwk(publicKey)) {
      return reply.status(400).send({ error: 'publicKey must be a P-256 public JWK' });
    }

    const currentProps = (request.actor.properties as Record<string, unknown>) ?? {};
    await db
      .update(actors)
      .set({
        properties: {
          ...currentProps,
          publicKey: { kty: 'EC', crv: 'P-256', x: publicKey.x, y: publicKey.y },
        },
      })
      .where(eq(actors.id, request.actor.id));

    return { ok: true };
  });

  // Get a user's public key
  fastify.get<{ Params: { userId: string } }>(
    '/users/:userId/publickey',
    async (request, reply) => {
      if (!request.actor) {
        return reply.status(401).send({ error: 'Not authenticated' });
      }

      const [user] = await db
        .select()
        .from(actors)
        .where(eq(actors.id, request.params.userId))
        .limit(1);

      if (!user) {
        return reply.status(404).send({ error: 'User not found' });
      }

      // Only the public coordinates, whatever was stored before PUT
      // started checking: a key saved with its private part is never
      // handed out.
      const props = user.properties as Record<string, unknown> | null;
      const k = props?.publicKey;
      if (!isP256PublicJwk(stripPrivate(k))) return { publicKey: null };
      const j = k as Record<string, string>;
      return { publicKey: { kty: 'EC', crv: 'P-256', x: j.x, y: j.y } };
    },
  );

  // Get a user's public profile (for profile cards)
  fastify.get<{ Params: { userId: string } }>('/users/:userId/profile', async (request, reply) => {
    if (!request.actor) {
      return reply.status(401).send({ error: 'Not authenticated' });
    }

    const [user] = await db
      .select()
      .from(actors)
      .where(eq(actors.id, request.params.userId))
      .limit(1);

    if (!user) {
      return reply.status(404).send({ error: 'User not found' });
    }

    const props = user.properties as Record<string, unknown> | null;

    // Find mutual servers (both the requesting actor and target are members)
    const requesterMemberships = await db
      .select({ collectionUri: collectionItems.collectionUri })
      .from(collectionItems)
      .where(eq(collectionItems.itemUri, request.actor.uri));

    const targetMemberships = await db
      .select({ collectionUri: collectionItems.collectionUri })
      .from(collectionItems)
      .where(eq(collectionItems.itemUri, user.uri));

    const requesterUris = new Set(requesterMemberships.map((m) => m.collectionUri));
    const mutualUris = targetMemberships
      .filter((m) => requesterUris.has(m.collectionUri))
      .map((m) => m.collectionUri);

    const mutualServers: Array<{ id: string; name: string }> = [];
    for (const uri of mutualUris) {
      const [server] = await db
        .select({
          id: actors.id,
          displayName: actors.displayName,
          preferredUsername: actors.preferredUsername,
        })
        .from(actors)
        .where(and(eq(actors.followersUri, uri), eq(actors.type, 'Group')))
        .limit(1);
      if (server) {
        mutualServers.push({
          id: server.id,
          name: server.displayName ?? server.preferredUsername,
        });
      }
    }

    return {
      id: user.id,
      preferredUsername: user.preferredUsername,
      displayName: user.displayName,
      summary: user.summary,
      avatarUrl: (props?.avatarUrl as string) ?? null,
      createdAt: user.createdAt.toISOString(),
      mutualServers,
    };
  });

  // --- Email verification ---

  fastify.get<{ Querystring: { token?: string } }>('/auth/verify', async (request, reply) => {
    const { token } = request.query;
    if (!token) {
      return reply.status(400).send({ error: 'Token is required' });
    }

    const [actor] = await db
      .select()
      .from(actors)
      .where(eq(actors.verificationToken, token))
      .limit(1);

    if (!actor) {
      return reply.status(400).send({ error: 'Invalid or expired token' });
    }

    if (actor.verificationTokenExpires && new Date() > actor.verificationTokenExpires) {
      return reply.status(400).send({ error: 'Token has expired. Request a new one.' });
    }

    await db
      .update(actors)
      .set({
        emailVerified: true,
        verificationToken: null,
        verificationTokenExpires: null,
        updatedAt: new Date(),
      })
      .where(eq(actors.id, actor.id));

    // Redirect to the app — the client will see emailVerified: true
    // on the next getMe() call.
    // Relative, so it lands on whichever origin the link was opened
    // from (BABELR_DOMAIN, a tunnel, a reverse proxy).
    return reply.redirect('/?verified=1');
  });

  fastify.post('/auth/resend-verification', async (request, reply) => {
    if (!request.actor) {
      return reply.status(401).send({ error: 'Not authenticated' });
    }

    if (request.actor.emailVerified) {
      return reply.status(400).send({ error: 'Email already verified' });
    }

    if (!isEmailEnabled()) {
      return reply.status(503).send({ error: 'Email sending is not configured' });
    }

    const token = randomUUID();
    const expires = new Date(Date.now() + VERIFICATION_TOKEN_TTL_MS);

    await db
      .update(actors)
      .set({
        verificationToken: token,
        verificationTokenExpires: expires,
        updatedAt: new Date(),
      })
      .where(eq(actors.id, request.actor.id));

    if (request.actor.email) {
      void sendVerificationEmail(request.actor.email, token, fastify.config).catch((err) =>
        fastify.log.error({ err }, 'Failed to send verification email'),
      );
    }

    return { sent: true };
  });

  // --- Two-factor authentication (TOTP) ---

  fastify.post('/auth/2fa/setup', async (request, reply) => {
    if (!request.actor) return reply.status(401).send({ error: 'Not authenticated' });
    if (request.actor.totpEnabled) {
      return reply.status(400).send({ error: '2FA is already enabled' });
    }

    const secret = new OTPAuth.Secret({ size: 20 });
    const totp = new OTPAuth.TOTP({
      issuer: 'Babelr',
      label: request.actor.preferredUsername,
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      secret,
    });

    // Store the secret (not yet enabled — needs verification).
    await db
      .update(actors)
      .set({ totpSecret: secret.base32, updatedAt: new Date() })
      .where(eq(actors.id, request.actor.id));

    const otpauthUri = totp.toString();
    const qrDataUrl = await QRCode.toDataURL(otpauthUri);

    return { otpauthUri, qrDataUrl, secret: secret.base32 };
  });

  fastify.post<{ Body: { code: string } }>('/auth/2fa/verify', async (request, reply) => {
    if (!request.actor) return reply.status(401).send({ error: 'Not authenticated' });
    if (request.actor.totpEnabled) {
      return reply.status(400).send({ error: '2FA is already enabled' });
    }
    if (!request.actor.totpSecret) {
      return reply.status(400).send({ error: 'Call /auth/2fa/setup first' });
    }

    const { code } = request.body ?? {};
    if (!code) return reply.status(400).send({ error: 'Code is required' });

    const totp = new OTPAuth.TOTP({
      issuer: 'Babelr',
      label: request.actor.preferredUsername,
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      secret: OTPAuth.Secret.fromBase32(request.actor.totpSecret),
    });

    const delta = totp.validate({ token: code, window: 1 });
    if (delta === null) {
      return reply.status(400).send({ error: 'Invalid code' });
    }

    const recoveryCodes = generateRecoveryCodes();
    const hashedCodes = await Promise.all(recoveryCodes.map((c) => argon2.hash(c)));

    await db
      .update(actors)
      .set({
        totpEnabled: true,
        totpRecoveryCodes: hashedCodes,
        updatedAt: new Date(),
      })
      .where(eq(actors.id, request.actor.id));

    return { enabled: true, recoveryCodes };
  });

  fastify.post<{ Body: { challengeToken: string; code: string } }>(
    '/auth/2fa/challenge',
    { config: { rateLimit: LOGIN_RATE_LIMIT } },
    async (request, reply) => {
      const { challengeToken, code } = request.body ?? {};
      if (!challengeToken || !code) {
        return reply.status(400).send({ error: 'challengeToken and code are required' });
      }

      const challenge = pending2faChallenges.get(challengeToken);
      if (!challenge || new Date() > challenge.expires) {
        pending2faChallenges.delete(challengeToken);
        return reply.status(400).send({ error: 'Challenge expired or invalid' });
      }
      pending2faChallenges.delete(challengeToken);

      const [actor] = await db
        .select()
        .from(actors)
        .where(eq(actors.id, challenge.actorId))
        .limit(1);

      if (!actor || !actor.totpSecret) {
        return reply.status(400).send({ error: 'Invalid state' });
      }

      // Try TOTP code first.
      const totp = new OTPAuth.TOTP({
        issuer: 'Babelr',
        label: actor.preferredUsername,
        algorithm: 'SHA1',
        digits: 6,
        period: 30,
        secret: OTPAuth.Secret.fromBase32(actor.totpSecret),
      });

      let valid = totp.validate({ token: code, window: 1 }) !== null;

      // If TOTP didn't match, try recovery codes.
      if (!valid) {
        const stored = (actor.totpRecoveryCodes as string[]) ?? [];
        for (let i = 0; i < stored.length; i++) {
          if (await argon2.verify(stored[i], code)) {
            valid = true;
            // Consume the recovery code.
            const remaining = [...stored];
            remaining.splice(i, 1);
            await db
              .update(actors)
              .set({ totpRecoveryCodes: remaining, updatedAt: new Date() })
              .where(eq(actors.id, actor.id));
            break;
          }
        }
      }

      if (!valid) {
        return reply.status(401).send({ error: 'Invalid code' });
      }

      await fastify.destroySession(request, reply);
      await fastify.createSession(actor.id, reply);

      return toProfile(actor);
    },
  );

  fastify.post<{ Body: { code: string } }>('/auth/2fa/disable', async (request, reply) => {
    if (!request.actor) return reply.status(401).send({ error: 'Not authenticated' });
    if (!request.actor.totpEnabled) {
      return reply.status(400).send({ error: '2FA is not enabled' });
    }

    const { code } = request.body ?? {};
    if (!code) return reply.status(400).send({ error: 'Code is required' });

    const totp = new OTPAuth.TOTP({
      issuer: 'Babelr',
      label: request.actor.preferredUsername,
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      secret: OTPAuth.Secret.fromBase32(request.actor.totpSecret!),
    });

    if (totp.validate({ token: code, window: 1 }) === null) {
      return reply.status(400).send({ error: 'Invalid code' });
    }

    await db
      .update(actors)
      .set({
        totpEnabled: false,
        totpSecret: null,
        totpRecoveryCodes: [],
        updatedAt: new Date(),
      })
      .where(eq(actors.id, request.actor.id));

    return { disabled: true };
  });
}

/** A report older than this counts as not driving. The app refreshes every 10 minutes. */
export const DRIVING_TTL_MS = 30 * 60 * 1000;

export function drivingView(
  raw: unknown,
  now = Date.now(),
): { driving: boolean; since: string | null; stale: boolean } {
  const d = raw as { on?: unknown; since?: unknown; at?: unknown } | undefined;
  if (!d || typeof d.at !== 'string') return { driving: false, since: null, stale: false };
  const stale = now - Date.parse(d.at) > DRIVING_TTL_MS;
  const on = d.on === true && !stale;
  return { driving: on, since: on && typeof d.since === 'string' ? d.since : null, stale };
}
