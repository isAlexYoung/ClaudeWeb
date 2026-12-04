import { useSyncExternalStore } from 'react';

import type { SessionCronSummary } from '@/shared/types';

/**
 * The jobs each session has scheduled for itself (cron jobs and wake-ups the
 * model set up with CronCreate, ScheduleWakeup or /loop), for the workspace
 * inspector, plus the way to ask the session to cancel one.
 *
 * The lists arrive two ways: the chat's realtime handler publishes each
 * `session_crons` event the server sends when a list changes, and the
 * inspector publishes what it fetched when a session is opened.
 *
 * Cancelling goes through the conversation itself: the jobs live inside the
 * Claude CLI process, which takes no request to delete one, so the chat sends
 * the session a short message asking it to run CronDelete. The open chat
 * registers how it sends one.
 */

type PromptSender = (text: string) => Promise<boolean>;

const NO_CRONS: SessionCronSummary[] = [];
const cronsBySession = new Map<string, SessionCronSummary[]>();
const sendersBySession = new Map<string, PromptSender>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const notify = () => listeners.forEach((listener) => listener());

/** Used by chat's realtime handler and the inspector's fetch. Publishing the same list again is a no-op. */
export function publishSessionCrons(sessionId: string, crons: SessionCronSummary[]): void {
  const previous = cronsBySession.get(sessionId) ?? NO_CRONS;
  if (JSON.stringify(previous) === JSON.stringify(crons)) return;
  if (crons.length === 0) cronsBySession.delete(sessionId);
  else cronsBySession.set(sessionId, crons);
  notify();
}

/** Used by ChatInterface: how a message is sent to the session it shows, or null when it cannot send. */
export function registerSessionPromptSender(sessionId: string, sender: PromptSender | null): void {
  if (sender) sendersBySession.set(sessionId, sender);
  else sendersBySession.delete(sessionId);
  notify();
}

type SessionCrons = {
  crons: SessionCronSummary[];
  /** Sends the session a message; absent while no open chat can send one. */
  sendPrompt?: PromptSender;
};

/** Used by the workspace inspector: the session's scheduled jobs and the way to cancel one. */
export function useSessionCrons(sessionId: string | null): SessionCrons {
  const crons = useSyncExternalStore(
    subscribe,
    () => (sessionId ? cronsBySession.get(sessionId) ?? NO_CRONS : NO_CRONS),
  );
  const sendPrompt = useSyncExternalStore(
    subscribe,
    () => (sessionId ? sendersBySession.get(sessionId) : undefined),
  );
  return { crons, sendPrompt };
}
