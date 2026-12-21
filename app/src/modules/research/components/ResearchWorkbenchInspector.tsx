import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  ExternalLink,
  FileText,
  Folder,
  Globe,
  History as HistoryIcon,
  Layers,
  LoaderCircle,
  Pin,
  Play,
  Plus,
  RotateCcw,
  SkipForward,
  Square,
  Trash2,
  X,
} from 'lucide-react';

import { api } from '@/shared/api';
import type {
  Project,
  ResearchPlanOutputFormat,
  ResearchPlanStep,
  ResearchPlanStepStatus,
} from '@/shared/types';
import { useResearchLanguage } from '@/modules/research/hooks/useResearchLanguage';
import { ArtifactHistory, FileDependencies, ImpactPreview } from '@/modules/research/components/ResearchArtifacts';
import { BackupExport } from '@/modules/research/components/ResearchBackup';
import { OutputIcon } from '@/modules/research/components/ResearchOutputs';
import { ResearchReportBridge } from '@/modules/research/components/ResearchReportBridge';
import type { ResearchPlanController } from '@/modules/research/hooks/useResearchPlan';
import { getResearchTemplateById, localizeTemplate, RESEARCH_TEMPLATES } from '@/modules/research/templates';
import { formatStepDuration } from '@/modules/research/utils/sessionSteps';
import '@/modules/research/research.css';

export type ResearchWorkbenchTab = 'preview' | 'steps' | 'files' | 'history' | 'settings';

type ResearchWorkbenchInspectorProps = {
  sessionId?: string | null;
  draft?: { templateId: string | null; selectTemplate: (id: string | null) => void };
  project: Project | null;
  activeTab: ResearchWorkbenchTab;
  onSelectTab: (tab: ResearchWorkbenchTab) => void;
  controller: ResearchPlanController;
  webSearchEnabled: boolean;
  onToggleWebSearch: (enabled: boolean) => void;
  isProcessing: boolean;
  onFileOpen: (filePath: string) => void;
  /** Existing FileTree component provided by WorkspaceMain to keep module boundaries clean. */
  filesSlot: ReactNode;
};

// The first message consumes the shared template choice. No session or plan is created here.
function DraftSteps({ templateId, selectTemplate }: NonNullable<ResearchWorkbenchInspectorProps['draft']>) {
  const t = useResearchLanguage();
  const isZh = t('zh', 'en') === 'zh';
  const template = getResearchTemplateById(templateId);
  return (
    <div className="rs-wb-body" role="tabpanel" aria-label={t('步骤', 'Steps')}>
      <div className="rs-wb-section-head">
        <h3>{t('步骤', 'Steps')}</h3>
        <span>{t('待发送', 'Draft')}</span>
      </div>
      <label className="rs-draft-template">
        {t('研究模板', 'Research template')}
        <select value={template?.id ?? ''} onChange={event => selectTemplate(event.target.value || null)}>
          <option value="">{t('自动规划', 'Automatic planning')}</option>
          {RESEARCH_TEMPLATES.map(item => (
            <option key={item.id} value={item.id}>{localizeTemplate(item, isZh).title}</option>
          ))}
        </select>
      </label>
      {template ? (
        <>
          <ol className="rs-draft-steps">
            {template.steps.map(step => (
              <li key={step.id}><Circle size={14} aria-hidden />{isZh ? step.titleZh : step.titleEn}</li>
            ))}
          </ol>
          <p className="rs-wb-empty">{t('发送研究任务后开始执行。开启「后台续跑」可自动推进后续步骤。',
            'Send your task to start. Enable background runs to continue through the steps.')}</p>
        </>
      ) : (
        <p className="rs-wb-empty">{t('直接发送研究任务，Claude 会在这里同步步骤。也可以先选模板查看计划。',
          'Send a research task to see live steps here, or choose a template to preview the plan.')}</p>
      )}
    </div>
  );
}

function statusLabel(status: ResearchPlanStepStatus, stale: boolean | undefined, isZh: boolean): string {
  if (stale && status === 'completed') return isZh ? '需更新' : 'Stale · rerun';
  switch (status) {
    case 'running':
      return isZh ? '执行中' : 'Running';
    case 'completed':
      return isZh ? '已完成' : 'Done';
    case 'skipped':
      return isZh ? '已跳过' : 'Skipped';
    case 'paused':
      return isZh ? '已停下' : 'Paused';
    case 'failed':
      return isZh ? '执行失败' : 'Failed';
    default:
      return isZh ? '还没开始' : 'Not started';
  }
}

function historyActionLabel(action: string, isZh: boolean): string {
  const map: Record<string, [string, string]> = {
    created: ['创建计划', 'Plan created'],
    started: ['开始执行', 'Started'],
    completed: ['完成步骤', 'Completed'],
    failed: ['执行失败', 'Failed'],
    paused: ['暂停等待', 'Paused'],
    skipped: ['跳过步骤', 'Skipped'],
    rerun: ['准备重跑', 'Queued rerun'],
    edited: ['调整步骤', 'Edited steps'],
    settings: ['更新设置', 'Updated settings'],
  };
  const pair = map[action];
  return pair ? (isZh ? pair[0] : pair[1]) : action;
}

function formatClock(timestamp: number): string {
  try {
    return new Date(timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

function isImagePath(filePath: string): boolean {
  return /\.(png|jpe?g|gif|webp|svg)$/i.test(filePath);
}

function isTextPreviewable(filePath: string): boolean {
  return /\.(md|markdown|txt|csv|tsv|json|ya?ml|py|ts|tsx|js|jsx|html|css|tex|log|sql|sh)$/i.test(filePath);
}

function StepStatusIcon({ status, stale }: { status: ResearchPlanStepStatus; stale?: boolean }) {
  if (status === 'running') {
    return <LoaderCircle size={17} className="rs-wb-icon-running animate-spin motion-reduce:animate-none" aria-hidden="true" />;
  }
  if (status === 'completed') {
    return (
      <CheckCircle2
        size={17}
        className={stale ? 'rs-wb-icon-warn' : 'rs-wb-icon-done'}
        aria-hidden="true"
      />
    );
  }
  if (status === 'skipped') {
    return <SkipForward size={16} className="rs-wb-icon-muted" aria-hidden="true" />;
  }
  if (status === 'paused' || status === 'failed') {
    return <AlertCircle size={17} className="rs-wb-icon-warn" aria-hidden="true" />;
  }
  return <Circle size={17} className="rs-wb-icon-pending" aria-hidden="true" />;
}

/**
 * Right-side 5-tab Research Workbench docked beside the Research conversation:
 * - Outputs (产出): Inspect generated deliverables inline or open in full Editor/Preview
 * - Steps (步骤): Hybrid step progress ("为什么停" callout, "从「某步」跑到最后", per-step controls & live sub-steps)
 * - Files (文件): Reuses the workspace FileTree
 * - History (历史): Chronological step execution & change timeline
 * - Settings (项目设置): Session-scoped execution cadence, citations, web search & deliverable format
 */
export function ResearchWorkbenchInspector({
  sessionId,
  draft,
  project,
  activeTab,
  onSelectTab,
  controller,
  webSearchEnabled,
  onToggleWebSearch,
  isProcessing: chatBusy,
  onFileOpen,
  filesSlot,
}: ResearchWorkbenchInspectorProps) {
  const t = useResearchLanguage();
  const isZh = t('zh', 'en') === 'zh';
  const {
    plan,
    loading,
    liveSteps,
    deliverables,
    nextRunnableStep,
    runningStep,
    isRunningPlan,
  } = controller;
  const isProcessing = chatBusy || isRunningPlan;

  const [expandedStepId, setExpandedStepId] = useState<string | null>(null);
  const [addingStep, setAddingStep] = useState(false);
  const [newStepTitle, setNewStepTitle] = useState('');
  const [newStepDesc, setNewStepDesc] = useState('');
  const [templatePickerOpen, setTemplatePickerOpen] = useState(false);

  // Preview tab state keyed by `projectId:filePath` to avoid synchronous setState in effects.
  const [selectedPreviewPath, setSelectedPreviewPath] = useState<string | null>(null);
  const [previewState, setPreviewState] = useState<{
    key: string | null;
    text: string | null;
    imageUrl: string | null;
    error: string | null;
  }>({ key: null, text: null, imageUrl: null, error: null });

  const effectivePreviewPath = useMemo(() => {
    if (selectedPreviewPath && deliverables.includes(selectedPreviewPath)) {
      return selectedPreviewPath;
    }
    return null;
  }, [deliverables, selectedPreviewPath]);

  const previewKey = activeTab === 'preview' && effectivePreviewPath && project?.projectId
    ? `${project.projectId}:${effectivePreviewPath}`
    : null;
  const canInlinePreview = Boolean(
    effectivePreviewPath && (isImagePath(effectivePreviewPath) || isTextPreviewable(effectivePreviewPath)),
  );
  const previewLoading = Boolean(previewKey && canInlinePreview && previewState.key !== previewKey);
  const previewText = previewKey && previewState.key === previewKey ? previewState.text : null;
  const previewImageUrl = previewKey && previewState.key === previewKey ? previewState.imageUrl : null;
  const previewError = previewKey && previewState.key === previewKey ? previewState.error : null;

  useEffect(() => {
    if (!previewKey || !effectivePreviewPath || !project?.projectId || !canInlinePreview) {
      return undefined;
    }
    let cancelled = false;
    let objectUrl: string | null = null;

    if (isImagePath(effectivePreviewPath)) {
      void api
        .readFileBlob(project.projectId, effectivePreviewPath)
        .then(async (res) => {
          if (!res.ok) throw new Error('read_failed');
          const blob = await res.blob();
          if (cancelled) return;
          objectUrl = URL.createObjectURL(blob);
          setPreviewState({ key: previewKey, text: null, imageUrl: objectUrl, error: null });
        })
        .catch(() => {
          if (!cancelled) {
            setPreviewState({
              key: previewKey,
              text: null,
              imageUrl: null,
              error: isZh ? '暂时无法内联预览该图片，可点击右上角在编辑器打开。' : 'Could not load inline image preview.',
            });
          }
        });
    } else if (isTextPreviewable(effectivePreviewPath)) {
      void api
        .readFile(project.projectId, effectivePreviewPath)
        .then(async (res) => {
          if (!res.ok) throw new Error('read_failed');
          const payload = (await res.json()) as { content?: string };
          if (cancelled) return;
          setPreviewState({
            key: previewKey,
            text: typeof payload.content === 'string' ? payload.content : '',
            imageUrl: null,
            error: null,
          });
        })
        .catch(() => {
          if (!cancelled) {
            setPreviewState({
              key: previewKey,
              text: null,
              imageUrl: null,
              error: isZh ? '暂时无法读取该文件内容，可点击右上角在编辑器打开。' : 'Could not read file content.',
            });
          }
        });
    }

    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [canInlinePreview, effectivePreviewPath, isZh, previewKey, project?.projectId]);

  const tabs: Array<{ id: ResearchWorkbenchTab; label: string }> = [
    { id: 'preview', label: t('产出', 'Outputs') },
    { id: 'steps', label: t('步骤', 'Steps') },
    { id: 'files', label: t('文件', 'Files') },
    { id: 'history', label: t('历史', 'History') },
    { id: 'settings', label: t('项目设置', 'Settings') },
  ];

  const linkedRow = controller.unifiedSteps.find(s => s.source === 'report');
  const skipped = plan?.steps.filter(s => s.status === 'skipped').length ?? 0;
  const completedCount = linkedRow ? controller.unifiedSteps.filter(s => !s.stale && s.status === 'completed').length : plan
    ? plan.steps.filter(step => !step.stale && step.status === 'completed').length
    : liveSteps.filter((step) => step.status === 'completed').length;
  const totalCount = linkedRow ? controller.unifiedSteps.length : plan ? plan.steps.length : liveSteps.length;
  const allDone = Boolean(plan && totalCount > 0 && completedCount + skipped === totalCount && !plan.steps.some((s) => s.stale));

  const pauseCallout = plan?.pausedReason
    || plan?.steps.find((step) => (step.status === 'paused' || step.status === 'failed') && step.blockedReason)?.blockedReason
    || null;

  const handleSubmitNewStep = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!newStepTitle.trim()) return;
    await controller.addStep(newStepTitle.trim(), newStepDesc.trim());
    setNewStepTitle('');
    setNewStepDesc('');
    setAddingStep(false);
  };

  const renderPlanStepRow = (step: ResearchPlanStep) => {
    const isExpanded = expandedStepId === step.id;
    const duration = formatStepDuration(step.startedAt, step.completedAt);
    const isCurrentRunning = step.status === 'running' && isProcessing;

    return (
      <div
        key={step.id}
        className="rs-wb-step-card"
        data-status={step.status}
        data-expanded={isExpanded ? 'true' : 'false'}
      >
        <button
          type="button"
          className="rs-wb-step-row"
          aria-expanded={isExpanded}
          onClick={() => setExpandedStepId(isExpanded ? null : step.id)}
        >
          <StepStatusIcon status={step.status} stale={step.stale} />
          <span className="rs-wb-step-title">{step.title}</span>
          <span className="rs-wb-step-dot" aria-hidden="true">·</span>
          <span className="rs-wb-step-state" data-status={step.status}>
            {statusLabel(step.status, step.stale, isZh)}
          </span>
          {isExpanded ? (
            <ChevronDown size={14} className="rs-wb-step-chevron" aria-hidden="true" />
          ) : (
            <ChevronRight size={14} className="rs-wb-step-chevron" aria-hidden="true" />
          )}
        </button>

        {isExpanded && (
          <div className="rs-wb-step-detail">
            {step.credit && <small className="rs-credit">{step.credit.kind === 'task'
              ? t('已同步对话任务','Synced from chat')
              : t('已确认已有成果','Existing work accepted')}</small>}
            {step.description && <p className="rs-wb-step-desc">{step.description}</p>}
            <FileDependencies key={JSON.stringify([step.id, step.dependsOn, step.inputs, step.expectedOutputs])} controller={controller} step={step} />

            {step.summary && (
              <div className="rs-wb-step-summary">
                <strong>{t('最近结果', 'Summary')}</strong>
                <p>{step.summary}</p>
              </div>
            )}

            {step.blockedReason && (
              <div className="rs-wb-step-blocked" role="status">
                <AlertCircle size={14} aria-hidden="true" />
                <span>{step.blockedReason}</span>
              </div>
            )}

            {isCurrentRunning && liveSteps.length > 0 && (
              <div className="rs-wb-live-substeps">
                <span className="rs-wb-detail-label">{t('当前子步骤', 'Live subtasks')}</span>
                <ul>
                  {liveSteps.map((sub) => (
                    <li key={sub.id} data-status={sub.status}>
                      {sub.status === 'completed' ? (
                        <CheckCircle2 size={13} className="rs-wb-icon-done" aria-hidden="true" />
                      ) : sub.status === 'in_progress' ? (
                        <LoaderCircle size={13} className="rs-wb-icon-running animate-spin motion-reduce:animate-none" aria-hidden="true" />
                      ) : (
                        <Circle size={13} className="rs-wb-icon-pending" aria-hidden="true" />
                      )}
                      <span>{sub.content}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {(step.outputs.length > 0 || step.expectedOutputs.length > 0) && (
              <div className="rs-wb-step-outputs">
                <span className="rs-wb-detail-label">
                  {step.outputs.length > 0 ? t('已生成文件', 'Generated files') : t('预期产物', 'Expected outputs')}
                </span>
                <div className="rs-wb-chip-list">
                  {(step.outputs.length > 0 ? step.outputs : step.expectedOutputs).map((filePath) => (
                    <button
                      key={filePath}
                      type="button"
                      className="rs-wb-file-chip"
                      disabled={step.outputs.length === 0}
                      onClick={() => onFileOpen(filePath)}
                    >
                      <OutputIcon path={filePath} />
                      <span>{filePath}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {(step.runCount > 0 || duration) && (
              <div className="rs-wb-step-meta">
                {step.runCount > 0 && <span>{t(`运行 ${step.runCount} 次`, `${step.runCount} run(s)`)}</span>}
                {duration && <span>{t(`耗时 ${duration}`, `Duration ${duration}`)}</span>}
              </div>
            )}

            {!isProcessing && !step.stale && !step.tracked && !['completed','skipped'].includes(step.status) && controller.acceptResult &&
              <AcceptWork controller={controller} step={step} />}
            <div className="rs-wb-step-actions">
              {step.status === 'completed' || step.status === 'skipped' ? (
                <button
                  type="button"
                  className="rs-wb-action-btn"
                  disabled={isProcessing}
                  onClick={() => void controller.rerunStep(step.id, { markDownstreamStale: true, runImmediately: true })}
                >
                  <RotateCcw size={13} aria-hidden="true" />
                  <span>{t('重跑此步', 'Rerun step')}</span>
                </button>
              ) : (
                <button
                  type="button"
                  className="rs-wb-action-btn rs-wb-action-primary"
                  disabled={isProcessing}
                  onClick={() => void controller.runSingleStep(step.id)}
                >
                  <Play size={13} aria-hidden="true" />
                  <span>{t('只跑这一步', 'Run step')}</span>
                </button>
              )}

              <button
                type="button"
                className="rs-wb-action-btn"
                disabled={isProcessing || step.status === 'completed' || step.status === 'skipped'}
                onClick={() => void controller.runFromStepToEnd(step.id)}
              >
                <span>{t('从此步跑到最后', 'Run to end')}</span>
              </button>

              {step.status !== 'completed' && step.status !== 'skipped' && (
                <button
                  type="button"
                  className="rs-wb-action-btn"
                  disabled={isProcessing}
                  onClick={() => void controller.skipStep(step.id)}
                >
                  <SkipForward size={13} aria-hidden="true" />
                  <span>{t('跳过', 'Skip')}</span>
                </button>
              )}

              {plan && plan.steps.length > 1 && (
                <button
                  type="button"
                  className="rs-wb-action-btn rs-wb-action-danger"
                  disabled={isProcessing}
                  title={t('删除此步骤', 'Delete step')}
                  aria-label={t('删除此步骤', 'Delete step')}
                  onClick={() => void controller.deleteStep(step.id)}
                >
                  <Trash2 size={13} aria-hidden="true" />
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    );
  };

  const navigation = (
      <nav className="rs-wb-tabs" role="tablist" aria-label={t('研究工作台标签', 'Research workbench tabs')}>
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.id}
            className="rs-wb-tab"
            onClick={() => onSelectTab(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </nav>
  );
  return (
    <aside className="workspace-inspector rs-wb" data-testid="research-workbench-inspector">
      <ResearchReportBridge sharedSteps={!!controller.report} navigation={navigation} sessionId={sessionId} tab={activeTab} selectTab={onSelectTab} templateId={plan?.templateId}>
      {activeTab === 'steps' && (draft ? (
        <DraftSteps {...draft} />
      ) : (
        <div className="rs-wb-body" role="tabpanel" aria-label={t('步骤', 'Steps')}>
          <div className="rs-wb-section-head">
            <div className="rs-wb-progress-title">
              <h3>{t('步骤', 'Steps')}</h3>
              <span>
                {totalCount > 0
                  ? t(`${completedCount}/${totalCount} 完成`, `${completedCount}/${totalCount} done`)
                  : t('等待规划', 'Open mode')}
                {skipped > 0 && t(` · 跳过 ${skipped} 步`, ` · ${skipped} skipped`)}
              </span>
            </div>
            <button
              type="button"
              className="rs-wb-icon-btn"
              disabled={isRunningPlan}
              title={t('添加自定义步骤', 'Add step')}
              aria-label={t('添加自定义步骤', 'Add step')}
              onClick={() => setAddingStep((open) => !open)}
            >
              <Plus size={15} aria-hidden="true" />
            </button>
          </div>

          {linkedRow && <div className="rs-progress-note"><FileText size={15}/><span>
            {t('材料报告','Source report')} · {controller.report?.phase === 'approval' ? t('等待审核大纲','Review outline')
              : controller.report?.phase === 'units' ? t('等待确认单位','Confirm units') : statusLabel(linkedRow.status,false,isZh)}
            </span></div>}
          {plan && !plan.execution && <div className="rs-progress-note">
            <span>{plan.title} · {isProcessing ? t('同步本轮进度','Syncing this turn') : t('已有成果可展开步骤确认，无需重跑。','Expand a step to accept existing work without running it again.')}</span>
            {plan.conversational && !plan.steps.some(s=>s.tracked || s.runCount || s.stale) &&
              <button type="button" className="rs-wb-action-btn" onClick={()=>setTemplatePickerOpen(!templatePickerOpen)}>
                <Layers size={13}/>{t('套用模板','Apply template')}
              </button>}
          </div>}
          {controller.error && <p role="alert" className="rs-warning">{controller.error}</p>}
          {plan && <ImpactPreview key={plan.sessionId} controller={controller} />}
          {plan?.execution && plan.settings.background && plan.runMode === 'continuous' && (
            <small>{t('后台续跑已开启，关闭页面后仍会继续。', 'Running on the server. You can close this page.')}</small>
          )}
          {pauseCallout && (
            <div className="rs-wb-pause-card" role="status" data-testid="research-pause-callout">
              <div className="rs-wb-pause-head">
                <strong>{t('为什么停', 'Why it paused')}</strong>
                <button
                  type="button"
                  className="rs-wb-pause-dismiss"
                  aria-label={t('忽略提示', 'Dismiss')}
                  onClick={() => void controller.clearPauseReason()}
                >
                  <X size={13} aria-hidden="true" />
                </button>
              </div>
              <p>{pauseCallout}</p>
              {nextRunnableStep && !isProcessing && (
                <div className="rs-wb-pause-actions">
                  <button
                    type="button"
                    className="rs-wb-action-btn rs-wb-action-primary"
                    onClick={() => void controller.runSingleStep(nextRunnableStep.id)}
                  >
                    <RotateCcw size={13} aria-hidden="true" />
                    <span>{t(`只继续「${nextRunnableStep.title}」这一步`, `Resume "${nextRunnableStep.title}"`)}</span>
                  </button>
                </div>
              )}
            </div>
          )}

          {plan && (
            <div className="rs-wb-cta-wrap">
              {isRunningPlan ? (
                <button
                  type="button"
                  className="rs-wb-primary-cta rs-wb-primary-cta-stop"
                  onClick={() => void controller.stopRun()}
                >
                  <Square size={13} aria-hidden="true" />
                  <span>
                    {runningStep
                      ? t(`停止「${runningStep.title}」`, `Stop "${runningStep.title}"`)
                      : t('停止当前步骤', 'Stop current step')}
                  </span>
                </button>
              ) : nextRunnableStep ? (
                <button
                  type="button"
                  className="rs-wb-primary-cta"
                  disabled={isProcessing}
                  onClick={() => void controller.runFromStepToEnd(nextRunnableStep.id)}
                >
                  <span>
                    {t(`从「${nextRunnableStep.title}」跑到最后`, `Run from "${nextRunnableStep.title}" to end`)}
                  </span>
                </button>
              ) : allDone ? (
                <div className="rs-wb-all-done">
                  <CheckCircle2 size={15} className="rs-wb-icon-done" aria-hidden="true" />
                  <span>{skipped ? t(`已结束，跳过 ${skipped} 步`, `Finished, ${skipped} skipped`) : t(`全部 ${totalCount} 步已完成`, `All ${totalCount} steps completed`)}</span>
                </div>
              ) : null}
            </div>
          )}

          {addingStep && (
            <form className="rs-wb-add-form" onSubmit={(event) => void handleSubmitNewStep(event)}>
              <input
                type="text"
                value={newStepTitle}
                onChange={(event) => setNewStepTitle(event.target.value)}
                placeholder={t('步骤名称，例如：消融实验与图表整理', 'Step title, e.g. Ablation & chart check')}
                aria-label={t('步骤名称', 'Step title')}
                autoFocus
              />
              <input
                type="text"
                value={newStepDesc}
                onChange={(event) => setNewStepDesc(event.target.value)}
                placeholder={t('可选：目标与预期产物说明', 'Optional: scope and expected outputs')}
                aria-label={t('步骤说明', 'Step description')}
              />
              <div className="rs-wb-add-actions">
                <button type="button" className="rs-wb-action-btn" onClick={() => setAddingStep(false)}>
                  {t('取消', 'Cancel')}
                </button>
                <button
                  type="submit"
                  className="rs-wb-action-btn rs-wb-action-primary"
                  disabled={!newStepTitle.trim()}
                >
                  {t('添加步骤', 'Add step')}
                </button>
              </div>
            </form>
          )}

          {templatePickerOpen && (
            <div className="rs-wb-template-picker">
              <div className="rs-wb-template-picker-head">
                <span>{t('替换步骤列表，保留同名任务进度。不会启动新一轮。', 'Replace steps, keeping exact matches. No new request.')}</span>
                <button
                  type="button"
                  className="rs-wb-pause-dismiss"
                  aria-label={t('关闭', 'Close')}
                  onClick={() => setTemplatePickerOpen(false)}
                >
                  <X size={13} aria-hidden="true" />
                </button>
              </div>
              {RESEARCH_TEMPLATES.map((template) => {
                const copy = localizeTemplate(template, isZh);
                return (
                  <button
                    key={template.id}
                    type="button"
                    className="rs-wb-template-option"
                    onClick={() => {
                      setTemplatePickerOpen(false);
                      void controller.applyTemplate(template.id);
                    }}
                  >
                    <strong>{copy.title}</strong>
                    <span>{t(`${template.steps.length} 步`, `${template.steps.length} steps`)}</span>
                  </button>
                );
              })}
            </div>
          )}

          {loading ? (
            <p className="rs-wb-empty">{t('正在加载步骤计划…', 'Loading research steps…')}</p>
          ) : plan ? (
            <div className="rs-wb-step-list">
              {plan.steps.map(renderPlanStepRow)}
            </div>
          ) : (
            <div className="rs-wb-open-state">
              {liveSteps.length > 0 ? (
                <>
                  <div className="rs-wb-live-banner">
                    <span>{t('实时捕捉到对话步骤', 'Live steps detected in conversation')}</span>
                    <button
                      type="button"
                      className="rs-wb-action-btn rs-wb-action-primary"
                      onClick={() => void controller.pinLiveStepsAsPlan()}
                    >
                      <Pin size={12} aria-hidden="true" />
                      <span>{t('固定为可控计划', 'Pin as controllable plan')}</span>
                    </button>
                  </div>
                  <ul className="rs-wb-live-list">
                    {liveSteps.map((step) => (
                      <li key={step.id} className="rs-wb-live-row">
                        <StepStatusIcon status={step.status === 'in_progress' ? 'running' : step.status} />
                        <span className="rs-wb-step-title">{step.content}</span>
                        <span className="rs-wb-step-state">
                          {statusLabel(step.status === 'in_progress' ? 'running' : step.status, false, isZh)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </>
              ) : (
                <p className="rs-wb-empty">
                  {t(
                    '发送研究任务后，Claude 会优先选择模板并在本轮同步步骤。没有分步记录时，可套用模板并确认已有成果。',
                    'Open research mode: steps emitted by the model sync here live, or apply a structured template for rerun and run-to-end controls.',
                  )}
                </p>
              )}

              <div className="rs-wb-bootstrap-actions">
                <button
                  type="button"
                  className="rs-wb-action-btn"
                  onClick={() => setTemplatePickerOpen((open) => !open)}
                >
                  <Layers size={13} aria-hidden="true" />
                  <span>{t('套用研究模版步骤', 'Apply template steps')}</span>
                </button>
                <button
                  type="button"
                  className="rs-wb-action-btn"
                  onClick={() => setAddingStep(true)}
                >
                  <Plus size={13} aria-hidden="true" />
                  <span>{t('自定义步骤', 'Custom step')}</span>
                </button>
              </div>
            </div>
          )}
        </div>
      ))}

      {activeTab === 'preview' && (
        <div className="rs-wb-body" role="tabpanel" aria-label={t('产出', 'Outputs')}>
          <div className="rs-wb-section-head">
            <h3>{t('研究产出', 'Research outputs')}</h3>
            {effectivePreviewPath && <div className="rs-output-actions">
              <button
                type="button"
                className="rs-wb-action-btn"
                onClick={() => onFileOpen(effectivePreviewPath)}
              >
                <ExternalLink size={12} aria-hidden="true" />
                <span>{t('打开', 'Open')}</span>
              </button>
              <button type="button" className="rs-wb-icon-btn" onClick={()=>setSelectedPreviewPath(null)}
                aria-label={t('关闭预览','Close preview')} title={t('关闭预览','Close preview')}>
                <X size={16} aria-hidden />
              </button>
            </div>}
          </div>

          {deliverables.length === 0 ? (
            <p className="rs-wb-empty">
              {t(
                '当前会话还没有生成研究文档或图表。步骤写入 Markdown、图表或代码后会自动出现在这里。',
                'No generated deliverables yet. Files written during research steps will appear here automatically.',
              )}
            </p>
          ) : (
            <>
              <div className="rs-wb-chip-list">
                {deliverables.map((filePath) => (
                  <button
                    key={filePath}
                    type="button"
                    className="rs-wb-file-chip"
                    data-active={filePath === effectivePreviewPath ? 'true' : 'false'}
                    aria-pressed={filePath === effectivePreviewPath}
                    title={filePath}
                    onClick={() => setSelectedPreviewPath(filePath === effectivePreviewPath ? null : filePath)}
                  >
                    <OutputIcon path={filePath} />
                    <span>{filePath}</span>
                  </button>
                ))}
              </div>

              {effectivePreviewPath && (
                <div className="rs-wb-preview-frame">
                  {previewLoading ? (
                    <p className="rs-wb-empty">{t('正在读取预览…', 'Loading preview…')}</p>
                  ) : previewError ? (
                    <p className="rs-wb-empty">{previewError}</p>
                  ) : previewImageUrl ? (
                    <img src={previewImageUrl} alt={effectivePreviewPath} className="rs-wb-preview-img" />
                  ) : previewText !== null ? (
                    <pre className="rs-wb-preview-text">{previewText.slice(0, 12000)}</pre>
                  ) : (
                    <div className="rs-wb-preview-fallback">
                      <p>{t('该文件格式建议在右侧全屏预览/编辑器中查看。', 'Open this file in the full preview pane to inspect it.')}</p>
                      <button
                        type="button"
                        className="rs-wb-action-btn rs-wb-action-primary"
                        onClick={() => onFileOpen(effectivePreviewPath)}
                      >
                        <ExternalLink size={13} aria-hidden="true" />
                        <span>{t('打开完整预览', 'Open full preview')}</span>
                      </button>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {activeTab === 'files' && (
        <div className="rs-wb-files-wrap" role="tabpanel" aria-label={t('文件', 'Files')}>
          {filesSlot}
        </div>
      )}

      {activeTab === 'history' && (
        <div className="rs-wb-body" role="tabpanel" aria-label={t('历史', 'History')}>
          {plan && sessionId && <>
            <BackupExport session={plan.sessionId} disabled={isRunningPlan}/>
            <ArtifactHistory key={plan.sessionId} controller={controller} />
          </>}
          <div className="rs-wb-section-head">
            <h3>{t('步骤执行记录', 'Execution history')}</h3>
          </div>
          {!plan || plan.history.length === 0 ? (
            <p className="rs-wb-empty">
              {t(
                '启用步骤计划后，每次步骤启动、完成、暂停、跳过或重跑都会按时间顺序记录在这里。',
                'Once a step plan is active, every start, completion, pause, skip, or rerun is logged here.',
              )}
            </p>
          ) : (
            <ol className="rs-wb-history-list">
              {[...plan.history].reverse().map((entry, index) => (
                <li key={`${entry.at}-${index}`} className="rs-wb-history-item" data-action={entry.action}>
                  <div className="rs-wb-history-head">
                    <span className="rs-wb-history-badge">{historyActionLabel(entry.action, isZh)}</span>
                    <strong className="rs-wb-history-title">{entry.stepTitle}</strong>
                    <time>{formatClock(entry.at)}</time>
                  </div>
                  <p>{entry.note}</p>
                  {entry.outputs && entry.outputs.length > 0 && (
                    <div className="rs-wb-chip-list">
                      {entry.outputs.map((filePath) => (
                        <button
                          key={filePath}
                          type="button"
                          className="rs-wb-file-chip"
                          onClick={() => onFileOpen(filePath)}
                        >
                          <OutputIcon path={filePath} />
                          <span>{filePath}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </li>
              ))}
            </ol>
          )}
        </div>
      )}

      {activeTab === 'settings' && (
        <div className="rs-wb-body" role="tabpanel" aria-label={t('项目设置', 'Settings')}>
          <div className="rs-wb-section-head">
            <h3>{t('研究项目设置', 'Research settings')}</h3>
          </div>

          <div className="rs-wb-setting-group">
            <label className="rs-wb-setting-row">
              <div>
                <strong>
                  <Globe size={14} aria-hidden="true" />
                  {t('联网搜索', 'Web search')}
                </strong>
                <small>{t('允许 Claude 调用内置 WebSearch 与 WebFetch 检索最新资料', 'Allow built-in WebSearch and WebFetch during research turns')}</small>
              </div>
              <input
                type="checkbox"
                checked={webSearchEnabled}
                onChange={(event) => onToggleWebSearch(event.target.checked)}
              />
            </label>

            {plan && (
              <>
                <label className="rs-wb-setting-row">
                  <div>
                    <strong>{t('每步完成后暂停确认', 'Pause after each step')}</strong>
                    <small>{t('开启后，「跑到最后」也会在每步结束后停下等待你确认', 'Pause continuous runs after every step for manual review')}</small>
                  </div>
                  <input
                    type="checkbox"
                    checked={plan.settings.pauseAfterEachStep}
                    onChange={(event) => void controller.updateSettings({ pauseAfterEachStep: event.target.checked })}
                  />
                </label>

                <label className="rs-wb-setting-row">
                  <div>
                    <strong>{t('严格引用溯源', 'Strict source citations')}</strong>
                    <small>{t('要求在核心结论旁明确标注源文件路径、章节或链接', 'Require inline file paths, sections, or URLs beside key claims')}</small>
                  </div>
                  <input
                    type="checkbox"
                    checked={plan.settings.strictCitations}
                    onChange={(event) => void controller.updateSettings({ strictCitations: event.target.checked })}
                  />
                </label>

                <div className="rs-wb-setting-block">
                  <strong>{t('默认交付格式', 'Preferred output format')}</strong>
                  <div className="rs-wb-format-pills" role="radiogroup" aria-label={t('默认交付格式', 'Preferred output format')}>
                    {(['markdown', 'pdf', 'word'] as ResearchPlanOutputFormat[]).map((fmt) => (
                      <button
                        key={fmt}
                        type="button"
                        role="radio"
                        aria-checked={plan.settings.outputFormat === fmt}
                        className="rs-wb-format-pill"
                        onClick={() => void controller.updateSettings({ outputFormat: fmt })}
                      >
                        {fmt === 'markdown' ? 'Markdown' : fmt === 'pdf' ? 'PDF' : 'Word'}
                      </button>
                    ))}
                  </div>
                </div>
              </>
            )}
          </div>

          <div className="rs-wb-setting-group">
            <div className="rs-wb-setting-info">
              <span className="rs-wb-detail-label">
                <Folder size={13} aria-hidden="true" />
                {t('绑定工作目录', 'Bound workspace')}
              </span>
              <code>{project?.fullPath || project?.path || '—'}</code>
            </div>

            {plan && (
              <div className="rs-wb-setting-footer">
                <button
                  type="button"
                  className="rs-wb-action-btn"
                  onClick={() => {
                    onSelectTab('steps');
                    setTemplatePickerOpen(true);
                  }}
                >
                  <HistoryIcon size={13} aria-hidden="true" />
                  <span>{t('切换步骤模版', 'Switch template')}</span>
                </button>
                <button
                  type="button"
                  className="rs-wb-action-btn rs-wb-action-danger"
                  disabled={isProcessing || isRunningPlan}
                  onClick={() => {
                    if (window.confirm(t('恢复自由模式会清除步骤计划和成果版本，项目文件会保留。继续吗？', 'Clear this plan and its version history? Project files will be kept.'))) {
                      void controller.deletePlan();
                    }
                  }}
                >
                  <Trash2 size={13} aria-hidden="true" />
                  <span>{t('恢复自由模式', 'Clear plan')}</span>
                </button>
              </div>
            )}
          </div>
        </div>
      )}
      </ResearchReportBridge>
    </aside>
  );
}

function AcceptWork({controller,step}:{controller:ResearchPlanController;step:ResearchPlanStep}) {
  const t = useResearchLanguage();
  const {report,answer,deliverables} = controller;
  // Keep a manually entered path until the user confirms the association.
  const [choice,setChoice] = useState('');
  const [path,setPath] = useState('');
  const selected = choice === 'file' ? path.trim() : choice;
  return <details className="rs-artifacts rs-credit">
    <summary><CheckCircle2 size={14}/>{t('关联已有成果','Use existing work')}</summary>
    <form onSubmit={e=>{
      e.preventDefault();
      if (!selected) return;
      if (choice === 'answer' && answer) void controller.acceptResult?.(step.id,{kind:'answer',label:answer});
      else if (choice === 'report' && report?.phase === 'complete') {
        void controller.acceptResult?.(step.id,{kind:'report',reportId:report.id,revision:report.revision});
      } else if (choice === 'file') void controller.acceptResult?.(step.id,{kind:'file',label:selected});
    }}>
      <select required aria-label={t('成果来源','Result source')} value={choice} onChange={e=>setChoice(e.target.value)}>
        <option value="">{t('选择已核对的成果','Select reviewed work')}</option>
        {answer && <option value="answer">{t('本次对话回复','Chat response')}</option>}
        {report?.phase === 'complete' && <option value="report">{t('已定稿的材料报告','Completed source report')}</option>}
        <option value="file">{t('项目文件','Project file')}</option>
      </select>
      {choice==='answer' && <small>{answer}</small>}
      {choice==='file' && <>
        <input required maxLength={260} aria-label={t('项目相对路径','Project-relative path')} placeholder="output/report.md"
          list={'rs-output-'+step.id} value={path} onChange={e=>setPath(e.target.value)}/>
        <datalist id={'rs-output-'+step.id}>{deliverables.map(file=><option key={file} value={file}/>)}</datalist>
      </>}
      <small>{t('确认后计入进度，不调用模型。关联文件会保存当前版本。','Counts as done without a model call. Files are saved as a version.')}</small>
      <button type="submit" className="rs-wb-action-btn" disabled={!selected}>{t('确认此步已完成','Confirm step complete')}</button>
    </form>
  </details>;
}
