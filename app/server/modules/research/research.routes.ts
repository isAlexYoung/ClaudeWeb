import express, { type Request, type Response } from 'express';
import { z, ZodError } from 'zod';

import { researchDb, researchPlansDb } from '@/modules/database/index.js';
import { buildBackup, restoreBackup } from '@/modules/research/services/backup.service.js';
import { searchLiterature } from '@/modules/research/services/literature.service.js';
import { replayPackage } from '@/modules/research/services/replay.service.js';
import { streamClaudeSideQuestion } from '@/modules/providers/index.js';
import { registerEditorCheckpoint } from '@/modules/file-tree/index.js';
import { artifacts, availableOutputs, checkpointEditor } from '@/modules/research/services/artifacts.service.js';
import { observeResearchConversation, recoverConversations } from '@/modules/research/services/conversation.service.js';
import { planDispatcher } from '@/modules/research/services/plan-dispatch.service.js';
import { registerResearchAdmission, registerSessionTurnHook } from '@/modules/websocket/index.js';
import { createWorkflow } from '@/modules/research/services/workflow.service.js';
import { createProjects } from '@/modules/research/services/projects.service.js';
import { exportReport } from '@/modules/research/services/export.service.js';
import {
  researchPlansService,
  resolveResearchPlanTurnContext,
  sanitizeSessionId,
} from '@/modules/research/services/plans.service.js';

const workflow = createWorkflow(streamClaudeSideQuestion);
const projects = createProjects(workflow);

/** Called once after the HTTP server owns its listening socket. */
export const initializeResearch = () => {
  researchPlansDb.initialize();
  registerEditorCheckpoint(checkpointEditor);
  registerSessionTurnHook('research-plan', resolveResearchPlanTurnContext);
  registerResearchAdmission(planDispatcher.admit, observeResearchConversation);
  recoverConversations();
  planDispatcher.recover();
  workflow.start();
};

/** Mounted behind the existing ClaudeWeb authentication middleware. */
export const researchRoutes = express.Router();

function handle(fn: (user: number, req: Request, res: Response) => unknown) {
  return async (req: Request, res: Response) => {
    res.setHeader('Cache-Control','private, no-store');
    const owner = Number((req as Request & { user?: { id: number } }).user?.id);
    if (!Number.isSafeInteger(owner) || owner <= 0) return res.status(401).end();
    try {
      const mutatePlan = req.route.path.startsWith('/plans/') && !['HEAD', 'GET'].includes(req.method) && req.route.path !== '/plans/:sessionId/stop-run';
      // Restore commits its backup before replacing a file, so it owns both transactions.
      const result = mutatePlan && req.route.path !== '/plans/:sessionId/versions/:version/restore'
        ? researchPlansService.edit(owner, String(req.params.sessionId), req.query.revision, req.route.path === '/plans/:sessionId/settings', () => fn(owner, req, res))
        : await fn(owner, req, res);
      if (!res.headersSent) res.json(result);
    } catch (error) {
      const reason = error instanceof Error && !(error instanceof ZodError) ? error.message : 'invalid';
      const code = ['conflict','missing','capacity','invalid','invalid_csv','invalid_xlsx','no_numbers','file_size','format',
        'need_session','invalid_docx','mismatch','search_offline','search_limit','numbers',
        'empty','encoding','too_long','pdf_error','poppler_missing','citations','duplicate','more_sources','need_csv'].includes(reason)
        ? reason : 'storage';
      res.status(code === 'conflict' ? 409 : code === 'missing' ? 404 : code === 'storage' ? 500 : 400).json({ error: code });
    }
  };
}

// Structured step plans bound to interactive Research conversation sessions.
// Registered ahead of `/:id` so `/plans/...` never collides with project ids.
researchRoutes.post('/plans/:sessionId/scan', handle((user,req) => artifacts.scan(user,String(req.params.sessionId))));
researchRoutes.get('/plans/:sessionId/versions', handle((user,req) => artifacts.list(user,String(req.params.sessionId))));
researchRoutes.get('/plans/:sessionId/versions/:version', handle((user,req,res) => {
  const file = artifacts.get(user,String(req.params.sessionId),Number(req.params.version));
  res.setHeader('X-Content-Type-Options','nosniff');
  res.attachment(file.path.split('/').pop()).type('application/octet-stream').send(file.data);
}));
researchRoutes.get('/plans/:sessionId/versions/:version/current', handle((user,req) =>
  artifacts.compare(user,String(req.params.sessionId),Number(req.params.version))));
researchRoutes.post('/plans/:sessionId/versions/:version/restore', handle((user,req) =>
  artifacts.restore(user,String(req.params.sessionId),Number(req.params.version),req.body?.expected,req.query.revision)));

researchRoutes.post('/plans/:sessionId/stop-run', handle((user, req) => {
  if (typeof req.body?.attempt !== 'string' || !req.body.attempt) throw new Error('invalid');
  return planDispatcher.stop(user, String(req.params.sessionId), req.body.attempt);
}));
researchRoutes.get('/plans/:sessionId', handle((user, req, res) => {
  const plan = researchPlansService.read(user, String(req.params.sessionId));
  const report = researchDb.linkedProgress(user,String(req.params.sessionId)) ?? null;
  if (req.query.after === String(plan?.updatedAt ?? 0) && (req.query.report ?? '') ===
    (report ? report.id + ':' + report.revision : '')) return res.status(204).end();
  return { plan, report };
}));
researchRoutes.put('/plans/:sessionId', handle((user, req) => ({
  plan: researchPlansService.upsert(user, String(req.params.sessionId), req.body),
})));
researchRoutes.patch('/plans/:sessionId/steps/:stepId', handle((user, req) => ({
  plan: researchPlansService.updateStep(user, String(req.params.sessionId), String(req.params.stepId), req.body),
})));
researchRoutes.post('/plans/:sessionId/steps', handle((user, req) => ({
  plan: researchPlansService.addStep(user, String(req.params.sessionId), req.body),
})));
researchRoutes.delete('/plans/:sessionId/steps/:stepId', handle((user, req) => ({
  plan: researchPlansService.deleteStep(user, String(req.params.sessionId), String(req.params.stepId)),
})));
researchRoutes.post('/plans/:sessionId/steps/:stepId/skip', handle((user, req) => ({
  plan: researchPlansService.skipStep(user, String(req.params.sessionId), String(req.params.stepId)),
})));
researchRoutes.post('/plans/:sessionId/steps/:stepId/rerun', handle((user, req) => ({
  plan: researchPlansService.rerunStep(user, String(req.params.sessionId), String(req.params.stepId), req.body),
})));
researchRoutes.patch('/plans/:sessionId/settings', handle((user, req) => ({
  plan: researchPlansService.updateSettings(user, String(req.params.sessionId), req.body),
})));
researchRoutes.delete('/plans/:sessionId', handle((user, req) =>
  researchPlansService.remove(user, String(req.params.sessionId)),
));

researchRoutes.post('/sessions/:sessionId/outputs', handle((_user, req) => {
  const paths = z.array(z.string().min(1).max(260)).max(100).parse(req.body?.paths);
  return { paths: availableOutputs(sanitizeSessionId(String(req.params.sessionId)), paths) };
}));
researchRoutes.get('/sessions/:sessionId/project', handle((user, req) =>
  projects.linked(user, String(req.params.sessionId))));
researchRoutes.put('/sessions/:sessionId/project', handle((user, req) =>
  projects.link(user, String(req.params.sessionId), req.body)));
researchRoutes.post('/sessions/:sessionId/project', handle((user, req) =>
  projects.create(user, req.body, sanitizeSessionId(String(req.params.sessionId)))));
researchRoutes.post('/sessions/:sessionId/import', handle((user, req) =>
  projects.import(user, req.body, sanitizeSessionId(String(req.params.sessionId)))));

researchRoutes.post('/literature/search',handle((_user,req) => {
  const {query} = z.object({query:z.string().trim().min(2).max(200)}).strict().parse(req.body);
  return searchLiterature(query);
}));
researchRoutes.post('/backup/export',handle((user,req,res)=>{
  const {id,session} = z.object({id:z.string().uuid().optional(),session:z.string().optional()}).parse(req.body);
  const bytes = buildBackup(user,id,session===undefined ? undefined : sanitizeSessionId(session));
  res.attachment('project.cwresearch').type('application/octet-stream').send(bytes);
}));
researchRoutes.post('/backup/import',express.raw({type:'application/octet-stream',limit:'216mb',inflate:false}),handle((user,req)=>{
  const session = req.query.session;
  return restoreBackup(user,req.body,projects,session===undefined ? undefined : sanitizeSessionId(z.string().parse(session)));
}));
researchRoutes.get('/:id/original/:sha',handle((user,req,res)=>{
  const sha = z.string().regex(/^[0-9a-f]{64}$/).parse(req.params.sha);
  const bytes = researchDb.original(user,String(req.params.id),sha);
  res.setHeader('X-Content-Type-Options','nosniff');
  res.attachment('material.bin').type('application/octet-stream').send(bytes);
}));
researchRoutes.get('/:id/replay/:version/:source',handle(async (user,req,res)=>{
  const version = z.coerce.number().int().min(0).parse(req.params.version);
  const project = projects.read(user,String(req.params.id));
  if (version === 0 && String(project.revision) !== req.query.revision) throw new Error('conflict');
  const data = await replayPackage(project,version,String(req.params.source));
  res.attachment('replay.zip').send(data);
}));
researchRoutes.get('/',handle(user => projects.list(user)));
researchRoutes.post('/',handle((user,req) => projects.create(user,req.body)));
researchRoutes.post('/import',handle((user,req) => projects.import(user,req.body)));
researchRoutes.get('/:id',handle((user,req) => projects.read(user,String(req.params.id))));
researchRoutes.post('/:id',handle((user,req) => projects.change(user,String(req.params.id),req.body)));
researchRoutes.get('/:id/:version/:format',handle(async (user,req,res) => {
  const p = projects.read(user,String(req.params.id));
  const version = Number(req.params.version);
  const format = String(req.params.format);
  const data = await exportReport(p,version-1,format);
  res.attachment(`research-v${version}.${format}`).send(data);
}));
