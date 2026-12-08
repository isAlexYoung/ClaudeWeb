import { useEffect, useState } from 'react';

import { api } from '@/shared/api';
import type { VoiceConfig } from '@/shared/types';

const MICROPHONE_STORAGE_KEY = 'claudeweb.voice.microphoneId';

const DEFAULT_CONFIG: VoiceConfig = {
  enabled: false,
  mode: 'openai-rest',
  baseUrl: 'https://api.openai.com/v1',
  model: 'whisper-1',
  language: '',
  vadSilenceMs: 700,
  hasApiKey: false,
  apiKeyPreview: '',
  configured: false,
};

let cachedConfig: VoiceConfig | null = null;
let inFlightFetch: Promise<VoiceConfig> | null = null;
const configListeners = new Set<(config: VoiceConfig) => void>();

function publishConfig(next: VoiceConfig) {
  cachedConfig = next;
  configListeners.forEach((listener) => listener(next));
}

/** Fetches the server's public voice config once and caches it until updated in Settings. */
export async function loadVoiceConfig(force = false): Promise<VoiceConfig> {
  if (!force && cachedConfig) {
    return cachedConfig;
  }
  if (!force && inFlightFetch) {
    return inFlightFetch;
  }
  const getConfig = api.voice?.getConfig;
  if (!getConfig) {
    cachedConfig = DEFAULT_CONFIG;
    return DEFAULT_CONFIG;
  }

  inFlightFetch = (async () => {
    try {
      const response = await getConfig();
      if (!response.ok) {
        return cachedConfig ?? DEFAULT_CONFIG;
      }
      const payload = await response.json() as { config?: VoiceConfig };
      const resolved = payload.config ?? DEFAULT_CONFIG;
      publishConfig(resolved);
      return resolved;
    } catch {
      return cachedConfig ?? DEFAULT_CONFIG;
    } finally {
      inFlightFetch = null;
    }
  })();

  return inFlightFetch;
}

/** Clears the cached config (intended for tests). */
export function resetVoiceConfigCache(): void {
  cachedConfig = null;
  inFlightFetch = null;
}

/** Reads the user's preferred microphone deviceId for this browser. */
export function readSelectedMicrophoneId(): string {
  if (typeof window === 'undefined') return '';
  try {
    return window.localStorage.getItem(MICROPHONE_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

/** Persists the user's preferred microphone deviceId for this browser. */
export function writeSelectedMicrophoneId(deviceId: string): void {
  if (typeof window === 'undefined') return;
  try {
    if (deviceId) {
      window.localStorage.setItem(MICROPHONE_STORAGE_KEY, deviceId);
    } else {
      window.localStorage.removeItem(MICROPHONE_STORAGE_KEY);
    }
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}

/** Subscribes a composer component to server-side voice configuration changes. */
export function useVoiceConfig(): { config: VoiceConfig; loaded: boolean; refresh: () => Promise<VoiceConfig> } {
  const [config, setConfig] = useState<VoiceConfig>(() => cachedConfig ?? DEFAULT_CONFIG);
  const [loaded, setLoaded] = useState<boolean>(() => cachedConfig !== null);

  useEffect(() => {
    let active = true;
    const onUpdate = (next: VoiceConfig) => {
      if (active) {
        setConfig(next);
        setLoaded(true);
      }
    };
    configListeners.add(onUpdate);

    const onWindowUpdate = (event: Event) => {
      const detail = (event as CustomEvent<VoiceConfig>).detail;
      if (detail) {
        publishConfig(detail);
      }
    };
    window.addEventListener('claudeweb:voice-config-updated', onWindowUpdate);

    void loadVoiceConfig().then((next) => {
      if (active) {
        setConfig(next);
        setLoaded(true);
      }
    });

    return () => {
      active = false;
      configListeners.delete(onUpdate);
      window.removeEventListener('claudeweb:voice-config-updated', onWindowUpdate);
    };
  }, []);

  return {
    config,
    loaded,
    refresh: () => loadVoiceConfig(true),
  };
}
