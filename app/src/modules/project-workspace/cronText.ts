import type { TFunction } from 'i18next';

import type { SessionCronSummary } from '@/shared/types';

/**
 * What to call a job. The tools take no name, so it is the wake-up's stated
 * reason, else the prompt's first line — minus a 【label】 the model may have
 * put in front, which is the name it meant.
 */
export function cronDisplayName(cron: Pick<SessionCronSummary, 'reason' | 'prompt' | 'id'>): string {
  if (cron.reason?.trim()) return cron.reason.trim();
  const firstLine = cron.prompt.trim().split('\n', 1)[0]?.trim() ?? '';
  const label = /^【([^】]+)】/.exec(firstLine)?.[1]?.trim();
  return label || firstLine || cron.id;
}

const pad = (value: number) => String(value).padStart(2, '0');

/**
 * The schedule in words for the common shapes — every N minutes or hours,
 * hourly at :M, daily or on weekdays at H:MM — and the expression itself
 * for the rest. A one-shot names its time instead.
 */
export function describeCronSchedule(cron: Pick<SessionCronSummary, 'schedule' | 'recurring' | 'kind'>, t: TFunction): string {
  if (!cron.recurring) {
    return cron.kind === 'wakeup' ? t('workspace.inspector.cron.wakeup') : t('workspace.inspector.cron.once');
  }
  const [minute, hour, day, month, weekday] = cron.schedule.trim().split(/\s+/);
  const restIsAny = day === '*' && month === '*';
  const everyMinutes = /^(?:\*|\d+(?:-59)?)\/(\d+)$/.exec(minute ?? '');
  if (restIsAny && hour === '*' && weekday === '*') {
    if (minute === '*') return t('workspace.inspector.cron.everyMinutes', { count: 1 });
    if (everyMinutes) return t('workspace.inspector.cron.everyMinutes', { count: Number(everyMinutes[1]) });
    if (/^\d+$/.test(minute ?? '')) return t('workspace.inspector.cron.hourlyAt', { minute: pad(Number(minute)) });
  }
  const everyHours = /^(?:\*|\d+)\/(\d+)$/.exec(hour ?? '');
  if (restIsAny && weekday === '*' && /^\d+$/.test(minute ?? '') && everyHours) {
    return t('workspace.inspector.cron.everyHours', { count: Number(everyHours[1]) });
  }
  if (restIsAny && /^\d+$/.test(minute ?? '') && /^\d+$/.test(hour ?? '')) {
    const time = `${Number(hour)}:${pad(Number(minute))}`;
    if (weekday === '*') return t('workspace.inspector.cron.dailyAt', { time });
    if (weekday === '1-5') return t('workspace.inspector.cron.weekdaysAt', { time });
  }
  return cron.schedule;
}
