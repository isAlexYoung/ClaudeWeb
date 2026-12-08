import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { describe, it } from 'node:test';

import { WebSocket } from 'ws';

import { createVoiceConfigService } from '@/modules/voice/voice-config.service.js';
import { createVoiceRealtimeHandler } from '@/modules/voice/voice-realtime-ws.service.js';
import {
  buildSilentWavBuffer,
  createVoiceTranscriptionService,
} from '@/modules/voice/voice-transcription.service.js';

function createMemoryStore() {
  const map = new Map<string, string>();
  return {
    get: (key: string) => map.get(key) ?? null,
    set: (key: string, value: string) => { map.set(key, value); },
  };
}

class FakeSocket extends EventEmitter {
  readyState: number = WebSocket.OPEN;
  sent: string[] = [];
  closedWith: { code?: number; reason?: string } | null = null;

  send(data: string) {
    this.sent.push(data);
  }

  close(code?: number, reason?: string) {
    this.readyState = WebSocket.CLOSED;
    this.closedWith = { code, reason };
    this.emit('close', code ?? 1000, Buffer.from(reason ?? ''));
  }
}

describe('voice-transcription & realtime proxy services', () => {
  it('forwards multipart audio to the configured REST endpoint with auth header', async () => {
    const configService = createVoiceConfigService(createMemoryStore());
    configService.updateConfig({
      enabled: true,
      mode: 'openai-rest',
      baseUrl: 'https://api.example.test/v1',
      apiKey: 'sk-test-secret-123456',
      model: 'whisper-1',
      language: 'zh',
    });

    let capturedUrl = '';
    let capturedAuth = '';
    let capturedModel = '';
    let capturedLanguage = '';
    let capturedPrompt = '';

    const service = createVoiceTranscriptionService({
      getStoredConfig: () => configService.getStoredConfig(),
      resolveConfigWithPatch: (patch) => configService.resolveConfigWithPatch(patch),
      fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
        capturedUrl = String(url);
        const headers = init?.headers as Record<string, string>;
        capturedAuth = headers?.Authorization ?? '';
        const form = init?.body as FormData;
        capturedModel = String(form.get('model') ?? '');
        capturedLanguage = String(form.get('language') ?? '');
        capturedPrompt = String(form.get('prompt') ?? '');
        return new Response(JSON.stringify({ text: '你好世界' }), { status: 200 });
      }) as typeof fetch,
    });

    const result = await service.transcribeAudioChunk({
      buffer: buildSilentWavBuffer(200),
      mimeType: 'audio/wav',
      filename: 'chunk.wav',
      prompt: '之前的话',
    });

    assert.equal(result.text, '你好世界');
    assert.equal(capturedUrl, 'https://api.example.test/v1/audio/transcriptions');
    assert.equal(capturedAuth, 'Bearer sk-test-secret-123456');
    assert.equal(capturedModel, 'whisper-1');
    assert.equal(capturedLanguage, 'zh');
    assert.equal(capturedPrompt, '之前的话');
  });

  it('proxies GA OpenAI Realtime session setup, audio append, and live deltas', () => {
    const configService = createVoiceConfigService(createMemoryStore());
    configService.updateConfig({
      enabled: true,
      mode: 'openai-realtime',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-realtime-1234567890',
      model: 'gpt-4o-mini-transcribe',
      language: 'zh',
      vadSilenceMs: 700,
    });

    const upstream = new FakeSocket();
    const client = new FakeSocket();
    let capturedUpstreamUrl = '';
    let capturedHeaders: Record<string, string> = {};

    const handler = createVoiceRealtimeHandler({
      getStoredConfig: () => configService.getStoredConfig(),
      createUpstreamWebSocket: (url, headers) => {
        capturedUpstreamUrl = url;
        capturedHeaders = headers;
        return upstream as unknown as WebSocket;
      },
    });

    handler(client as unknown as WebSocket);

    assert.equal(capturedUpstreamUrl, 'wss://api.openai.com/v1/realtime?intent=transcription');
    assert.equal(capturedHeaders.Authorization, 'Bearer sk-realtime-1234567890');

    // Upstream announces GA session.created -> proxy sends session.update
    upstream.emit('message', Buffer.from(JSON.stringify({ type: 'session.created' })));
    assert.equal(upstream.sent.length, 1);
    const updateMsg = JSON.parse(upstream.sent[0]) as { type: string; session: { type: string } };
    assert.equal(updateMsg.type, 'session.update');
    assert.equal(updateMsg.session.type, 'transcription');

    // Upstream confirms session.updated -> client receives ready
    upstream.emit('message', Buffer.from(JSON.stringify({ type: 'session.updated' })));
    assert.deepEqual(JSON.parse(client.sent[0]), { type: 'ready' });

    // Client sends binary PCM16 -> proxy relays input_audio_buffer.append
    const pcm = Buffer.from([1, 2, 3, 4]);
    client.emit('message', pcm, true);
    const appendMsg = JSON.parse(upstream.sent[1]) as { type: string; audio: string };
    assert.equal(appendMsg.type, 'input_audio_buffer.append');
    assert.equal(appendMsg.audio, pcm.toString('base64'));

    // Upstream streams delta and completed transcript -> client receives normalized frames
    upstream.emit('message', Buffer.from(JSON.stringify({
      type: 'conversation.item.input_audio_transcription.delta',
      item_id: 'item_1',
      delta: '你好',
    })));
    upstream.emit('message', Buffer.from(JSON.stringify({
      type: 'conversation.item.input_audio_transcription.completed',
      item_id: 'item_1',
      transcript: '你好世界',
    })));

    assert.deepEqual(JSON.parse(client.sent[1]), { type: 'delta', itemId: 'item_1', delta: '你好' });
    assert.deepEqual(JSON.parse(client.sent[2]), { type: 'completed', itemId: 'item_1', transcript: '你好世界' });
  });
});
