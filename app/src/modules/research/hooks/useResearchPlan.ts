import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { api } from '@/shared/api';
import type {
  ChatMessage,
  Project,
  ResearchPlan,
  ResearchStepRequest,
  ResearchSummary,
  ResearchPlanSettings,
  ResearchPlanStep,
} from '@/shared/types';
import {
  buildPlanStepsFromTemplate,
  getResearchTemplateById,
  localizeTemplate,
} from '@/modules/research/templates';
import {
  buildStepExecutionPrompt,
  extractDeliverableFiles,
  extractSessionSteps,
  extractTurnSummary,
  mergePlanAndLiveSteps,
  type ResearchStepItem,
  type UnifiedResearchStep,
} from '@/modules/research/utils/sessionSteps';

type UseResearchPlanArgs = {
  enabled: boolean;
  draftBackground?: boolean;
  sessionId: string | null;
  selectedProject: Project | null;
  messages: readonly ChatMessage[];
  isProcessing: boolean;
  isZh: boolean;
  submitPrompt: ((text: string, step?: ResearchStepRequest) => Promise<boolean>) | null;
  abortSession: (() => void) | null;
};

export type ResearchPlanController = {
  plan: ResearchPlan | null;
  loading: boolean;
  error: string | null;
  report?: Pick<ResearchSummary,'id'|'phase'|'revision'> | null;
  answer?: string;
  acceptResult?: (id:string, evidence:{kind:'file'|'answer';label:string}|{kind:'report';reportId:string;revision:number}) => Promise<boolean>;
  liveSteps: ResearchStepItem[];
  unifiedSteps: UnifiedResearchStep[];
  deliverables: string[];
  nextRunnableStep: ResearchPlanStep | null;
  runningStep: ResearchPlanStep | null;
  isRunningPlan: boolean;
  /** Apply a template to an existing conversation without starting a turn. */
  applyTemplate: (templateId: string) => Promise<ResearchPlan | null>;
  /** Promotes live conversation TodoWrite/TaskUpdate steps into a persisted controllable plan. */
  pinLiveStepsAsPlan: () => Promise<ResearchPlan | null>;
  runSingleStep: (stepId: string) => Promise<void>;
  runFromStepToEnd: (stepId?: string) => Promise<void>;
  scanFiles: () => Promise<ResearchPlan | null>;
  configure: (id: string, dependsOn: string[], inputs: string[], expectedOutputs: string[]) => Promise<boolean>;
  restoreVersion: (version: number, expected: string | null) => Promise<boolean>;
  runAffected: () => Promise<void>;
  stopRun: () => Promise<void>;
  skipStep: (stepId: string) => Promise<void>;
  rerunStep: (stepId: string, options?: { markDownstreamStale?: boolean; runImmediately?: boolean }) => Promise<void>;
  addStep: (title: string, description?: string) => Promise<void>;
  deleteStep: (stepId: string) => Promise<void>;
  updateSettings: (patch: Partial<ResearchPlanSettings>) => Promise<void>;
  clearPauseReason: () => Promise<void>;
  deletePlan: () => Promise<void>;
};

async function readJson<T>(response: Response): Promise<T | null> {
  if (!response.ok) return null;
  try {
    return (await response.json()) as T;
  } catch {
    return null;
  }
}

export function useResearchPlan({
  enabled,
  draftBackground = false,
  sessionId,
  selectedProject,
  messages,
  isProcessing,
  isZh,
  submitPrompt,
  abortSession,
}: UseResearchPlanArgs): ResearchPlanController {
  // Keep the persisted plan scoped to its session during navigation and reconnect.
  const [planState, setPlanState] = useState<{
    sessionId: string | null;
    plan: ResearchPlan | null;
    loaded: boolean;
  }>({ sessionId: null, plan: null, loaded: false });
  // A report may advance independently while the inspector is closed.
  const [linked,setLinked] = useState<{id:string; report:ResearchPlanController['report']} | null>(null);
  const report = enabled && sessionId && linked?.id === sessionId ? linked.report : null;
  const reportKey = report ? report.id + ':' + report.revision : '';
  // Surface rejected actions without losing the last server snapshot.
  const [error, setError] = useState<string | null>(null);

  const plan = enabled && sessionId && planState.sessionId === sessionId ? planState.plan : null;
  const loading = Boolean(enabled && sessionId && (planState.sessionId !== sessionId || !planState.loaded));

  const planRef = useRef<ResearchPlan | null>(plan);
  const submitPromptRef = useRef(submitPrompt);
  const abortSessionRef = useRef(abortSession);
  const currentId = useRef(sessionId);
  const generation = useRef(0);

  useEffect(() => {
    currentId.current = sessionId;
    planRef.current = plan;
    submitPromptRef.current = submitPrompt;
    abortSessionRef.current = abortSession;
  }, [abortSession, plan, sessionId, submitPrompt]);

  const projectRoot = selectedProject?.fullPath || selectedProject?.path || null;
  const setSessionPlan = useCallback((id: string, value: ResearchPlan | null) => {
    if (id !== currentId.current) return;
    generation.current++;
    setPlanState(old => {
      if (old.sessionId === id && old.plan && value && old.plan.updatedAt > value.updatedAt) return old;
      if (old.sessionId === id && old.loaded && old.plan?.updatedAt === value?.updatedAt) return old;
      return { sessionId: id, plan: value, loaded: true };
    });
  }, []);

  // Poll only the current plan. A reconnect can observe progress but must never submit a turn.
  useEffect(() => {
    if (!enabled || !sessionId) return;
    let disposed = false;
    let timer: number;
    let serial = 0;
    const refresh = async () => {
      const request = ++serial;
      const ticket = generation.current;
      window.clearTimeout(timer);
      try {
        const after = planRef.current?.updatedAt;
        const response = await (reportKey ? api.research.plans.read(sessionId,after,reportKey) : api.research.plans.read(sessionId,after));
        if (response.status === 204) return;
        const data = await readJson<{ plan: ResearchPlan | null; report?:ResearchPlanController['report'] }>(response);
        if (data && !disposed && request === serial && ticket === generation.current) {
          setSessionPlan(sessionId, data.plan);
          setLinked(old => old?.id === sessionId && old.report?.id === data.report?.id &&
            old.report?.revision === data.report?.revision ? old : {id:sessionId,report:data.report});
        }
      } catch { /* A missed poll retries without resubmitting a step. */ }
      finally {
        if (!disposed && request === serial) {
          timer = window.setTimeout(refresh, isProcessing || planRef.current?.execution || report?.phase === 'running' || report?.phase === 'queued' ? 1200 : 7000);
        }
      }
    };
    void refresh();
    window.addEventListener('online', refresh);
    window.addEventListener('claudeweb:research-restored',refresh);
    window.addEventListener('focus', refresh);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      window.removeEventListener('online', refresh);
      window.removeEventListener('claudeweb:research-restored',refresh);
      window.removeEventListener('focus', refresh);
    };
  }, [enabled, sessionId, isProcessing, setSessionPlan,reportKey,report?.phase]);

  const edit = useCallback(() => api.research.plans.edit(sessionId!, planRef.current?.updatedAt ?? 0), [sessionId]);
  const accept = useCallback(async (response: Promise<Response>) => {
    if (!sessionId) return null;
    try {
      const result = await readJson<{ plan: ResearchPlan; stopped?: boolean }>(await response);
      if (currentId.current !== sessionId) return null;
      if (result?.plan) {
        setSessionPlan(sessionId, result.plan);
        setError(result.stopped === false ? (isZh ? '后续步骤已取消，当前任务未确认停止。' : 'Continuation cancelled. Current stop unconfirmed.') : null);
        return result.plan;
      }
    } catch { /* Do not replay a failed mutation. */ }
    if (currentId.current === sessionId) setError(isZh ? '操作未确认，请检查最新步骤后再试。' : 'Action unconfirmed. Review the latest steps before retrying.');
    return null;
  }, [sessionId, setSessionPlan, isZh]);

  const applyTemplate = useCallback(async (templateId: string) => {
    const template = getResearchTemplateById(templateId);
    if (!sessionId || !template) return null;
    const steps = buildPlanStepsFromTemplate(template, isZh);
    // Never turn failed calls, subagent task ids or prose into automatic completion.
    const history = messages.filter(m=>m.isToolUse && m.toolResult && !m.toolResult.isError)
      .map(m=>({...m,subagentActivity:undefined}));
    const completedTasks = extractSessionSteps(history)
      .filter(t=>t.status==='completed' && t.content.length<=200)
      .map(t=>template.steps.find(s=>s.titleZh===t.content || s.titleEn===t.content))
      .flatMap(s=>s ? [isZh ? s.titleZh : s.titleEn] : []).slice(-24);
    return accept(edit().upsert({
      templateId, title: localizeTemplate(template, isZh).title, steps, completedTasks,
      settings: { background: planRef.current?.settings.background ?? draftBackground },
      activeStepId: null, runMode: 'idle', pausedReason: null,
    }));
  }, [accept, draftBackground, edit, isZh, sessionId, messages]);

  const liveSteps = useMemo(
    () => (enabled ? extractSessionSteps(messages) : []),
    [enabled, messages],
  );

  const pinLiveStepsAsPlan = useCallback(async (): Promise<ResearchPlan | null> => {
    if (!sessionId || liveSteps.length === 0) return null;
    const now = Date.now();
    const steps: ResearchPlanStep[] = liveSteps.map((step, index) => ({
      id: step.id || `live-${index + 1}`,
      title: step.content,
      description: '',
      prompt: '',
      status: step.status === 'in_progress' ? 'running' : step.status,
      expectedOutputs: [],
      outputs: [],
      summary: '',
      blockedReason: null,
      startedAt: step.startedAt ?? null,
      completedAt: step.completedAt ?? null,
      runCount: step.status === 'pending' ? 0 : 1,
      stale: false,
    }));

    const title = isZh ? '当前研究步骤计划' : 'Research step plan';
    return accept(edit().upsert({
      settings: { background: draftBackground },
      templateId: null,
      title,
      steps,
      activeStepId: steps.find((step) => step.status === 'running')?.id ?? null,
      runMode: 'idle',
      pausedReason: null,
      history: [
        {
          at: now,
          stepId: null,
          stepTitle: title,
          action: 'created',
          note: isZh
            ? `已将当前对话的 ${steps.length} 个步骤固定为可控计划`
            : `Pinned ${steps.length} conversation steps as a controllable plan`,
        },
      ],
    }));
  }, [accept, draftBackground, edit, isZh, liveSteps, sessionId]);

  const dispatchStep = useCallback(
    async (stepId: string, mode: 'single' | 'continuous', basePlan?: ResearchPlan, scope?: string[]) => {
      const current = basePlan ?? planRef.current;
      if (!current || current.sessionId !== sessionId || current.execution) return;
      const index = current.steps.findIndex(item => item.id === stepId);
      if (index < 0 || (current.steps[index].status === 'completed' && !current.steps[index].stale)) return;
      const prereqs = current.steps[index].dependsOn ?? (index ? [current.steps[index - 1].id] : []);
      if (current.steps.some(s => prereqs.includes(s.id) && (s.stale || !['completed','skipped'].includes(s.status)))) {
        setError(isZh ? '请先完成上游步骤，或调整文件依赖。' : 'Complete prerequisites or adjust dependencies first.');
        return;
      }
      const prompt = buildStepExecutionPrompt(current.steps[index], index, current.steps.length, isZh);
      // The gateway claims this revision before the model can start, including on rapid double clicks.
      const sent = await submitPromptRef.current?.(prompt, { stepId, mode, revision: current.updatedAt, zh: isZh, ...(scope ? {scope} : {}) });
      setError(sent ? null : isZh ? '连接未就绪，请稍后重试。' : 'Connection unavailable. Retry later.');
    }, [sessionId, isZh],
  );

  const nextRunnableStep = useMemo(() => {
    if (!plan) return null;
    return (
      plan.steps.find(step => step.status !== 'skipped' && (step.stale ||
        (step.status !== 'completed' && (step.status !== 'running' || !isProcessing))))
      ?? null
    );
  }, [isProcessing, plan]);

  const runningStep = useMemo(
    () => plan?.steps.find((step) => step.status === 'running') ?? null,
    [plan],
  );

  const runSingleStep = useCallback(
    async (stepId: string) => {
      if (isProcessing) return;
      await dispatchStep(stepId, 'single');
    },
    [dispatchStep, isProcessing],
  );

  const runFromStepToEnd = useCallback(
    async (stepId?: string) => {
      if (isProcessing) return;
      const targetId = stepId ?? nextRunnableStep?.id;
      if (!targetId) return;
      await dispatchStep(targetId, 'continuous');
    },
    [dispatchStep, isProcessing, nextRunnableStep?.id],
  );

  const scanFiles = useCallback(async () => {
    if (!sessionId || !planRef.current || planRef.current.execution) return null;
    return accept(edit().scan());
  }, [accept, edit, sessionId]);

  const runAffected = useCallback(async () => {
    const current = planRef.current;
    if (isProcessing || !current || current.execution) return;
    const checked = await scanFiles();
    if (!checked || checked.updatedAt !== current.updatedAt) {
      setError(isZh ? '文件状态有变化，请重新核对范围。' : 'Files changed. Review the scope again.');
      return;
    }
    const scope = checked.steps.filter(s => s.stale && s.status !== 'skipped').map(s => s.id);
    if (scope.length) await dispatchStep(scope[0], 'continuous', checked, scope);
  }, [dispatchStep, isProcessing, isZh, scanFiles]);

  const stopRun = useCallback(async () => {
    const active = planRef.current?.execution;
    if (active && sessionId) await accept(api.research.plans.stop(sessionId, active.id));
    else abortSessionRef.current?.();
  }, [accept, sessionId]);

  const skipStep = useCallback(async (stepId: string) => {
    if (sessionId) await accept(edit().skipStep(stepId));
  }, [accept, edit, sessionId]);

  const rerunStep = useCallback(
    async (stepId: string, options?: { markDownstreamStale?: boolean; runImmediately?: boolean }) => {
      if (!sessionId) return;
      const next = await accept(edit().rerunStep(stepId, { markDownstreamStale: options?.markDownstreamStale ?? true }));
      if (next && options?.runImmediately && !isProcessing) await dispatchStep(stepId, 'single', next);
    }, [accept, dispatchStep, edit, isProcessing, sessionId],
  );

  const addStep = useCallback(async (title: string, description?: string) => {
    if (!sessionId || !title.trim()) return;
    const step = { title: title.trim(), description: description?.trim() || undefined };
    await accept(planRef.current ? edit().addStep(step) : edit().upsert({
      title: isZh ? '自定义研究步骤' : 'Custom research plan',
      steps: [step], settings: { background: draftBackground },
    }));
  }, [accept, draftBackground, edit, isZh, sessionId]);

  const deleteStep = useCallback(async (stepId: string) => {
    if (sessionId) await accept(edit().deleteStep(stepId));
  }, [accept, edit, sessionId]);

  const updateSettings = useCallback(async (patch: Partial<ResearchPlanSettings>) => {
    if (sessionId && planRef.current) await accept(edit().updateSettings(patch));
  }, [accept, edit, sessionId]);

  const clearPauseReason = useCallback(async () => {
    const first = planRef.current?.steps[0];
    if (sessionId && first) await accept(edit().updateStep(first.id, { pausedReason: null }));
  }, [accept, edit, sessionId]);

  const deletePlan = useCallback(async () => {
    if (!sessionId) return;
    const res = await edit().remove().catch(() => null);
    if (res?.ok) setSessionPlan(sessionId, null);
    else setError(isZh ? '删除失败，请检查最新进度。' : 'Could not delete. Check current progress.');
  }, [edit, sessionId, setSessionPlan, isZh]);

  const unifiedSteps = useMemo(() => {
    const rows = mergePlanAndLiveSteps(plan,liveSteps);
    if (report && !plan?.steps.some(s=>s.credit?.reportId === report.id && s.credit.revision === report.revision)) {
      const status = report.phase === 'complete' ? 'completed' : ['queued','running'].includes(report.phase) ? 'running'
        : report.phase === 'failed' ? 'failed' : 'paused';
      rows.push({id:'linked-report:'+report.id,title:isZh?'材料报告':'Source report',source:'report',status});
    }
    return rows;
  },[liveSteps,plan,report,isZh]);

  const [verified, setVerified] = useState<{ sessionId:string; paths:string[] } | null>(null);
  // Verify in batches after the turn settles, never once per streamed token or file.
  const candidates = useMemo(() => {
    if (isProcessing || !enabled || !sessionId) return '';
    const paths = extractDeliverableFiles(messages,projectRoot);
    return JSON.stringify([...new Set([...paths, ...plan?.steps.flatMap(s=>s.outputs) ?? []])]);
  }, [isProcessing, enabled, sessionId, messages, projectRoot, plan]);
  useEffect(() => {
    if (!sessionId || !candidates) return;
    const paths: string[] = JSON.parse(candidates);
    const abort = new AbortController();
    const check = async () => {
      const found: string[] = [];
      for (let i = 0; i < paths.length; i += 100) {
        const response = await api.research.outputs(sessionId, paths.slice(i,i+100),abort.signal);
        if (!response.ok) return;
        const batch = await response.json() as {paths:string[]};
        found.push(...batch.paths);
      }
      if (!abort.signal.aborted) setVerified({sessionId,paths:found});
    };
    const refresh = () => { void check().catch(() => { /* Keep visible results until reconnect. */ }); };
    refresh();
    window.addEventListener('online', refresh);
    return () => {
      abort.abort();
      window.removeEventListener('online', refresh);
    };
  }, [candidates,sessionId]);

  const deliverables = useMemo(() => {
    return enabled && verified?.sessionId === sessionId ? verified.paths : [];
  }, [enabled, sessionId, verified]);

  return {
    plan,
    loading,
    error,
    report,
    answer: !isProcessing && enabled ? extractTurnSummary(messages) : '',
    acceptResult: async (id,acceptResult) => Boolean(!isProcessing && sessionId &&
      await accept(edit().updateStep(id,{acceptResult}))),
    liveSteps,
    unifiedSteps,
    deliverables,
    nextRunnableStep,
    runningStep,
    isRunningPlan: Boolean(plan?.execution) || (isProcessing && Boolean(runningStep)),
    applyTemplate,
    pinLiveStepsAsPlan,
    scanFiles,
    configure: async (id, dependsOn, inputs, expectedOutputs) => Boolean(await accept(edit().updateStep(id, {
      dependsOn, inputs, expectedOutputs, historyAction: 'edited', historyNote: isZh ? '已调整文件依赖' : 'Updated file dependencies',
    }))),
    restoreVersion: async (version, expected) => Boolean(await accept(edit().restore(version,expected))),
    runAffected,
    runSingleStep,
    runFromStepToEnd,
    stopRun,
    skipStep,
    rerunStep,
    addStep,
    deleteStep,
    updateSettings,
    clearPauseReason,
    deletePlan,
  };
}
