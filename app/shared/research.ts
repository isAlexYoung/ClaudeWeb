/** Immutable extracted input. The ordinal of a passage is its citation anchor. */
export type ResearchSource = {
  id: string; name: string; sha: string; bytes: number; version: number;
  passages: { at: string; text: string }[];
  series: { label: string; unit: string; values: (number | null)[] }[];
};

/** A revision pins the exact inputs, approved outline and chart theme. */
export type ResearchRevision = {
  at: number; outline: string; report: string; sources: ResearchSource[]; color: string;
};

/** Research state shared by the authenticated API and workspace. */
export type ResearchProject = {
  id: string; goal: string; template: 'report' | 'review' | 'analysis'; protocol: 1;
  language: 'zh' | 'en'; model: 'sonnet' | 'opus' | 'haiku';
  revision: number; updated: number; sources: ResearchSource[]; outline: string;
  phase: 'units' | 'queued' | 'running' | 'approval' | 'complete' | 'paused' | 'failed';
  step: 'outline' | 'report'; color: string; instruction: string;
  events: { at: number; reason: string }[]; versions: ResearchRevision[];
};

/** Compact project list entry for sidebar navigation. */
export type ResearchSummary = Pick<ResearchProject, 'id' | 'goal' | 'template' | 'phase' | 'updated' | 'revision'>;

/** Lifecycle state of one step inside an interactive Research session plan. */
export type ResearchPlanStepStatus = 'pending' | 'running' | 'completed' | 'skipped' | 'paused' | 'failed';

/** Preferred deliverable format injected into Research turns. */
export type ResearchPlanOutputFormat = 'markdown' | 'pdf' | 'word';

/** Execution mode for step progression in a Research session. */
export type ResearchPlanRunMode = 'idle' | 'single' | 'continuous';

/** One structured, controllable step inside a Research session plan. */
export type ResearchPlanStep = {
  id: string;
  title: string;
  description: string;
  prompt: string;
  status: ResearchPlanStepStatus;
  expectedOutputs: string[];
  outputs: string[];
  summary: string;
  blockedReason: string | null;
  startedAt: number | null;
  completedAt: number | null;
  runCount: number;
  stale?: boolean;
};

/** Per-session execution settings shown in the Research workbench Settings tab. */
export type ResearchPlanSettings = {
  pauseAfterEachStep: boolean;
  strictCitations: boolean;
  outputFormat: ResearchPlanOutputFormat;
};

export type ResearchPlanHistoryAction =
  | 'created'
  | 'started'
  | 'completed'
  | 'failed'
  | 'paused'
  | 'skipped'
  | 'rerun'
  | 'edited'
  | 'settings';

/** One chronological event recorded in the Research workbench History tab. */
export type ResearchPlanHistoryEntry = {
  at: number;
  stepId: string | null;
  stepTitle: string;
  action: ResearchPlanHistoryAction;
  note: string;
  outputs?: string[];
};

/** Persisted structured step plan bound to a live Research conversation session. */
export type ResearchPlan = {
  sessionId: string;
  templateId: string | null;
  title: string;
  steps: ResearchPlanStep[];
  activeStepId: string | null;
  runMode: ResearchPlanRunMode;
  pausedReason: string | null;
  settings: ResearchPlanSettings;
  history: ResearchPlanHistoryEntry[];
  createdAt: number;
  updatedAt: number;
};
