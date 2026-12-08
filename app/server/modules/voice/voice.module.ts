import { appConfigDb } from '@/modules/database/index.js';

import { createVoiceConfigService } from './voice-config.service.js';
import { createVoiceRealtimeHandler } from './voice-realtime-ws.service.js';
import { createVoiceTranscriptionService } from './voice-transcription.service.js';
import { createVoiceRouter } from './voice.routes.js';

const voiceConfigService = createVoiceConfigService(appConfigDb);

const voiceTranscriptionService = createVoiceTranscriptionService({
  getStoredConfig: () => voiceConfigService.getStoredConfig(),
  resolveConfigWithPatch: (patch) => voiceConfigService.resolveConfigWithPatch(patch),
});

/** Express router mounted at `/api/voice` behind `authenticateToken`. */
export const voiceRoutes = createVoiceRouter({
  config: voiceConfigService,
  transcription: voiceTranscriptionService,
});

/** WebSocket connection handler mounted at `/voice-ws`. */
export const handleVoiceConnection = createVoiceRealtimeHandler({
  getStoredConfig: () => voiceConfigService.getStoredConfig(),
});
