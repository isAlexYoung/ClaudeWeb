import { AppError } from '@/shared/utils.js';

import type {
  PublicVoiceConfig,
  StoredVoiceConfig,
  VoiceConfigPatch,
  VoiceProtocolMode,
} from './voice.types.js';

const VOICE_CONFIG_KEY = 'voice_stt_config';
const DEFAULT_REST_BASE_URL = 'https://api.openai.com/v1';
const DEFAULT_REST_MODEL = 'whisper-1';
const DEFAULT_VAD_SILENCE_MS = 700;
const MIN_VAD_SILENCE_MS = 300;
const MAX_VAD_SILENCE_MS = 3000;

export const DEFAULT_VOICE_CONFIG: StoredVoiceConfig = {
  enabled: false,
  mode: 'openai-rest',
  baseUrl: DEFAULT_REST_BASE_URL,
  apiKey: '',
  model: DEFAULT_REST_MODEL,
  language: '',
  vadSilenceMs: DEFAULT_VAD_SILENCE_MS,
};

type ConfigStore = {
  get(key: string): string | null;
  set(key: string, value: string): void;
};

function isValidMode(value: unknown): value is VoiceProtocolMode {
  return value === 'openai-rest' || value === 'openai-realtime';
}

function clampVadSilenceMs(value: unknown, fallback: number): number {
  const num = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  if (!Number.isFinite(num)) {
    return fallback;
  }
  return Math.max(MIN_VAD_SILENCE_MS, Math.min(MAX_VAD_SILENCE_MS, Math.round(num)));
}

/** Validates and normalizes the configured provider base URL. */
export function normalizeVoiceBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) {
    return '';
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new AppError('Invalid voice API base URL.', {
      code: 'VOICE_INVALID_BASE_URL',
      statusCode: 400,
    });
  }

  if (!['http:', 'https:', 'ws:', 'wss:'].includes(parsed.protocol)) {
    throw new AppError('Voice API base URL must use http, https, ws, or wss.', {
      code: 'VOICE_INVALID_BASE_URL',
      statusCode: 400,
    });
  }

  return trimmed;
}

/** Loopback endpoints (e.g. self-hosted faster-whisper) may run without an API key. */
export function isLoopbackVoiceUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

/** Resolves the OpenAI-compatible REST `/audio/transcriptions` URL from a base URL. */
export function buildRestTranscriptionUrl(baseUrl: string): string {
  const normalized = normalizeVoiceBaseUrl(baseUrl);
  if (!normalized) {
    throw new AppError('Voice API base URL is required.', {
      code: 'VOICE_BASE_URL_REQUIRED',
      statusCode: 400,
    });
  }

  const parsed = new URL(normalized);
  if (parsed.protocol === 'ws:') parsed.protocol = 'http:';
  if (parsed.protocol === 'wss:') parsed.protocol = 'https:';

  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  if (!cleanPath.endsWith('/audio/transcriptions')) {
    parsed.pathname = `${cleanPath}/audio/transcriptions`;
  }
  return parsed.toString();
}

/** Resolves the OpenAI Realtime Transcription WebSocket URL from a base URL. */
export function buildRealtimeTranscriptionUrl(baseUrl: string): string {
  const normalized = normalizeVoiceBaseUrl(baseUrl);
  if (!normalized) {
    throw new AppError('Voice API base URL is required.', {
      code: 'VOICE_BASE_URL_REQUIRED',
      statusCode: 400,
    });
  }

  const parsed = new URL(normalized);
  if (parsed.protocol === 'http:') parsed.protocol = 'ws:';
  if (parsed.protocol === 'https:') parsed.protocol = 'wss:';

  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  if (cleanPath.endsWith('/audio/transcriptions')) {
    parsed.pathname = `${cleanPath.slice(0, -'/audio/transcriptions'.length)}/realtime`;
  } else if (!cleanPath.endsWith('/realtime')) {
    parsed.pathname = `${cleanPath}/realtime`;
  }

  if (!parsed.searchParams.has('intent')) {
    parsed.searchParams.set('intent', 'transcription');
  }
  return parsed.toString();
}

/** Produces a safe redacted preview of a saved API key. */
export function maskVoiceApiKey(apiKey: string): string {
  const trimmed = apiKey.trim();
  if (!trimmed) {
    return '';
  }
  if (trimmed.length <= 10) {
    return '••••••';
  }
  return `${trimmed.slice(0, 6)}…${trimmed.slice(-4)}`;
}

/** Whether voice input has all required fields to be invoked from the composer. */
export function isVoiceConfigured(config: StoredVoiceConfig): boolean {
  if (!config.enabled) {
    return false;
  }
  if (!config.baseUrl.trim() || !config.model.trim()) {
    return false;
  }
  return Boolean(config.apiKey.trim()) || isLoopbackVoiceUrl(config.baseUrl);
}

/** Strips the raw API key before sending voice settings to the browser. */
export function toPublicVoiceConfig(config: StoredVoiceConfig): PublicVoiceConfig {
  const hasApiKey = Boolean(config.apiKey.trim());
  return {
    enabled: config.enabled,
    mode: config.mode,
    baseUrl: config.baseUrl,
    model: config.model,
    language: config.language,
    vadSilenceMs: config.vadSilenceMs,
    hasApiKey,
    apiKeyPreview: maskVoiceApiKey(config.apiKey),
    configured: isVoiceConfigured(config),
  };
}

/** Creates the voice configuration service backed by server-only app_config storage. */
export function createVoiceConfigService(store: ConfigStore) {
  function getStoredConfig(): StoredVoiceConfig {
    const raw = store.get(VOICE_CONFIG_KEY);
    if (!raw) {
      return { ...DEFAULT_VOICE_CONFIG };
    }

    try {
      const parsed = JSON.parse(raw) as Partial<StoredVoiceConfig>;
      return {
        enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : DEFAULT_VOICE_CONFIG.enabled,
        mode: isValidMode(parsed.mode) ? parsed.mode : DEFAULT_VOICE_CONFIG.mode,
        baseUrl: typeof parsed.baseUrl === 'string' ? parsed.baseUrl : DEFAULT_VOICE_CONFIG.baseUrl,
        apiKey: typeof parsed.apiKey === 'string' ? parsed.apiKey : DEFAULT_VOICE_CONFIG.apiKey,
        model: typeof parsed.model === 'string' ? parsed.model : DEFAULT_VOICE_CONFIG.model,
        language: typeof parsed.language === 'string' ? parsed.language : DEFAULT_VOICE_CONFIG.language,
        vadSilenceMs: clampVadSilenceMs(parsed.vadSilenceMs, DEFAULT_VOICE_CONFIG.vadSilenceMs),
      };
    } catch {
      return { ...DEFAULT_VOICE_CONFIG };
    }
  }

  function mergeConfigPatch(current: StoredVoiceConfig, patch: VoiceConfigPatch): StoredVoiceConfig {
    const nextEnabled = typeof patch.enabled === 'boolean' ? patch.enabled : current.enabled;
    let nextMode = current.mode;
    if (patch.mode !== undefined) {
      if (!isValidMode(patch.mode)) {
        throw new AppError('Unsupported voice protocol mode.', {
          code: 'VOICE_INVALID_MODE',
          statusCode: 400,
        });
      }
      nextMode = patch.mode;
    }

    const nextBaseUrl = typeof patch.baseUrl === 'string'
      ? normalizeVoiceBaseUrl(patch.baseUrl)
      : current.baseUrl;

    let nextApiKey = current.apiKey;
    if (patch.clearApiKey === true) {
      nextApiKey = '';
    } else if (typeof patch.apiKey === 'string' && patch.apiKey.trim() !== '') {
      nextApiKey = patch.apiKey.trim();
    }

    const nextModel = typeof patch.model === 'string' ? patch.model.trim() : current.model;
    const nextLanguage = typeof patch.language === 'string' ? patch.language.trim() : current.language;
    const nextVadSilenceMs = patch.vadSilenceMs !== undefined
      ? clampVadSilenceMs(patch.vadSilenceMs, current.vadSilenceMs)
      : current.vadSilenceMs;

    return {
      enabled: nextEnabled,
      mode: nextMode,
      baseUrl: nextBaseUrl,
      apiKey: nextApiKey,
      model: nextModel,
      language: nextLanguage,
      vadSilenceMs: nextVadSilenceMs,
    };
  }

  return {
    getStoredConfig,
    getPublicConfig(): PublicVoiceConfig {
      return toPublicVoiceConfig(getStoredConfig());
    },
    resolveConfigWithPatch(patch?: VoiceConfigPatch): StoredVoiceConfig {
      const current = getStoredConfig();
      if (!patch) {
        return current;
      }
      return mergeConfigPatch(current, patch);
    },
    updateConfig(patch: VoiceConfigPatch): PublicVoiceConfig {
      const next = mergeConfigPatch(getStoredConfig(), patch);
      store.set(VOICE_CONFIG_KEY, JSON.stringify(next));
      return toPublicVoiceConfig(next);
    },
  };
}
