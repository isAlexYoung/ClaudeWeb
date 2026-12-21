import { getConnection } from '@/modules/database/connection.js';
import type { ResearchProject, ResearchSummary } from '@/shared/types.js';

type Row = { owner: number; body: string };

/** Account-scoped research snapshots. Conditional writes also fence late worker results. */
export const researchDb = {
  initialize() {
    getConnection().exec(`CREATE TABLE IF NOT EXISTS research_projects (
      id TEXT PRIMARY KEY, owner INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL, updated INTEGER NOT NULL, phase TEXT NOT NULL, body TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS research_by_owner ON research_projects(owner,updated);
    CREATE INDEX IF NOT EXISTS research_queue ON research_projects(phase,updated);
    CREATE TABLE IF NOT EXISTS research_session_projects (
      owner INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      session_id TEXT NOT NULL,
      project_id TEXT NOT NULL REFERENCES research_projects(id) ON DELETE CASCADE,
      PRIMARY KEY(owner,session_id)
    );
    CREATE INDEX IF NOT EXISTS research_link_target ON research_session_projects(project_id);
    CREATE TABLE IF NOT EXISTS research_originals (
      project TEXT NOT NULL REFERENCES research_projects(id) ON DELETE CASCADE,
      sha TEXT NOT NULL, data BLOB NOT NULL, PRIMARY KEY(project,sha)
    );`);
  },
  // Save metadata and the source bytes in one transaction, including first-time session binding.
  retain<T extends ResearchProject>(owner:number, files:Map<string,Buffer>, change:()=>T) {
    const db = getConnection();
    return db.transaction(() => {
      const p = change();
      const insert = db.prepare('INSERT OR IGNORE INTO research_originals SELECT id,?,? FROM research_projects WHERE owner=? AND id=?');
      for (const [sha,data] of files) insert.run(sha,data,owner,p.id);
      const usage = db.prepare('SELECT sum(length(data)) AS bytes FROM research_originals WHERE project=?').get(p.id) as {bytes:number};
      if (usage.bytes > 64 * 1024 * 1024) throw new Error('capacity');
      return p;
    }).immediate();
  },
  original(owner:number,id:string,sha:string) {
    const row = getConnection().prepare('SELECT o.data FROM research_originals o JOIN research_projects p ON p.id=o.project WHERE p.owner=? AND p.id=? AND o.sha=?')
      .get(owner,id,sha) as {data:Buffer}|undefined;
    if (!row) throw new Error('missing');
    return row.data;
  },
  // Avoid decoding full manuscripts on every progress poll.
  linkedProgress(owner:number, sessionId:string) {
    return getConnection().prepare(`SELECT p.id,p.revision,p.phase FROM research_session_projects s
      JOIN research_projects p ON p.id=s.project_id AND p.owner=s.owner
      WHERE s.owner=? AND s.session_id=?`).get(owner,sessionId) as Pick<ResearchSummary,'id'|'revision'|'phase'> | undefined;
  },
  linked(owner: number, sessionId: string) {
    return getConnection().prepare(`SELECT p.id,p.revision FROM research_session_projects s
      JOIN research_projects p ON p.id=s.project_id AND p.owner=s.owner
      WHERE s.owner=? AND s.session_id=?`).get(owner, sessionId) as Pick<ResearchSummary, 'id' | 'revision'> | undefined;
  },
  // Claim the session and insert a new project together, before the queue can see it.
  link(owner: number, sessionId: string, projectId: string, insert?: () => void) {
    const db = getConnection();
    db.transaction(() => {
      const current = researchDb.linked(owner, sessionId)?.id;
      if (current === projectId && !insert) return;
      if (current) throw new Error('conflict');
      insert?.();
      const result = db.prepare(`INSERT INTO research_session_projects(owner,session_id,project_id)
        SELECT owner,?,id FROM research_projects WHERE owner=? AND id=?`).run(sessionId, owner, projectId);
      if (!result.changes) throw new Error('missing');
    }).immediate();
  },
  unlink(owner: number, sessionId: string, projectId: string) {
    const result = getConnection().prepare(`DELETE FROM research_session_projects
      WHERE owner=? AND session_id=? AND project_id=?`).run(owner, sessionId, projectId);
    if (!result.changes) throw new Error('conflict');
  },
  list(owner: number) {
    return getConnection().prepare(`SELECT id, revision, updated, phase,
      json_extract(body, '$.goal') AS goal, json_extract(body, '$.template') AS template
      FROM research_projects WHERE owner=? ORDER BY updated DESC`).all(owner) as ResearchSummary[];
  },
  read(owner: number, id: string): ResearchProject | undefined {
    const row = getConnection().prepare('SELECT body FROM research_projects WHERE owner=? AND id=?').get(owner,id) as Row | undefined;
    return row && JSON.parse(row.body);
  },
  pending(phase: 'running' | 'queued') {
    return getConnection().prepare('SELECT owner,id FROM research_projects WHERE phase=? ORDER BY updated').all(phase) as { owner: number; id: string }[];
  },
  save(owner: number, p: ResearchProject) {
    const body = JSON.stringify(p);
    if (p.revision === 1) {
      getConnection().prepare('INSERT INTO research_projects (owner,id,revision,updated,phase,body) VALUES (?,?,?,?,?,?)')
        .run(owner,p.id,p.revision,p.updated,p.phase,body);
      return true;
    }
    return getConnection().prepare('UPDATE research_projects SET revision=?,updated=?,phase=?,body=? WHERE owner=? AND id=? AND revision=?')
      .run(p.revision,p.updated,p.phase,body,owner,p.id,p.revision-1).changes === 1;
  },
  remove(owner: number, p: ResearchProject) {
    return getConnection().prepare('DELETE FROM research_projects WHERE owner=? AND id=? AND revision=?')
      .run(owner,p.id,p.revision).changes === 1;
  },
};
