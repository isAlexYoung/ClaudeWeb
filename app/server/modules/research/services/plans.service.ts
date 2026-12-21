import { randomUUID } from 'node:crypto';

import { z } from 'zod';

import { linkExistingFile } from '@/modules/research/services/artifacts.service.js';
import { researchDb, researchPlansDb } from '@/modules/database/index.js';
import { invalidate, validateGraph } from '@/modules/research/services/dependencies.service.js';
import type { SessionTurnHookResult } from '@/modules/websocket/index.js';
import type {
  ResearchPlan,
  ResearchPlanHistoryAction,
  ResearchPlanHistoryEntry,
  ResearchPlanSettings,
  ResearchPlanStep,
  ResearchPlanStepStatus,
} from '@/shared/types.js';

const MAX_STEPS = 24;
const MAX_HISTORY = 80;

const stepStatusSchema = z.enum(['pending', 'running', 'completed', 'skipped', 'paused', 'failed']);
const outputFormatSchema = z.enum(['markdown', 'pdf', 'word']);
const runModeSchema = z.enum(['idle', 'single', 'continuous']);
const historyActionSchema = z.enum([
  'created',
  'started',
  'completed',
  'failed',
  'paused',
  'skipped',
  'rerun',
  'edited',
  'settings',
]);

const stepInputSchema = z.object({
  id: z.string().trim().min(1).max(80).optional(),
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(1000).optional(),
  prompt: z.string().trim().max(4000).optional(),
  status: stepStatusSchema.optional(),
  dependsOn: z.array(z.string().min(1).max(80)).max(MAX_STEPS).optional(),
  inputs: z.array(z.string().trim().min(1).max(260)).max(20).optional(),
  strictOutputs: z.boolean().optional(),
  expectedOutputs: z.array(z.string().trim().min(1).max(260)).max(12).optional(),
  outputs: z.array(z.string().trim().min(1).max(260)).max(40).optional(),
  summary: z.string().trim().max(1200).optional(),
  blockedReason: z.string().trim().max(800).nullable().optional(),
  startedAt: z.number().finite().nullable().optional(),
  completedAt: z.number().finite().nullable().optional(),
  runCount: z.number().int().min(0).max(999).optional(),
  stale: z.boolean().optional(),
});

const settingsSchema = z.object({
  background: z.boolean().optional(),
  pauseAfterEachStep: z.boolean().optional(),
  strictCitations: z.boolean().optional(),
  outputFormat: outputFormatSchema.optional(),
});

const historyEntrySchema = z.object({
  at: z.number().finite(),
  stepId: z.string().max(80).nullable(),
  stepTitle: z.string().max(200),
  action: historyActionSchema,
  note: z.string().max(800),
  outputs: z.array(z.string().max(260)).max(40).optional(),
});

const upsertPlanSchema = z.object({
  // Successful main-agent checklist entries supplied when adopting a template on older sessions.
  completedTasks: z.array(z.string().trim().min(1).max(200)).max(24).optional(),
  templateId: z.string().trim().max(80).nullable().optional(),
  title: z.string().trim().min(1).max(200).optional(),
  steps: z.array(stepInputSchema).min(1).max(MAX_STEPS),
  activeStepId: z.string().trim().max(80).nullable().optional(),
  runMode: runModeSchema.optional(),
  pausedReason: z.string().trim().max(800).nullable().optional(),
  settings: settingsSchema.optional(),
  history: z.array(historyEntrySchema).max(MAX_HISTORY).optional(),
});

const updateStepSchema = z.object({
  acceptResult: z.discriminatedUnion('kind',[
    z.object({kind:z.literal('answer'),label:z.string().trim().min(1).max(240)}),
    z.object({kind:z.literal('file'),label:z.string().trim().min(1).max(260)}),
    z.object({kind:z.literal('report'),reportId:z.string().min(1).max(160),revision:z.number().int()}),
  ]).optional(),
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().max(1000).optional(),
  prompt: z.string().trim().max(4000).optional(),
  status: stepStatusSchema.optional(),
  dependsOn: z.array(z.string().min(1).max(80)).max(MAX_STEPS).optional(),
  inputs: z.array(z.string().trim().min(1).max(260)).max(20).optional(),
  expectedOutputs: z.array(z.string().trim().min(1).max(260)).max(12).optional(),
  outputs: z.array(z.string().trim().min(1).max(260)).max(20).optional(),
  summary: z.string().trim().max(1200).optional(),
  blockedReason: z.string().trim().max(800).nullable().optional(),
  startedAt: z.number().finite().nullable().optional(),
  completedAt: z.number().finite().nullable().optional(),
  runCount: z.number().int().min(0).max(999).optional(),
  stale: z.boolean().optional(),
  activeStepId: z.string().trim().max(80).nullable().optional(),
  runMode: runModeSchema.optional(),
  pausedReason: z.string().trim().max(800).nullable().optional(),
  historyAction: historyActionSchema.optional(),
  historyNote: z.string().trim().max(800).optional(),
});

const rerunStepSchema = z.object({
  markDownstreamStale: z.boolean().optional(),
  note: z.string().trim().max(400).optional(),
});

const addStepSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(1000).optional(),
  prompt: z.string().trim().max(4000).optional(),
  dependsOn: z.array(z.string().min(1).max(80)).max(MAX_STEPS).optional(),
  inputs: z.array(z.string().trim().min(1).max(260)).max(20).optional(),
  expectedOutputs: z.array(z.string().trim().min(1).max(260)).max(12).optional(),
  insertAfterStepId: z.string().trim().max(80).optional(),
});

const DEFAULT_SETTINGS: ResearchPlanSettings = {
  pauseAfterEachStep: false,
  strictCitations: true,
  outputFormat: 'markdown',
};

/** Shared by the plan service and report bindings so both address the same conversation. */
export function sanitizeSessionId(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 160 || /[\\/\0]/.test(trimmed)) {
    throw new Error('invalid');
  }
  return trimmed;
}

function dedupeStrings(items: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of items) {
    const clean = item.trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    result.push(clean);
  }
  return result;
}

function normalizeStep(input: z.infer<typeof stepInputSchema>, index: number): ResearchPlanStep {
  return {
    id: input.id || `step-${index + 1}-${randomUUID().slice(0, 6)}`,
    title: input.title,
    description: input.description ?? '',
    prompt: input.prompt ?? '',
    status: input.status ?? 'pending',
    dependsOn: input.dependsOn,
    inputs: input.inputs,
    strictOutputs: input.strictOutputs,
    expectedOutputs: dedupeStrings(input.expectedOutputs ?? []),
    outputs: dedupeStrings(input.outputs ?? []),
    summary: input.summary ?? '',
    blockedReason: input.blockedReason ?? null,
    startedAt: input.startedAt ?? null,
    completedAt: input.completedAt ?? null,
    runCount: input.runCount ?? 0,
    stale: input.stale ?? false,
  };
}

function appendHistory(
  history: readonly ResearchPlanHistoryEntry[],
  entry: Omit<ResearchPlanHistoryEntry, 'at'> & { at?: number },
): ResearchPlanHistoryEntry[] {
  const next: ResearchPlanHistoryEntry = {
    at: entry.at ?? Date.now(),
    stepId: entry.stepId,
    stepTitle: entry.stepTitle,
    action: entry.action,
    note: entry.note,
    ...(entry.outputs && entry.outputs.length > 0 ? { outputs: dedupeStrings(entry.outputs) } : {}),
  };
  return [...history, next].slice(-MAX_HISTORY);
}

function requirePlan(owner: number, sessionId: string): ResearchPlan {
  const plan = researchPlansDb.read(owner, sessionId);
  if (!plan) throw new Error('missing');
  return plan;
}

/**
 * Formats a concise system prompt appendix for Research sessions with an active
 * structured step plan so Claude follows the active step, updates task progress,
 * and respects session-level citation and output format preferences.
 */
export function buildResearchPlanTurnPrompt(plan: ResearchPlan): string {
  const statusTag: Record<ResearchPlanStepStatus, string> = {
    pending: 'pending',
    running: 'ACTIVE',
    completed: 'done',
    skipped: 'skipped',
    paused: 'paused',
    failed: 'failed',
  };

  const lines: string[] = [
    '## Research Step Plan Context',
    `Plan: ${plan.title}`,
    'Steps:',
    ...plan.steps.map((step, index) => {
      const marker = `[${statusTag[step.status]}]`;
      const activeHint = plan.activeStepId === step.id ? ' <-- CURRENT STEP' : '';
      const credit = step.credit ? ' [already credited: ' + step.credit.kind + ']' : '';
      const outputs = step.outputs.length > 0 ? ` (outputs: ${step.outputs.join(', ')})` : '';
      return `${index + 1}. ${marker} ${step.title}${outputs}${credit}${activeHint}`;
    }),
  ];

  const activeStep = plan.activeStepId
    ? plan.steps.find((step) => step.id === plan.activeStepId) ?? null
    : null;

  if (activeStep) {
    lines.push(
      '',
      `Focus on step "${activeStep.title}" in this turn.`,
      activeStep.inputs?.length ? 'Required input files: ' + activeStep.inputs.join(', ') : '',
      'Use the existing inputs. Only work on the current step. Preserve unrelated files and manual edits. Produce the named outputs at the exact project-relative paths. List each actual deliverable on its own final line as [OUTPUT] project/relative/path, especially files generated by scripts.',
      activeStep.description ? `Step scope: ${activeStep.description}` : '',
      activeStep.expectedOutputs.length > 0
        ? `Expected deliverables: ${activeStep.expectedOutputs.join(', ')}.`
        : '',
      'Use TodoWrite or TaskCreate/TaskUpdate to report live sub-step progress while executing.',
      ...(plan.execution ? ['Only perform the current step. The server schedules the next step. If a decision or input is needed, start your final reply with [NEEDS_INPUT] and wait.'] : []),
      'Write generated deliverables cleanly inside the current project workspace and mention their relative file paths in your response.',
      'If blocked by missing input files, ambiguity, or external access errors, stop cleanly and explain in plain language what the user needs to provide before continuing.',
    );
  } else {
    lines.push(
      '',
      'Use TodoWrite or TaskCreate/TaskUpdate to keep step progress visible during multi-step work.',
    );
  }

  const rules: string[] = [];
  if (plan.settings.strictCitations) {
    rules.push('Strict source attribution is enabled: cite exact file paths, sections, or URLs beside key claims and explicitly distinguish verified evidence from hypotheses.');
  }
  const formatGuidance: Record<ResearchPlanSettings['outputFormat'], string> = {
    markdown: 'Preferred report output format: Markdown (.md).',
    pdf: 'Preferred report output format: PDF (.pdf, or Markdown source ready to render to PDF if PDF tools are unavailable).',
    word: 'Preferred report output format: Word (.docx, or structured Markdown source if docx generation is unavailable).',
  };
  rules.push(formatGuidance[plan.settings.outputFormat]);

  if (rules.length > 0) {
    lines.push('', ...rules);
  }

  return lines.filter((line, index, arr) => line !== '' || (index > 0 && arr[index - 1] !== '')).join('\n');
}

/** Server-side turn hook enriching interactive Research sessions that have a saved plan. */
export function resolveResearchPlanTurnContext(sessionId: string): SessionTurnHookResult | null {
  try {
    const plan = researchPlansDb.readBySessionId(sessionId);
    if (!plan || plan.steps.length === 0) return null;
    return {
      systemPromptAppend: buildResearchPlanTurnPrompt(plan),
    };
  } catch {
    return null;
  }
}

export const researchPlansService = {
  /** Check the revision and perform a synchronous REST edit under the same lock as the step runner. */
  edit<T>(owner: number, rawSessionId: string, revision: unknown, settingsOnly: boolean, change: () => T): T {
    return researchPlansDb.atomic(() => {
      const plan = researchPlansDb.read(owner, sanitizeSessionId(rawSessionId));
      if (plan?.execution && !settingsOnly) throw new Error('conflict');
      if (revision !== undefined && String(revision) !== String(plan?.updatedAt ?? 0)) throw new Error('conflict');
      return change();
    });
  },

  read(owner: number, rawSessionId: string): ResearchPlan | null {
    const sessionId = sanitizeSessionId(rawSessionId);
    return researchPlansDb.read(owner, sessionId);
  },

  upsert(owner: number, rawSessionId: string, body: unknown): ResearchPlan {
    const sessionId = sanitizeSessionId(rawSessionId);
    const input = upsertPlanSchema.parse(body);
    const existing = researchPlansDb.read(owner, sessionId);
    const now = Date.now();

    const steps = input.steps.map(normalizeStep);
    if (new Set(steps.map(step => step.id)).size !== steps.length) throw new Error('invalid');
    validateGraph(steps);
    const settings: ResearchPlanSettings = {
      ...DEFAULT_SETTINGS,
      ...(existing?.settings ?? {}),
      ...(input.settings ?? {}),
    };

    const history = input.history
      ? input.history.slice(-MAX_HISTORY)
      : existing
        ? appendHistory(existing.history, {
            at: now,
            stepId: null,
            stepTitle: input.title ?? existing.title,
            action: 'edited',
            note: `Updated plan (${steps.length} steps)`,
          })
        : [
            {
              at: now,
              stepId: null,
              stepTitle: input.title ?? 'Research plan',
              action: 'created' as ResearchPlanHistoryAction,
              note: `Initialized ${steps.length}-step research plan`,
            },
          ];

    if (input.completedTasks && input.templateId) {
      if (existing && (!existing.conversational || existing.steps.some(s => s.stale || s.tracked || s.runCount))) {
        throw new Error('conflict');
      }
      for (const step of steps) {
        const prior = existing?.steps.find(s => s.title === step.title);
        if (prior?.conversationTaskId) step.conversationTaskId = prior.conversationTaskId;
        if (prior && prior.status !== 'pending') {
          Object.assign(step,{ status:prior.status,credit:prior.credit,startedAt:prior.startedAt,
            awaitingTask:prior.awaitingTask,blockedReason:prior.blockedReason,
            completedAt:prior.completedAt,summary:prior.summary,outputs:prior.outputs });
        } else if (!prior && input.completedTasks.filter(t => t === step.title).length === 1) {
          step.status = 'completed';
          step.completedAt = now;
          step.credit = {kind:'task',label:step.title};
          step.summary = '✓ ' + step.title;
          history.push({at:now,stepId:step.id,stepTitle:step.title,action:'completed',note:step.summary});
        }
      }
    }
    const plan: ResearchPlan = {
      sessionId,
      templateId: input.templateId !== undefined ? input.templateId : (existing?.templateId ?? null),
      title: input.title ?? existing?.title ?? 'Research plan',
      steps,
      activeStepId: input.activeStepId !== undefined ? input.activeStepId : (existing?.activeStepId ?? null),
      runMode: input.runMode ?? existing?.runMode ?? 'idle',
      pausedReason: input.pausedReason !== undefined ? input.pausedReason : (existing?.pausedReason ?? null),
      settings,
      history: history.slice(-MAX_HISTORY),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    if (input.completedTasks) plan.activeStepId = steps.find(s=>s.status==='running')?.id ?? null;
    researchPlansDb.save(owner, plan);
    return plan;
  },

  updateStep(owner: number, rawSessionId: string, stepId: string, body: unknown): ResearchPlan {
    const sessionId = sanitizeSessionId(rawSessionId);
    const patch = updateStepSchema.parse(body);
    const plan = requirePlan(owner, sessionId);
    const index = plan.steps.findIndex((step) => step.id === stepId);
    if (index === -1) throw new Error('missing');

    const now = Date.now();
    const current = plan.steps[index];
    const accepted = patch.acceptResult;
    if (accepted && (Object.keys(patch).length !== 1 || current.stale || current.tracked ||
        !['pending','paused','failed'].includes(current.status))) throw new Error('conflict');
    const nextStatus = accepted ? 'completed' : patch.status ?? current.status;
    const updatedStep: ResearchPlanStep = {
      ...current,
      ...(patch.dependsOn !== undefined ? {dependsOn: patch.dependsOn} : {}),
      ...(patch.inputs !== undefined ? {inputs: patch.inputs} : {}),
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.description !== undefined ? { description: patch.description } : {}),
      ...(patch.prompt !== undefined ? { prompt: patch.prompt } : {}),
      status: nextStatus,
      ...(accepted || patch.status ? {awaitingTask:undefined} : {}),
      ...(patch.expectedOutputs !== undefined ? { expectedOutputs: dedupeStrings(patch.expectedOutputs), strictOutputs:true } : {}),
      ...(patch.outputs !== undefined ? { outputs: dedupeStrings(patch.outputs) } : {}),
      ...(patch.summary !== undefined ? { summary: patch.summary } : {}),
      ...(patch.blockedReason !== undefined ? { blockedReason: patch.blockedReason } : {}),
      ...(patch.startedAt !== undefined ? { startedAt: patch.startedAt } : {}),
      ...(patch.completedAt !== undefined ? { completedAt: patch.completedAt } : {}),
      ...(patch.runCount !== undefined ? { runCount: patch.runCount } : {}),
      ...(patch.stale !== undefined ? { stale: patch.stale } : {}),
    };

    if (accepted) {
      if (accepted.kind === 'report') {
        const link = researchDb.linked(owner,sessionId);
        if (link?.id !== accepted.reportId || link.revision !== accepted.revision) throw new Error('conflict');
        const report = researchDb.read(owner,link.id);
        const version = report?.versions.at(-1);
        if (!report || report.phase !== 'complete' || !version || report.pendingReport) throw new Error('conflict');
        updatedStep.credit = { ...accepted, label: report.goal.slice(0,180) + ' · v' + report.versions.length };
      } else {
        updatedStep.credit = accepted;
      }
      updatedStep.summary = '✓ ' + updatedStep.credit.label;
      updatedStep.blockedReason = null;
      updatedStep.completedAt = now;
      if (accepted.kind === 'file') {
        plan.steps[index] = updatedStep;
        linkExistingFile(plan,updatedStep,accepted.label);
      }
    }
    if (current.tracked && (patch.dependsOn || patch.inputs)) {
      updatedStep.tracked = { inputs: {}, outputs: current.tracked.outputs };
    }
    const nextSteps = plan.steps.map((step, i) => (i === index ? updatedStep : step));
    validateGraph(nextSteps);
    if (patch.dependsOn || patch.inputs || patch.expectedOutputs || patch.prompt !== undefined || patch.description !== undefined) {
      invalidate(nextSteps, stepId, updatedStep.title);
    }
    let history = plan.history;
    if (patch.historyAction || patch.historyNote || nextStatus !== current.status) {
      const action: ResearchPlanHistoryAction = patch.historyAction ?? (
        nextStatus === 'running' ? 'started'
          : nextStatus === 'completed' ? 'completed'
          : nextStatus === 'failed' ? 'failed'
          : nextStatus === 'paused' ? 'paused'
          : nextStatus === 'skipped' ? 'skipped'
          : 'edited'
      );
      const defaultNote = nextStatus === 'running'
        ? `Started step "${updatedStep.title}"`
        : nextStatus === 'completed'
          ? `Completed step "${updatedStep.title}"`
          : nextStatus === 'failed'
            ? updatedStep.blockedReason || `Step "${updatedStep.title}" failed`
            : nextStatus === 'paused'
              ? updatedStep.blockedReason || `Paused at "${updatedStep.title}"`
              : `Updated step "${updatedStep.title}"`;
      history = appendHistory(history, {
        at: now,
        stepId: updatedStep.id,
        stepTitle: updatedStep.title,
        action,
        note: accepted ? updatedStep.summary : patch.historyNote || defaultNote,
        outputs: updatedStep.outputs,
      });
    }

    const nextPlan: ResearchPlan = {
      ...plan,
      steps: nextSteps,
      activeStepId: patch.activeStepId !== undefined ? patch.activeStepId : plan.activeStepId,
      runMode: patch.runMode ?? plan.runMode,
      pausedReason: accepted && current.blockedReason === plan.pausedReason ? null
        : patch.pausedReason !== undefined ? patch.pausedReason : plan.pausedReason,
      history,
      updatedAt: now,
    };

    researchPlansDb.save(owner, nextPlan);
    return nextPlan;
  },

  skipStep(owner: number, rawSessionId: string, stepId: string): ResearchPlan {
    const sessionId = sanitizeSessionId(rawSessionId);
    const plan = requirePlan(owner, sessionId);
    const target = plan.steps.find((step) => step.id === stepId);
    if (!target) throw new Error('missing');

    const now = Date.now();
    const steps = plan.steps.map((step) =>
      step.id === stepId
        ? { ...step, status: 'skipped' as const, blockedReason: null, stale: false, completedAt: now }
        : step,
    );
    const nextPlan: ResearchPlan = {
      ...plan,
      steps,
      activeStepId: plan.activeStepId === stepId ? null : plan.activeStepId,
      pausedReason: plan.activeStepId === stepId ? null : plan.pausedReason,
      history: appendHistory(plan.history, {
        at: now,
        stepId: target.id,
        stepTitle: target.title,
        action: 'skipped',
        note: `Skipped "${target.title}"`,
      }),
      updatedAt: now,
    };
    researchPlansDb.save(owner, nextPlan);
    return nextPlan;
  },

  rerunStep(owner: number, rawSessionId: string, stepId: string, body: unknown = {}): ResearchPlan {
    const sessionId = sanitizeSessionId(rawSessionId);
    const options = rerunStepSchema.parse(body ?? {});
    const plan = requirePlan(owner, sessionId);
    const targetIndex = plan.steps.findIndex((step) => step.id === stepId);
    if (targetIndex === -1) throw new Error('missing');

    const now = Date.now();
    const target = plan.steps[targetIndex];
    const markDownstream = options.markDownstreamStale !== false;
    const steps = plan.steps.map((step, index) => {
      if (index === targetIndex) {
        return {
          ...step,
          status: 'pending' as const,
          credit: undefined,
          blockedReason: null,
          stale: false,
          completedAt: null,
        };
      }

      return step;
    });

    if (markDownstream) invalidate(steps, stepId);
    const nextPlan: ResearchPlan = {
      ...plan,
      steps,
      pausedReason: null,
      history: appendHistory(plan.history, {
        at: now,
        stepId: target.id,
        stepTitle: target.title,
        action: 'rerun',
        note: options.note || `Queued "${target.title}" for rerun`,
      }),
      updatedAt: now,
    };
    researchPlansDb.save(owner, nextPlan);
    return nextPlan;
  },

  addStep(owner: number, rawSessionId: string, body: unknown): ResearchPlan {
    const sessionId = sanitizeSessionId(rawSessionId);
    const input = addStepSchema.parse(body);
    const plan = requirePlan(owner, sessionId);
    if (plan.steps.length >= MAX_STEPS) throw new Error('capacity');

    const now = Date.now();
    const nextStep = normalizeStep(
      {
        title: input.title,
        description: input.description,
        prompt: input.prompt,
        dependsOn: input.dependsOn, inputs: input.inputs,
        expectedOutputs: input.expectedOutputs,
      },
      plan.steps.length,
    );

    const steps = [...plan.steps];
    const insertAfterIndex = input.insertAfterStepId
      ? steps.findIndex((step) => step.id === input.insertAfterStepId)
      : -1;
    if (insertAfterIndex >= 0) {
      steps.splice(insertAfterIndex + 1, 0, nextStep);
    } else {
      steps.push(nextStep);
    }
    validateGraph(steps);

    const nextPlan: ResearchPlan = {
      ...plan,
      steps,
      history: appendHistory(plan.history, {
        at: now,
        stepId: nextStep.id,
        stepTitle: nextStep.title,
        action: 'edited',
        note: `Added step "${nextStep.title}"`,
      }),
      updatedAt: now,
    };
    researchPlansDb.save(owner, nextPlan);
    return nextPlan;
  },

  deleteStep(owner: number, rawSessionId: string, stepId: string): ResearchPlan {
    const sessionId = sanitizeSessionId(rawSessionId);
    const plan = requirePlan(owner, sessionId);
    if (plan.steps.length <= 1) throw new Error('invalid');
    const target = plan.steps.find((step) => step.id === stepId);
    if (!target) throw new Error('missing');

    invalidate(plan.steps, stepId);
    const now = Date.now();
    const nextPlan: ResearchPlan = {
      ...plan,
      steps: plan.steps.filter((step) => step.id !== stepId).map(step => ({
        ...step, dependsOn: step.dependsOn?.filter(id => id !== stepId),
      })),
      activeStepId: plan.activeStepId === stepId ? null : plan.activeStepId,
      history: appendHistory(plan.history, {
        at: now,
        stepId: target.id,
        stepTitle: target.title,
        action: 'edited',
        note: `Removed step "${target.title}"`,
      }),
      updatedAt: now,
    };
    researchPlansDb.save(owner, nextPlan);
    return nextPlan;
  },

  updateSettings(owner: number, rawSessionId: string, body: unknown): ResearchPlan {
    const sessionId = sanitizeSessionId(rawSessionId);
    const patch = settingsSchema.parse(body);
    const plan = requirePlan(owner, sessionId);
    const now = Date.now();
    const settings: ResearchPlanSettings = { ...plan.settings, ...patch };
    const nextPlan: ResearchPlan = {
      ...plan,
      settings,
      // An initial template turn may opt in while running. Explicit single steps always stay single.
      ...(plan.execution?.initial && patch.background !== undefined
        ? { runMode: patch.background ? 'continuous' as const : 'single' as const } : {}),
      history: appendHistory(plan.history, {
        at: now,
        stepId: null,
        stepTitle: plan.title,
        action: 'settings',
        note: `Updated settings (background=${settings.background ? 'on' : 'off'}, format=${settings.outputFormat}, pause=${settings.pauseAfterEachStep ? 'on' : 'off'}, citations=${settings.strictCitations ? 'strict' : 'standard'})`,
      }),
      updatedAt: now,
    };
    researchPlansDb.save(owner, nextPlan);
    return nextPlan;
  },

  remove(owner: number, rawSessionId: string): { deleted: boolean } {
    const sessionId = sanitizeSessionId(rawSessionId);
    return { deleted: researchPlansDb.remove(owner, sessionId) };
  },
};
