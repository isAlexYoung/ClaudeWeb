import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';

import { api } from '@/shared/api';
import { publishSessionCrons, useSessionCrons } from '@/shared/sessionCrons';
import type { SessionCronSummary } from '@/shared/types';
import { cronDisplayName, describeCronSchedule } from '@/modules/project-workspace/cronText';

/** How often the list is read again while open: fire times move on, and a process can end quietly. */
const REFRESH_MS = 60_000;

/** `19:53`, or with the date when it is not today. */
function formatFireTime(time: number, now: number, language: string): string {
  const date = new Date(time);
  const sameDay = new Date(now).toDateString() === date.toDateString();
  return new Intl.DateTimeFormat(language, sameDay
    ? { hour: '2-digit', minute: '2-digit' }
    : { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(date);
}

/** `in 8 min`, `in 3 hr` — how far off a fire time is. */
function formatUntil(time: number, now: number, language: string): string {
  const minutes = Math.max(0, Math.round((time - now) / 60_000));
  const format = new Intl.RelativeTimeFormat(language, { numeric: 'auto', style: 'short' });
  if (minutes < 60) return format.format(minutes, 'minute');
  const hours = Math.round(minutes / 60);
  return hours < 48 ? format.format(hours, 'hour') : format.format(Math.round(hours / 24), 'day');
}

/**
 * Rendered by WorkspaceContextInspector under Memory: the jobs the session
 * scheduled for itself (CronCreate, ScheduleWakeup, /loop) — what each is
 * called, how often it runs, when it runs next, and a button that asks the
 * session to cancel it. Renders nothing while none is scheduled.
 */
export default function WorkspaceCronList({ sessionId }: { sessionId: string | null }) {
  const { t, i18n } = useTranslation('common');
  const { crons, sendPrompt } = useSessionCrons(sessionId);
  const [now, setNow] = useState(() => Date.now());
  const [cancelling, setCancelling] = useState<ReadonlySet<string>>(() => new Set());
  const [busyNote, setBusyNote] = useState(false);

  // The server's list when the session is opened, and again now and then.
  useEffect(() => {
    if (!sessionId) return undefined;
    let cancelled = false;
    const load = async () => {
      try {
        const response = await api.providers.sessionCrons(sessionId);
        if (!response.ok || cancelled) return;
        const payload = await response.json();
        const list = payload?.data?.crons;
        if (!cancelled && Array.isArray(list)) publishSessionCrons(sessionId, list as SessionCronSummary[]);
      } catch {
        // The live events still keep the list current.
      }
    };
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [sessionId]);

  // The clock the "in 8 min" labels are read against; ticks only while jobs are listed.
  useEffect(() => {
    if (crons.length === 0) return undefined;
    const tick = () => setNow(Date.now());
    // The list can appear long after this mounted; catch the clock up first.
    const first = setTimeout(tick, 0);
    const timer = setInterval(tick, 30_000);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [crons.length]);

  if (crons.length === 0) return null;

  const cancel = async (cron: SessionCronSummary) => {
    if (!sendPrompt) return;
    setBusyNote(false);
    setCancelling((current) => new Set(current).add(cron.id));
    const sent = await sendPrompt(t('workspace.inspector.cron.cancelPrompt', { id: cron.id, name: cronDisplayName(cron) }));
    if (!sent) {
      setBusyNote(true);
      setCancelling((current) => {
        const next = new Set(current);
        next.delete(cron.id);
        return next;
      });
    }
  };

  return (
    <section className="workspace-task-list workspace-cron-list" aria-label={t('workspace.inspector.cron.title')}>
      <p className="workspace-task-list-label">{t('workspace.inspector.cron.title')}</p>
      <ul>
        {crons.map((cron) => {
          const name = cronDisplayName(cron);
          const schedule = describeCronSchedule(cron, t);
          // Stays set until the job leaves the list, which is the session confirming it.
          const isCancelling = cancelling.has(cron.id);
          const next = cron.nextFireAt;
          const detail = cron.dormant
            ? t('workspace.inspector.cron.dormant')
            : isCancelling
              ? t('workspace.inspector.cron.cancelling')
              : next !== undefined
                ? t('workspace.inspector.cron.nextRun', { time: formatFireTime(next, now, i18n.language), until: formatUntil(next, now, i18n.language) })
                : '';
          return (
            <li
              key={cron.id}
              className="workspace-task workspace-cron"
              data-dormant={cron.dormant ? 'true' : undefined}
              title={[name, cron.schedule, cron.prompt].filter(Boolean).join('\n')}
            >
              <span className="workspace-cron-dot" aria-hidden="true" />
              <span className="workspace-task-text">
                <span className="workspace-task-name">{name}</span>
                <small>{[schedule, detail].filter(Boolean).join(' · ')}</small>
              </span>
              {sendPrompt && (
                <button
                  type="button"
                  className="workspace-task-stop"
                  disabled={isCancelling}
                  aria-label={t('workspace.inspector.cron.cancel', { name })}
                  title={t('workspace.inspector.cron.cancel', { name })}
                  onClick={() => void cancel(cron)}
                >
                  <X size={13} />
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {busyNote && <p className="workspace-inspector-note" role="status">{t('workspace.inspector.cron.busy')}</p>}
    </section>
  );
}
