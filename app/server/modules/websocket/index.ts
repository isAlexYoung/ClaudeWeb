export { WS_OPEN_STATE, connectedClients } from './services/websocket-state.service.js';
export { createWebSocketServer } from './services/websocket-server.service.js';
export { chatRunRegistry } from './services/chat-run-registry.service.js';
// Consumed by the providers module's sessions watcher, which announces the
// sessions it (re)indexed from disk through the same builder the chat gateway
// uses, so both paths put the identical delta on the wire.
export { broadcastSessionUpserted, broadcastSessionUpsertedBatch } from './services/session-upsert-broadcast.service.js';
// runDetachedChatTurn: used by the scheduled-messages module to run a turn
// from a timer, with no socket to stream to or report errors on. Its
// RUN_NOT_STOPPED_ERROR says the run it had to interrupt could not be stopped.
export {
  registerSessionTurnHook,
  registerResearchAdmission,
  runDetachedChatTurn,
  RUN_NOT_STOPPED_ERROR,
  setSessionTurnHook,
} from './services/chat-websocket.service.js';
export type { ProviderRuntimeGateway, SessionTurnHook, SessionTurnHookResult } from './services/chat-websocket.service.js';
