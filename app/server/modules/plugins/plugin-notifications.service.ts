import { AppError } from '@/shared/utils.js';

import type { PluginLogService } from './plugin-logs.service.js';

/**
 * Notifications a plugin sends (`notifications` permission, `notifications-v1`).
 * They go out through the channels the user turned on in Settings > Notifications
 * (web push, desktop), titled with the plugin's name so the user can tell who sent
 * them. Text is limited and each plugin may send a few per minute.
 */

export const NOTIFICATION_TITLE_MAX = 80;
export const NOTIFICATION_BODY_MAX = 300;
export const NOTIFICATIONS_PER_MINUTE = 10;
const TAG_PATTERN = /^[A-Za-z0-9_.:-]{1,64}$/;
const SESSION_ID_MAX = 200;
const WINDOW_MS = 60_000;

export type PluginNotificationMessage = {
  pluginName: string;
  pluginLabel: string;
  title: string | null;
  message: string;
  sessionId: string | null;
  tag: string | null;
};

type PluginNotificationDependencies = {
  /** Hands the message to the notification module for the app's owner. */
  deliver(userId: number, message: PluginNotificationMessage): void;
  ownerUserId(): number | null;
  /** The name the user sees for the plugin (its display name). */
  pluginLabel(pluginName: string): string;
  logs: PluginLogService;
  now?: () => number;
};

function invalid(message: string): AppError {
  return new AppError(message, { code: 'INVALID_PLUGIN_NOTIFICATION', statusCode: 400 });
}

/** Collapses whitespace so a message cannot fake extra lines or padding. */
function cleanText(value: unknown, field: string, max: number, required: boolean): string | null {
  if (value === undefined || value === null || value === '') {
    if (required) throw invalid(`"${field}" is required`);
    return null;
  }
  if (typeof value !== 'string') throw invalid(`"${field}" must be a string`);
  const text = value.replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!text) {
    if (required) throw invalid(`"${field}" is required`);
    return null;
  }
  if (text.length > max) throw invalid(`"${field}" may be at most ${max} characters`);
  return text;
}

export function createPluginNotificationService(dependencies: PluginNotificationDependencies) {
  const now = dependencies.now ?? Date.now;
  const recent = new Map<string, number[]>();

  return {
    /** Validates and sends one notification; `429 PLUGIN_NOTIFICATION_LIMIT` past the per-minute limit. */
    send(pluginName: string, input: unknown): { sent: true } {
      if (!input || typeof input !== 'object' || Array.isArray(input)) {
        throw invalid('Expected { body, title?, sessionId?, tag? }');
      }
      const raw = input as Record<string, unknown>;
      const message = cleanText(raw.body, 'body', NOTIFICATION_BODY_MAX, true)!;
      const title = cleanText(raw.title, 'title', NOTIFICATION_TITLE_MAX, false);
      let tag: string | null = null;
      if (raw.tag !== undefined && raw.tag !== null) {
        if (typeof raw.tag !== 'string' || !TAG_PATTERN.test(raw.tag)) {
          throw invalid('"tag" must be 1-64 letters, digits, "_", ".", ":" or "-"');
        }
        tag = raw.tag;
      }
      let sessionId: string | null = null;
      if (raw.sessionId !== undefined && raw.sessionId !== null) {
        if (typeof raw.sessionId !== 'string' || !raw.sessionId.trim() || raw.sessionId.length > SESSION_ID_MAX) {
          throw invalid('"sessionId" must be a session id');
        }
        sessionId = raw.sessionId.trim();
      }

      const at = now();
      const sent = (recent.get(pluginName) ?? []).filter((time) => at - time < WINDOW_MS);
      if (sent.length >= NOTIFICATIONS_PER_MINUTE) {
        recent.set(pluginName, sent);
        throw new AppError(`A plugin may send at most ${NOTIFICATIONS_PER_MINUTE} notifications a minute`, {
          code: 'PLUGIN_NOTIFICATION_LIMIT',
          statusCode: 429,
        });
      }
      sent.push(at);
      recent.set(pluginName, sent);

      const userId = dependencies.ownerUserId();
      if (userId === null) {
        throw new AppError('No user account to notify yet', { code: 'PLUGIN_NOTIFICATION_NO_USER', statusCode: 409 });
      }
      dependencies.deliver(userId, {
        pluginName,
        pluginLabel: dependencies.pluginLabel(pluginName),
        title,
        message,
        sessionId,
        tag,
      });
      dependencies.logs.append(pluginName, 'host', `Notification sent: ${title ? `${title} — ` : ''}${message}`, 'info');
      return { sent: true };
    },

    /** Forgets a plugin's send times (uninstall, tests). */
    reset(pluginName?: string): void {
      if (pluginName) recent.delete(pluginName);
      else recent.clear();
    },
  };
}

export type PluginNotificationService = ReturnType<typeof createPluginNotificationService>;
