import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CheckCircle2, Circle, Folder, Globe, ListChecks, LoaderCircle } from 'lucide-react';

import { CODE_WORKSPACE_PATH } from '@/shared/constants';
import { useSurfacePresence } from '@/shared/hooks/useSurfacePresence';
import type { ChatMessage, Project } from '@/shared/types';
import { useResearchLanguage } from '@/modules/research/hooks/useResearchLanguage';
import { extractSessionSteps } from '@/modules/research/utils/sessionSteps';
import '@/modules/research/research.css';

type ResearchComposerTopBarProps = {
  isHome: boolean;
  /** Reused Code project picker rendered on the "New research" landing screen. */
  projectPicker: ReactNode;
  selectedProject: Project | null;
  webSearchEnabled: boolean;
  onToggleWebSearch: (enabled: boolean) => void;
  messages: readonly ChatMessage[];
  isProcessing: boolean;
};

/**
 * Top strip of the two-layer Research composer:
 * - Project selector (Code's WorkspaceProjectPicker on New research, bound folder label in active sessions)
 * - Web search toggle (wired to WebSearch / WebFetch disallowedTools)
 * - Live model steps pill + upward popover (hidden on New research, shown during conversations)
 */
export function ResearchComposerTopBar({
  isHome,
  projectPicker,
  selectedProject,
  webSearchEnabled,
  onToggleWebSearch,
  messages,
  isProcessing,
}: ResearchComposerTopBarProps) {
  const t = useResearchLanguage();
  const [stepsOpen, setStepsOpen] = useState(false);
  const popoverOpen = !isHome && stepsOpen;
  const { isPresent, presenceProps } = useSurfacePresence(popoverOpen);
  const stepsRootRef = useRef<HTMLDivElement>(null);
  const stepsTriggerRef = useRef<HTMLButtonElement>(null);

  const steps = useMemo(() => (isHome ? [] : extractSessionSteps(messages)), [isHome, messages]);
  const total = steps.length;
  const completed = steps.filter((step) => step.status === 'completed').length;
  const activeStep = steps.find((step) => step.status === 'in_progress');
  const allCompleted = total > 0 && completed === total;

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
  const boundProjectLabel = !selectedProject || projectPath === CODE_WORKSPACE_PATH
    ? t('默认文件夹', 'Default folder')
    : selectedProject.displayName;

  const stepsLabel = total === 0
    ? t('步骤', 'Steps')
    : allCompleted
      ? t('全部步骤已完成', 'All steps completed')
      : activeStep
        ? activeStep.activeForm || activeStep.content
        : t('步骤', 'Steps');

  return (
    <div className="rs-composer-topbar" data-testid="research-composer-topbar">
      {isHome ? (
        <div className="rs-composer-project-slot">{projectPicker}</div>
      ) : (
        <span
          className="rs-composer-pill rs-composer-project-static"
          title={selectedProject?.fullPath || selectedProject?.path || CODE_WORKSPACE_PATH}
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

      {!isHome && (
        <div className="rs-steps-anchor" ref={stepsRootRef}>
          <button
            ref={stepsTriggerRef}
            type="button"
            className="rs-composer-pill rs-steps-trigger"
            data-has-steps={total > 0 ? 'true' : 'false'}
            data-completed={allCompleted ? 'true' : 'false'}
            aria-haspopup="dialog"
            aria-expanded={popoverOpen}
            onClick={() => setStepsOpen((open) => !open)}
          >
            {activeStep && isProcessing ? (
              <LoaderCircle size={15} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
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
                {total > 0 && (
                  <small>
                    {completed}/{total}
                  </small>
                )}
              </div>
              {total === 0 ? (
                <p className="rs-steps-empty">
                  {t(
                    '对话过程中模型输出的执行步骤将在此实时展示。',
                    'Execution steps emitted by the model during this conversation will appear here.',
                  )}
                </p>
              ) : (
                <ul className="rs-steps-list">
                  {steps.map((step) => (
                    <li key={step.id} className="rs-steps-item" data-status={step.status}>
                      {step.status === 'completed' ? (
                        <CheckCircle2 size={16} className="rs-step-icon-done" aria-hidden="true" />
                      ) : step.status === 'in_progress' ? (
                        <LoaderCircle
                          size={16}
                          className="rs-step-icon-active animate-spin motion-reduce:animate-none"
                          aria-hidden="true"
                        />
                      ) : (
                        <Circle size={16} className="rs-step-icon-pending" aria-hidden="true" />
                      )}
                      <span>{step.content}</span>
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
