import express, { type Request, type Response } from 'express';
import { ZodError } from 'zod';

import { researchPlansDb } from '@/modules/database/index.js';
import { streamClaudeSideQuestion } from '@/modules/providers/index.js';
import { registerSessionTurnHook } from '@/modules/websocket/index.js';
import { createWorkflow } from '@/modules/research/services/workflow.service.js';
import { createProjects } from '@/modules/research/services/projects.service.js';
import { exportReport } from '@/modules/research/services/export.service.js';
import {
  researchPlansService,
  resolveResearchPlanTurnContext,
} from '@/modules/research/services/plans.service.js';

const workflow = createWorkflow(streamClaudeSideQuestion);
const projects = createProjects(workflow);

/** Called once after the HTTP server owns its listening socket. */
export const initializeResearch = () => {
  researchPlansDb.initialize();
  registerSessionTurnHook('research-plan', resolveResearchPlanTurnContext);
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
      const result = await fn(owner, req, res);
      if (!res.headersSent) res.json(result);
    } catch (error) {
      const reason = error instanceof Error && !(error instanceof ZodError) ? error.message : 'invalid';
      const code = ['conflict','missing','capacity','invalid','invalid_csv','invalid_xlsx','no_numbers','file_size','format',
        'empty','encoding','too_long','pdf_error','poppler_missing','citations','duplicate','more_sources','need_csv'].includes(reason)
        ? reason : 'storage';
      res.status(code === 'conflict' ? 409 : code === 'missing' ? 404 : code === 'storage' ? 500 : 400).json({ error: code });
    }
  };
}

// Structured step plans bound to interactive Research conversation sessions.
// Registered ahead of `/:id` so `/plans/...` never collides with project ids.
researchRoutes.get('/plans/:sessionId', handle((user, req) => ({
  plan: researchPlansService.read(user, String(req.params.sessionId)),
})));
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
