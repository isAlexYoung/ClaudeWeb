// authRoutes: used by the server entrypoint to mount public authentication endpoints.
export { authRoutes, authenticatePairedCmcp, cmcpAccess, watchCmcpAccess, listCmcpConnectors } from './auth.module.js';

// authenticateToken: used by the server entrypoint to protect authenticated API modules.
export { authenticateToken } from './auth.module.js';
// authenticateWebSocket: used by WebSocket setup to verify connection tokens.
export { authenticateWebSocket } from './auth.module.js';
// loginSessionAlive / trackLoginSessionConnection: used by the server entrypoint's WebSocket setup.
// isMainLoginDevice: used by the ClaudeWeb update routes, which only the main device may use to update.
export { isMainLoginDevice, loginSessionAlive, trackLoginSessionConnection } from './auth.module.js';
// validateApiKey: used by the server entrypoint for optional API-wide key validation.
export { validateApiKey } from './auth.middleware.js';
