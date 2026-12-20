import { createHash } from 'node:crypto';

import { z } from 'zod';

import { researchDb, researchPlansDb as plans } from '@/modules/database/index.js';
import { validResearchPath, validateGraph } from '@/modules/research/services/dependencies.service.js';
import { researchPlansService } from '@/modules/research/services/plans.service.js';
import type { createProjects } from '@/modules/research/services/projects.service.js';
import type { ResearchProject } from '@/shared/types.js';

// A length-prefixed JSON index followed by unique raw blobs. No archive path extraction or decompression.
const magic = Buffer.from('CWR7');
const hash = (bytes:Buffer) => createHash('sha256').update(bytes).digest('hex');
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const name = z.string().min(1).max(260);
const path = name.refine(validResearchPath);
const hashes = z.record(path,digest);
const indexSchema = z.object({
  report:z.unknown().optional(),
  originals:z.array(z.object({sha:digest,name,bytes:z.number().int().positive().max(6291456),
    id:z.string().regex(/^S[1-8]$/),version:z.number().int().positive()})).max(4096),
  events:z.array(z.object({at:z.number().int(),reason:z.string().max(80)})).max(150),
  plan:z.object({title:name,templateId:z.string().nullable(),settings:z.object({strictCitations:z.boolean(),outputFormat:z.string()}),
    history:z.array(z.unknown()).max(80),steps:z.array(z.object({
      id:name,tracked:z.object({inputs:hashes,outputs:hashes}).optional(),
    }).passthrough()).min(1).max(24)}).optional(),
  versions:z.array(z.object({path,sha:digest,at:z.number().int(),stepId:name,
    source:z.enum(['manual','step','restore']),inputs:hashes})).max(10000),
  blobs:z.array(z.object({sha:digest,size:z.number().int().min(0).max(8388608)})).max(10000),
});
const maxIndex = 24*1024*1024;

/** Authenticated Research routes export only this conversation's plan plus its selected report. */
export function buildBackup(owner:number, id?:string, session?:string) {
  return plans.atomic(()=>{
    const report = id ? researchDb.read(owner,id) : undefined;
    if (id && (!report || (session && researchDb.linked(owner,session)?.id!==id))) throw new Error('missing');
    const saved = session ? plans.read(owner,session) : null;
    if (!report && !saved) throw new Error('missing');
    if (saved?.execution || report?.phase==='queued' || report?.phase==='running') throw new Error('conflict');
    const plan = saved ? {title:saved.title,templateId:saved.templateId,steps:saved.steps,history:saved.history,
      settings:{strictCitations:saved.settings.strictCitations,outputFormat:saved.settings.outputFormat}} : undefined;
    const data = new Map<string,Buffer>();
    const originals = report?.originals ?? [];
    const events = report?.events ?? [];
    for (const o of originals) if (!data.has(o.sha)) data.set(o.sha,researchDb.original(owner,id!,o.sha));
    const versions = saved ? plans.versions(session!).reverse() : [];
    for (const v of versions) if (!data.has(v.sha)) data.set(v.sha,plans.version(session!,v.id).data);
    const blobs = Array.from(data,([sha,bytes])=>({sha,size:bytes.length}));
    const snapshot = report && {
      protocol:report.protocol,template:report.template,model:report.model,goal:report.goal,language:report.language,
      sources:report.sources,outline:report.outline,color:report.color,versions:report.versions,pendingReport:report.pendingReport,
    };
    const manifest = indexSchema.parse({report:snapshot,originals,events,plan,versions,blobs});
    const json = Buffer.from(JSON.stringify(manifest));
    if (json.length>maxIndex) throw new Error('capacity');
    const header = Buffer.alloc(8);
    magic.copy(header);
    header.writeUInt32LE(json.length,4);
    return Buffer.concat([header,createHash('sha256').update(json).digest(),json,...data.values()]);
  });
}

/** Restore into new records only. No workspace writes, approvals, credentials, running jobs or source session IDs. */
export function restoreBackup(owner:number, buffer:Buffer, projects:ReturnType<typeof createProjects>, session?:string) {
  if (!Buffer.isBuffer(buffer) || buffer.length<40 || !buffer.subarray(0,4).equals(magic)) throw new Error('invalid');
  const end = 40+buffer.readUInt32LE(4);
  const json = buffer.subarray(40,end);
  if (end>maxIndex+40 || end>buffer.length || hash(json)!==buffer.subarray(8,40).toString('hex')) throw new Error('mismatch');
  let raw:unknown;
  try { raw = JSON.parse(json.toString('utf8')); } catch { throw new Error('invalid'); }
  const {report,plan,versions,blobs,originals,events} = indexSchema.parse(raw);
  if ((!plan && !report) || (!plan && versions.length) || (!report && originals.length)) throw new Error('invalid');
  if (plan && !session) throw new Error('need_session');
  const data = new Map<string,Buffer>();
  let offset = end;
  for (const {sha,size} of blobs) {
    const bytes = buffer.subarray(offset,offset+size);
    if (data.has(sha) || bytes.length!==size || hash(bytes)!==sha) throw new Error('mismatch');
    data.set(sha,bytes);
    offset += size;
  }
  const used = new Set([...originals,...versions].map(v=>v.sha));
  if (offset!==buffer.length || used.size!==data.size || [...used].some(key=>!data.has(key))) throw new Error('mismatch');
  return plans.atomic(()=>{
    if (session && (researchDb.linked(owner,session) || (plan && plans.readBySessionId(session)))) throw new Error('need_session');
    let restored:ResearchProject|undefined;
    if (report) {
      const files = new Map<string,Buffer>();
      for (const item of originals) {
        const bytes = data.get(item.sha)!;
        if (item.bytes!==bytes.length) throw new Error('mismatch');
        files.set(item.sha,bytes);
      }
      restored = researchDb.retain(owner,files,()=>projects.import(owner,report,session,{originals,events}));
    }
    if (plan && session) {
      const p = researchPlansService.upsert(owner,session,{
        ...plan, settings:{...plan.settings,background:false,pauseAfterEachStep:true},
        activeStepId:null,runMode:'idle',pausedReason:restored?.language==='en'
          ? 'Imported. Check files and permissions before continuing.' : '已导入，请先核对文件和权限，再手动继续。',
      });
      for (const [i,step] of p.steps.entries()) {
        if (step.status==='running') step.status='paused';
        step.tracked = plan.steps[i].tracked;
      }
      validateGraph(p.steps);
      plans.save(owner,p);
      for (const v of versions) plans.archive(session,v,data.get(v.sha)!,v.at);
    }
    return restored ?? { imported:true };
  });
}
