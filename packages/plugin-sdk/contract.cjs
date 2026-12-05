'use strict';

/**
 * The host contract this SDK version targets. Keep in sync with
 * app/server/modules/plugins/plugin-contract.ts (a host test compares them).
 */
const PLUGIN_API_VERSION = 3;

const PLUGIN_SLOTS = Object.freeze(['tab', 'background', 'overlay', 'settings']);

const HOST_CAPABILITIES = Object.freeze([
  'slots:tab',
  'slots:background',
  'slots:overlay',
  'slots:settings',
  'media-ticket',
  'rpc-raw-stream',
  'agent-events-v1',
  'public-appearance-v1',
  'style-manager',
  'surface-wallpaper-vars',
  'fonts-v1',
  'host-api-v1',
  'storage-server-v1',
  'permissions-enforced-v1',
  'plugin-logs-v1',
  'dev-mode-v1',
  'slots:inspector.section',
  'slots:sidebar.section',
  'slots:sidebar.session.action',
  'slots:header.action',
  'slots:composer.action',
  'slots:composer.dock',
  'slots:message.action',
  'slots:tool.view',
  'slots:markdown.fence',
  'slots:settings.section',
  'commands-v1',
  'keybindings-v1',
  'i18n-v1',
  'themes-v1',
  'shared-react-18',
  'shared-ui-v2',
  'agent-events-v2',
  'sessions-v1',
  'chat-api-v1',
  'claude-query-v1',
  'claude-plugin-v1',
  'claude-plugin-scope-v1',
  'agent-hooks-v1',
  'agent-tools-v1',
  'config-schema-v1',
  'services-v1',
  'notifications-v1',
  'cron-events-v1',
  'composer-api-v1',
]);

/** Permissions the host enforces. Any other string in `permissions` is informational. */
const PLUGIN_PERMISSIONS = Object.freeze({
  'storage:server': Object.freeze({ risk: 'low', available: true }),
  notifications: Object.freeze({ risk: 'low', available: true }),
  'sessions:read': Object.freeze({ risk: 'medium', available: true }),
  'chat:read': Object.freeze({ risk: 'high', available: true }),
  'chat:write': Object.freeze({ risk: 'high', available: true }),
  'claude:query': Object.freeze({ risk: 'high', available: true }),
  'claude:plugin': Object.freeze({ risk: 'high', available: true }),
  'agent:hooks': Object.freeze({ risk: 'high', available: true }),
  'agent:tools': Object.freeze({ risk: 'high', available: true }),
});

/** Host slots `contributes.views` can place a view in (plugin API v3). */
const PLUGIN_VIEW_SLOTS = Object.freeze([
  'inspector.section',
  'sidebar.section',
  'sidebar.session.action',
  'header.action',
  'composer.action',
  'composer.dock',
  'message.action',
  'tool.view',
  'markdown.fence',
  'settings.section',
]);

/** Slots whose view is a clickable item: the host draws it and calls `views[id].run()`. */
const PLUGIN_ACTION_SLOTS = Object.freeze(['sidebar.session.action', 'header.action', 'composer.action', 'message.action']);

/** Slots that pick one renderer per `key` (a tool name or a code fence language). */
const PLUGIN_KEYED_SLOTS = Object.freeze(['tool.view', 'markdown.fence']);

/** Variables a `when` clause may read. */
const WHEN_VARIABLES = Object.freeze(['isMobile', 'hasProject', 'hasSession', 'isRunning', 'themeMode', 'locale']);

/** Host design tokens `contributes.themes` and `host.theme.override()` may set. */
const THEME_TOKENS = Object.freeze([
  '--background', '--foreground', '--card', '--card-foreground', '--popover', '--popover-foreground',
  '--primary', '--primary-foreground', '--secondary', '--secondary-foreground', '--muted', '--muted-foreground',
  '--accent', '--accent-foreground', '--destructive', '--destructive-foreground', '--border', '--input', '--ring',
  '--radius', '--workspace-sidebar', '--workspace-panel', '--workspace-bubble', '--workspace-hover', '--workspace-line',
]);

const THEME_BASES = Object.freeze(['warm', 'light', 'dark']);

/** Claude Code hook events `agentHooks` may handle; `matcher` applies to the tool events. */
const AGENT_HOOK_EVENTS = Object.freeze([
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'UserPromptSubmit',
  'SessionStart',
  'Stop',
  'SubagentStop',
  'PreCompact',
  'Notification',
]);

/** Event types of `host.events` / the backend event stream (`agent-events-v2`). */
const PLUGIN_AGENT_EVENT_TYPES = Object.freeze([
  'run:started',
  'run:finished',
  'chat:message',
  'chat:delta',
  'chat:error',
  'tool:started',
  'tool:finished',
  'permission:requested',
  'permission:resolved',
  'task:updated',
  'session:created',
  'session:renamed',
  'session:deleted',
  'session:archived',
  'cron:changed',
]);

module.exports = {
  PLUGIN_API_VERSION,
  PLUGIN_SLOTS,
  HOST_CAPABILITIES,
  PLUGIN_PERMISSIONS,
  PLUGIN_VIEW_SLOTS,
  PLUGIN_ACTION_SLOTS,
  PLUGIN_KEYED_SLOTS,
  WHEN_VARIABLES,
  THEME_TOKENS,
  THEME_BASES,
  AGENT_HOOK_EVENTS,
  PLUGIN_AGENT_EVENT_TYPES,
};
