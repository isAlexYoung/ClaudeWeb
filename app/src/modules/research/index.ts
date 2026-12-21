export { ResearchProvider } from '@/modules/research/context/ResearchContext';
export { useResearchLanguage } from '@/modules/research/hooks/useResearchLanguage';
export { useResearchPlan } from '@/modules/research/hooks/useResearchPlan';
export type { ResearchPlanController } from '@/modules/research/hooks/useResearchPlan';
export { ResearchPage, ResearchSidebar } from '@/modules/research/components/ResearchPage';
export { ResearchHomeTemplates } from '@/modules/research/components/ResearchHomeTemplates';
export { ResearchLibraryPage } from '@/modules/research/components/ResearchLibraryPage';
export { ResearchComposerTopBar } from '@/modules/research/components/ResearchComposerTopBar';
export {
  ResearchWorkbenchInspector,
  type ResearchWorkbenchTab,
} from '@/modules/research/components/ResearchWorkbenchInspector';
export {
  buildPlanStepsFromTemplate,
  getResearchTemplateById,
  localizeTemplate,
  RESEARCH_TEMPLATES,
} from '@/modules/research/templates';
export type {
  ResearchTemplate,
  ResearchTemplateCategory,
  ResearchTemplateStep,
} from '@/modules/research/templates';
export {
  buildStepExecutionPrompt,
  classifyTurnOutcome,
  extractDeliverableFiles,
  extractSessionSteps,
  formatStepDuration,
  mergePlanAndLiveSteps,
} from '@/modules/research/utils/sessionSteps';
export type {
  ResearchStepItem,
  ResearchStepStatus,
  TurnOutcome,
  UnifiedResearchStep,
} from '@/modules/research/utils/sessionSteps';

export { ResearchOutputs } from '@/modules/research/components/ResearchOutputs';
