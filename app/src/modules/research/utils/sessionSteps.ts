import type {
  ChatMessage,
  ResearchPlan,
  ResearchPlanStep,
  ResearchPlanStepStatus,
  ToolResult,
} from '@/shared/types';

function parseToolPayload(payload: unknown): unknown {
  if (typeof payload !== 'string') return payload;
  try {
    return JSON.parse(payload);
  } catch {
    return payload;
  }
}

function toTimestampMs(value: string | number | Date | undefined): number | null {
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export type ResearchStepStatus = 'pending' | 'in_progress' | 'completed';

export type ResearchStepItem = {
  id: string;
  content: string;
  activeForm?: string;
  status: ResearchStepStatus;
  startedAt?: number | null;
  completedAt?: number | null;
};

/** Unified display row shared by the composer top bar and right-side Research workbench. */
export type UnifiedResearchStep = {
  id: string;
  title: string;
  activeForm?: string;
  status: ResearchPlanStepStatus;
  stale?: boolean;
  source: 'plan' | 'live' | 'report';
};

function normalizeStatus(value: unknown): ResearchStepStatus {
  if (value === 'completed') return 'completed';
  if (value === 'in_progress') return 'in_progress';
  return 'pending';
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function extractTaskIdFromResult(toolResult: ToolResult | null | undefined, fallbackIndex: number): string {
  const raw = typeof toolResult?.content === 'string' ? toolResult.content : '';
  const match = raw.match(/#(\d+)|\btask\s+(\d+)\b/i);
  if (match) return match[1] || match[2];
  return String(fallbackIndex);
}

type ToolStepEvent = {
  toolName: string;
  toolInput: unknown;
  toolResult?: ToolResult | null;
  timestampMs: number | null;
};

function collectStepToolEvents(messages: readonly ChatMessage[]): ToolStepEvent[] {
  const events: ToolStepEvent[] = [];
  for (const message of messages) {
    const ts = toTimestampMs(message.timestamp);
    if (message.isToolUse && message.toolName) {
      if (
        message.toolName === 'TodoWrite'
        || message.toolName === 'TaskCreate'
        || message.toolName === 'TaskUpdate'
      ) {
        events.push({
          toolName: message.toolName,
          toolInput: message.toolInput,
          toolResult: message.toolResult,
          timestampMs: ts,
        });
      }
    }
    // Also aggregate step progress reported by spawned subagents.
    if (Array.isArray(message.subagentActivity)) {
      for (const entry of message.subagentActivity) {
        if (entry.kind !== 'tool' || !entry.toolName) continue;
        if (
          entry.toolName === 'TodoWrite'
          || entry.toolName === 'TaskCreate'
          || entry.toolName === 'TaskUpdate'
        ) {
          events.push({
            toolName: entry.toolName,
            toolInput: entry.toolInput,
            toolResult: entry.toolResult,
            timestampMs: toTimestampMs(entry.timestamp) ?? ts,
          });
        }
      }
    }
  }
  return events;
}

/**
 * Extracts the latest model-reported checklist of steps from a conversation's
 * messages (including subagent activity), supporting both `TodoWrite` snapshots
 * and incremental `TaskCreate`/`TaskUpdate` calls with per-step timestamps.
 */
export function extractSessionSteps(messages: readonly ChatMessage[]): ResearchStepItem[] {
  const events = collectStepToolEvents(messages);

  let latestTodoSnapshot: ResearchStepItem[] | null = null;
  let latestTodoIndex = -1;
  const todoTiming = new Map<string, { startedAt: number | null; completedAt: number | null }>();

  const taskOrder: string[] = [];
  const taskMap = new Map<string, ResearchStepItem>();
  let latestTaskIndex = -1;
  let nextFallbackId = 1;

  for (let index = 0; index < events.length; index += 1) {
    const event = events[index];

    if (event.toolName === 'TodoWrite') {
      const parsed = asRecord(parseToolPayload(event.toolInput));
      const todos = parsed && Array.isArray(parsed.todos) ? parsed.todos : null;
      if (!todos) continue;
      const items: ResearchStepItem[] = [];
      for (let i = 0; i < todos.length; i += 1) {
        const entry = asRecord(todos[i]);
        const content = typeof entry?.content === 'string' ? entry.content.trim() : '';
        if (!content) continue;
        const activeForm = typeof entry?.activeForm === 'string' && entry.activeForm.trim()
          ? entry.activeForm.trim()
          : undefined;
        const id = typeof entry?.id === 'string' && entry.id.trim()
          ? entry.id.trim()
          : `todo-${i + 1}`;
        const status = normalizeStatus(entry?.status);
        const timingKey = `${id}:${content}`;
        const prev = todoTiming.get(timingKey) ?? { startedAt: null, completedAt: null };
        if (status === 'in_progress' && prev.startedAt === null && event.timestampMs !== null) {
          prev.startedAt = event.timestampMs;
        }
        if (status === 'completed' && prev.completedAt === null && event.timestampMs !== null) {
          if (prev.startedAt === null) prev.startedAt = event.timestampMs;
          prev.completedAt = event.timestampMs;
        }
        todoTiming.set(timingKey, prev);
        items.push({
          id,
          content,
          activeForm,
          status,
          startedAt: prev.startedAt,
          completedAt: prev.completedAt,
        });
      }
      latestTodoSnapshot = items;
      latestTodoIndex = index;
      continue;
    }

    if (event.toolName === 'TaskCreate') {
      const parsed = asRecord(parseToolPayload(event.toolInput));
      const subject = typeof parsed?.subject === 'string' ? parsed.subject.trim() : '';
      if (!subject) continue;
      const id = extractTaskIdFromResult(event.toolResult, nextFallbackId);
      nextFallbackId += 1;
      const activeForm = typeof parsed?.activeForm === 'string' && parsed.activeForm.trim()
        ? parsed.activeForm.trim()
        : undefined;
      const status = normalizeStatus(parsed?.status);
      if (!taskMap.has(id)) taskOrder.push(id);
      taskMap.set(id, {
        id,
        content: subject,
        activeForm,
        status,
        startedAt: status !== 'pending' ? event.timestampMs : null,
        completedAt: status === 'completed' ? event.timestampMs : null,
      });
      latestTaskIndex = index;
      continue;
    }

    if (event.toolName === 'TaskUpdate') {
      const parsed = asRecord(parseToolPayload(event.toolInput));
      const rawId = parsed?.taskId;
      const id = rawId !== undefined && rawId !== null ? String(rawId).trim() : '';
      if (!id) continue;
      if (parsed?.status === 'deleted') {
        taskMap.delete(id);
        latestTaskIndex = index;
        continue;
      }
      const existing = taskMap.get(id);
      const subject = typeof parsed?.subject === 'string' && parsed.subject.trim()
        ? parsed.subject.trim()
        : existing?.content ?? '';
      if (!subject) continue;
      const activeForm = typeof parsed?.activeForm === 'string' && parsed.activeForm.trim()
        ? parsed.activeForm.trim()
        : existing?.activeForm;
      const status = parsed?.status !== undefined ? normalizeStatus(parsed.status) : (existing?.status ?? 'pending');
      const startedAt = existing?.startedAt ?? (status !== 'pending' ? event.timestampMs : null);
      const completedAt = status === 'completed'
        ? (existing?.completedAt ?? event.timestampMs)
        : (status === 'pending' ? null : (existing?.completedAt ?? null));
      if (!existing) taskOrder.push(id);
      taskMap.set(id, {
        id,
        content: subject,
        activeForm,
        status,
        startedAt,
        completedAt,
      });
      latestTaskIndex = index;
    }
  }

  const taskItems = taskOrder
    .map((id) => taskMap.get(id))
    .filter((item): item is ResearchStepItem => Boolean(item));

  if (latestTodoSnapshot && latestTodoIndex >= latestTaskIndex) {
    return latestTodoSnapshot;
  }
  if (taskItems.length > 0) {
    return taskItems;
  }
  return latestTodoSnapshot ?? [];
}

/**
 * Unifies a persisted structured ResearchPlan with real-time conversation steps
 * so both the composer bar pill and right-side workbench show one consistent view.
 */
export function mergePlanAndLiveSteps(
  plan: ResearchPlan | null,
  liveSteps: readonly ResearchStepItem[],
): UnifiedResearchStep[] {
  if (plan && plan.steps.length > 0) {
    const activeLive = liveSteps.find((item) => item.status === 'in_progress');
    return plan.steps.map((step) => ({
      id: step.id,
      title: step.title,
      activeForm: step.status === 'running' && activeLive
        ? `${step.title} · ${activeLive.activeForm || activeLive.content}`
        : undefined,
      status: step.status,
      stale: step.stale,
      source: 'plan',
    }));
  }

  return liveSteps.map((item) => ({
    id: item.id,
    title: item.content,
    activeForm: item.activeForm,
    status: item.status === 'in_progress' ? 'running' : item.status,
    source: 'live',
  }));
}

function normalizeWorkspacePath(rawPath: string, projectRoot?: string | null): string {
  const cleaned = rawPath.trim().replace(/^["'`]|["'`]$/g, '');
  if (!cleaned) return '';
  if (projectRoot) {
    const normalizedRoot = projectRoot.replace(/\\/g, '/').replace(/\/+$/, '');
    const normalizedFile = cleaned.replace(/\\/g, '/');
    if (normalizedFile.startsWith(`${normalizedRoot}/`)) {
      return normalizedFile.slice(normalizedRoot.length + 1);
    }
  }
  return cleaned;
}

/**
 * Extracts workspace files written or edited during a slice of messages so
 * step deliverables and the Research Outputs tab stay updated automatically.
 */
export function extractDeliverableFiles(
  messages: readonly ChatMessage[],
  projectRoot?: string | null,
): string[] {
  const found: string[] = [];
  const seen = new Set<string>();

  const pushPath = (raw: unknown) => {
    if (typeof raw !== 'string') return;
    const normalized = normalizeWorkspacePath(raw, projectRoot);
    if (!normalized || normalized.length > 260 || seen.has(normalized) || /[\\:\x00-\x1f]/.test(normalized)
        || normalized.split('/').some(part => !part || part.startsWith('.') || part === 'node_modules')) return;
    seen.add(normalized);
    found.push(normalized);
  };

  const inspectTool = (toolName: string | undefined, toolInput: unknown) => {
    if (!toolName) return;
    if (!['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'CreateFile'].includes(toolName)) return;
    const parsed = asRecord(parseToolPayload(toolInput));
    if (!parsed) return;
    pushPath(parsed.file_path);
    pushPath(parsed.path);
    pushPath(parsed.notebook_path);
    pushPath(parsed.target_file);
  };

  for (const message of messages) {
    if (message.isToolUse && !message.toolResult?.isError) {
      inspectTool(message.toolName, message.toolInput);
    }
    if (Array.isArray(message.subagentActivity)) {
      for (const entry of message.subagentActivity) {
        if (entry.kind === 'tool' && !entry.toolResult?.isError) {
          inspectTool(entry.toolName, entry.toolInput);
        }
      }
    }
  }

  // Script-generated files can appear only in the final answer. Check them on the server before showing a card.
  let directory = '';
  for (const message of messages) {
    if (message.type === 'user') directory = '';
    if (message.type !== 'assistant' || message.isToolUse || message.isThinking) continue;
    const text = (message.content || message.displayText || '').replace(/```[\s\S]*?```/g, '');
    for (const match of text.matchAll(/^\[OUTPUT\][ \t]+([^\r\n]+)|\]\(<?([^<>\n)]+)>?\)|`([^`\n]+)`/gm)) {
      let path = (match[1] || match[2] || match[3] || '').trim().replace(/^\.\//,'');
      if (match[2]) {
        try { path = decodeURIComponent(path); } catch { continue; }
      }
      if (!path || /^(?:https?:|data:|file:|#)/i.test(path)) continue;
      // Input references in the answer are not deliverables. Explicit writes and [OUTPUT] still win.
      const before = text.slice(Math.max(0, match.index - 120), match.index).split('\n').pop() ?? '';
      if (!match[1] && /(?:输入(?:文件|数据)?|原始(?:文件|数据|材料)?|读取|source|input|read)\s*[:：]?\s*(?:\[[^\]]*)?$/i.test(before)) continue;
      if (match[3] && path.endsWith('/')) {
        directory = normalizeWorkspacePath(path,projectRoot);
        if (directory.startsWith('/') || directory.includes('..')) directory = '';
        continue;
      }
      if (!/\.[a-z0-9]{1,12}$/i.test(path)) continue;
      if (match[3] && directory && !path.startsWith('/') && !path.startsWith(directory)) {
        pushPath(directory + path);
      } else {
        pushPath(path);
      }
    }
  }
  return found;
}

/** Extracts a concise single-line summary from the last assistant response in a turn. */
export function extractTurnSummary(messages: readonly ChatMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (msg.type !== 'assistant' || msg.isToolUse || msg.isThinking) continue;
    const text = (msg.content || msg.displayText || '').trim();
    if (!text) continue;
    const firstLine = text
      .split(/\r?\n/)
      .map((line) => line.replace(/^#+\s*/, '').trim())
      .find((line) => line.length > 0);
    if (!firstLine) continue;
    return firstLine.length > 160 ? `${firstLine.slice(0, 159)}…` : firstLine;
  }
  return '';
}

export type TurnOutcome =
  | { kind: 'completed'; summary: string; outputs: string[] }
  | { kind: 'paused'; reason: string }
  | { kind: 'failed'; reason: string };

/**
 * Inspects messages produced during a step turn and classifies whether the step
 * completed cleanly or stopped with a plain-language reason for the "Why stopped" card.
 */
export function classifyTurnOutcome(
  turnMessages: readonly ChatMessage[],
  options: { stepTitle: string; wasAbortedByUser: boolean; isZh: boolean; projectRoot?: string | null },
): TurnOutcome {
  const { stepTitle, wasAbortedByUser, isZh, projectRoot } = options;

  if (wasAbortedByUser) {
    return {
      kind: 'paused',
      reason: isZh
        ? `停在「${stepTitle}」：你手动停止了本次执行。准备好后可点击下方按钮继续或重跑这一步。`
        : `Stopped at "${stepTitle}": you manually interrupted this run. Resume or rerun whenever ready.`,
    };
  }

  const errorMessage = [...turnMessages]
    .reverse()
    .find((msg) => msg.type === 'error' || msg.isError === true);
  if (errorMessage) {
    const rawText = String(errorMessage.content || errorMessage.displayText || '').trim();
    if (/rate.?limit|usage.?limit|quota|too many requests|429/i.test(rawText)) {
      return {
        kind: 'paused',
        reason: isZh
          ? `停在「${stepTitle}」：当前模型额度或频率受限（${rawText.slice(0, 120)}）。可稍后重试或切换其他模型后继续。`
          : `Paused at "${stepTitle}": model usage or rate limit reached (${rawText.slice(0, 120)}). Retry later or switch models to continue.`,
      };
    }
    if (/auth|login|unauthorized|401|403|api key|credential|account/i.test(rawText)) {
      return {
        kind: 'paused',
        reason: isZh
          ? `停在「${stepTitle}」：账号认证或权限异常（${rawText.slice(0, 120)}）。请先在设置中检查登录状态后继续。`
          : `Paused at "${stepTitle}": authentication or permission error (${rawText.slice(0, 120)}). Check account settings before continuing.`,
      };
    }
    return {
      kind: 'failed',
      reason: isZh
        ? `停在「${stepTitle}」：执行遇到错误${rawText ? `（${rawText.slice(0, 140)}）` : ''}。可检查对话日志后重试此步。`
        : `Stopped at "${stepTitle}": execution encountered an error${rawText ? ` (${rawText.slice(0, 140)})` : ''}. Review the transcript and retry.`,
    };
  }

  const outputs = extractDeliverableFiles(turnMessages, projectRoot);
  const summary = extractTurnSummary(turnMessages);

  // Detect explicit assistant replies saying it is waiting on user input / missing files.
  const tailText = summary;
  if (
    outputs.length === 0
    && turnMessages.length > 0
    && /请提供|请先上传|缺少.*文件|无法访问|账号异常|需要你确认|please provide|missing required|cannot access/i.test(tailText)
  ) {
    return {
      kind: 'paused',
      reason: isZh
        ? `停在「${stepTitle}」：${tailText}`
        : `Waiting at "${stepTitle}": ${tailText}`,
    };
  }

  return { kind: 'completed', summary, outputs };
}

/** Formats a focused prompt sent to the active Research session to execute one plan step. */
export function buildStepExecutionPrompt(
  step: ResearchPlanStep,
  stepIndex: number,
  totalSteps: number,
  isZh: boolean,
): string {
  const custom = step.prompt.trim();
  if (custom) {
    return isZh
      ? `【步骤 ${stepIndex + 1}/${totalSteps}：${step.title}】\n${custom}`
      : `[Step ${stepIndex + 1}/${totalSteps}: ${step.title}]\n${custom}`;
  }
  const desc = step.description.trim();
  const outputs = step.expectedOutputs.length > 0
    ? (isZh
        ? `\n预期产物：${step.expectedOutputs.join('、')}`
        : `\nExpected outputs: ${step.expectedOutputs.join(', ')}`)
    : '';
  return isZh
    ? `请执行第 ${stepIndex + 1}/${totalSteps} 步「${step.title}」。${desc ? `\n目标说明：${desc}` : ''}${outputs}\n请使用 TodoWrite/TaskUpdate 实时汇报子步骤进度，完成后总结本步结论与生成的文件路径。`
    : `Execute step ${stepIndex + 1}/${totalSteps}: "${step.title}".${desc ? `\nScope: ${desc}` : ''}${outputs}\nReport live subtask progress via TodoWrite/TaskUpdate and summarize key findings and created file paths when done.`;
}

export function formatStepDuration(startedAt: number | null, completedAt: number | null): string | null {
  if (!startedAt || !completedAt || completedAt < startedAt) return null;
  const seconds = Math.max(1, Math.round((completedAt - startedAt) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.floor(seconds / 60);
  const rem = seconds % 60;
  return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`;
}
