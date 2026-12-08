export type VoiceProtocolMode = 'openai-rest' | 'openai-realtime';

export type StoredVoiceConfig = {
  enabled: boolean;
  mode: VoiceProtocolMode;
  baseUrl: string;
  apiKey: string;
  model: string;
  language: string;
  vadSilenceMs: number;
};

export type PublicVoiceConfig = {
  enabled: boolean;
  mode: VoiceProtocolMode;
  baseUrl: string;
  model: string;
  language: string;
  vadSilenceMs: number;
  hasApiKey: boolean;
  apiKeyPreview: string;
  configured: boolean;
};

export type VoiceConfigPatch = {
  enabled?: unknown;
  mode?: unknown;
  baseUrl?: unknown;
  apiKey?: unknown;
  clearApiKey?: unknown;
  model?: unknown;
  language?: unknown;
  vadSilenceMs?: unknown;
};
