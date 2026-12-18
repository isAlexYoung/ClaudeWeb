import type { ChatMessage } from '@/shared/types';

function parseToolPayload(payload: unknown): unknown {
  if (typeof payload !== 'string') return payload;
  try {
    return JSON.parse(payload);
  } catch {
    return payload;
  }
}

export type ResearchStepStatus = 'pending' | 'in_progress' | 'completed';

export type ResearchStepItem = {
  id: string;
  content: string;
  activeForm?: string;
  status: ResearchStepStatus;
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

function extractTaskIdFromResult(toolResult: ChatMessage['toolResult'], fallbackIndex: number): string {
  const raw = typeof toolResult?.content === 'string' ? toolResult.content : '';
  const match = raw.match(/#(\d+)|\btask\s+(\d+)\b/i);
  if (match) return match[1] || match[2];
  return String(fallbackIndex);
}

/**
 * Extracts the latest model-reported checklist of steps from a conversation's
 * messages, supporting both `TodoWrite` snapshots and incremental
 * `TaskCreate`/`TaskUpdate` calls.
 */
export function extractSessionSteps(messages: readonly ChatMessage[]): ResearchStepItem[] {
  let latestTodoSnapshot: ResearchStepItem[] | null = null;
  let latestTodoIndex = -1;

  const taskOrder: string[] = [];
  const taskMap = new Map<string, ResearchStepItem>();
  let latestTaskIndex = -1;
  let nextFallbackId = 1;

  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index];
    if (!message.isToolUse || !message.toolName) continue;

    if (message.toolName === 'TodoWrite') {
      const parsed = asRecord(parseToolPayload(message.toolInput));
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
        items.push({
          id,
          content,
          activeForm,
          status: normalizeStatus(entry?.status),
        });
      }
      latestTodoSnapshot = items;
      latestTodoIndex = index;
      continue;
    }

    if (message.toolName === 'TaskCreate') {
      const parsed = asRecord(parseToolPayload(message.toolInput));
      const subject = typeof parsed?.subject === 'string' ? parsed.subject.trim() : '';
      if (!subject) continue;
      const id = extractTaskIdFromResult(message.toolResult, nextFallbackId);
      nextFallbackId += 1;
      const activeForm = typeof parsed?.activeForm === 'string' && parsed.activeForm.trim()
        ? parsed.activeForm.trim()
        : undefined;
      if (!taskMap.has(id)) taskOrder.push(id);
      taskMap.set(id, {
        id,
        content: subject,
        activeForm,
        status: normalizeStatus(parsed?.status),
      });
      latestTaskIndex = index;
      continue;
    }

    if (message.toolName === 'TaskUpdate') {
      const parsed = asRecord(parseToolPayload(message.toolInput));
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
      if (!existing) taskOrder.push(id);
      taskMap.set(id, {
        id,
        content: subject,
        activeForm,
        status: parsed?.status !== undefined ? normalizeStatus(parsed.status) : (existing?.status ?? 'pending'),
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
