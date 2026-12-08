import { WebSocket, type RawData } from 'ws';

import {
  buildRealtimeTranscriptionUrl,
  isVoiceConfigured,
} from './voice-config.service.js';
import type { StoredVoiceConfig } from './voice.types.js';

const UPSTREAM_CONNECT_TIMEOUT_MS = 12_000;
const STOP_FLUSH_GRACE_MS = 1_600;

type VoiceRealtimeDependencies = {
  getStoredConfig: () => StoredVoiceConfig;
  createUpstreamWebSocket?: (url: string, headers: Record<string, string>) => WebSocket;
};

type UpstreamEvent = {
  type?: string;
  item_id?: string;
  delta?: string;
  transcript?: string;
  error?: { message?: string; code?: string };
};

function safeSendJson(ws: WebSocket, payload: Record<string, unknown>): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function buildGaSessionUpdate(config: StoredVoiceConfig): Record<string, unknown> {
  return {
    type: 'session.update',
    session: {
      type: 'transcription',
      audio: {
        input: {
          format: {
            type: 'audio/pcm',
            rate: 24000,
          },
          transcription: {
            model: config.model,
            ...(config.language ? { language: config.language } : {}),
          },
          noise_reduction: {
            type: 'near_field',
          },
          turn_detection: {
            type: 'server_vad',
            threshold: 0.5,
            prefix_padding_ms: 300,
            silence_duration_ms: config.vadSilenceMs,
          },
        },
      },
    },
  };
}

function buildBetaSessionUpdate(config: StoredVoiceConfig): Record<string, unknown> {
  return {
    type: 'transcription_session.update',
    session: {
      input_audio_format: 'pcm16',
      input_audio_transcription: {
        model: config.model,
        ...(config.language ? { language: config.language } : {}),
      },
      input_audio_noise_reduction: {
        type: 'near_field',
      },
      turn_detection: {
        type: 'server_vad',
        threshold: 0.5,
        prefix_padding_ms: 300,
        silence_duration_ms: config.vadSilenceMs,
      },
    },
  };
}

function rawDataToBuffer(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
}

/**
 * Proxies an authenticated browser WebSocket on `/voice-ws` to the configured
 * OpenAI Realtime Transcription WebSocket so the API key stays server-side.
 */
export function createVoiceRealtimeHandler(dependencies: VoiceRealtimeDependencies) {
  const createUpstream = dependencies.createUpstreamWebSocket
    ?? ((url: string, headers: Record<string, string>) => new WebSocket(url, { headers }));

  return function handleVoiceConnection(clientWs: WebSocket): void {
    const config = dependencies.getStoredConfig();
    if (!isVoiceConfigured(config) || config.mode !== 'openai-realtime') {
      safeSendJson(clientWs, {
        type: 'error',
        code: 'VOICE_NOT_CONFIGURED',
        message: 'Realtime voice transcription is not configured.',
      });
      clientWs.close(1008, 'Voice realtime not configured');
      return;
    }

    let upstreamUrl: string;
    try {
      upstreamUrl = buildRealtimeTranscriptionUrl(config.baseUrl);
    } catch (error) {
      safeSendJson(clientWs, {
        type: 'error',
        code: 'VOICE_INVALID_BASE_URL',
        message: error instanceof Error ? error.message : 'Invalid voice base URL.',
      });
      clientWs.close(1008, 'Invalid voice URL');
      return;
    }

    const headers: Record<string, string> = {};
    if (config.apiKey.trim()) {
      headers.Authorization = `Bearer ${config.apiKey.trim()}`;
    }

    const upstreamWs = createUpstream(upstreamUrl, headers);
    let readySent = false;
    let sessionConfigured = false;
    let stopTimer: ReturnType<typeof setTimeout> | null = null;
    let closed = false;
    const pendingAudioBase64: string[] = [];

    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearTimeout(connectTimer);
      if (stopTimer) {
        clearTimeout(stopTimer);
        stopTimer = null;
      }
      pendingAudioBase64.length = 0;
      if (upstreamWs.readyState === WebSocket.OPEN || upstreamWs.readyState === WebSocket.CONNECTING) {
        try {
          upstreamWs.close();
        } catch {
          // ignore close errors
        }
      }
    };

    const emitReady = () => {
      if (readySent) return;
      readySent = true;
      clearTimeout(connectTimer);
      safeSendJson(clientWs, { type: 'ready' });
      while (pendingAudioBase64.length > 0 && upstreamWs.readyState === WebSocket.OPEN) {
        const chunk = pendingAudioBase64.shift();
        if (chunk) {
          upstreamWs.send(JSON.stringify({ type: 'input_audio_buffer.append', audio: chunk }));
        }
      }
    };

    const connectTimer = setTimeout(() => {
      if (!readySent) {
        safeSendJson(clientWs, {
          type: 'error',
          code: 'VOICE_REALTIME_TIMEOUT',
          message: 'Timed out connecting to the Realtime voice service.',
        });
        cleanup();
        clientWs.close(1011, 'Upstream timeout');
      }
    }, UPSTREAM_CONNECT_TIMEOUT_MS);

    upstreamWs.on('unexpected-response', (_req, res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
      res.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8').trim();
        let message = `Upstream voice API returned HTTP ${res.statusCode ?? 502}.`;
        if (body) {
          try {
            const parsed = JSON.parse(body) as { error?: { message?: string }; message?: string };
            message = parsed.error?.message || parsed.message || body.slice(0, 260);
          } catch {
            message = body.slice(0, 260);
          }
        }
        safeSendJson(clientWs, { type: 'error', code: 'VOICE_UPSTREAM_ERROR', message });
        cleanup();
        clientWs.close(1011, 'Upstream handshake rejected');
      });
    });

    upstreamWs.on('error', (error) => {
      safeSendJson(clientWs, {
        type: 'error',
        code: 'VOICE_UPSTREAM_ERROR',
        message: error.message || 'Realtime voice connection error.',
      });
      cleanup();
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.close(1011, 'Upstream error');
      }
    });

    upstreamWs.on('message', (raw) => {
      let event: UpstreamEvent;
      try {
        event = JSON.parse(rawDataToBuffer(raw).toString('utf8')) as UpstreamEvent;
      } catch {
        return;
      }

      switch (event.type) {
        case 'session.created':
          if (!sessionConfigured) {
            sessionConfigured = true;
            upstreamWs.send(JSON.stringify(buildGaSessionUpdate(config)));
          }
          break;

        case 'transcription_session.created':
          if (!sessionConfigured) {
            sessionConfigured = true;
            upstreamWs.send(JSON.stringify(buildBetaSessionUpdate(config)));
          }
          break;

        case 'session.updated':
        case 'transcription_session.updated':
          emitReady();
          break;

        case 'conversation.item.input_audio_transcription.delta':
          if (typeof event.delta === 'string' && event.delta.length > 0) {
            safeSendJson(clientWs, {
              type: 'delta',
              itemId: event.item_id ?? '',
              delta: event.delta,
            });
          }
          break;

        case 'conversation.item.input_audio_transcription.completed':
          safeSendJson(clientWs, {
            type: 'completed',
            itemId: event.item_id ?? '',
            transcript: typeof event.transcript === 'string' ? event.transcript : '',
          });
          if (stopTimer) {
            clearTimeout(stopTimer);
            stopTimer = null;
            safeSendJson(clientWs, { type: 'stopped' });
            cleanup();
            clientWs.close(1000, 'Stopped');
          }
          break;

        case 'input_audio_buffer.speech_started':
          safeSendJson(clientWs, { type: 'speech_started' });
          break;

        case 'input_audio_buffer.speech_stopped':
          safeSendJson(clientWs, { type: 'speech_stopped' });
          break;

        case 'conversation.item.input_audio_transcription.failed':
        case 'error':
          safeSendJson(clientWs, {
            type: 'error',
            code: event.error?.code || 'VOICE_UPSTREAM_ERROR',
            message: event.error?.message || 'Realtime transcription error.',
          });
          break;

        default:
          break;
      }
    });

    upstreamWs.on('close', (code, reason) => {
      if (closed) return;
      const reasonText = reason.toString().trim();
      if (!readySent) {
        safeSendJson(clientWs, {
          type: 'error',
          code: 'VOICE_UPSTREAM_CLOSED',
          message: reasonText || `Realtime voice connection closed (${code}).`,
        });
      }
      cleanup();
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.close(1000, 'Upstream closed');
      }
    });

    clientWs.on('message', (data, isBinary) => {
      if (closed) return;

      if (isBinary) {
        const base64 = rawDataToBuffer(data).toString('base64');
        if (!base64) return;
        if (readySent && upstreamWs.readyState === WebSocket.OPEN) {
          upstreamWs.send(JSON.stringify({ type: 'input_audio_buffer.append', audio: base64 }));
        } else if (pendingAudioBase64.length < 40) {
          pendingAudioBase64.push(base64);
        }
        return;
      }

      let message: { type?: string; audio?: string };
      try {
        message = JSON.parse(rawDataToBuffer(data).toString('utf8')) as { type?: string; audio?: string };
      } catch {
        return;
      }

      if (message.type === 'audio' && typeof message.audio === 'string' && message.audio) {
        if (readySent && upstreamWs.readyState === WebSocket.OPEN) {
          upstreamWs.send(JSON.stringify({ type: 'input_audio_buffer.append', audio: message.audio }));
        } else if (pendingAudioBase64.length < 40) {
          pendingAudioBase64.push(message.audio);
        }
        return;
      }

      if (message.type === 'commit' && upstreamWs.readyState === WebSocket.OPEN) {
        upstreamWs.send(JSON.stringify({ type: 'input_audio_buffer.commit' }));
        return;
      }

      if (message.type === 'stop') {
        if (upstreamWs.readyState === WebSocket.OPEN) {
          upstreamWs.send(JSON.stringify({ type: 'input_audio_buffer.commit' }));
          stopTimer = setTimeout(() => {
            safeSendJson(clientWs, { type: 'stopped' });
            cleanup();
            if (clientWs.readyState === WebSocket.OPEN) {
              clientWs.close(1000, 'Stopped');
            }
          }, STOP_FLUSH_GRACE_MS);
        } else {
          cleanup();
          clientWs.close(1000, 'Stopped');
        }
      }
    });

    clientWs.on('close', cleanup);
    clientWs.on('error', cleanup);
  };
}
