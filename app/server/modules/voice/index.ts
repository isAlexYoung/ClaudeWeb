// voiceRoutes & handleVoiceConnection: mounted by the server entrypoint and WebSocket gateway for voice-to-text.
export { handleVoiceConnection, voiceRoutes } from './voice.module.js';
export type {
  PublicVoiceConfig,
  StoredVoiceConfig,
  VoiceConfigPatch,
  VoiceProtocolMode,
} from './voice.types.js';
