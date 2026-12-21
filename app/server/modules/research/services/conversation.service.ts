import { randomUUID } from 'node:crypto';

import { researchPlansDb as db } from '@/modules/database/index.js';
import { researchPlansService } from '@/modules/research/services/plans.service.js';
import type { NormalizedMessage, ResearchPlan, ResearchPlanStep } from '@/shared/types.js';

import { buildPlanStepsFromTemplate, RESEARCH_BLUEPRINTS } from '../../../../shared/research-templates.js';

type Task = { id?: string; title: string; status: 'pending' | 'in_progress' | 'completed' };

function guidance(plan: ResearchPlan | null, zh: boolean) {
  const options = RESEARCH_BLUEPRINTS.map(t => (zh ? t.titleZh : t.titleEn) + ' → '
    + t.steps.map(s => zh ? s.titleZh : s.titleEn).join(' | '));
  return [
    'For substantive research, plan and execute within this same turn. Do not start a second model run.',
    'Use TodoWrite (full checklist) or TaskCreate + TaskUpdate before starting and update each task as you go.',
    'Mark completed only after doing the work. Keep incomplete tasks open. Respect approval gates and the requested scope.',
    'Link each requested file you produced in your final response using [name](project/relative/path), including files made by scripts. Do not present source inputs as outputs.',
    'For casual conversation or clarification do not create tasks. Do not repeat prior work.',
    plan ? 'Reuse the current plan. Copy its step titles exactly for matching work. Do not rerun completed steps.'
      : 'Choose the closest applicable template below and use its exact step titles in order. If none fits, create a short custom checklist. Do not invent extra work.\n' + options.join('\n'),
    plan?.settings.pauseAfterEachStep ? 'Stop after the first unfinished step for review.' : '',
  ].filter(Boolean).join('\n');
}

function object(value: unknown): Record<string,unknown> {
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { return {}; }
  }
  return value && typeof value === 'object' ? value as Record<string,unknown> : {};
}

function task(title: unknown, status: unknown): Task | undefined {
  if (typeof title !== 'string' || !title.trim() || title.length > 200) return;
  if (status !== 'pending' && status !== 'in_progress' && status !== 'completed') return;
  return { title:title.trim(),status };
}

function record(plan: ResearchPlan, step: ResearchPlanStep) {
  const action = step.status === 'running' ? 'started' : step.status === 'completed' ? 'completed' : 'paused';
  plan.history.push({ at:Date.now(), stepId:step.id,stepTitle:step.title,action,note:step.blockedReason || step.summary || step.title });
  plan.history = plan.history.slice(-80);
}

function pauseOpenTasks(plan: ResearchPlan, reason: string) {
  for (const step of plan.steps) {
    if (step.status !== 'running') continue;
    step.status = 'paused';
    step.awaitingTask = true;
    step.blockedReason = reason;
    record(plan,step);
  }
  plan.activeStepId = null;
  plan.updatedAt = Date.now();
}

/** On restart there is no live writer to confirm unfinished conversational tasks. */
export function recoverConversations() {
  for (const {owner, sessionId} of db.interruptedConversations()) {
    const plan = db.read(owner,sessionId);
    if (!plan || plan.execution) continue;
    pauseOpenTasks(plan,'执行中断，请核对成果 / Interrupted. Review existing results.');
    db.save(owner,plan);
  }
}

/** Observe successful task calls on the original socket run, including after the browser disconnects. */
export function observeResearchConversation(owner: number, id: string, zh: boolean, background: boolean) {
  const initial = db.read(owner,id);
  const pending = new Map<string,NormalizedMessage>();
  const tasks = new Map<string,Task>();
  let started = Boolean(initial);
  let failed = false;

  function sync(items: Task[], end?: 'review'|'interrupted') {
    db.atomic(() => {
      let plan = db.read(owner,id);
      if (plan?.execution || (!plan && started)) return;
      let dirty = false;
      if (!plan) {
        if (!items.length) return;
        const template = RESEARCH_BLUEPRINTS.find(t => t.steps.some(s =>
          s.titleZh === items[0]?.title || s.titleEn === items[0]?.title));
        const steps = template ? buildPlanStepsFromTemplate(template,zh)
          : [...new Set(items.map(item => item.title))].map(title => ({title}));
        plan = researchPlansService.upsert(owner,id,{
          title: template ? (zh ? template.titleZh : template.titleEn) : (zh ? '对话研究计划' : 'Conversation plan'),
          templateId:template?.id,steps,settings:{background},
        });
        plan.conversational = true;
        started = true;
        dirty = true;
      }
      const blueprint = RESEARCH_BLUEPRINTS.find(t => t.id === plan.templateId);
      for (const item of items) {
        const canonical = blueprint?.steps.find(s => s.titleZh === item.title || s.titleEn === item.title);
        const matches = plan.steps.filter(s => s.title === item.title || (canonical && s.id === canonical.id
          && (s.title === canonical.titleEn || s.title === canonical.titleZh)));
        if (matches.length > 1 || items.filter(t => t.title === item.title).length !== 1) continue;
        let step = matches[0];
        if (!step && plan.conversational && !plan.templateId && plan.steps.length < 24) {
          step = {id:randomUUID(),title:item.title,description:'',prompt:'',status:'pending',
            expectedOutputs:[],outputs:[],summary:'',blockedReason:null,startedAt:null,completedAt:null,runCount:0};
          plan.steps.push(step);
          dirty = true;
        }
        // A model checklist cannot override a manual decision, file invalidation or runner failure.
        if (!step || step.stale || step.runCount || step.tracked || step.strictOutputs || step.inputs?.length) continue;
        if (!['pending','running'].includes(step.status) && !(step.status === 'paused' && step.awaitingTask)) continue;
        if (item.id && step.conversationTaskId !== item.id) {
          step.conversationTaskId = item.id;
          dirty = true;
        }
        if (item.status === 'pending' || (item.status === 'in_progress' && step.status === 'running')) continue;
        delete step.awaitingTask;
        step.blockedReason = null;
        step.startedAt ??= Date.now();
        if (item.status === 'completed') {
          step.status = 'completed';
          step.completedAt = Date.now();
          step.credit = {kind:'task',label:item.title};
          step.summary = (zh ? '对话任务已完成 · ' : 'Completed in chat · ') + item.title;
        } else {
          step.status = 'running';
        }
        record(plan,step);
        dirty = true;
      }
      if (end && plan.steps.some(s => s.status === 'running')) {
        pauseOpenTasks(plan,end === 'interrupted' ? (zh ? '执行中断，请核对成果。' : 'Interrupted. Review results.') : zh ? '本轮未确认完成，请先核对已有成果。' : 'Completion not confirmed. Review existing results first.');
        dirty = true;
      }
      if (!dirty) return;
      plan.activeStepId = plan.steps.find(s => s.status === 'running')?.id ?? null;
      plan.updatedAt = Date.now();
      db.save(owner,plan);
    });
  }

  function observe(event: NormalizedMessage) {
    if ('parentToolUseId' in event && event.parentToolUseId) return;
    if (event.kind === 'error') failed = true;
    if (event.kind === 'complete') {
      sync([],event.aborted || event.exitCode !== 0 || failed ? 'interrupted' : 'review');
      return;
    }
    if (!event.toolId) return;
    if (event.kind === 'tool_use' && ['TodoWrite','TaskCreate','TaskUpdate'].includes(event.toolName ?? '')) {
      pending.set(event.toolId,event);
      if (!event.toolResult) return;
    } else if (event.kind !== 'tool_result') return;
    const call = pending.get(event.toolId);
    pending.delete(event.toolId);
    if (!call || event.isError || event.toolResult?.isError || call.isError) return;
    const input = object(call.toolInput);
    if (call.toolName === 'TodoWrite') {
      if (!Array.isArray(input.todos) || input.todos.length > 24) return;
      const rows = input.todos.map(raw => task(object(raw).content,object(raw).status)).filter((t):t is Task => !!t);
      if (rows.length) sync(rows);
      return;
    }
    const result = event.toolResult;
    const created = object(object(event.toolUseResult ?? result?.toolUseResult).task).id
      ?? (result?.content ?? event.content ?? '').match(/#(\d+)|\btask\s+(\d+)/i)?.slice(1).find(Boolean);
    const key = String(call.toolName === 'TaskCreate' ? created ?? '' : input.taskId ?? '');
    if (!key || key.length > 80) return;
    const stored = call.toolName === 'TaskUpdate' ? initial?.steps.filter(s => s.conversationTaskId === key) : null;
    const previous = tasks.get(key) ?? (stored?.length === 1 ? {title:stored[0].title,status:'pending'} : undefined);
    if (input.status === 'deleted') { tasks.delete(key); return; }
    const entry = task(input.subject ?? previous?.title,input.status ?? previous?.status ?? 'pending');
    if (!entry || (!previous && tasks.size >= 24)) return;
    entry.id = key;
    tasks.set(key,entry);
    if ([...tasks.values()].filter(t => t.title === entry.title).length === 1) sync([entry]);
  }
  return {prompt:guidance(initial,zh),observe};
}
