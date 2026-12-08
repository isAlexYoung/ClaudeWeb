import { WebSocket } from 'ws';

import { AppError } from '@/shared/utils.js';

import {
  buildRealtimeTranscriptionUrl,
  buildRestTranscriptionUrl,
  isLoopbackVoiceUrl,
  isVoiceConfigured,
} from './voice-config.service.js';
import type { StoredVoiceConfig, VoiceConfigPatch } from './voice.types.js';

const REST_TIMEOUT_MS = 30_000;
const REALTIME_TEST_TIMEOUT_MS = 8_000;

type TranscribeAudioInput = {
  buffer: Buffer;
  mimeType: string;
  filename: string;
  prompt?: string;
  language?: string;
};

type VoiceTranscriptionDependencies = {
  getStoredConfig: () => StoredVoiceConfig;
  resolveConfigWithPatch: (patch?: VoiceConfigPatch) => StoredVoiceConfig;
  fetchImpl?: typeof fetch;
  createWebSocket?: (url: string, headers: Record<string, string>) => WebSocket;
};

/** Generates a tiny valid 16kHz mono PCM16 WAV (300ms silence) for REST endpoint verification. */
export function buildSilentWavBuffer(durationMs = 300, sampleRate = 16000): Buffer {
  const numSamples = Math.max(1, Math.round((sampleRate * durationMs) / 1000));
  const dataSize = numSamples * 2;
  const buffer = Buffer.alloc(44 + dataSize);

  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16); // PCM chunk size
  buffer.writeUInt16LE(1, 20); // PCM format
  buffer.writeUInt16LE(1, 22); // mono
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28); // byte rate
  buffer.writeUInt16LE(2, 32); // block align
  buffer.writeUInt16LE(16, 34); // bits per sample
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataSize, 40);

  return buffer;
}

/** Extracts a concise human-readable error message from an upstream provider response body. */
function extractUpstreamErrorMessage(rawBody: string, status: number): string {
  const trimmed = rawBody.trim();
  if (trimmed) {
    try {
      const parsed = JSON.parse(trimmed) as {
        error?: { message?: unknown } | string;
        message?: unknown;
        detail?: unknown;
      };
      const candidate =
        typeof parsed.error === 'string'
          ? parsed.error
          : typeof parsed.error?.message === 'string'
            ? parsed.error.message
            : typeof parsed.message === 'string'
              ? parsed.message
              : typeof parsed.detail === 'string'
                ? parsed.detail
                : null;
      if (candidate && candidate.trim()) {
        return candidate.trim().slice(0, 300);
      }
    } catch {
      return trimmed.slice(0, 300);
    }
  }
  return `Upstream voice API returned HTTP ${status}.`;
}

function mapUpstreamStatusCode(status: number): number {
  if (status === 401 || status === 403) return 401;
  if (status === 429) return 429;
  if (status >= 400 && status < 500) return 400;
  return 502;
}

function assertTestableConfig(config: StoredVoiceConfig): void {
  if (!config.baseUrl.trim()) {
    throw new AppError('Voice API base URL is required.', {
      code: 'VOICE_BASE_URL_REQUIRED',
      statusCode: 400,
    });
  }
  if (!config.model.trim()) {
    throw new AppError('Voice transcription model is required.', {
      code: 'VOICE_MODEL_REQUIRED',
      statusCode: 400,
    });
  }
  if (!config.apiKey.trim() && !isLoopbackVoiceUrl(config.baseUrl)) {
    throw new AppError('Voice API key is required.', {
      code: 'VOICE_API_KEY_REQUIRED',
      statusCode: 400,
    });
  }
}

/** Creates REST transcription proxy and provider connectivity test workflows. */
export function createVoiceTranscriptionService(dependencies: VoiceTranscriptionDependencies) {
  const fetchFn = dependencies.fetchImpl ?? fetch;
  const openSocket = dependencies.createWebSocket ?? ((url, headers) => new WebSocket(url, { headers }));

  async function postTranscription(
    config: StoredVoiceConfig,
    input: TranscribeAudioInput,
  ): Promise<string> {
    const url = buildRestTranscriptionUrl(config.baseUrl);
    const formData = new FormData();
    const audioBytes = new Uint8Array(input.buffer.buffer, input.buffer.byteOffset, input.buffer.byteLength);
    const audioBlob = new Blob([audioBytes], { type: input.mimeType || 'audio/wav' });
    formData.append('file', audioBlob, input.filename || 'audio.wav');
    formData.append('model', config.model);
    formData.append('response_format', 'json');

    const language = (input.language ?? config.language).trim();
    if (language) {
      formData.append('language', language);
    }

    const prompt = input.prompt?.trim();
    if (prompt) {
      // Keep continuity context concise so it helps punctuation/terms without overflowing limits.
      formData.append('prompt', prompt.slice(-220));
    }

    const headers: Record<string, string> = {};
    if (config.apiKey.trim()) {
      headers.Authorization = `Bearer ${config.apiKey.trim()}`;
    }

    let response: Response;
    try {
      response = await fetchFn(url, {
        method: 'POST',
        headers,
        body: formData,
        signal: AbortSignal.timeout(REST_TIMEOUT_MS),
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : 'Network error';
      throw new AppError(`Failed to reach voice API: ${detail}`, {
        code: 'VOICE_UPSTREAM_UNREACHABLE',
        statusCode: 502,
      });
    }

    const rawText = await response.text();
    if (!response.ok) {
      throw new AppError(extractUpstreamErrorMessage(rawText, response.status), {
        code: 'VOICE_UPSTREAM_ERROR',
        statusCode: mapUpstreamStatusCode(response.status),
      });
    }

    try {
      const parsed = JSON.parse(rawText) as { text?: unknown };
      return typeof parsed.text === 'string' ? parsed.text.trim() : '';
    } catch {
      return rawText.trim();
    }
  }

  async function testRealtimeConnection(config: StoredVoiceConfig): Promise<void> {
    const url = buildRealtimeTranscriptionUrl(config.baseUrl);
    const headers: Record<string, string> = {};
    if (config.apiKey.trim()) {
      headers.Authorization = `Bearer ${config.apiKey.trim()}`;
    }

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const upstream = openSocket(url, headers);

      const finish = (err?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          if (upstream.readyState === WebSocket.OPEN || upstream.readyState === WebSocket.CONNECTING) {
            upstream.close();
          }
        } catch {
          // ignore close errors during cleanup
        }
        if (err) reject(err);
        else resolve();
      };

      const timer = setTimeout(() => {
        finish(new AppError('Timed out connecting to the Realtime voice endpoint.', {
          code: 'VOICE_REALTIME_TIMEOUT',
          statusCode: 504,
        }));
      }, REALTIME_TEST_TIMEOUT_MS);

      upstream.on('unexpected-response', (_req, res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
        res.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf8');
          const status = res.statusCode ?? 502;
          finish(new AppError(extractUpstreamErrorMessage(body, status), {
            code: 'VOICE_UPSTREAM_ERROR',
            statusCode: mapUpstreamStatusCode(status),
          }));
        });
      });

      upstream.on('error', (error) => {
        finish(new AppError(`Failed to connect to Realtime voice API: ${error.message}`, {
          code: 'VOICE_UPSTREAM_UNREACHABLE',
          statusCode: 502,
        }));
      });

      upstream.on('message', (data) => {
        try {
          const event = JSON.parse(data.toString()) as {
            type?: string;
            error?: { message?: string };
          };
          if (event.type === 'error') {
            finish(new AppError(event.error?.message || 'Realtime voice session error.', {
              code: 'VOICE_UPSTREAM_ERROR',
              statusCode: 400,
            }));
            return;
          }
          if (event.type === 'session.created') {
            upstream.send(JSON.stringify({
              type: 'session.update',
              session: {
                type: 'transcription',
                audio: {
                  input: {
                    format: { type: 'audio/pcm', rate: 24000 },
                    transcription: {
                      model: config.model,
                      ...(config.language ? { language: config.language } : {}),
                    },
                  },
                },
              },
            }));
            return;
          }
          if (event.type === 'transcription_session.created') {
            upstream.send(JSON.stringify({
              type: 'transcription_session.update',
              session: {
                input_audio_format: 'pcm16',
                input_audio_transcription: {
                  model: config.model,
                  ...(config.language ? { language: config.language } : {}),
                },
              },
            }));
            return;
          }
          if (event.type === 'session.updated' || event.type === 'transcription_session.updated') {
            finish();
          }
        } catch {
          // Ignore non-JSON frames during probe.
        }
      });

      upstream.on('close', (code, reason) => {
        if (!settled) {
          const detail = reason.toString().trim();
          finish(new AppError(detail || `Realtime connection closed (code ${code}).`, {
            code: 'VOICE_UPSTREAM_ERROR',
            statusCode: 502,
          }));
        }
      });
    });
  }

  return {
    async transcribeAudioChunk(input: TranscribeAudioInput): Promise<{ text: string }> {
      const config = dependencies.getStoredConfig();
      if (!isVoiceConfigured(config)) {
        throw new AppError('Voice input is not configured.', {
          code: 'VOICE_NOT_CONFIGURED',
          statusCode: 400,
        });
      }
      if (!input.buffer || input.buffer.length === 0) {
        throw new AppError('Audio payload is empty.', {
          code: 'VOICE_EMPTY_AUDIO',
          statusCode: 400,
        });
      }
      const text = await postTranscription(config, input);
      return { text };
    },

    async testConnection(patch?: VoiceConfigPatch): Promise<{ latencyMs: number; mode: StoredVoiceConfig['mode'] }> {
      const config = dependencies.resolveConfigWithPatch(patch);
      assertTestableConfig(config);

      const startedAt = Date.now();
      if (config.mode === 'openai-realtime') {
        await testRealtimeConnection(config);
      } else {
        await postTranscription(config, {
          buffer: buildSilentWavBuffer(300, 16000),
          mimeType: 'audio/wav',
          filename: 'connection-test.wav',
        });
      }
      return {
        latencyMs: Math.max(1, Date.now() - startedAt),
        mode: config.mode,
      };
    },
  };
}
