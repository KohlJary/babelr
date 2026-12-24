// SPDX-License-Identifier: MIT
import { useState, useEffect, useCallback, useRef } from 'react';
import type { ActorProfile, RegisterInput, LoginInput } from '@babelr/shared';
import * as api from '../api';
import { signInBackup } from '../crypto/login-backup';
import type { StrandedRecovery } from '../crypto/login-backup';
import { loginBackupDeps } from './useE2E';
import { setKeyBackupNotice } from './keyBackupNotice';

/**
 * The DM key saved with the password (crypto/login-backup.ts), run while the password is still
 * in memory and before the app mounts, so useE2E finds the key already here. It never stops a
 * sign-in: anything that goes wrong only means no key came over this time.
 */
async function bringKeyWithPassword(password: string): Promise<StrandedRecovery | null> {
  try {
    const outcome = await signInBackup(password, loginBackupDeps);
    if (outcome.kind === 'stranded') return outcome.recovery;
    if (outcome.kind === 'conflict') setKeyBackupNotice('keyBackup.conflict');
    if (outcome.kind === 'unreadable') setKeyBackupNotice('keyBackup.unreadable');
    if (outcome.kind === 'stale-backup') setKeyBackupNotice('keyBackup.staleBackup');
  } catch (err) {
    console.warn('DM key backup at sign-in failed:', err);
  }
  return null;
}

/**
 * `rateLimitRecoveries` (from useRateLimit) re-asks who is signed in
 * after a rate-limited window passes: a 429 on /auth/me says nothing
 * about the session, so it keeps the loading state instead of showing
 * the login form (FINDINGS #73).
 */
export function useAuth(rateLimitRecoveries = 0) {
  const [actor, setActor] = useState<ActorProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [twoFactorChallenge, setTwoFactorChallenge] = useState<string | null>(null);
  /** A saved DM key that won't open with this password: KeyBackupRecovery asks first. */
  const [keyRecovery, setKeyRecovery] = useState<StrandedRecovery | null>(null);
  // Only across the 2FA step, then dropped: the password is never stored.
  const pendingPassword = useRef<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .getMe()
      .then((me) => {
        if (cancelled) return;
        setActor(me);
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof api.ApiError && err.status === 429) return; // retried on recovery
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [rateLimitRecoveries]);

  const handleLogin = useCallback(async (input: LoginInput) => {
    setError(null);
    try {
      const result = await api.login(input);
      if (result.type === '2fa') {
        pendingPassword.current = input.password;
        setTwoFactorChallenge(result.challengeToken);
      } else {
        setKeyRecovery(await bringKeyWithPassword(input.password));
        setActor(result.profile);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Login failed';
      setError(message);
      throw err;
    }
  }, []);

  const handleComplete2fa = useCallback(
    async (code: string) => {
      if (!twoFactorChallenge) return;
      setError(null);
      try {
        const profile = await api.complete2faChallenge(twoFactorChallenge, code);
        const password = pendingPassword.current;
        pendingPassword.current = null;
        if (password) setKeyRecovery(await bringKeyWithPassword(password));
        setTwoFactorChallenge(null);
        setActor(profile);
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Invalid code';
        setError(message);
        throw err;
      }
    },
    [twoFactorChallenge],
  );

  const handleRegister = useCallback(async (input: RegisterInput) => {
    setError(null);
    try {
      const profile = await api.register(input);
      // A first device: the key is made here now, and saved with the password.
      await bringKeyWithPassword(input.password);
      // Registering through an invite link already joined the server:
      // leave /invite/:code so the app doesn't treat it as a fresh join.
      if (input.inviteCode && window.location.pathname.startsWith('/invite/')) {
        window.history.replaceState(null, '', '/');
      }
      setActor(profile);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Registration failed';
      setError(message);
      throw err;
    }
  }, []);

  const handleLogout = useCallback(async () => {
    await api.logout();
    pendingPassword.current = null;
    setKeyRecovery(null);
    setActor(null);
  }, []);

  const finishKeyRecovery = useCallback(() => setKeyRecovery(null), []);

  const updateActor = useCallback((updated: ActorProfile) => {
    setActor(updated);
  }, []);

  return {
    actor,
    loading,
    error,
    twoFactorChallenge,
    keyRecovery,
    finishKeyRecovery,
    login: handleLogin,
    complete2fa: handleComplete2fa,
    register: handleRegister,
    logout: handleLogout,
    updateActor,
  };
}
