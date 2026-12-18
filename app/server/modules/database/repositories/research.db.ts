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
    CREATE INDEX IF NOT EXISTS research_queue ON research_projects(phase,updated);`);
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
