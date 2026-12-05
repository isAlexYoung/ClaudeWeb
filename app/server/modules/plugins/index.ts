// pluginsRoutes: used by the server entrypoint to mount protected plugin-management endpoints.
export { pluginMediaRoutes, pluginsRoutes, publicAppearanceRoutes } from './plugins.module.js';
// pluginHostApiRoutes: mounted by the server entrypoint at /api/plugin-host for plugin backends (token-authenticated).
export { pluginHostApiRoutes } from './plugins.module.js';
// pluginCliRoutes / writePluginCliToken: `claudeweb plugins …` from this machine, mounted at /api/plugin-cli; the token is written once the server listens.
export { pluginCliRoutes, writePluginCliToken } from './plugins.module.js';
// syncPluginDevWatchers / closePluginDevWatchers: started after boot and stopped on shutdown by the server entrypoint.
export { closePluginDevWatchers, syncPluginDevWatchers } from './plugins.module.js';

// startEnabledPluginServers: used by the server entrypoint to start enabled plugin subprocesses.
export { startEnabledPluginServers } from './plugin-process.service.js';
// stopAllPlugins: used by the server entrypoint to stop plugin subprocesses during shutdown.
export { stopAllPlugins } from './plugin-process.service.js';
// getPluginPort: used by WebSocket setup in the server entrypoint to proxy plugin connections.
export { getPluginPort } from './plugin-process.service.js';
// setPluginHostBaseUrl / hostBaseUrlFromAddress: the entrypoint records where plugin backends reach the host API.
export { hostBaseUrlFromAddress, setPluginHostBaseUrl } from './plugin-process.service.js';
// scanPlugins: used by Backup to record which plugins are installed (names and sources only).
export { scanPlugins } from './plugin-registry.service.js';
