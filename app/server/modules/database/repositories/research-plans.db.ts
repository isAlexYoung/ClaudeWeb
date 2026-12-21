import { getConnection } from '@/modules/database/connection.js';
import type { ResearchArtifact, ResearchPlan } from '@/shared/types.js';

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
    CREATE INDEX IF NOT EXISTS research_plans_by_owner ON research_plans(owner, updated_at);
    CREATE TABLE IF NOT EXISTS research_plan_runs (
      session_id TEXT PRIMARY KEY REFERENCES research_plans(session_id) ON DELETE CASCADE,
      options TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS research_blobs (
      session_id TEXT NOT NULL REFERENCES research_plans(session_id) ON DELETE CASCADE,
      sha TEXT NOT NULL, data BLOB NOT NULL, PRIMARY KEY(session_id, sha)
    );
    CREATE TABLE IF NOT EXISTS research_versions (
      id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL,
      path TEXT NOT NULL, sha TEXT NOT NULL, size INTEGER NOT NULL, at INTEGER NOT NULL,
      stepId TEXT NOT NULL, source TEXT NOT NULL, inputs TEXT NOT NULL,
      FOREIGN KEY(session_id, sha) REFERENCES research_blobs(session_id, sha) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS research_versions_session ON research_versions(session_id,path,id);`);
  },

  /** Claim, finish and queue the successor under one SQLite write lock. */
  atomic<T>(work: () => T): T {
    return getConnection().transaction(work).immediate();
  },

  /** Record content once per plan while keeping each accepted version and its exact inputs. */
  archive(session: string, meta: Omit<ResearchArtifact,'id'|'at'|'size'>, data: Buffer, at = Date.now()) {
    const db = getConnection();
    const prev = db.prepare('SELECT sha FROM research_versions WHERE session_id=? AND path=? ORDER BY id DESC LIMIT 1')
      .get(session,meta.path) as { sha: string } | undefined;
    if (meta.source === 'manual' && prev?.sha === meta.sha) return;
    const usage = db.prepare('SELECT sum(length(data)) AS bytes FROM research_blobs WHERE session_id=?').get(session) as {bytes: number};
    if ((usage.bytes ?? 0) + data.length > 128 * 1024 * 1024 &&
        !db.prepare('SELECT 1 FROM research_blobs WHERE session_id=? AND sha=?').get(session,meta.sha)) throw new Error('capacity');
    db.prepare('INSERT OR IGNORE INTO research_blobs VALUES(?,?,?)').run(session,meta.sha,data);
    db.prepare('INSERT INTO research_versions(session_id,path,sha,size,at,stepId,source,inputs) VALUES(?,?,?,?,?,?,?,?)')
      .run(session,meta.path,meta.sha,data.length,at,meta.stepId,meta.source,JSON.stringify(meta.inputs));
  },

  versions(session: string): ResearchArtifact[] {
    const rows = getConnection().prepare('SELECT id,path,sha,size,at,stepId,source,inputs FROM research_versions WHERE session_id=? ORDER BY id DESC')
      .all(session) as (Omit<ResearchArtifact,'inputs'> & {inputs:string})[];
    return rows.map(row => ({...row,inputs: JSON.parse(row.inputs)}));
  },

  version(session: string, id: number) {
    const row = getConnection().prepare('SELECT path,sha,stepId,inputs,data FROM research_versions JOIN research_blobs USING(session_id,sha) WHERE session_id=? AND id=?')
      .get(session,id) as {path:string;sha:string;stepId:string;inputs:string;data:Buffer} | undefined;
    if (!row) throw new Error('missing');
    return row;
  },

  remember(sessionId: string, options: Record<string, unknown>) {
    getConnection().prepare('INSERT OR REPLACE INTO research_plan_runs VALUES (?, ?)').run(sessionId, JSON.stringify(options));
  },

  forget(sessionId: string) {
    getConnection().prepare('DELETE FROM research_plan_runs WHERE session_id = ?').run(sessionId);
  },

  options(sessionId: string): Record<string, unknown> {
    const row = getConnection().prepare('SELECT options FROM research_plan_runs WHERE session_id = ?').get(sessionId) as { options: string } | undefined;
    if (!row) throw new Error('missing');
    return JSON.parse(row.options);
  },

  // Observers have no launch options and must never be re-enqueued on restart.
  interruptedConversations() {
    return getConnection().prepare(`SELECT owner,session_id AS sessionId FROM research_plans
      WHERE json_extract(body,'$.activeStepId') IS NOT NULL AND json_extract(body,'$.execution') IS NULL`)
      .all() as {owner: number; sessionId: string}[];
  },

  pending() {
    return getConnection().prepare('SELECT owner, session_id AS sessionId FROM research_plan_runs JOIN research_plans USING(session_id)')
      .all() as { owner: number; sessionId: string }[];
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
    const previous = researchPlansDb.read(owner, plan.sessionId);
    plan.updatedAt = Math.max(plan.updatedAt, (previous?.updatedAt ?? 0) + 1);
    const body = JSON.stringify(plan);
    const result = getConnection()
      .prepare(
        `INSERT INTO research_plans (session_id, owner, updated_at, body)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(session_id) DO UPDATE SET
           updated_at = excluded.updated_at,
           body = excluded.body
         WHERE research_plans.owner = excluded.owner`,
      )
      .run(plan.sessionId, owner, plan.updatedAt, body);
    if (!result.changes) throw new Error('conflict');
  },

  remove(owner: number, sessionId: string): boolean {
    return (
      getConnection()
        .prepare('DELETE FROM research_plans WHERE owner = ? AND session_id = ?')
        .run(owner, sessionId).changes > 0
    );
  },
};
