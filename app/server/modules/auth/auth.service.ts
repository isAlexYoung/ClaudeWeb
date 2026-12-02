import { createHash, randomBytes } from 'node:crypto';

import { AppError } from '@/shared/utils.js';

import type { createLoginLockout } from './login-lockout.service.js';

type AuthUser = {
  id: number;
  username: string;
};

type LoginSessionRecord = {
  id: string;
  user_id: number;
  password_generation: string;
  via: string;
  ip: string | null;
  user_agent: string | null;
  created_at: number;
  last_seen_at: number;
  last_active_at: number;
};

type AuthDependencies<User extends AuthUser> = {
  owner: {
    /** The one account every login signs in as; created on first login. */
    ensure(): User;
    getById(userId: number): User | undefined;
    recordLogin(userId: number): void;
  };
  sessions: {
    create(session: Omit<LoginSessionRecord, 'last_seen_at' | 'last_active_at'>): void;
    get(sessionId: string): LoginSessionRecord | undefined;
    list(): LoginSessionRecord[];
    touch(sessionId: string, at: number): void;
    markActive(sessionId: string, at: number): void;
    delete(sessionId: string): void;
    deleteStale(currentGeneration: string, seenBefore: number): void;
  };
  password: {
    /** Null when no password is set on this server. */
    verify(password: string): Promise<{ matches: boolean; generation: string } | null>;
    currentGeneration(): string | null;
  };
  lockout: ReturnType<typeof createLoginLockout>;
  signToken(claims: { userId: number; username: string; sid: string }): string;
  createSessionId(): string;
  now(): number;
};

/** How many devices may be signed in at once. */
const MAX_DEVICES = 3;
// last_seen_at is written at most once a minute, not on every request.
const SESSION_TOUCH_INTERVAL_MS = 60_000;
const ACTIVITY_INTERVAL_MS = 30_000;
// Tokens live 7 days; a session unseen for longer can no longer be used.
const SESSION_UNUSED_LIMIT_MS = 8 * 24 * 60 * 60_000;
// A device with no live WebSocket connection (closed browser, or CMCP closed /
// dropped without logging out) expires after 3 minutes so its slot is freed
// instead of blocking reconnects with AUTH_DEVICE_LIMIT.
const DISCONNECTED_SESSION_LIMIT_MS = 3 * 60_000;
// A device signed in by hand in a browser ends after an hour without real use
// (input, or a chat that is working), even while the tab stays open.
const WEB_IDLE_LIMIT_MS = 60 * 60_000;
// CMCP trades the password for a code and opens the page with it; the page
// signs in with the code. A code is used once and lives two minutes.
const CMCP_CODE_LIFETIME_MS = 2 * 60_000;
const CMCP_CODES_KEPT = 20;

/** The device list never shows session ids, only this stand-in for one. */
function sessionRef(sessionId: string): string {
  return createHash('sha256').update(sessionId).digest('hex').slice(0, 16);
}

/** A short name for the device a browser runs on, from its User-Agent. */
function describeDevice(userAgent: string | null): string {
  const ua = userAgent ?? '';
  const system = /iPhone/.test(ua) ? 'iPhone'
    : /iPad/.test(ua) ? 'iPad'
    : /Android/.test(ua) ? (/Mobile/.test(ua) ? 'Android phone' : 'Android tablet')
    : /Windows/.test(ua) ? 'Windows PC'
    : /Macintosh|Mac OS X/.test(ua) ? 'Mac'
    : /CrOS/.test(ua) ? 'Chromebook'
    : /Linux/.test(ua) ? 'Linux PC'
    : '';
  const browser = /Edg\//.test(ua) ? 'Edge'
    : /Firefox\//.test(ua) ? 'Firefox'
    : /Chrome\//.test(ua) ? 'Chrome'
    : /Safari\//.test(ua) ? 'Safari'
    : '';
  return [system, browser].filter(Boolean).join(' · ');
}

function lockedError(seconds: number): AppError {
  return new AppError(`Too many failed attempts. Try again in ${seconds} seconds.`, {
    code: 'AUTH_LOCKED',
    statusCode: 429,
    details: { retryAfterSeconds: seconds },
  });
}

/**
 * Creates the Auth application service: one login password set by root, a
 * per-IP lockout, and server-side sessions (signed-in devices) so logout ends
 * one device, a new password ends them all, and at most three are signed in.
 */
export function createAuthService<User extends AuthUser>(dependencies: AuthDependencies<User>) {
  // Counts live authenticated WebSocket connections (browser /ws, CMCP /cmcp-ws,
  // etc.) per session so connected devices stay alive while disconnected ones
  // expire after DISCONNECTED_SESSION_LIMIT_MS.
  const activeConnections = new Map<string, number>();
  const isConnected = (sessionId: string) => (activeConnections.get(sessionId) ?? 0) > 0;
  const expired = (session: LoginSessionRecord, now: number) =>
    (!isConnected(session.id) && now - session.last_seen_at > DISCONNECTED_SESSION_LIMIT_MS)
    || (session.via === 'web' && now - session.last_active_at > WEB_IDLE_LIMIT_MS);
  const removeSession = (sessionId: string) => {
    dependencies.sessions.delete(sessionId);
    activeConnections.delete(sessionId);
  };
  const cmcpCodes = new Map<string, { generation: string; expiresAt: number; sessionId?: string }>();

  /** Checks the password against the per-IP lockout; returns its generation. */
  async function checkPassword(input: { password: unknown; ip: string }): Promise<string> {
    const password = typeof input.password === 'string' ? input.password : '';
    if (!password) {
      throw new AppError('Enter the password', { code: 'AUTH_PASSWORD_REQUIRED', statusCode: 400 });
    }
    const secondsLocked = dependencies.lockout.secondsLocked(input.ip);
    if (secondsLocked > 0) throw lockedError(secondsLocked);

    const result = await dependencies.password.verify(password);
    if (!result) {
      throw new AppError('No login password is set on this server. As root, run: claudeweb password --set', {
        code: 'AUTH_PASSWORD_NOT_SET',
        statusCode: 503,
      });
    }
    if (!result.matches) {
      const failure = dependencies.lockout.recordFailure(input.ip);
      if (failure.lockedForSeconds > 0) throw lockedError(failure.lockedForSeconds);
      throw new AppError('Wrong password', {
        code: 'AUTH_INVALID_PASSWORD',
        statusCode: 401,
        details: { attemptsBeforeLock: failure.attemptsBeforeLock },
      });
    }
    dependencies.lockout.recordSuccess(input.ip);
    return result.generation;
  }

  /**
   * Signs this device in. When other devices are signed in, the caller first
   * gets AUTH_CHOICE_REQUIRED with their list and must say `join` (keep them;
   * when three are in, `replace` names the one to sign out) or `takeover`
   * (sign all of them out).
   */
  function openSession(generation: string, input: { ip: string; userAgent: string | null; mode?: unknown; replace?: unknown; via: 'web' | 'cmcp' }) {
    const mode = input.mode === 'join' || input.mode === 'takeover' ? input.mode : null;
    const now = dependencies.now();
    dependencies.sessions.deleteStale(generation, now - SESSION_UNUSED_LIMIT_MS);
    const others = liveSessions(generation);
    if (others.length > 0) {
      if (!mode) {
        throw new AppError('Another device is signed in', {
          code: 'AUTH_CHOICE_REQUIRED', statusCode: 409, details: describe(others, null),
        });
      }
      if (mode === 'takeover') {
        for (const session of others) removeSession(session.id);
      } else if (others.length >= MAX_DEVICES) {
        const replaced = others.find((session) => sessionRef(session.id) === input.replace);
        if (!replaced) {
          throw new AppError(`At most ${MAX_DEVICES} devices can be signed in. Choose one to sign out.`, {
            code: 'AUTH_DEVICE_LIMIT', statusCode: 409, details: describe(others, null),
          });
        }
        removeSession(replaced.id);
      }
    }

    const user = dependencies.owner.ensure();
    const sessionId = dependencies.createSessionId();
    dependencies.sessions.create({
      id: sessionId,
      user_id: user.id,
      password_generation: generation,
      via: input.via,
      ip: input.ip,
      user_agent: input.userAgent,
      created_at: now,
    });
    dependencies.owner.recordLogin(user.id);

    return {
      success: true,
      user: { id: user.id, username: user.username },
      token: dependencies.signToken({ userId: user.id, username: user.username, sid: sessionId }),
    };
  }

  function dropExpiredCodes(now: number) {
    for (const [code, entry] of cmcpCodes) if (entry.expiresAt <= now) cmcpCodes.delete(code);
  }

  /** Sessions that still count as signed in, oldest first; ended ones are removed. */
  function liveSessions(generation: string): LoginSessionRecord[] {
    const now = dependencies.now();
    const live: LoginSessionRecord[] = [];
    for (const session of dependencies.sessions.list()) {
      if (session.password_generation !== generation || expired(session, now)
        || now - session.last_seen_at > SESSION_UNUSED_LIMIT_MS) {
        removeSession(session.id);
      } else {
        live.push(session);
      }
    }
    return live.sort((a, b) => a.created_at - b.created_at);
  }

  function describe(sessions: LoginSessionRecord[], currentId: string | null) {
    return {
      max: MAX_DEVICES,
      logins: sessions.map((session, index) => ({
        ref: sessionRef(session.id),
        device: describeDevice(session.user_agent),
        via: session.via === 'cmcp' ? 'cmcp' : 'claudeweb',
        ip: session.ip ?? '',
        at: session.created_at,
        // The oldest login is the main device: it alone may update ClaudeWeb.
        main: index === 0,
        current: session.id === currentId,
      })),
    };
  }

  /** The session behind a token, or null when it no longer counts as signed in. */
  function checkSession(sessionId: string, userId?: number): LoginSessionRecord | null {
    const generation = dependencies.password.currentGeneration();
    const session = dependencies.sessions.get(sessionId);
    if (!session) return null;
    if (!generation || session.password_generation !== generation
      || (userId !== undefined && session.user_id !== userId) || expired(session, dependencies.now())) {
      removeSession(session.id);
      return null;
    }
    return session;
  }

  return {
    getStatus() {
      return {
        passwordConfigured: dependencies.password.currentGeneration() !== null,
        isAuthenticated: false,
      };
    },

    /** Checks the password and signs this browser in (see openSession for other devices). */
    async login(input: { password: unknown; ip: string; userAgent: string | null; mode?: unknown; replace?: unknown }) {
      const generation = await checkPassword(input);
      return openSession(generation, { ...input, via: 'web' });
    },

    /**
     * CMCP's sign-in, first half: the saved password, checked under the same
     * lockout, becomes a one-time code that CMCP puts in the address it opens.
     */
    async createCmcpCode(input: { password: unknown; ip: string }) {
      const generation = await checkPassword(input);
      const now = dependencies.now();
      dropExpiredCodes(now);
      while (cmcpCodes.size >= CMCP_CODES_KEPT) cmcpCodes.delete(cmcpCodes.keys().next().value as string);
      const code = randomBytes(32).toString('base64url');
      cmcpCodes.set(code, { generation, expiresAt: now + CMCP_CODE_LIFETIME_MS });
      return { code, expiresInSeconds: CMCP_CODE_LIFETIME_MS / 1000 };
    },

    /** CMCP's browser joins its authenticated tool connection without consuming another device slot. */
    createCmcpSessionCode(sessionId: string) {
      const session = checkSession(sessionId);
      if (!session || session.via !== 'cmcp') {
        throw new AppError('CMCP session expired', { code: 'AUTH_TOKEN_EXPIRED', statusCode: 401 });
      }
      const now = dependencies.now();
      dropExpiredCodes(now);
      while (cmcpCodes.size >= CMCP_CODES_KEPT) cmcpCodes.delete(cmcpCodes.keys().next().value as string);
      const code = randomBytes(32).toString('base64url');
      cmcpCodes.set(code, { generation: session.password_generation, expiresAt: now + CMCP_CODE_LIFETIME_MS, sessionId });
      return { code, expiresInSeconds: CMCP_CODE_LIFETIME_MS / 1000 };
    },

    /**
     * Second half: the page signs in with the code. The device choice works as
     * for a password; the code stays usable while the user chooses. CMCP logins
     * stay alive while connected (not ended by the web idle hour), and expire
     * after DISCONNECTED_SESSION_LIMIT_MS once all connections close.
     */
    redeemCmcpCode(input: { code: unknown; ip: string; userAgent: string | null; mode?: unknown; replace?: unknown }) {
      const now = dependencies.now();
      dropExpiredCodes(now);
      const entry = typeof input.code === 'string' ? cmcpCodes.get(input.code) : undefined;
      if (!entry || entry.generation !== dependencies.password.currentGeneration()) {
        if (typeof input.code === 'string') cmcpCodes.delete(input.code);
        throw new AppError('This CMCP sign-in link has expired. Open ClaudeWeb from CMCP again, or enter the password.', {
          code: 'AUTH_CMCP_CODE_INVALID', statusCode: 401,
        });
      }
      if (entry.sessionId) {
        const session = checkSession(entry.sessionId);
        const user = session && dependencies.owner.getById(session.user_id);
        cmcpCodes.delete(input.code as string);
        if (!session || !user) throw new AppError('CMCP session expired', { code: 'AUTH_CMCP_CODE_INVALID', statusCode: 401 });
        return { success: true, user: { id: user.id, username: user.username }, token: dependencies.signToken({ userId: user.id, username: user.username, sid: session.id }) };
      }
      const result = openSession(entry.generation, { ...input, via: 'cmcp' });
      cmcpCodes.delete(input.code as string);
      return result;
    },

    /**
     * Resolves the user behind a token's session, or null when the device was
     * signed out, went idle, the password changed, or no password is set.
     * Requests do not count as use; only `recordActivity` does.
     */
    authenticateSession(claims: { userId: number; sid: string }): User | null {
      const session = checkSession(claims.sid, claims.userId);
      if (!session) return null;
      const user = dependencies.owner.getById(session.user_id);
      if (!user) return null;
      const now = dependencies.now();
      if (now - session.last_seen_at >= SESSION_TOUCH_INTERVAL_MS) {
        dependencies.sessions.touch(session.id, now);
      }
      return user;
    },

    /** Whether a session still counts as signed in; used to close its open connections. */
    sessionAlive(sessionId: string): boolean {
      const session = checkSession(sessionId);
      if (!session) return false;
      if (isConnected(session.id)) {
        const now = dependencies.now();
        if (now - session.last_seen_at >= SESSION_TOUCH_INTERVAL_MS) {
          dependencies.sessions.touch(session.id, now);
        }
      }
      return true;
    },

    /**
     * Registers an open WebSocket belonging to `sessionId` and returns an
     * idempotent release callback for when that socket closes. When the last
     * socket closes, `last_seen_at` is updated so the disconnected timeout
     * counts from the exact disconnect moment.
     */
    trackSessionConnection(sessionId: string): () => void {
      if (!dependencies.sessions.get(sessionId)) return () => undefined;
      activeConnections.set(sessionId, (activeConnections.get(sessionId) ?? 0) + 1);
      dependencies.sessions.touch(sessionId, dependencies.now());
      let released = false;
      return () => {
        if (released) return;
        released = true;
        const current = activeConnections.get(sessionId) ?? 0;
        if (current > 1) {
          activeConnections.set(sessionId, current - 1);
        } else {
          activeConnections.delete(sessionId);
          if (dependencies.sessions.get(sessionId)) {
            dependencies.sessions.touch(sessionId, dependencies.now());
          }
        }
      };
    },

    /** Real use of the page (input, or a working chat): keeps a browser login from going idle. */
    recordActivity(sessionId: string) {
      const session = checkSession(sessionId);
      if (!session) {
        throw new AppError('Session expired. Please log in again.', { code: 'AUTH_TOKEN_EXPIRED', statusCode: 401 });
      }
      const now = dependencies.now();
      if (now - session.last_active_at >= ACTIVITY_INTERVAL_MS) dependencies.sessions.markActive(session.id, now);
      return { success: true };
    },

    /** Everyone signed in, oldest first, with the main device and this one marked. */
    listDevices(sessionId: string) {
      const generation = dependencies.password.currentGeneration();
      return describe(generation ? liveSessions(generation) : [], sessionId);
    },

    /** Signs another device out. This device signs itself out with `logout`. */
    endDevice(sessionId: string, ref: unknown) {
      const generation = dependencies.password.currentGeneration();
      const target = generation ? liveSessions(generation).find((session) => sessionRef(session.id) === ref) : undefined;
      if (!target || target.id === sessionId) {
        throw new AppError('That device is not signed in.', { code: 'AUTH_DEVICE_NOT_FOUND', statusCode: 404 });
      }
      removeSession(target.id);
      return { success: true };
    },

    /** Whether this device is the main one (the oldest signed-in device). */
    isMainDevice(sessionId: string): boolean {
      const generation = dependencies.password.currentGeneration();
      return Boolean(generation) && liveSessions(generation as string)[0]?.id === sessionId;
    },

    /** A fresh token for the same session. */
    refreshToken(user: AuthUser, sessionId: string) {
      return { token: dependencies.signToken({ userId: user.id, username: user.username, sid: sessionId }) };
    },

    /** Signs this device out; other devices stay signed in. */
    logout(sessionId: string) {
      removeSession(sessionId);
      return { success: true };
    },
  };
}
