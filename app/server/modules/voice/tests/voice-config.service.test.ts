import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  buildRealtimeTranscriptionUrl,
  buildRestTranscriptionUrl,
  createVoiceConfigService,
  maskVoiceApiKey,
} from '@/modules/voice/voice-config.service.js';

function createMemoryStore() {
  const map = new Map<string, string>();
  return {
    get: (key: string) => map.get(key) ?? null,
    set: (key: string, value: string) => { map.set(key, value); },
  };
}

describe('voice-config.service', () => {
  it('returns unconfigured defaults initially and never leaks raw keys', () => {
    const service = createVoiceConfigService(createMemoryStore());
    const initial = service.getPublicConfig();

    assert.equal(initial.enabled, false);
    assert.equal(initial.mode, 'openai-rest');
    assert.equal(initial.configured, false);
    assert.equal(initial.hasApiKey, false);
    assert.equal(initial.apiKeyPreview, '');
  });

  it('persists settings, preserves existing apiKey when omitted, and clears on explicit flag', () => {
    const service = createVoiceConfigService(createMemoryStore());

    const saved = service.updateConfig({
      enabled: true,
      mode: 'openai-rest',
      baseUrl: 'https://api.groq.com/openai/v1/',
      apiKey: 'gsk_1234567890abcdef',
      model: 'whisper-large-v3-turbo',
      language: 'zh',
      vadSilenceMs: 650,
    });

    assert.equal(saved.configured, true);
    assert.equal(saved.baseUrl, 'https://api.groq.com/openai/v1');
    assert.equal(saved.hasApiKey, true);
    assert.equal(saved.apiKeyPreview, maskVoiceApiKey('gsk_1234567890abcdef'));
    assert.equal('apiKey' in saved, false);

    // Updating another field without sending apiKey preserves the stored secret.
    const updated = service.updateConfig({ model: 'whisper-large-v3' });
    assert.equal(updated.hasApiKey, true);
    assert.equal(service.getStoredConfig().apiKey, 'gsk_1234567890abcdef');

    // Clearing the key marks remote providers unconfigured.
    const cleared = service.updateConfig({ clearApiKey: true });
    assert.equal(cleared.hasApiKey, false);
    assert.equal(cleared.configured, false);
  });

  it('allows keyless self-hosted loopback endpoints to be configured', () => {
    const service = createVoiceConfigService(createMemoryStore());
    const saved = service.updateConfig({
      enabled: true,
      mode: 'openai-rest',
      baseUrl: 'http://127.0.0.1:8000/v1',
      model: 'Systran/faster-whisper-small',
    });

    assert.equal(saved.hasApiKey, false);
    assert.equal(saved.configured, true);
  });

  it('builds REST and Realtime endpoint URLs cleanly', () => {
    assert.equal(
      buildRestTranscriptionUrl('https://api.openai.com/v1'),
      'https://api.openai.com/v1/audio/transcriptions',
    );
    assert.equal(
      buildRestTranscriptionUrl('https://api.groq.com/openai/v1/audio/transcriptions'),
      'https://api.groq.com/openai/v1/audio/transcriptions',
    );
    assert.equal(
      buildRealtimeTranscriptionUrl('https://api.openai.com/v1'),
      'wss://api.openai.com/v1/realtime?intent=transcription',
    );
    assert.equal(
      buildRealtimeTranscriptionUrl('http://localhost:8000/v1/audio/transcriptions'),
      'ws://localhost:8000/v1/realtime?intent=transcription',
    );
  });
});
