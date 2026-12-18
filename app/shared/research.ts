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
