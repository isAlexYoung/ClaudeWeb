/** Immutable extracted input. The ordinal of a passage is its citation anchor. */
export type ResearchSource = {
  id: string; name: string; sha: string; bytes: number; version: number;
  passages: { at: string; text: string }[];
  /** User decisions keyed by passage ordinal. A material replacement resets these. */
  screening?: { passage: number; decision: 'include' | 'exclude' | 'pending'; note: string }[];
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
  /** Unpublished model output awaiting correction of a reproducible numeric discrepancy. */
  pendingReport?: string;
  /** Imported outlines require a new local decision even after other metadata changes. */
  reviewOnResume?: boolean;
  events: { at: number; reason: string }[]; versions: ResearchRevision[];
  /** Available original material hashes. Content is served separately after ownership checks. */
  originals?: { name: string; sha: string; bytes: number; version: number; id: string }[];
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
  /** A user-saved output contract takes priority over template suggestions. */
  strictOutputs?: boolean;
  /** Only earlier steps may be prerequisites. Omitted on legacy sequential plans. */
  dependsOn?: string[];
  /** Explicit project-relative inputs, supplemented by observed reads. */
  inputs?: string[];
  /** Server-only provenance of the accepted result, never populated from an uploaded plan. */
  tracked?: { inputs: Record<string, string>; outputs: Record<string, string> };
  /** The model stopped before confirming this task. A later matching task may finish it. */
  awaitingTask?: boolean;
  /** Provider task ID used by a later TaskUpdate in this conversation. */
  conversationTaskId?: string;
  /** Evidence for a step credited without launching a plan run. */
  credit?: { kind: 'task' | 'answer' | 'report' | 'file'; label: string; reportId?: string; revision?: number };
  staleReason?: string;
  /** A reverted working-tree change can clear this flag, but never an explicit step edit. */
  staleFromScan?: boolean;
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
  /** Opt in per plan to continuing a multi-step run without its initiating browser. */
  background?: boolean;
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
  /** Created by ordinary Research chat. No queued model request is implied. */
  conversational?: boolean;
  /** Server-issued attempt, distinct from a plan step which can be retried. */
  execution?: {
    id: string; phase: 'queued' | 'running'; zh: boolean; initial?: boolean;
    scope?: string[];
    baseline?: { inputs: Record<string,string>; outputs: Record<string,string> };
    editorConflict?: string;
  };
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

/** Immutable session artifact metadata. File content is fetched separately. */
export type ResearchArtifact = {
  id: number; path: string; sha: string; size: number; at: number; stepId: string;
  source: 'step' | 'manual' | 'restore'; inputs: Record<string,string>;
};
