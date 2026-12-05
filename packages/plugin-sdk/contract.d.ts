export declare const PLUGIN_API_VERSION: 3;
export declare const PLUGIN_SLOTS: readonly ['tab', 'background', 'overlay', 'settings'];
export declare const HOST_CAPABILITIES: readonly string[];
export declare const PLUGIN_PERMISSIONS: Readonly<Record<string, { readonly risk: 'low' | 'medium' | 'high'; readonly available: boolean }>>;
export declare const PLUGIN_VIEW_SLOTS: readonly [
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
];
export declare const PLUGIN_ACTION_SLOTS: readonly ['sidebar.session.action', 'header.action', 'composer.action', 'message.action'];
export declare const PLUGIN_KEYED_SLOTS: readonly ['tool.view', 'markdown.fence'];
export declare const WHEN_VARIABLES: readonly ['isMobile', 'hasProject', 'hasSession', 'isRunning', 'themeMode', 'locale'];
export declare const THEME_TOKENS: readonly string[];
export declare const THEME_BASES: readonly ['warm', 'light', 'dark'];
export declare const AGENT_HOOK_EVENTS: readonly [
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'UserPromptSubmit',
  'SessionStart',
  'Stop',
  'SubagentStop',
  'PreCompact',
  'Notification',
];
export declare const PLUGIN_AGENT_EVENT_TYPES: readonly [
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
];
