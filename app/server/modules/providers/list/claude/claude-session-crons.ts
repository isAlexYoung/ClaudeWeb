import type { SessionCronSummary } from '@/shared/types.js';

type AnyRecord = Record<string, any>;

/**
 * The tools that schedule or cancel a session's own wake-ups. Their jobs live
 * in the CLI process: they fire only while it is up and idle, and the CLI
 * brings them back from the transcript when the session is resumed.
 */
const CRON_TOOLS = new Set(['CronCreate', 'CronDelete', 'ScheduleWakeup']);

/** The CLI deletes a recurring job this long after it was made. */
const RECURRING_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/** Search horizon for the next match of an expression: a pinned date can be a year out. */
const SEARCH_DAYS = 366 * 2;

type CronFields = {
  minutes: number[];
  hours: number[];
  days: Set<number>;
  months: Set<number>;
  weekdays: Set<number>;
  daysRestricted: boolean;
  weekdaysRestricted: boolean;
};

/** One field of a 5-field expression: `*`, `n`, `a-b`, any of them with `/step`, comma-separated. */
function parseCronField(text: string, min: number, max: number): number[] | null {
  const values = new Set<number>();
  for (const part of text.split(',')) {
    const match = /^(\*|\d+)(?:-(\d+))?(?:\/(\d+))?$/.exec(part.trim());
    if (!match) return null;
    const [, startText, endText, stepText] = match;
    const step = stepText === undefined ? 1 : Number(stepText);
    const start = startText === '*' ? min : Number(startText);
    // `n/step` runs from n to the end of the range, as in Vixie cron.
    const end = startText === '*' ? max : endText !== undefined ? Number(endText) : stepText !== undefined ? max : start;
    if (step < 1 || start < min || end > max || start > end) return null;
    for (let value = start; value <= end; value += step) values.add(value);
  }
  return Array.from(values).sort((a, b) => a - b);
}

function parseCronExpression(expression: string): CronFields | null {
  const parts = expression.trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const minutes = parseCronField(parts[0], 0, 59);
  const hours = parseCronField(parts[1], 0, 23);
  const days = parseCronField(parts[2], 1, 31);
  const months = parseCronField(parts[3], 1, 12);
  const weekdays = parseCronField(parts[4], 0, 7);
  if (!minutes || !hours || !days || !months || !weekdays) return null;
  return {
    minutes,
    hours,
    days: new Set(days),
    months: new Set(months),
    // 7 is another name for Sunday.
    weekdays: new Set(weekdays.map((day) => day % 7)),
    daysRestricted: parts[2] !== '*',
    weekdaysRestricted: parts[4] !== '*',
  };
}

/**
 * The first minute after `after` (epoch ms) that a 5-field cron expression
 * matches, in this server's local time — the time zone the CLI reads it in,
 * since both run on the same machine. Undefined for an expression it cannot
 * read or that matches nothing within two years.
 *
 * Exported for the providers module's tests.
 */
export function nextCronMatch(expression: string, after: number): number | undefined {
  const fields = parseCronExpression(expression);
  if (!fields) return undefined;
  const start = new Date(after);
  start.setSeconds(0, 0);
  start.setMinutes(start.getMinutes() + 1);
  const day = new Date(start);
  day.setHours(0, 0, 0, 0);
  for (let offset = 0; offset < SEARCH_DAYS; offset += 1) {
    if (offset > 0) day.setDate(day.getDate() + 1);
    if (!fields.months.has(day.getMonth() + 1)) continue;
    const dayMatches = fields.days.has(day.getDate());
    const weekdayMatches = fields.weekdays.has(day.getDay());
    // Standard cron: when both are restricted, either one matching is enough.
    const matches = fields.daysRestricted && fields.weekdaysRestricted
      ? dayMatches || weekdayMatches
      : (!fields.daysRestricted || dayMatches) && (!fields.weekdaysRestricted || weekdayMatches);
    if (!matches) continue;
    for (const hour of fields.hours) {
      for (const minute of fields.minutes) {
        const candidate = new Date(day);
        candidate.setHours(hour, minute, 0, 0);
        if (candidate.getTime() >= start.getTime()) return candidate.getTime();
      }
    }
  }
  return undefined;
}

type TrackedCron = {
  id: string;
  schedule: string;
  humanSchedule?: string;
  recurring: boolean;
  prompt: string;
  reason?: string;
  kind: 'cron' | 'wakeup';
  createdAt: number;
  /**
   * The fire time the CLI reported when the job was made. The CLI delays each
   * recurring job by a fixed per-job amount, so the gap between this and the
   * expression's own match is carried forward to later fires.
   */
  reportedNextFireAt?: number;
  jitterMs: number;
  /** A wake-up whose job id the CLI has not reported yet (its tool result carries none). */
  provisional?: boolean;
};

const readNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

const readString = (value: unknown): string | undefined =>
  typeof value === 'string' && value ? value : undefined;

/** A cron prompt as the Stop hook reports it: clipped at 1000 characters with a marker. */
const samePrompt = (full: string, reported: string) => {
  const clipped = reported.replace(/… \[\+\d+ chars\]$/, '');
  return full === reported || (clipped !== reported && full.startsWith(clipped));
};

/**
 * Tracks the cron jobs and wake-ups each live session has scheduled for
 * itself (CronCreate, ScheduleWakeup, /loop), folded from the SDK stream.
 *
 * The tool calls give the details the CLI reports once — its wording of the
 * schedule and the first fire time — and the Stop hook's `session_crons`,
 * sent at the end of every turn, is the authoritative list: it drops jobs that
 * fired for the last time or expired, and brings back the ones the CLI
 * restored on resume. Verified against CLI 2.1.335: CronCreate's result is
 * `{id, humanSchedule, recurring, nextFireAt}`, ScheduleWakeup's is
 * `{scheduledFor, clampedDelaySeconds}` with no id, CronDelete's is `{id}`,
 * and a job fires (as a hidden user prompt and a turn of its own) only while
 * the process's stdin is held open.
 *
 * Exported so the folding can be driven with those message shapes directly;
 * the runtime keeps one instance keyed like `activeSessions`.
 */
export function createSessionCronTracker(now: () => number = Date.now) {
  const sessions = new Map<string, Map<string, TrackedCron>>();
  /** Sessions whose CLI process has ended: their jobs are kept, but nothing fires them. */
  const dormant = new Set<string>();
  const pendingCalls = new Map<string, Map<string, { name: string; input: AnyRecord }>>();

  const snapshot = (sessionKey: string) => JSON.stringify(list(sessionKey));

  const nextFireAt = (cron: TrackedCron, at: number): number | undefined => {
    if (cron.reportedNextFireAt !== undefined && (cron.reportedNextFireAt > at || !cron.recurring)) {
      return cron.reportedNextFireAt;
    }
    if (!cron.recurring) {
      return nextCronMatch(cron.schedule, cron.createdAt - 60_000);
    }
    const match = nextCronMatch(cron.schedule, at - cron.jitterMs);
    return match === undefined ? undefined : match + cron.jitterMs;
  };

  function list(sessionKey: string): SessionCronSummary[] {
    const at = now();
    return Array.from(sessions.get(sessionKey)?.values() ?? []).map((cron) => {
      const summary: SessionCronSummary = {
        id: cron.id,
        schedule: cron.schedule,
        recurring: cron.recurring,
        prompt: cron.prompt,
        kind: cron.kind,
        createdAt: cron.createdAt,
      };
      if (cron.humanSchedule) summary.humanSchedule = cron.humanSchedule;
      if (cron.reason) summary.reason = cron.reason;
      const next = nextFireAt(cron, at);
      if (next !== undefined) summary.nextFireAt = next;
      if (cron.recurring) summary.expiresAt = cron.createdAt + RECURRING_MAX_AGE_MS;
      if (dormant.has(sessionKey)) summary.dormant = true;
      return summary;
    }).filter((cron) => cron.expiresAt === undefined || cron.expiresAt > at);
  }

  const put = (sessionKey: string, cron: TrackedCron) => {
    let crons = sessions.get(sessionKey);
    if (!crons) {
      crons = new Map();
      sessions.set(sessionKey, crons);
    }
    crons.set(cron.id, cron);
  };

  const remove = (sessionKey: string, id: string) => {
    const crons = sessions.get(sessionKey);
    if (!crons) return;
    crons.delete(id);
    if (crons.size === 0) sessions.delete(sessionKey);
  };

  return {
    /** Folds one SDK message in. True when the session's list changed. */
    apply(sessionKey: string, message: AnyRecord | null | undefined): boolean {
      if (!message || message.parent_tool_use_id) return false;
      const content = message.message?.content;
      if (!Array.isArray(content)) return false;
      if (message.type === 'assistant') {
        for (const block of content) {
          if (block?.type === 'tool_use' && typeof block.id === 'string' && CRON_TOOLS.has(block.name)) {
            let calls = pendingCalls.get(sessionKey);
            if (!calls) {
              calls = new Map();
              pendingCalls.set(sessionKey, calls);
            }
            calls.set(block.id, { name: block.name, input: block.input ?? {} });
          }
        }
        return false;
      }
      if (message.type !== 'user') return false;
      const calls = pendingCalls.get(sessionKey);
      if (!calls) return false;
      const before = snapshot(sessionKey);
      const result = (message.tool_use_result ?? message.toolUseResult ?? {}) as AnyRecord;
      for (const block of content) {
        if (block?.type !== 'tool_result') continue;
        const call = calls.get(block.tool_use_id);
        if (!call) continue;
        calls.delete(block.tool_use_id);
        if (block.is_error) continue;
        const at = now();
        if (call.name === 'CronCreate') {
          const id = readString(result.id);
          const schedule = readString(call.input.cron);
          if (!id || !schedule) continue;
          const reported = readNumber(result.nextFireAt);
          const match = nextCronMatch(schedule, at);
          put(sessionKey, {
            id,
            schedule,
            humanSchedule: readString(result.humanSchedule),
            recurring: typeof result.recurring === 'boolean' ? result.recurring : call.input.recurring !== false,
            prompt: readString(call.input.prompt) ?? '',
            kind: 'cron',
            createdAt: at,
            reportedNextFireAt: reported,
            jitterMs: reported !== undefined && match !== undefined ? reported - match : 0,
          });
        } else if (call.name === 'CronDelete') {
          const id = readString(result.id) ?? readString(call.input.id);
          if (id) {
            const crons = sessions.get(sessionKey);
            if (crons?.has(id)) {
              remove(sessionKey, id);
            } else if (crons) {
              // If the user cancelled a provisional wake-up by finding its real
              // id via CronList before a Stop hook reconciled it, drop the
              // sole provisional placeholder so the card does not linger.
              const provisionalWakeups = Array.from(crons.values()).filter((cron) => cron.provisional);
              if (provisionalWakeups.length === 1) {
                remove(sessionKey, provisionalWakeups[0].id);
              }
            }
          }
        } else {
          const scheduledFor = readNumber(result.scheduledFor);
          if (scheduledFor === undefined) continue;
          // A new wake-up replaces the ones still waiting.
          for (const cron of Array.from(sessions.get(sessionKey)?.values() ?? [])) {
            if (cron.kind === 'wakeup') remove(sessionKey, cron.id);
          }
          const date = new Date(scheduledFor);
          put(sessionKey, {
            id: `wakeup:${block.tool_use_id}`,
            schedule: `${date.getMinutes()} ${date.getHours()} ${date.getDate()} ${date.getMonth() + 1} *`,
            recurring: false,
            prompt: readString(call.input.prompt) ?? '',
            reason: readString(call.input.reason),
            kind: 'wakeup',
            createdAt: at,
            reportedNextFireAt: scheduledFor,
            jitterMs: 0,
            provisional: true,
          });
        }
      }
      if (calls.size === 0) pendingCalls.delete(sessionKey);
      return snapshot(sessionKey) !== before;
    },

    /**
     * Replaces the session's list with the one a Stop hook reported, keeping
     * what the tool calls said about each job still on it. True when the
     * list changed.
     */
    reconcile(sessionKey: string, reported: unknown): boolean {
      if (!Array.isArray(reported)) return false;
      const before = snapshot(sessionKey);
      const previous = sessions.get(sessionKey) ?? new Map<string, TrackedCron>();
      const unclaimed = Array.from(previous.values()).filter((cron) => cron.provisional);
      const next = new Map<string, TrackedCron>();
      const at = now();
      const unmatchedEntries: Array<{ id: string; schedule: string; recurring: boolean; prompt: string }> = [];
      for (const entry of reported as AnyRecord[]) {
        const id = readString(entry?.id);
        const schedule = readString(entry?.schedule);
        if (!id || !schedule) continue;
        const prompt = typeof entry.prompt === 'string' ? entry.prompt : '';
        const recurring = entry.recurring !== false;
        let known = previous.get(id);
        if (!known) {
          const index = unclaimed.findIndex((cron) => samePrompt(cron.prompt, prompt));
          if (index >= 0) {
            known = { ...unclaimed[index], provisional: false };
            unclaimed.splice(index, 1);
          }
        }
        if (known) {
          next.set(id, { ...known, id, schedule, recurring });
        } else {
          unmatchedEntries.push({ id, schedule, recurring, prompt });
        }
      }
      // If one provisional wake-up is still unclaimed (e.g. prompt wording was
      // normalized by the CLI) and exactly one new one-shot job appeared, pair
      // them so the real id replaces the synthetic `wakeup:` placeholder.
      const unmatchedOneShots = unmatchedEntries.filter((entry) => !entry.recurring);
      if (unclaimed.length === 1 && unmatchedOneShots.length === 1) {
        const onlyWakeup = unclaimed.pop()!;
        const onlyOneShot = unmatchedOneShots[0];
        next.set(onlyOneShot.id, {
          ...onlyWakeup,
          provisional: false,
          id: onlyOneShot.id,
          schedule: onlyOneShot.schedule,
          recurring: false,
        });
      }
      for (const entry of unmatchedEntries) {
        if (!next.has(entry.id)) {
          next.set(entry.id, {
            id: entry.id,
            schedule: entry.schedule,
            recurring: entry.recurring,
            prompt: entry.prompt,
            kind: 'cron',
            createdAt: at,
            jitterMs: 0,
          });
        }
      }
      if (next.size > 0) sessions.set(sessionKey, next);
      else sessions.delete(sessionKey);
      return snapshot(sessionKey) !== before;
    },

    list,

    has(sessionKey: string): boolean {
      return sessions.has(sessionKey);
    },

    /**
     * Marks whether the session's process is up to fire its jobs. The jobs
     * are kept either way: the CLI restores them when the session resumes.
     * True when that changed what the list says.
     */
    setDormant(sessionKey: string, isDormant: boolean): boolean {
      const had = dormant.has(sessionKey);
      if (isDormant) dormant.add(sessionKey);
      else dormant.delete(sessionKey);
      if (!isDormant) pendingCalls.delete(sessionKey);
      return had !== isDormant && sessions.has(sessionKey);
    },

    /** The soonest fire time across the session's jobs; undefined when none is known. */
    soonestFireAt(sessionKey: string): number | undefined {
      const times = list(sessionKey).map((cron) => cron.nextFireAt).filter((time): time is number => time !== undefined);
      return times.length > 0 ? Math.min(...times) : undefined;
    },

    /** Forgets the session. True when it had anything listed. */
    clear(sessionKey: string): boolean {
      pendingCalls.delete(sessionKey);
      dormant.delete(sessionKey);
      return sessions.delete(sessionKey);
    },

    /** Every session with jobs, for the running-sessions bookkeeping. */
    sessionIds(): string[] {
      return Array.from(sessions.keys());
    },
  };
}

export type SessionCronTracker = ReturnType<typeof createSessionCronTracker>;
