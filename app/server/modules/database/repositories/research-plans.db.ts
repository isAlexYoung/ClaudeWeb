import { getConnection } from '@/modules/database/connection.js';
import type { ResearchPlan } from '@/shared/types.js';

type PlanRow = { body: string };

/**
 * Account-scoped structured step plans attached to interactive Research sessions.
 * Stored as JSON documents keyed by `session_id` so the UI and server turn hook
 * share one consistent source of truth across reloads and devices.
 */
export const researchPlansDb = {
  initialize() {
    getConnection().exec(`CREATE TABLE IF NOT EXISTS research_plans (
      session_id TEXT PRIMARY KEY,
      owner INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      updated_at INTEGER NOT NULL,
      body TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS research_plans_by_owner ON research_plans(owner, updated_at);`);
  },

  list(owner: number): ResearchPlan[] {
    const rows = getConnection()
      .prepare('SELECT body FROM research_plans WHERE owner = ? ORDER BY updated_at DESC')
      .all(owner) as PlanRow[];
    return rows.map((row) => JSON.parse(row.body) as ResearchPlan);
  },

  read(owner: number, sessionId: string): ResearchPlan | null {
    const row = getConnection()
      .prepare('SELECT body FROM research_plans WHERE owner = ? AND session_id = ?')
      .get(owner, sessionId) as PlanRow | undefined;
    return row ? (JSON.parse(row.body) as ResearchPlan) : null;
  },

  /** Used by the server-side turn hook where only the session id is available. */
  readBySessionId(sessionId: string): ResearchPlan | null {
    const row = getConnection()
      .prepare('SELECT body FROM research_plans WHERE session_id = ?')
      .get(sessionId) as PlanRow | undefined;
    return row ? (JSON.parse(row.body) as ResearchPlan) : null;
  },

  save(owner: number, plan: ResearchPlan): void {
    const body = JSON.stringify(plan);
    getConnection()
      .prepare(
        `INSERT INTO research_plans (session_id, owner, updated_at, body)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(session_id) DO UPDATE SET
           updated_at = excluded.updated_at,
           body = excluded.body
         WHERE research_plans.owner = excluded.owner`,
      )
      .run(plan.sessionId, owner, plan.updatedAt, body);
  },

  remove(owner: number, sessionId: string): boolean {
    return (
      getConnection()
        .prepare('DELETE FROM research_plans WHERE owner = ? AND session_id = ?')
        .run(owner, sessionId).changes > 0
    );
  },
};
