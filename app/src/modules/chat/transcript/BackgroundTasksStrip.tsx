import { memo, useCallback, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { ChevronDown, ChevronUp, ListTodo, Minus, X } from 'lucide-react';

import type { BackgroundTaskSummary, ChatMessage } from '@/shared/types';
import { publishSessionTasks } from '@/shared/sessionTasks';
import type { SessionTaskEntry } from '@/shared/sessionTasks';
import {
  describeWorkflowAgent,
  findCurrentWorkflowAgent,
  listRunningBackgroundLaunches,
  ownBackgroundTasks,
  readBackgroundTaskId,
  readBackgroundTaskStatus,
} from '@/modules/chat/utils/backgroundTasks';
import { parseToolPayload } from '@/modules/chat/utils/messageTransforms';
import { parseWorkflowMeta } from '@/modules/chat/utils/workflowScriptMeta';

type BackgroundTasksStripProps = {
  /** Every loaded row of the session, not the visible window: a task launched pages ago is still running. */
  messages: ChatMessage[];
  /**
   * The session's running tasks as the activity map has them — from the
   * running-sessions poll after a reload, or the rows themselves once the
   * turn ended. A task whose launch row is on a page not loaded yet has no
   * row to draw from and is listed from here, so it can still be stopped.
   */
  tasks?: BackgroundTaskSummary[];
  /** The session the tasks belong to, which `chat.stop-task` names; null before one exists. */
  sessionId: string | null;
  /** The chat websocket's send, for stopping a task. */
  sendMessage: (message: unknown) => void;
  /**
   * Brings a row into view. Owned by the pane's session state because the
   * row may sit outside the visible window or in an unmounted lazy row, so
   * it takes more than an element lookup to reach it.
   */
  onReveal: (message: ChatMessage) => void;
  /** Loads the rest of the transcript, for a task whose launch row is not loaded yet. */
  onLoadAll: () => void;
};

/** The one-line description the launch was given, as the card reads it. */
function readLaunchDescription(message: ChatMessage): string {
  if (message.workflow?.description) {
    return message.workflow.description;
  }
  const input = parseToolPayload(message.toolInput);
  const { description, script } = input && typeof input === 'object'
    ? (input as { description?: unknown; script?: unknown })
    : { description: undefined, script: undefined };
  if (typeof description === 'string' && description) {
    return description;
  }
  // The CLI sets a workflow's description in the script's `meta` header, not
  // in the tool input, and reports it back as the run's first summary.
  return typeof script === 'string' ? parseWorkflowMeta(script).description ?? '' : '';
}

/** "Workflow", "Command" or "Agent", for a task known only from the activity map. */
function taskKindLabel(task: BackgroundTaskSummary, t: TFunction): string {
  return task.taskType === 'local_workflow'
    ? t('workflow.title', 'Workflow')
    : task.taskType === 'local_bash'
      ? t('workflow.backgroundCommand', 'Command')
      : t('workflow.backgroundAgent', 'Agent');
}

/** What one running task's chip says: its kind, its name, and how far it has got. */
function describeTask(message: ChatMessage, t: TFunction) {
  const live = message.taskStatus;
  // An agent is named by the description it was launched with; the SDK's
  // progress `description` is what it is doing right now ("Running cd …"),
  // which says how far it has got rather than which agent it is.
  const name = message.toolName === 'Workflow'
    ? message.workflow?.name || live?.workflowName || ''
    : (message.toolName === 'Bash' ? '' : readLaunchDescription(message)) || message.subagent?.description || live?.description || '';
  const kind = message.toolName === 'Workflow'
    ? t('workflow.title', 'Workflow')
    : message.toolName === 'Bash'
      ? t('workflow.backgroundCommand', 'Command')
      : t('workflow.backgroundAgent', 'Agent');

  // A workflow reports on each agent it spawned — "2/6 agents · audit:sidebar"
  // says how many have finished and the one it is on. Short of that, its own
  // summary, unless it merely restates the launch's description (a workflow's
  // progress opens with it) or the chip's name — that says nothing new and it
  // is long. An agent reports only what it has spent. The history-loaded agent
  // counts stand in for a workflow the live stream has not described yet.
  let agentsProgress = '';
  if (live?.agents?.length) {
    const finished = live.agents.filter((agent) => agent.state === 'done' || agent.state === 'failed').length;
    const current = findCurrentWorkflowAgent(live.agents);
    agentsProgress = t('workflow.agentsProgress', { finished, count: live.agents.length, defaultValue_one: '{{finished}}/{{count}} agent', defaultValue_other: '{{finished}}/{{count}} agents' });
    if (current) {
      agentsProgress += ` · ${describeWorkflowAgent(current)}`;
    }
  }
  const description = readLaunchDescription(message);
  const summary = live?.summary && live.summary !== description && live.summary !== name ? live.summary : '';
  const activity = message.toolName !== 'Workflow' && live?.description && live.description !== name ? live.description : '';
  const toolUses = live?.usage ? `${live.usage.toolUses} ${live.usage.toolUses === 1 ? 'tool' : 'tools'}` : '';
  const progress = agentsProgress
    || summary
    || [activity, toolUses].filter(Boolean).join(' · ')
    || (message.workflow && message.workflow.agentCounts.total > 0
      ? `${message.workflow.agentCounts.completed + message.workflow.agentCounts.failed}/${message.workflow.agentCounts.total}`
      : '');

  return { kind, name, progress };
}

/** How much of the strip shows: the newest task, every task, or only a button that brings it back. */
type StripMode = 'compact' | 'expanded' | 'collapsed';

/**
 * Rendered by chat's ChatMessagesPane at the top left of the transcript: the
 * background tasks — workflows, agents and commands — that are still running,
 * each scrolling to its card when clicked and stoppable from its ✕. It shows
 * the newest task and how many more run; those open into a list of all of
 * them, and the strip folds away to a small button while it is in the way.
 * Renders nothing while nothing runs, which is most of the time.
 */
export const BackgroundTasksStrip = memo(({ messages, tasks, sessionId, sendMessage, onReveal, onLoadAll }: BackgroundTasksStripProps) => {
  const { t } = useTranslation();
  const running = listRunningBackgroundLaunches(messages);
  // A loaded row that has a word on its task — settled or not — is the word;
  // a task whose row is not loaded, or is loaded without one (a backgrounded
  // command's launch row from history says nothing until the poll does), is
  // drawn from the map.
  const settledToolIds = new Set(
    messages.filter((message) => readBackgroundTaskStatus(message) !== undefined).map((message) => message.toolId),
  );
  const fromMap = ownBackgroundTasks(tasks ?? []).filter((task) => !settledToolIds.has(task.toolUseId));

  // The same list, published for the workspace inspector, which lists it under
  // Memory with each task's elapsed time.
  const stopTask = useCallback((taskId: string) => {
    if (sessionId) sendMessage({ type: 'chat.stop-task', sessionId, taskId });
  }, [sendMessage, sessionId]);
  const published: SessionTaskEntry[] = [
    ...running.map((message) => {
      const { kind, name } = describeTask(message, t);
      return {
        id: message.toolId,
        taskId: readBackgroundTaskId(message),
        kind,
        name: name || readLaunchDescription(message),
        startedAt: new Date(message.timestamp).getTime(),
      };
    }),
    ...fromMap.map((task) => ({
      id: task.taskId,
      taskId: task.taskId,
      kind: taskKindLabel(task, t),
      name: task.workflowName ?? task.description,
      startedAt: task.startedAt,
    })),
  ];
  const publishedKey = JSON.stringify(published);
  useEffect(() => {
    if (!sessionId) return undefined;
    publishSessionTasks(sessionId, JSON.parse(publishedKey) as SessionTaskEntry[], stopTask);
    return () => publishSessionTasks(sessionId, []);
  }, [publishedKey, sessionId, stopTask]);

  const [mode, setMode] = useState<StripMode>('compact');

  if (running.length === 0 && fromMap.length === 0) {
    return null;
  }

  const items: { key: string; node: ReactNode }[] = [
    ...running.map((message) => {
        const { kind, name, progress } = describeTask(message, t);
        const taskId = readBackgroundTaskId(message);
        const title = [kind, name, progress].filter(Boolean).join(' · ');
        return { key: message.toolId, node: (
          <span className="flex min-w-0 max-w-full items-center">
            <button
              type="button"
              onClick={() => onReveal(message)}
              title={title}
              className="flex min-w-0 max-w-xs items-center gap-1.5 rounded px-1.5 py-0.5 hover:bg-muted hover:text-foreground"
            >
              <span className="h-1.5 w-1.5 flex-shrink-0 animate-pulse rounded-full bg-purple-500 dark:bg-purple-400" />
              <span className="flex-shrink-0 font-medium text-foreground">{kind}</span>
              {name && <span className="min-w-0 truncate">{name}</span>}
              {progress && <span className="min-w-0 truncate text-muted-foreground/70 dark:text-muted-foreground">· {progress}</span>}
            </button>
            {sessionId && taskId && (
              <button
                type="button"
                onClick={() => sendMessage({ type: 'chat.stop-task', sessionId, taskId })}
                aria-label={t('workflow.stopTask', 'Stop')}
                title={t('workflow.stopTask', 'Stop')}
                className="flex h-5 w-5 flex-shrink-0 items-center justify-center rounded text-muted-foreground/60 hover:bg-muted hover:text-destructive dark:text-muted-foreground"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </span>
        ) };
      }),
    ...fromMap.map((task) => {
        const kind = taskKindLabel(task, t);
        const name = task.workflowName ?? task.description;
        const label = (
          <>
            <span className="h-1.5 w-1.5 flex-shrink-0 animate-pulse rounded-full bg-purple-500 dark:bg-purple-400" />
            <span className="flex-shrink-0 font-medium text-foreground">{kind}</span>
            {name && <span className="min-w-0 truncate">{name}</span>}
          </>
        );
        return { key: task.taskId, node: (
          <span className="flex min-w-0 max-w-full items-center">
            {task.nested ? (
              // Launched by one of the session's agents: its row is in that
              // agent's transcript, so no page of this one will ever hold it.
              <span
                title={`${[kind, name].filter(Boolean).join(' · ')} · ${t('workflow.taskOfAgent', 'Launched by one of this session\'s agents')}`}
                className="flex min-w-0 max-w-xs items-center gap-1.5 rounded px-1.5 py-0.5"
              >
                {label}
              </span>
            ) : (
              <button
                type="button"
                onClick={onLoadAll}
                title={`${[kind, name].filter(Boolean).join(' · ')} · ${t('workflow.taskRowNotLoaded', 'Launched earlier in this conversation; click to load it')}`}
                className="flex min-w-0 max-w-xs items-center gap-1.5 rounded px-1.5 py-0.5 hover:bg-muted hover:text-foreground"
              >
                {label}
              </button>
            )}
            {sessionId && (
              <button
                type="button"
                onClick={() => sendMessage({ type: 'chat.stop-task', sessionId, taskId: task.taskId })}
                aria-label={t('workflow.stopTask', 'Stop')}
                title={t('workflow.stopTask', 'Stop')}
                className="flex h-5 w-5 flex-shrink-0 items-center justify-center rounded text-muted-foreground/60 hover:bg-muted hover:text-destructive dark:text-muted-foreground"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </span>
        ) };
      }),
  ];

  const title = t('workflow.backgroundTasks', 'Background tasks');
  const shell = 'rounded-md border border-border/60 bg-background/95 text-[11px] text-muted-foreground shadow-sm backdrop-blur';
  const iconButton = 'flex h-5 flex-shrink-0 items-center justify-center gap-0.5 rounded px-1 text-muted-foreground/70 hover:bg-muted hover:text-foreground dark:text-muted-foreground';
  const hideButton = (
    <button
      type="button"
      onClick={() => setMode('collapsed')}
      aria-label={t('workflow.hideTasks', 'Hide background tasks')}
      title={t('workflow.hideTasks', 'Hide background tasks')}
      className={iconButton}
    >
      <Minus className="h-3 w-3" />
    </button>
  );

  if (mode === 'collapsed') {
    return (
      <button
        type="button"
        onClick={() => setMode('compact')}
        aria-label={t('workflow.showTasks', 'Show background tasks')}
        aria-expanded={false}
        title={`${title} · ${items.length}`}
        className={`${shell} flex items-center gap-1.5 px-2 py-1 hover:text-foreground`}
      >
        <span className="h-1.5 w-1.5 flex-shrink-0 animate-pulse rounded-full bg-purple-500 dark:bg-purple-400" />
        <ListTodo className="h-3.5 w-3.5" />
        <span className="font-medium tabular-nums text-foreground">{items.length}</span>
      </button>
    );
  }

  if (mode === 'expanded') {
    return (
      <div role="status" aria-label={title} className={`${shell} flex w-[min(28rem,calc(100vw-2rem))] max-w-full flex-col px-1.5 py-1`}>
        <div className="flex items-center gap-1 px-1 pb-1">
          <span className="min-w-0 flex-1 truncate font-medium text-foreground">{title} · {items.length}</span>
          <button
            type="button"
            onClick={() => setMode('compact')}
            aria-label={t('workflow.showFewerTasks', 'Show fewer')}
            aria-expanded
            title={t('workflow.showFewerTasks', 'Show fewer')}
            className={iconButton}
          >
            <ChevronUp className="h-3 w-3" />
          </button>
          {hideButton}
        </div>
        <ul className="flex max-h-[50vh] flex-col gap-0.5 overflow-y-auto">
          {items.map((item) => <li key={item.key} className="flex min-w-0 [&>span>*:first-child]:max-w-none [&>span>*:first-child]:flex-1 [&>span]:w-full">{item.node}</li>)}
        </ul>
      </div>
    );
  }

  // The newest task, which is usually the one being watched.
  const newest = items[items.length - 1]!;
  const more = items.length - 1;
  return (
    <div role="status" aria-label={title} className={`${shell} flex max-w-full items-center gap-1 px-2 py-1`}>
      <span key={newest.key} className="flex min-w-0 max-w-full">{newest.node}</span>
      {more > 0 && (
        <button
          type="button"
          onClick={() => setMode('expanded')}
          aria-label={t('workflow.showAllTasks', { total: items.length, defaultValue: 'Show all ({{total}})' })}
          aria-expanded={false}
          title={t('workflow.showAllTasks', { total: items.length, defaultValue: 'Show all ({{total}})' })}
          className={`${iconButton} font-medium tabular-nums`}
        >
          +{more}
          <ChevronDown className="h-3 w-3" />
        </button>
      )}
      {hideButton}
    </div>
  );
});
BackgroundTasksStrip.displayName = 'BackgroundTasksStrip';
