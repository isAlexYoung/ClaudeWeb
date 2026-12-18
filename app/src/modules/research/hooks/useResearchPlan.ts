import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { api } from '@/shared/api';
import type {
  ChatMessage,
  Project,
  ResearchPlan,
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
  classifyTurnOutcome,
  extractDeliverableFiles,
  extractSessionSteps,
  mergePlanAndLiveSteps,
  type ResearchStepItem,
  type UnifiedResearchStep,
} from '@/modules/research/utils/sessionSteps';

type UseResearchPlanArgs = {
  enabled: boolean;
  sessionId: string | null;
  selectedProject: Project | null;
  messages: readonly ChatMessage[];
  isProcessing: boolean;
  isZh: boolean;
  submitPrompt: ((text: string) => Promise<boolean>) | null;
  abortSession: (() => void) | null;
};

export type ResearchPlanController = {
  plan: ResearchPlan | null;
  loading: boolean;
  error: string | null;
  liveSteps: ResearchStepItem[];
  unifiedSteps: UnifiedResearchStep[];
  deliverables: string[];
  nextRunnableStep: ResearchPlanStep | null;
  runningStep: ResearchPlanStep | null;
  isRunningPlan: boolean;
  /** Seeds a new persisted plan from a template id (used on session establishment or manually). */
  applyTemplate: (templateId: string, options?: { startFirstStepRunning?: boolean; sessionIdOverride?: string }) => Promise<ResearchPlan | null>;
  /** Promotes live conversation TodoWrite/TaskUpdate steps into a persisted controllable plan. */
  pinLiveStepsAsPlan: () => Promise<ResearchPlan | null>;
  runSingleStep: (stepId: string) => Promise<void>;
  runFromStepToEnd: (stepId?: string) => Promise<void>;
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
  sessionId,
  selectedProject,
  messages,
  isProcessing,
  isZh,
  submitPrompt,
  abortSession,
}: UseResearchPlanArgs): ResearchPlanController {
  const [planState, setPlanState] = useState<{
    sessionId: string | null;
    plan: ResearchPlan | null;
    loaded: boolean;
  }>({ sessionId: null, plan: null, loaded: false });
  const [error, setError] = useState<string | null>(null);

  const plan = enabled && sessionId && planState.sessionId === sessionId ? planState.plan : null;
  const loading = Boolean(enabled && sessionId && (planState.sessionId !== sessionId || !planState.loaded));

  const setSessionPlan = useCallback((targetSessionId: string, nextPlan: ResearchPlan | null) => {
    setPlanState({ sessionId: targetSessionId, plan: nextPlan, loaded: true });
  }, []);

  const planRef = useRef<ResearchPlan | null>(plan);
  const messagesRef = useRef<readonly ChatMessage[]>(messages);
  const submitPromptRef = useRef(submitPrompt);
  const abortSessionRef = useRef(abortSession);

  useEffect(() => {
    planRef.current = plan;
    messagesRef.current = messages;
    submitPromptRef.current = submitPrompt;
    abortSessionRef.current = abortSession;
  }, [abortSession, messages, plan, submitPrompt]);

  const projectRoot = selectedProject?.fullPath || selectedProject?.path || null;

  // Tracks an in-flight step execution initiated by this controller (or auto-seeded on turn 1).
  const activeRunRef = useRef<{
    sessionId: string;
    stepId: string;
    runMode: 'single' | 'continuous';
    turnStartIndex: number;
    abortedByUser: boolean;
    sawProcessing: boolean;
  } | null>(null);

  const prevProcessingRef = useRef(isProcessing);

  // Load persisted plan when entering a Research session.
  useEffect(() => {
    if (!enabled || !sessionId) {
      activeRunRef.current = null;
      return undefined;
    }

    let cancelled = false;
    void api.research.plans
      .read(sessionId)
      .then((res) => readJson<{ plan: ResearchPlan | null }>(res))
      .then((data) => {
        if (cancelled) return;
        const loaded = data?.plan ?? null;
        // Preserve a plan that was just created locally for this exact session while the read was in flight.
        setPlanState((current) => {
          if (current.sessionId === sessionId && current.plan && !loaded) {
            return { ...current, loaded: true };
          }
          return { sessionId, plan: loaded, loaded: true };
        });
      })
      .catch(() => {
        if (cancelled) return;
        setPlanState((current) => (
          current.sessionId === sessionId
            ? { ...current, loaded: true }
            : { sessionId, plan: null, loaded: true }
        ));
      });

    return () => {
      cancelled = true;
    };
  }, [enabled, sessionId]);

  const applyTemplate = useCallback(
    async (
      templateId: string,
      options?: { startFirstStepRunning?: boolean; sessionIdOverride?: string },
    ): Promise<ResearchPlan | null> => {
      const targetSessionId = options?.sessionIdOverride ?? sessionId;
      const template = getResearchTemplateById(templateId);
      if (!targetSessionId || !template) return null;

      const copy = localizeTemplate(template, isZh);
      const steps = buildPlanStepsFromTemplate(template, isZh);
      const now = Date.now();
      const startFirst = Boolean(options?.startFirstStepRunning) && steps.length > 0;
      if (startFirst) {
        steps[0] = {
          ...steps[0],
          status: 'running',
          startedAt: now,
          runCount: 1,
        };
      }

      const payload = {
        templateId: template.id,
        title: copy.title,
        steps,
        activeStepId: startFirst ? steps[0].id : null,
        runMode: startFirst ? ('single' as const) : ('idle' as const),
        pausedReason: null,
        history: [
          {
            at: now,
            stepId: null,
            stepTitle: copy.title,
            action: 'created' as const,
            note: isZh
              ? `已按「${copy.title}」套用 ${steps.length} 步研究计划`
              : `Initialized ${steps.length}-step "${copy.title}" plan`,
          },
          ...(startFirst
            ? [
                {
                  at: now,
                  stepId: steps[0].id,
                  stepTitle: steps[0].title,
                  action: 'started' as const,
                  note: isZh ? `开始执行「${steps[0].title}」` : `Started "${steps[0].title}"`,
                },
              ]
            : []),
        ],
      };

      const res = await api.research.plans.upsert(targetSessionId, payload);
      const data = await readJson<{ plan: ResearchPlan }>(res);
      if (!data?.plan) {
        setError(isZh ? '保存研究步骤计划失败' : 'Could not save research plan');
        return null;
      }

      setSessionPlan(targetSessionId, data.plan);
      setError(null);

      if (startFirst) {
        activeRunRef.current = {
          sessionId: targetSessionId,
          stepId: steps[0].id,
          runMode: 'single',
          turnStartIndex: 0,
          abortedByUser: false,
          sawProcessing: true,
        };
      }

      return data.plan;
    },
    [isZh, sessionId, setSessionPlan],
  );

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
    const res = await api.research.plans.upsert(sessionId, {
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
    });
    const data = await readJson<{ plan: ResearchPlan }>(res);
    if (data?.plan) {
      setSessionPlan(sessionId, data.plan);
      setError(null);
      return data.plan;
    }
    return null;
  }, [isZh, liveSteps, sessionId, setSessionPlan]);

  const dispatchStep = useCallback(
    async (stepId: string, runMode: 'single' | 'continuous', basePlan?: ResearchPlan) => {
      const currentPlan = basePlan ?? planRef.current;
      const submit = submitPromptRef.current;
      if (!sessionId || !currentPlan || !submit) return;

      const stepIndex = currentPlan.steps.findIndex((step) => step.id === stepId);
      if (stepIndex === -1) return;
      const step = currentPlan.steps[stepIndex];
      const now = Date.now();

      const updateRes = await api.research.plans.updateStep(sessionId, step.id, {
        status: 'running',
        blockedReason: null,
        stale: false,
        startedAt: now,
        completedAt: null,
        runCount: step.runCount + 1,
        activeStepId: step.id,
        runMode,
        pausedReason: null,
        historyAction: 'started',
        historyNote: isZh
          ? runMode === 'continuous'
            ? `从「${step.title}」起连续执行`
            : `开始执行「${step.title}」`
          : runMode === 'continuous'
            ? `Started continuous run from "${step.title}"`
            : `Started "${step.title}"`,
      });
      const updated = await readJson<{ plan: ResearchPlan }>(updateRes);
      if (updated?.plan) {
        setSessionPlan(sessionId, updated.plan);
      }

      activeRunRef.current = {
        sessionId,
        stepId: step.id,
        runMode,
        turnStartIndex: messagesRef.current.length,
        abortedByUser: false,
        sawProcessing: false,
      };

      const prompt = buildStepExecutionPrompt(step, stepIndex, currentPlan.steps.length, isZh);
      const sent = await submit(prompt);
      if (!sent) {
        activeRunRef.current = null;
        const pauseText = isZh
          ? `停在「${step.title}」：连接尚未就绪，消息未能发出。请稍后点击重试。`
          : `Stopped at "${step.title}": connection is not ready to send. Please retry.`;
        const fallbackRes = await api.research.plans.updateStep(sessionId, step.id, {
          status: 'paused',
          blockedReason: pauseText,
          activeStepId: null,
          runMode: 'idle',
          pausedReason: pauseText,
          historyAction: 'paused',
          historyNote: pauseText,
        });
        const fallbackData = await readJson<{ plan: ResearchPlan }>(fallbackRes);
        if (fallbackData?.plan) setSessionPlan(sessionId, fallbackData.plan);
      }
    },
    [isZh, sessionId, setSessionPlan],
  );

  // Observe turn completion (`isProcessing`: true -> false) to mark step completion and advance continuous runs.
  useEffect(() => {
    const prevProcessing = prevProcessingRef.current;
    prevProcessingRef.current = isProcessing;

    const run = activeRunRef.current;
    if (!run || !sessionId || run.sessionId !== sessionId) return;

    if (isProcessing) {
      run.sawProcessing = true;
      return;
    }

    if (!prevProcessing || !run.sawProcessing) return;

    activeRunRef.current = null;
    const currentPlan = planRef.current;
    if (!currentPlan || currentPlan.sessionId !== sessionId) return;

    const stepIndex = currentPlan.steps.findIndex((item) => item.id === run.stepId);
    if (stepIndex === -1) return;
    const step = currentPlan.steps[stepIndex];
    const turnMessages = messagesRef.current.slice(run.turnStartIndex);
    const outcome = classifyTurnOutcome(turnMessages, {
      stepTitle: step.title,
      wasAbortedByUser: run.abortedByUser,
      isZh,
      projectRoot,
    });

    const finalize = async () => {
      if (outcome.kind === 'paused' || outcome.kind === 'failed') {
        const res = await api.research.plans.updateStep(sessionId, step.id, {
          status: outcome.kind,
          blockedReason: outcome.reason,
          activeStepId: null,
          runMode: 'idle',
          pausedReason: outcome.reason,
          historyAction: outcome.kind,
          historyNote: outcome.reason,
        });
        const data = await readJson<{ plan: ResearchPlan }>(res);
        if (data?.plan) setSessionPlan(sessionId, data.plan);
        return;
      }

      const mergedOutputs = [...new Set([...step.outputs, ...outcome.outputs])];
      const nextStep = run.runMode === 'continuous'
        ? currentPlan.steps.slice(stepIndex + 1).find((item) => item.status === 'pending' || item.stale)
        : undefined;

      const shouldCheckpointPause = Boolean(
        run.runMode === 'continuous'
        && nextStep
        && currentPlan.settings.pauseAfterEachStep,
      );

      const checkpointReason = shouldCheckpointPause && nextStep
        ? (isZh
            ? `已完成「${step.title}」。当前开启了“每步完成后暂停确认”，检查无误后点击下方按钮继续执行「${nextStep.title}」。`
            : `Completed "${step.title}". "Pause after each step" is enabled — review results and click below to continue with "${nextStep.title}".`)
        : null;

      const res = await api.research.plans.updateStep(sessionId, step.id, {
        status: 'completed',
        completedAt: Date.now(),
        outputs: mergedOutputs,
        summary: outcome.summary || step.summary,
        blockedReason: null,
        stale: false,
        activeStepId: nextStep && !shouldCheckpointPause ? nextStep.id : null,
        runMode: nextStep && !shouldCheckpointPause ? 'continuous' : 'idle',
        pausedReason: checkpointReason,
        historyAction: 'completed',
        historyNote: outcome.summary || (isZh ? `已完成「${step.title}」` : `Completed "${step.title}"`),
      });
      const data = await readJson<{ plan: ResearchPlan }>(res);
      const updatedPlan = data?.plan ?? null;
      if (updatedPlan) setSessionPlan(sessionId, updatedPlan);

      if (updatedPlan && nextStep && !shouldCheckpointPause) {
        await dispatchStep(nextStep.id, 'continuous', updatedPlan);
      }
    };

    void finalize();
  }, [dispatchStep, isProcessing, isZh, projectRoot, sessionId, setSessionPlan]);

  const nextRunnableStep = useMemo(() => {
    if (!plan) return null;
    return (
      plan.steps.find((step) => step.status === 'failed' || step.status === 'paused')
      ?? (!isProcessing ? plan.steps.find((step) => step.status === 'running') : undefined)
      ?? plan.steps.find((step) => step.status === 'pending' || step.stale)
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

  const stopRun = useCallback(async () => {
    if (activeRunRef.current) {
      activeRunRef.current.abortedByUser = true;
    }
    abortSessionRef.current?.();
    if (!sessionId || !planRef.current) return;
    const active = planRef.current.steps.find((step) => step.status === 'running');
    if (!active) return;
    if (!isProcessing) {
      activeRunRef.current = null;
      const reason = isZh
        ? `停在「${active.title}」：已手动停止执行。可随时继续或重跑这一步。`
        : `Stopped at "${active.title}": manually stopped. Resume or rerun anytime.`;
      const res = await api.research.plans.updateStep(sessionId, active.id, {
        status: 'paused',
        blockedReason: reason,
        activeStepId: null,
        runMode: 'idle',
        pausedReason: reason,
        historyAction: 'paused',
        historyNote: reason,
      });
      const data = await readJson<{ plan: ResearchPlan }>(res);
      if (data?.plan) setSessionPlan(sessionId, data.plan);
    }
  }, [isProcessing, isZh, sessionId, setSessionPlan]);

  const skipStep = useCallback(
    async (stepId: string) => {
      if (!sessionId) return;
      const res = await api.research.plans.skipStep(sessionId, stepId);
      const data = await readJson<{ plan: ResearchPlan }>(res);
      if (data?.plan) setSessionPlan(sessionId, data.plan);
    },
    [sessionId, setSessionPlan],
  );

  const rerunStep = useCallback(
    async (stepId: string, options?: { markDownstreamStale?: boolean; runImmediately?: boolean }) => {
      if (!sessionId) return;
      const res = await api.research.plans.rerunStep(sessionId, stepId, {
        markDownstreamStale: options?.markDownstreamStale ?? true,
      });
      const data = await readJson<{ plan: ResearchPlan }>(res);
      if (!data?.plan) return;
      setSessionPlan(sessionId, data.plan);
      if (options?.runImmediately && !isProcessing) {
        await dispatchStep(stepId, 'single', data.plan);
      }
    },
    [dispatchStep, isProcessing, sessionId, setSessionPlan],
  );

  const addStep = useCallback(
    async (title: string, description?: string) => {
      const cleanTitle = title.trim();
      if (!sessionId || !cleanTitle) return;
      if (!planRef.current) {
        const now = Date.now();
        const planTitle = isZh ? '自定义研究步骤' : 'Custom research plan';
        const res = await api.research.plans.upsert(sessionId, {
          templateId: null,
          title: planTitle,
          steps: [{ title: cleanTitle, description: description?.trim() ?? '' }],
          activeStepId: null,
          runMode: 'idle',
          pausedReason: null,
          history: [
            {
              at: now,
              stepId: null,
              stepTitle: cleanTitle,
              action: 'created',
              note: isZh ? `已添加步骤「${cleanTitle}」` : `Added step "${cleanTitle}"`,
            },
          ],
        });
        const data = await readJson<{ plan: ResearchPlan }>(res);
        if (data?.plan) setSessionPlan(sessionId, data.plan);
        return;
      }

      const res = await api.research.plans.addStep(sessionId, {
        title: cleanTitle,
        description: description?.trim() || undefined,
      });
      const data = await readJson<{ plan: ResearchPlan }>(res);
      if (data?.plan) setSessionPlan(sessionId, data.plan);
    },
    [isZh, sessionId, setSessionPlan],
  );

  const deleteStep = useCallback(
    async (stepId: string) => {
      if (!sessionId) return;
      const res = await api.research.plans.deleteStep(sessionId, stepId);
      const data = await readJson<{ plan: ResearchPlan }>(res);
      if (data?.plan) setSessionPlan(sessionId, data.plan);
    },
    [sessionId, setSessionPlan],
  );

  const updateSettings = useCallback(
    async (patch: Partial<ResearchPlanSettings>) => {
      if (!sessionId || !planRef.current) return;
      const res = await api.research.plans.updateSettings(sessionId, patch);
      const data = await readJson<{ plan: ResearchPlan }>(res);
      if (data?.plan) setSessionPlan(sessionId, data.plan);
    },
    [sessionId, setSessionPlan],
  );

  const clearPauseReason = useCallback(async () => {
    if (!sessionId || !planRef.current) return;
    const firstStep = planRef.current.steps[0];
    if (!firstStep) return;
    const res = await api.research.plans.updateStep(sessionId, firstStep.id, {
      pausedReason: null,
    });
    const data = await readJson<{ plan: ResearchPlan }>(res);
    if (data?.plan) setSessionPlan(sessionId, data.plan);
  }, [sessionId, setSessionPlan]);

  const deletePlan = useCallback(async () => {
    if (!sessionId) return;
    await api.research.plans.remove(sessionId);
    activeRunRef.current = null;
    setSessionPlan(sessionId, null);
  }, [sessionId, setSessionPlan]);

  const unifiedSteps = useMemo(
    () => mergePlanAndLiveSteps(plan, liveSteps),
    [liveSteps, plan],
  );

  const deliverables = useMemo(() => {
    const fromPlan = plan ? plan.steps.flatMap((step) => step.outputs) : [];
    const fromMessages = enabled ? extractDeliverableFiles(messages, projectRoot) : [];
    return [...new Set([...fromPlan, ...fromMessages])];
  }, [enabled, messages, plan, projectRoot]);

  return {
    plan,
    loading,
    error,
    liveSteps,
    unifiedSteps,
    deliverables,
    nextRunnableStep,
    runningStep,
    isRunningPlan: isProcessing && Boolean(runningStep),
    applyTemplate,
    pinLiveStepsAsPlan,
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
