import { randomUUID } from 'node:crypto';

import { z } from 'zod';

import { researchDb } from '@/modules/database/index.js';
import { indexMaterial } from '@/modules/research/services/materials.service.js';
import { checkCitations, checkInputs, createWorkflow, transition } from '@/modules/research/services/workflow.service.js';
import type { ResearchProject } from '@/shared/types.js';

const file = z.object({ name: z.string().trim().min(1).max(200), data: z.string().min(1).max(8388608) });
const unit = z.string().trim().max(40);
const color = z.enum(['sage','clay','blue']);
const source = z.object({
  id: z.string().regex(/^S[1-8]$/), name: file.shape.name, sha: z.string().regex(/^[0-9a-f]{64}$/),
  bytes: z.number().int().positive(), version: z.number().int().positive(),
  passages: z.array(z.object({ at: z.string().max(50), text: z.string().min(1).max(80000) })).min(1).max(250),
  series: z.array(z.object({ label: z.string().max(100), unit,
    values: z.array(z.number().min(-1e100).max(1e100).nullable()).min(1).max(1000).refine(a => a.some(v => v !== null)),
  })).max(30),
});
const sources = z.array(source).min(1).max(8).refine(a => a.every((s,i) => s.id === `S${i + 1}`));
const outline = z.string().trim().max(12000);
const options = z.object({
  goal: z.string().trim().min(1).max(1500), language: z.enum(['zh','en']),
  model: z.enum(['sonnet','opus','haiku']), template: z.enum(['report','review','analysis']),
});
const archive = options.extend({
  protocol: z.literal(1), outline, sources, color,
  versions: z.array(z.object({ at: z.number().int(), outline, sources, color, report: z.string().min(1).max(50000) })).max(30),
});
const create = options.extend({ files: z.array(file).min(1).max(8) });
const command = z.object({
  revision: z.number().int().positive(), action: z.enum(['units','approve','replace','add','pause','retry',
    'revise','edit','restore','color','delete','replan']),
  text: z.string().trim().min(1).max(50000).optional(), units: z.array(unit.min(1)).max(240).optional(),
  file: file.optional(), index: z.number().int().nonnegative().optional(), color: color.optional(),
  model: options.shape.model.optional(),
});

function read(owner: number, id: string) {
  const p = researchDb.read(owner,id);
  if (!p) throw new Error('missing');
  return p;
}

/** Validate user decisions and retain immutable evidence with each published draft. */
export function createProjects(queue: ReturnType<typeof createWorkflow>) {
  function save(owner: number, p: ResearchProject, phase: ResearchProject['phase'], reason: string) {
    if (!p.revision && researchDb.list(owner).length >= 50) throw new Error('capacity');
    if (p.versions.length > 30 || (phase === 'queued' && p.versions.length >= 30)) throw new Error('capacity');
    const next = transition(owner,p,phase,reason);
    if (phase === 'queued') queue.wake();
    return next;
  }
  function initial() {
    return { id: randomUUID(), protocol: 1 as const, updated: 0, revision: 0, events: [], instruction: '',
      outline: '', color: 'sage', versions: [], step: 'outline' as const, phase: 'queued' as const };
  }
  return {
    read,
    list: researchDb.list,
    async create(owner: number, body: unknown) {
      const { files, ...settings } = create.parse(body);
      if (files.reduce((n,f) => n + Buffer.byteLength(f.data,'base64'),0) > 32*1024*1024) throw new Error('file_size');
      const inputs = [];
      for (const [i, f] of files.entries()) inputs.push(await indexMaterial(f,i+1));
      return save(owner,{ ...initial(), ...settings, sources: inputs },checkInputs(settings.template, inputs),'indexed');
    },
    import(owner: number, body: unknown) {
      const data = archive.parse(body);
      for (const v of data.versions) {
        if (checkInputs(data.template,v.sources) !== 'queued') throw new Error('invalid');
        checkCitations(v.outline,v.sources);
        checkCitations(v.report,v.sources);
      }
      const phase = checkInputs(data.template,data.sources);
      if (data.outline) checkCitations(data.outline,data.sources);
      // Never resume a foreign queue, transfer grants or trust imported approval.
      return save(owner,{ ...initial(), ...data },phase === 'units' ? phase : data.outline ? 'approval' : 'paused','imported');
    },
    async change(owner: number, id: string, body: unknown) {
      const cmd = command.parse(body);
      const p = read(owner,id);
      if (cmd.revision !== p.revision) throw new Error('conflict');
      const busy = p.phase === 'running' || p.phase === 'queued';
      if (busy) {
        if (cmd.action !== 'pause') throw new Error('conflict');
        const next = save(owner,p,'paused','stopped');
        queue.cancel(id);
        return next;
      }
      if (cmd.action === 'delete') {
        if (!researchDb.remove(owner,p)) throw new Error('conflict');
        return null;
      }
      if (cmd.action === 'replace' || cmd.action === 'add') {
        const i = cmd.action === 'add' ? p.sources.length : cmd.index;
        if (!cmd.file || i === undefined || i >= 8 || (cmd.action === 'replace' && !p.sources[i])) throw new Error('invalid');
        const next = await indexMaterial(cmd.file,i+1,(p.sources[i]?.version ?? 0)+1);
        if (next.sha === p.sources[i]?.sha) throw new Error('duplicate');
        p.sources[i] = next;
        return save(owner,{ ...p, outline: '', instruction: '', step: 'outline' },checkInputs(p.template,p.sources),cmd.action);
      }
      if (cmd.action === 'units' && p.phase === 'units') {
        const pending = p.sources.flatMap(s => s.series.filter(c => !c.unit));
        if (pending.length !== cmd.units?.length) throw new Error('invalid');
        pending.forEach((c,i) => { c.unit = cmd.units![i]; });
        return save(owner,p,checkInputs(p.template,p.sources),'units_saved');
      }
      if (cmd.action === 'retry' && ['paused','failed'].includes(p.phase)) {
        return save(owner,{ ...p, model: cmd.model ?? p.model },checkInputs(p.template,p.sources),'retry');
      }
      if (cmd.action === 'approve' && p.phase === 'approval' && cmd.text) {
        p.outline = outline.parse(cmd.text);
        checkCitations(p.outline,p.sources);
        return save(owner,{ ...p, step: 'report' },'queued','approved');
      }
      if (cmd.action === 'replan' && cmd.text && p.phase === 'approval') {
        return save(owner,{ ...p, step: 'outline', instruction: cmd.text.slice(0,2000) },'queued','replan');
      }
      if (cmd.action === 'restore' && cmd.index !== undefined && p.versions[cmd.index]) {
        const v = p.versions[cmd.index];
        return save(owner,{ ...p, sources: v.sources, outline: v.outline, color: v.color, instruction: '',
          step: 'report', versions: [...p.versions, { ...v, at: Date.now() }] },'complete','restored');
      }
      if (cmd.action === 'color' && cmd.color) {
        p.color = cmd.color;
        if (p.phase === 'complete') p.versions.push({ ...p.versions.at(-1)!, color: p.color, at: Date.now() });
        return save(owner,p,p.phase,'color');
      }
      if (p.phase === 'complete' && cmd.text) {
        if (cmd.action === 'revise') return save(owner,{ ...p, step: 'report', instruction: cmd.text.slice(0,2000) },'queued','revise');
        if (cmd.action === 'edit') {
          checkCitations(cmd.text,p.sources);
          p.versions.push({ ...p.versions.at(-1)!, report: cmd.text, at: Date.now() });
          return save(owner,p,'complete','edited');
        }
      }
      throw new Error('invalid');
    },
  };
}
