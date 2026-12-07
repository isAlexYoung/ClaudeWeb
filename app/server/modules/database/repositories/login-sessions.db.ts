/**
 * Login sessions repository: one row per signed-in device. See
 * LOGIN_SESSIONS_TABLE_SCHEMA_SQL for the meaning of each column.
 */

import { getConnection } from '@/modules/database/connection.js';

type LoginSessionRow = {
  id: string;
  user_id: number;
  password_generation: string;
  via: string;
  ip: string | null;
  user_agent: string | null;
  created_at: number;
  last_seen_at: number;
  last_active_at: number;
  cmcp_pairing?: string | null;
  mcp_allowed?: number | null;
  additional_main?: number;
};

type NewLoginSession = Omit<LoginSessionRow, 'last_seen_at' | 'last_active_at'>;

export const loginSessionsDb = {
  /** Tracks a URL-to-SSH switch without replacing or granting a session. */
  setCmcpPairing(sessionId: string, pairing: string): void {
    getConnection().prepare('UPDATE login_sessions SET cmcp_pairing = ? WHERE id = ?').run(pairing, sessionId);
  },

  /** Stores a new signed-in device; signing in counts as being seen and active. */
  create(session: NewLoginSession): void {
    getConnection().prepare(
      `INSERT INTO login_sessions (id, user_id, password_generation, via, ip, user_agent, created_at, last_seen_at, last_active_at, cmcp_pairing, mcp_allowed, additional_main)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      session.id, session.user_id, session.password_generation, session.via,
      session.ip, session.user_agent, session.created_at, session.created_at, session.created_at,
      session.cmcp_pairing ?? null, session.mcp_allowed ?? null, session.additional_main ?? 0,
    );
  },

  /** Returns the session a token names, or undefined once it was signed out. */
  get(sessionId: string): LoginSessionRow | undefined {
    return getConnection()
      .prepare('SELECT * FROM login_sessions WHERE id = ?')
      .get(sessionId) as LoginSessionRow | undefined;
  },

  /** Every stored session, for the device list and the device limit. */
  list(): LoginSessionRow[] {
    return getConnection().prepare('SELECT * FROM login_sessions').all() as LoginSessionRow[];
  },

  /** Records that the device made a request at `at`. */
  touch(sessionId: string, at: number): void {
    getConnection().prepare('UPDATE login_sessions SET last_seen_at = ? WHERE id = ?').run(at, sessionId);
  },

  /** Records real use of the page at `at` (input, or a chat that is working). */
  markActive(sessionId: string, at: number): void {
    getConnection().prepare('UPDATE login_sessions SET last_active_at = ?, last_seen_at = ? WHERE id = ?').run(at, at, sessionId);
  },

  /** Changes permission for this login, leaving other sessions untouched. */
  setMcpAllowed(sessionId: string, allowed: boolean): void {
    getConnection().prepare('UPDATE login_sessions SET mcp_allowed = ? WHERE id = ?').run(Number(allowed), sessionId);
  },

  /** Keeps user-facing names stable across login sessions. */
  getCmcpName(id: string): string | undefined {
    return (getConnection().prepare('SELECT name FROM cmcp_device_names WHERE id = ?').get(id) as { name: string } | undefined)?.name;
  },

  /** Renames only the paired device identified by this connector ID. */
  setCmcpName(id: string, name: string): void {
    getConnection().prepare('INSERT INTO cmcp_device_names (id, name) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name').run(id, name);
  },

  /** Signs one device out. */
  delete(sessionId: string): void {
    getConnection().prepare('DELETE FROM login_sessions WHERE id = ?').run(sessionId);
  },

  /**
   * Drops sessions that can no longer be used: those of an earlier password
   * and those not seen since `seenBefore`.
   */
  deleteStale(currentGeneration: string, seenBefore: number): void {
    getConnection().prepare(
      'DELETE FROM login_sessions WHERE password_generation <> ? OR last_seen_at < ?',
    ).run(currentGeneration, seenBefore);
  },
};
