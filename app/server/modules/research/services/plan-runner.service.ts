import { isAbsolute, relative, sep } from 'node:path';
import { randomUUID } from 'node:crypto';

import { z } from 'zod';

import { researchPlansDb as db } from '@/modules/database/index.js';
import { acceptOutputs, freezeInputs, scanPlan } from '@/modules/research/services/artifacts.service.js';
import { dependencies } from '@/modules/research/services/dependencies.service.js';
import { researchPlansService, sanitizeSessionId } from '@/modules/research/services/plans.service.js';
import type { NormalizedMessage, ResearchPlan, ResearchPlanStep } from '@/shared/types.js';

type Turn = { events: NormalizedMessage[]; abortRequested?: boolean };
type Runner = {
  busy: (id: string) => boolean;
  launch: (sessionId: string, owner: number, content: string, options: Record<string, unknown>) =>
    { turn?: Turn; done: Promise<{ started: boolean; error: string | null }> };
  stop: (id: string, turn: Turn) => Promise<boolean>;
  root: (id: string) => string | null;
  defer: (task: () => void) => void;
};

const requestSchema = z.object({
  stepId: z.string().min(1).max(80),
  revision: z.number().int().nonnegative(),
  mode: z.enum(['single', 'continuous']),
  zh: z.boolean(),
  scope: z.array(z.string().min(1).max(80)).min(1).max(24).optional(),
  seed: z.unknown().optional(),
});

// Only retain the initiating composer's execution preferences. Never forward
// attachments, prompts, directories or a queued message to a second turn.
const preferences = z.object({
  model: z.string().optional(), effort: z.string().optional(), permissionMode: z.string().optional(),
  toolsSettings: z.object({
    allowedTools: z.array(z.string()).optional(), disallowedTools: z.array(z.string()).optional(),
    skipPermissions: z.boolean().optional(),
  }).optional(),
  skipPermissions: z.boolean().optional(), mcpEnabled: z.boolean().optional(), fastMode: z.boolean().optional(),
});

function record(plan: ResearchPlan, step: ResearchPlanStep, action: 'started' | 'paused' | 'completed', note: string) {
  plan.updatedAt = Date.now();
  plan.history.push({ at: plan.updatedAt, stepId: step.id, stepTitle: step.title, action, note: note.slice(0, 800),
    ...(action === 'completed' ? { outputs: step.outputs } : {}) });
  plan.history = plan.history.slice(-80);
}

function reserve(plan: ResearchPlan, step: ResearchPlanStep, zh: boolean, phase: 'queued' | 'running', initial = false) {
  const id = randomUUID();
  plan.execution = { id, phase, zh, initial, scope: plan.execution?.scope };
  step.credit = undefined;
  step.staleReason = undefined;
  step.staleFromScan = undefined;
  plan.activeStepId = step.id;
  plan.pausedReason = null;
  Object.assign(step, { status: 'running', stale: false, blockedReason: null, completedAt: null,
    startedAt: Date.now(), runCount: step.runCount + 1 });
  record(plan, step, 'started', zh ? '开始执行「' + step.title + '」' : 'Started ' + step.title);
  return id;
}

function ready(plan: ResearchPlan, step: ResearchPlanStep) {
  return [...dependencies(plan.steps,plan.steps.indexOf(step))].every(id => {
    const upstream = plan.steps.find(s => s.id === id);
    return upstream && !upstream.stale && ['completed','skipped'].includes(upstream.status);
  });
}

function summarize(events: NormalizedMessage[], root: string | null) {
  const paths = new Set<string>();
  for (const event of events) {
    if (event.kind !== 'tool_use' || !['Write','Edit','MultiEdit','NotebookEdit','CreateFile'].includes(event.toolName ?? '')) continue;
    let input = event.toolInput;
    if (typeof input === 'string') {
      try { input = JSON.parse(input); } catch { continue; }
    }
    if (!input || typeof input !== 'object') continue;
    const obj = input as Record<string, unknown>;
    const path = obj.file_path ?? obj.path ?? obj.notebook_path ?? obj.target_file;
    if (typeof path === 'string' && path.length <= 512) paths.add((root && isAbsolute(path) ? relative(root,path) : path).split(sep).join('/').replace(/^\.\//,''));
  }
  const summary = [...events].reverse().find(e => e.kind === 'text' && e.role === 'assistant' && e.content?.trim())?.content?.trim() ?? '';
  return { summary, paths };
}

/** Research's websocket admission hook and REST controls share one durable step owner. */
export function createPlanRunner(runtime: Runner) {
  const live = new Map<string, Turn>();

  function release(owner: number, plan: ResearchPlan, reason: string | null) {
    delete plan.execution;
    plan.activeStepId = null;
    plan.runMode = 'idle';
    plan.pausedReason = reason;
    db.save(owner, plan);
    db.forget(plan.sessionId);
  }

  function pause(owner: number, plan: ResearchPlan, reason: string) {
    const step = plan.steps.find(s => s.id === plan.activeStepId)!;
    step.status = 'paused';
    if (plan.execution?.scope) {
      step.stale = true;
      step.staleReason = reason;
    }
    step.blockedReason = reason;
    record(plan, step, 'paused', reason);
    release(owner, plan, reason);
  }

  // A late completion from an aborted provider must never advance its replacement.
  function current(owner: number, sessionId: string, id: string) {
    const plan = db.read(owner, sessionId);
    return plan?.execution?.id === id ? plan : null;
  }

  function settle(owner: number, sessionId: string, id: string, connected: () => boolean, failure: string | null) {
    const turn = live.get(id);
    live.delete(id);
    const events = turn?.events ?? [];
    const terminal = [...events].reverse().find(e => e.kind === 'complete');
    const error = failure || events.find(e => e.kind === 'error')?.content;
    const unconfirmed = events.some(e => e.kind === 'error' || e.isError || e.kind === 'permission_cancelled' || e.toolResult?.isError);
    const root = runtime.root(sessionId);
    const { summary, paths } = summarize(events, root);
    const next = db.atomic(() => {
      const plan = current(owner, sessionId, id);
      if (!plan?.execution || plan.execution.phase !== 'running') return;
      const { zh } = plan.execution;
      const index = plan.steps.findIndex(s => s.id === plan.activeStepId);
      const step = plan.steps[index];
      if (plan.execution.editorConflict) {
        return pause(owner, plan, (zh ? '运行中有手动编辑，已保存副本。请在历史中比较：' : 'Concurrent edit saved. Compare in History: ') + plan.execution.editorConflict);
      }
      if (turn?.abortRequested || terminal?.aborted) return pause(owner, plan, zh ? '已停止，请核对本步结果后继续。' : 'Stopped. Review the step before resuming.');
      if (error || unconfirmed || !terminal || terminal.exitCode !== 0 || !summary) {
        if (/ENOSPC|SQLITE_FULL|no space left|disk is full/i.test(error ?? '')) {
          return pause(owner,plan,zh?'存储空间不足，请清理空间并核对文件后再继续。':'Storage full. Free space and review files before resuming.');
        }
        const limited = /quota|429|rate.?limit|usage.?limit/i.test(error ?? '');
        return pause(owner, plan, limited
          ? (zh ? '模型额度或频率受限，请稍后继续。' : 'Model limit reached. Resume later.')
          : (zh ? '未确认本步成功，请检查对话后继续。' : 'Step success unconfirmed. Check the conversation before resuming.'));
      }
      if (/\[NEEDS_INPUT\]|请提供|请先上传|缺少.*文件|无法访问|需要你确认|请确认是否|please provide|missing required|cannot access|please confirm|permission denied/i.test(summary)) {
        return pause(owner, plan, summary.slice(0, 600));
      }
      const scope = plan.execution.scope;
      try {
        const invalid = db.atomic(() => acceptOutputs(plan,step,root,events,paths));
        if (invalid) return pause(owner,plan, (zh ? '输入已变化或未生成有效的新成果，请核对：' : 'Input changed or output not refreshed: ') + invalid);
      } catch (error) {
        const code = error instanceof Error ? error.message : '';
        return pause(owner, plan, ['file_size','capacity'].includes(code)
          ? (zh ? '成果超出版本存储上限。' : 'Artifact storage limit exceeded.')
          : (zh ? '保存成果失败，请检查路径和可用空间。' : 'Check artifact paths and storage.'));
      }
      step.status = 'completed';
      step.summary = summary.slice(0, 1200);
      step.completedAt = Date.now();
      if (!step.tracked) step.outputs = [...new Set([...step.outputs, ...paths])].slice(-20);
      record(plan, step, 'completed', step.summary);
      const following = plan.runMode === 'continuous'
        ? plan.steps.slice(index + 1).find(s => (!scope || scope.includes(s.id)) && s.status !== 'skipped' && (s.stale || s.status !== 'completed')) : undefined;
      if (!following) return release(owner, plan, null);
      if (plan.settings.pauseAfterEachStep || (following.status !== 'pending' && !following.stale)) {
        return release(owner, plan, zh ? '请确认后继续下一步。' : 'Review before continuing.');
      }
      if (!plan.settings.background && !connected()) {
        return release(owner, plan, zh ? '原页面已断开，后台续跑未开启。' : 'Original browser disconnected. Background continuation is off.');
      }
      const attempt = reserve(plan, following, zh, 'queued');
      db.save(owner, plan);
      return attempt;
    });
    if (next) schedule(owner, sessionId, next, connected);
  }

  function schedule(owner: number, sessionId: string, id: string, connected: () => boolean) {
    runtime.defer(() => {
      const claim = db.atomic(() => {
        const plan = current(owner, sessionId, id);
        if (!plan?.execution || plan.execution.phase !== 'queued') return;
        const { zh } = plan.execution;
        if ((!plan.settings.background && !connected()) || plan.settings.pauseAfterEachStep || runtime.busy(sessionId)) {
          return pause(owner, plan, zh ? '会话忙碌或续跑条件已改变，请手动继续。' : 'Session busy or run settings changed. Resume manually.');
        }
        const step = plan.steps.find(s => s.id === plan.activeStepId)!;
        if (plan.execution.editorConflict) return pause(owner,plan,zh ? '发现手动编辑，请在历史中核对。' : 'Manual edit detected. Check History.');
        try {
          if (!ready(plan,step)) throw new Error('missing');
          freezeInputs(plan,step,runtime.root(sessionId));
        } catch {
          return pause(owner,plan,zh ? '请检查上游步骤、输入文件及存储空间。' : 'Check prerequisites, input files and storage.');
        }
        plan.execution.phase = 'running';
        db.save(owner, plan);
        const content = (zh ? '请执行研究步骤「' + step.title + '」' : 'Execute research step "' + step.title + '"')
          + '\n' + (step.prompt || step.description);
        return { content, options: db.options(sessionId) };
      });
      if (!claim) return;
      const finish = (failure: string | null) => settle(owner, sessionId, id, connected, failure);
      try {
        const { turn, done } = runtime.launch(sessionId, owner, claim.content, claim.options);
        if (turn) live.set(id, turn);
        void done.then(r => finish(r.started ? r.error : 'busy'), () => finish('start failed'))
          .catch(()=>console.error('Unable to persist research step completion',sessionId));
      } catch { finish('start failed'); }
    });
  }

  return {
    admit(input: { owner: number; sessionId: string; request: unknown; options: Record<string, unknown>; connected: () => boolean; run: Turn }) {
      const { owner, connected, run } = input;
      const sessionId = sanitizeSessionId(input.sessionId);
      const req = requestSchema.parse(input.request);
      const options = preferences.parse(input.options);
      const id = db.atomic(() => {
        let plan = db.read(owner, sessionId);
        if (req.seed) {
          if (plan || req.revision !== 0) throw new Error('conflict');
          plan = researchPlansService.upsert(owner, sessionId, req.seed);
        } else if (!plan || plan.updatedAt !== req.revision) throw new Error('conflict');
        if (plan.execution) throw new Error('conflict');
        const step = plan.steps.find(s => s.id === req.stepId);
        if (!step) throw new Error('missing');
        const root = runtime.root(sessionId);
        if (root) scanPlan(plan,root);
        if (req.scope) {
          const affected = plan.steps.filter(s => s.stale && s.status !== 'skipped').map(s => s.id);
          if (req.mode !== 'continuous' || affected[0] !== step.id || JSON.stringify(req.scope) !== JSON.stringify(affected)) throw new Error('conflict');
        }
        if (!ready(plan,step)) throw new Error('conflict');
        if (step.status === 'completed' && !step.stale) throw new Error('conflict');
        plan.runMode = req.mode;
        const attempt = reserve(plan, step, req.zh, 'running', Boolean(req.seed));
        if (req.scope) plan.execution!.scope = req.scope;
        freezeInputs(plan,step,root);
        db.save(owner, plan);
        db.remember(sessionId, options);
        return attempt;
      });
      live.set(id, run);
      return (reason: string | null) => settle(owner, sessionId, id, connected, reason);
    },

    async stop(owner: number, raw: string, attempt: string) {
      const sessionId = sanitizeSessionId(raw);
      const plan = db.atomic(() => {
        const active = current(owner, sessionId, attempt);
        if (!active?.execution) throw new Error('conflict');
        pause(owner, active, active.execution.zh ? '已取消续跑，请核对本步结果。' : 'Run cancelled. Review current results.');
        return active;
      });
      const turn = live.get(attempt);
      live.delete(attempt);
      const stopped = !turn || await runtime.stop(sessionId, turn).catch(() => false);
      return { plan, stopped };
    },

    recover() {
      for (const { owner, sessionId } of db.pending()) {
        const queued = db.atomic(() => {
          const plan = db.read(owner, sessionId);
          if (!plan?.execution) return db.forget(sessionId);
          if (plan.execution.phase === 'queued') return plan.execution.id;
          if (!live.has(plan.execution.id)) pause(owner, plan, plan.execution.zh
            ? '服务曾重启，本步执行结果未知。请检查文件和对话后再决定是否重跑。'
            : 'Server restarted. Check files and conversation before retrying the interrupted step.');
        });
        if (queued) schedule(owner, sessionId, queued, () => false);
      }
    },
  };
}
