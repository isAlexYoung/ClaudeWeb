import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  CheckCircle2,
  Circle,
  Folder,
  Globe,
  Repeat2,
  ListChecks,
  LoaderCircle,
  SkipForward,
} from 'lucide-react';

import { CODE_WORKSPACE_PATH, RESEARCH_WORKSPACE_PATH } from '@/shared/constants';
import { useSurfacePresence } from '@/shared/hooks/useSurfacePresence';
import type { ChatMessage, Project } from '@/shared/types';
import { useResearchLanguage } from '@/modules/research/hooks/useResearchLanguage';
import {
  extractSessionSteps,
  mergePlanAndLiveSteps,
  type UnifiedResearchStep,
} from '@/modules/research/utils/sessionSteps';
import '@/modules/research/research.css';

type ResearchComposerTopBarProps = {
  isHome: boolean;
  /** Reused Code project picker rendered on the "New research" landing screen. */
  projectPicker: ReactNode;
  selectedProject: Project | null;
  webSearchEnabled: boolean;
  backgroundEnabled?: boolean;
  backgroundLoading?: boolean;
  onToggleBackground?: (enabled: boolean) => void;
  onToggleWebSearch: (enabled: boolean) => void;
  messages: readonly ChatMessage[];
  isProcessing: boolean;
  /** Unified step list from the persisted plan + live conversation progress. */
  unifiedSteps?: readonly UnifiedResearchStep[];
  /** Opens the right-side Research Workbench directly to the Steps tab. */
  onOpenStepsPanel?: () => void;
};

/**
 * Top strip of the two-layer Research composer:
 * - Project selector (Code's WorkspaceProjectPicker on New research, bound folder label in active sessions)
 * - Web search toggle (wired to WebSearch / WebFetch disallowedTools)
 * - Unified steps pill + upward popover (hidden on New research, shown during conversations)
 */
export function ResearchComposerTopBar({
  isHome,
  projectPicker,
  selectedProject,
  webSearchEnabled,
  onToggleWebSearch,
  backgroundEnabled = false,
  backgroundLoading,
  onToggleBackground,
  messages,
  isProcessing,
  unifiedSteps,
  onOpenStepsPanel,
}: ResearchComposerTopBarProps) {
  const t = useResearchLanguage();
  const [stepsOpen, setStepsOpen] = useState(false);
  const popoverOpen = !isHome && stepsOpen;
  const { isPresent, presenceProps } = useSurfacePresence(popoverOpen);
  const stepsRootRef = useRef<HTMLDivElement>(null);
  const stepsTriggerRef = useRef<HTMLButtonElement>(null);

  const steps = useMemo<readonly UnifiedResearchStep[]>(() => {
    if (isHome) return [];
    if (unifiedSteps) return unifiedSteps;
    return mergePlanAndLiveSteps(null, extractSessionSteps(messages));
  }, [isHome, messages, unifiedSteps]);

  const total = steps.length;
  const completed = steps.filter(step => !step.stale && step.status === 'completed').length;
  const skipped = steps.filter(step => step.status === 'skipped').length;
  const activeStep = steps.find((step) => step.status === 'running');
  const blockedStep = steps.find((step) => step.status === 'failed' || step.status === 'paused');
  const allCompleted = total > 0 && completed + skipped === total;

  useEffect(() => {
    if (!popoverOpen) return undefined;
    const handleOutside = (event: PointerEvent) => {
      if (!stepsRootRef.current?.contains(event.target as Node)) {
        setStepsOpen(false);
      }
    };
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setStepsOpen(false);
        stepsTriggerRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', handleOutside);
    window.addEventListener('keydown', handleEscape, true);
    return () => {
      document.removeEventListener('pointerdown', handleOutside);
      window.removeEventListener('keydown', handleEscape, true);
    };
  }, [popoverOpen]);

  const projectPath = (selectedProject?.fullPath || selectedProject?.path || '').replace(/\/+$/, '');
  const boundProjectLabel = !selectedProject || projectPath === CODE_WORKSPACE_PATH || projectPath === RESEARCH_WORKSPACE_PATH
    ? t('默认文件夹', 'Default folder')
    : selectedProject.displayName;

  const stepsLabel = total === 0
    ? t('步骤', 'Steps')
    : allCompleted
      ? skipped ? t(`已结束，跳过 ${skipped} 步`, `Finished, ${skipped} skipped`) : t('全部步骤已完成', 'All steps completed')
      : activeStep
        ? activeStep.activeForm || activeStep.title
        : blockedStep
          ? t(`停在「${blockedStep.title}」`, `Paused at "${blockedStep.title}"`)
          : t('步骤', 'Steps');

  return (
    <div className="rs-composer-topbar" data-testid="research-composer-topbar">
      {isHome ? (
        <div className="rs-composer-project-slot">{projectPicker}</div>
      ) : (
        <span
          className="rs-composer-pill rs-composer-project-static"
          title={selectedProject?.fullPath || selectedProject?.path || RESEARCH_WORKSPACE_PATH}
        >
          <Folder size={15} aria-hidden="true" />
          <span className="truncate">{boundProjectLabel}</span>
        </span>
      )}

      <button
        type="button"
        role="switch"
        aria-checked={webSearchEnabled}
        className="rs-composer-pill rs-composer-web-toggle"
        data-active={webSearchEnabled ? 'true' : 'false'}
        title={
          webSearchEnabled
            ? t('联网搜索已开启（点击关闭内置 WebSearch / WebFetch）', 'Web search enabled (click to disable WebSearch / WebFetch)')
            : t('联网搜索已关闭（点击开启内置 WebSearch / WebFetch）', 'Web search disabled (click to enable WebSearch / WebFetch)')
        }
        onClick={() => onToggleWebSearch(!webSearchEnabled)}
      >
        <Globe size={15} aria-hidden="true" />
        <span>{t('联网搜索', 'Web search')}</span>
        <span className="rs-composer-web-dot" aria-hidden="true" />
      </button>

      <button
        type="button"
        role="switch"
        aria-checked={backgroundEnabled}
        disabled={backgroundLoading}
        className="rs-composer-pill rs-composer-web-toggle"
        data-active={backgroundEnabled ? 'true' : 'false'}
        title={t(
          '开启后，从模板开始或选择「跑到最后」，关闭页面后 VPS 仍会执行后续步骤。需要确认时暂停。单步执行不受影响。',
          'Continue template runs and Run to end on the server after closing this page. Stops for review. Single steps stay single.',
        )}
        onClick={() => onToggleBackground?.(!backgroundEnabled)}
      >
        <Repeat2 size={15} aria-hidden="true" />
        <span>{t('后台续跑', 'Run in background')}</span>
        <span className="rs-composer-web-dot" aria-hidden="true" />
      </button>

      {!isHome && (
        <div className="rs-steps-anchor" ref={stepsRootRef}>
          <button
            ref={stepsTriggerRef}
            type="button"
            className="rs-composer-pill rs-steps-trigger"
            data-has-steps={total > 0 ? 'true' : 'false'}
            data-completed={allCompleted ? 'true' : 'false'}
            data-blocked={blockedStep && !activeStep ? 'true' : 'false'}
            aria-haspopup="dialog"
            aria-expanded={popoverOpen}
            onClick={() => setStepsOpen((open) => !open)}
          >
            {activeStep && isProcessing ? (
              <LoaderCircle size={15} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
            ) : blockedStep && !activeStep ? (
              <AlertCircle size={15} className="rs-step-icon-warn" aria-hidden="true" />
            ) : (
              <ListChecks size={15} aria-hidden="true" />
            )}
            <span className="rs-steps-label">{stepsLabel}</span>
            {total > 0 && (
              <span className="rs-steps-count">
                {completed}/{total}
              </span>
            )}
          </button>

          {isPresent && (
            <div
              {...presenceProps}
              role="dialog"
              aria-label={t('步骤', 'Steps')}
              className="rs-steps-popover motion-surface"
            >
              <div className="rs-steps-popover-head">
                <span>{t('步骤', 'Steps')}</span>
                <div className="rs-steps-popover-head-right">
                  {total > 0 && (
                    <small>
                      {completed}/{total}
                    </small>
                  )}
                  {onOpenStepsPanel && (
                    <button
                      type="button"
                      className="rs-steps-open-dock"
                      onClick={() => {
                        setStepsOpen(false);
                        onOpenStepsPanel();
                      }}
                    >
                      {t('右侧面板', 'Workbench')}
                      <ArrowUpRight size={13} aria-hidden="true" />
                    </button>
                  )}
                </div>
              </div>
              {total === 0 ? (
                <p className="rs-steps-empty">
                  {t(
                    '直接发送研究任务，Claude 会在本轮规划并同步步骤。也可以在右侧面板套用模板或确认已有成果。',
                    'Send a research request to plan and track steps in this turn. Apply a template or review existing work in the workbench.',
                  )}
                </p>
              ) : (
                <ul className="rs-steps-list">
                  {steps.map((step) => (
                    <li
                      key={step.id}
                      className="rs-steps-item"
                      data-status={step.status === 'running' ? 'in_progress' : step.status}
                    >
                      {step.status === 'completed' ? (
                        <CheckCircle2 size={16} className="rs-step-icon-done" aria-hidden="true" />
                      ) : step.status === 'running' ? (
                        <LoaderCircle
                          size={16}
                          className="rs-step-icon-active animate-spin motion-reduce:animate-none"
                          aria-hidden="true"
                        />
                      ) : step.status === 'skipped' ? (
                        <SkipForward size={15} className="rs-step-icon-pending" aria-hidden="true" />
                      ) : step.status === 'failed' || step.status === 'paused' ? (
                        <AlertCircle size={16} className="rs-step-icon-warn" aria-hidden="true" />
                      ) : (
                        <Circle size={16} className="rs-step-icon-pending" aria-hidden="true" />
                      )}
                      <span>{step.title}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
