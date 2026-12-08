import { useCallback, useEffect, useRef, useState } from 'react';

import {
  computeRms,
  downsampleFloat32,
  encodeWavPcm16,
  float32ToInt16,
  joinTranscriptSegments,
  mergeTranscriptText,
} from '@/modules/chat/voice/pcmEncoder';
import {
  readSelectedMicrophoneId,
  useVoiceConfig,
} from '@/modules/chat/voice/voiceConfigStore';
import { api, readApiErrorMessage, voiceSocketUrl } from '@/shared/api';

export type VoiceSessionStatus = 'idle' | 'connecting' | 'listening' | 'transcribing';
export type VoiceSessionIntent = 'dictation' | 'handsfree';

export type VoiceNotice =
  | { kind: 'not-configured' }
  | { kind: 'no-microphone' }
  | { kind: 'permission-denied' }
  | { kind: 'insecure-context' }
  | { kind: 'error'; message: string };

type UseVoiceInputOptions = {
  /** Current composer text when voice starts; preserved on Cancel and prefixed to spoken text. */
  currentInput: string;
  /** Writes live or finalized text directly into the composer. */
  onTextChange: (nextText: string) => void;
  /** Triggered automatically when hands-free mode finishes an utterance. */
  onAutoSend?: (finalText: string) => void;
  /** Optional selected microphone deviceId override. */
  selectedDeviceId?: string;
};

const VAD_RMS_THRESHOLD = 0.015;
const REST_TARGET_SAMPLE_RATE = 16000;
const REALTIME_TARGET_SAMPLE_RATE = 24000;
const REST_MAX_SEGMENT_MS = 12_000;
const REST_MIN_SPEECH_MS = 180;
const REST_PREROLL_CHUNKS = 4;
const REALTIME_FLUSH_SAMPLES = 2400; // 100ms at 24kHz
const HANDSFREE_IDLE_TIMEOUT_MS = 15_000;
const REALTIME_HANDSFREE_SETTLE_MS = 650;

const PCM_CAPTURE_WORKLET = `
class PcmCaptureProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (channel && channel.length > 0) {
      this.port.postMessage(new Float32Array(channel));
    }
    return true;
  }
}
registerProcessor('cw-pcm-capture-processor', PcmCaptureProcessor);
`;

type AudioCaptureHandle = {
  sampleRate: number;
  stop: () => void;
};

async function startPcmCapture(
  stream: MediaStream,
  onSamples: (samples: Float32Array, sampleRate: number) => void,
): Promise<AudioCaptureHandle> {
  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) {
    throw new Error('Web Audio API is not supported in this browser.');
  }

  const context = new AudioCtx();
  if (context.state === 'suspended') {
    await context.resume().catch(() => undefined);
  }
  const source = context.createMediaStreamSource(stream);
  const sampleRate = context.sampleRate || 48000;

  let stopNode: () => void;
  let blobUrl: string | null = null;

  try {
    if (!context.audioWorklet || typeof AudioWorkletNode === 'undefined') {
      throw new Error('AudioWorklet unavailable');
    }
    blobUrl = URL.createObjectURL(new Blob([PCM_CAPTURE_WORKLET], { type: 'application/javascript' }));
    await context.audioWorklet.addModule(blobUrl);
    URL.revokeObjectURL(blobUrl);
    blobUrl = null;

    const workletNode = new AudioWorkletNode(context, 'cw-pcm-capture-processor');
    const silentGain = context.createGain();
    silentGain.gain.value = 0;

    workletNode.port.onmessage = (event: MessageEvent<Float32Array>) => {
      if (event.data && event.data.length > 0) {
        onSamples(event.data, sampleRate);
      }
    };

    source.connect(workletNode);
    workletNode.connect(silentGain);
    silentGain.connect(context.destination);

    stopNode = () => {
      workletNode.port.onmessage = null;
      try {
        source.disconnect();
        workletNode.disconnect();
        silentGain.disconnect();
      } catch {
        // Ignore already-disconnected nodes.
      }
    };
  } catch {
    if (blobUrl) {
      URL.revokeObjectURL(blobUrl);
      blobUrl = null;
    }
    const processor = context.createScriptProcessor(4096, 1, 1);
    const silentGain = context.createGain();
    silentGain.gain.value = 0;
    processor.onaudioprocess = (event) => {
      const channel = event.inputBuffer.getChannelData(0);
      if (channel && channel.length > 0) {
        onSamples(new Float32Array(channel), sampleRate);
      }
    };
    source.connect(processor);
    processor.connect(silentGain);
    silentGain.connect(context.destination);

    stopNode = () => {
      processor.onaudioprocess = null;
      try {
        source.disconnect();
        processor.disconnect();
        silentGain.disconnect();
      } catch {
        // Ignore already-disconnected nodes.
      }
    };
  }

  return {
    sampleRate,
    stop: () => {
      stopNode();
      void context.close().catch(() => undefined);
    },
  };
}

function classifyMediaError(error: unknown): VoiceNotice {
  if (error instanceof DOMException) {
    if (error.name === 'NotFoundError' || error.name === 'DevicesNotFoundError') {
      return { kind: 'no-microphone' };
    }
    if (error.name === 'NotAllowedError' || error.name === 'PermissionDeniedError' || error.name === 'SecurityError') {
      return { kind: 'permission-denied' };
    }
  }
  const message = error instanceof Error ? error.message : 'Unable to access microphone.';
  return { kind: 'error', message };
}

/**
 * Drives live voice-to-text dictation and hands-free voice auto-send across both
 * OpenAI-compatible REST (VAD incremental chunking) and OpenAI Realtime WebSocket.
 */
export function useVoiceInput({
  currentInput,
  onTextChange,
  onAutoSend,
  selectedDeviceId,
}: UseVoiceInputOptions) {
  const { config, refresh } = useVoiceConfig();
  const [status, setStatus] = useState<VoiceSessionStatus>('idle');
  const [intent, setIntent] = useState<VoiceSessionIntent>('dictation');
  const [notice, setNotice] = useState<VoiceNotice | null>(null);
  const [audioLevel, setAudioLevel] = useState(0);

  const statusRef = useRef<VoiceSessionStatus>('idle');
  const intentRef = useRef<VoiceSessionIntent>('dictation');
  const currentInputRef = useRef(currentInput);
  const onTextChangeRef = useRef(onTextChange);
  const onAutoSendRef = useRef(onAutoSend);
  useEffect(() => {
    currentInputRef.current = currentInput;
    onTextChangeRef.current = onTextChange;
    onAutoSendRef.current = onAutoSend;
  }, [currentInput, onTextChange, onAutoSend]);

  // Per-session mutable runtime handles.
  const sessionTokenRef = useRef(0);
  const baseTextRef = useRef('');
  const committedTextRef = useRef('');
  const streamRef = useRef<MediaStream | null>(null);
  const captureRef = useRef<AudioCaptureHandle | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const restQueueRef = useRef<Promise<void>>(Promise.resolve());
  const restFlushRef = useRef<(() => void) | null>(null);
  const idleTimerRef = useRef<number | null>(null);
  const autoSendTimerRef = useRef<number | null>(null);

  const setVoiceStatus = useCallback((next: VoiceSessionStatus) => {
    statusRef.current = next;
    setStatus(next);
  }, []);

  const clearTimers = useCallback(() => {
    if (idleTimerRef.current !== null) {
      window.clearTimeout(idleTimerRef.current);
      idleTimerRef.current = null;
    }
    if (autoSendTimerRef.current !== null) {
      window.clearTimeout(autoSendTimerRef.current);
      autoSendTimerRef.current = null;
    }
  }, []);

  const releaseMedia = useCallback(() => {
    captureRef.current?.stop();
    captureRef.current = null;
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    setAudioLevel(0);
  }, []);

  const teardownAll = useCallback(() => {
    sessionTokenRef.current += 1;
    clearTimers();
    restFlushRef.current = null;
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    if (wsRef.current) {
      try {
        wsRef.current.onopen = null;
        wsRef.current.onmessage = null;
        wsRef.current.onerror = null;
        wsRef.current.onclose = null;
        if (wsRef.current.readyState === WebSocket.OPEN || wsRef.current.readyState === WebSocket.CONNECTING) {
          wsRef.current.close();
        }
      } catch {
        // Ignore close errors.
      }
      wsRef.current = null;
    }
    releaseMedia();
    setVoiceStatus('idle');
  }, [clearTimers, releaseMedia, setVoiceStatus]);

  useEffect(() => () => {
    teardownAll();
  }, [teardownAll]);

  const dismissNotice = useCallback(() => {
    setNotice(null);
  }, []);

  const cancelVoice = useCallback(() => {
    const restoreText = baseTextRef.current;
    const wasActive = statusRef.current !== 'idle';
    teardownAll();
    if (wasActive) {
      onTextChangeRef.current(restoreText);
    }
  }, [teardownAll]);

  const stopVoice = useCallback(async () => {
    if (statusRef.current === 'idle') return;
    const activeToken = sessionTokenRef.current;
    clearTimers();

    if (wsRef.current) {
      const ws = wsRef.current;
      releaseMedia();
      setVoiceStatus('transcribing');
      if (ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(JSON.stringify({ type: 'stop' }));
        } catch {
          teardownAll();
          return;
        }
        await new Promise<void>((resolve) => {
          const timeout = window.setTimeout(resolve, 1800);
          const prevClose = ws.onclose;
          ws.onclose = (event) => {
            window.clearTimeout(timeout);
            prevClose?.call(ws, event);
            resolve();
          };
        });
      }
      if (sessionTokenRef.current === activeToken) {
        teardownAll();
      }
      return;
    }

    // REST VAD mode: flush any remaining speech buffer and wait for queued chunks.
    const flushRemaining = restFlushRef.current;
    restFlushRef.current = null;
    releaseMedia();
    setVoiceStatus('transcribing');
    flushRemaining?.();
    try {
      await restQueueRef.current;
    } catch {
      // Errors are surfaced via notice inside the queue worker.
    }
    if (sessionTokenRef.current === activeToken) {
      teardownAll();
    }
  }, [clearTimers, releaseMedia, setVoiceStatus, teardownAll]);

  const acquireMicrophone = useCallback(async (preferredId: string): Promise<MediaStream> => {
    if (typeof window !== 'undefined' && !window.isSecureContext) {
      throw Object.assign(new Error('HTTPS required'), { voiceNotice: { kind: 'insecure-context' } as VoiceNotice });
    }
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      throw Object.assign(new Error('No microphone API'), { voiceNotice: { kind: 'no-microphone' } as VoiceNotice });
    }

    // Quick check: if enumerateDevices explicitly returns zero audio inputs, show "No microphone found".
    if (navigator.mediaDevices.enumerateDevices) {
      const list = await navigator.mediaDevices.enumerateDevices();
      const hasAudioInput = list.some((device) => device.kind === 'audioinput');
      if (!hasAudioInput) {
        throw Object.assign(new Error('No microphone found'), { voiceNotice: { kind: 'no-microphone' } as VoiceNotice });
      }
    }

    const baseAudioConstraints: MediaTrackConstraints = {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    };

    try {
      return await navigator.mediaDevices.getUserMedia({
        audio: preferredId
          ? { ...baseAudioConstraints, deviceId: { exact: preferredId } }
          : baseAudioConstraints,
      });
    } catch (error) {
      // Fallback to default device if the saved device was unplugged.
      if (preferredId && error instanceof DOMException && (error.name === 'OverconstrainedError' || error.name === 'NotFoundError')) {
        return navigator.mediaDevices.getUserMedia({ audio: baseAudioConstraints });
      }
      throw error;
    }
  }, []);

  const startVoice = useCallback(async (nextIntent: VoiceSessionIntent) => {
    if (statusRef.current !== 'idle') {
      if (intentRef.current === nextIntent) {
        await stopVoice();
        return;
      }
      teardownAll();
    }

    setNotice(null);
    intentRef.current = nextIntent;
    setIntent(nextIntent);

    // Ensure we evaluate against the latest server config before refusing.
    const latestConfig = config.configured ? config : await refresh();
    if (!latestConfig.configured) {
      setNotice({ kind: 'not-configured' });
      return;
    }

    const token = sessionTokenRef.current + 1;
    sessionTokenRef.current = token;
    baseTextRef.current = currentInputRef.current;
    committedTextRef.current = '';
    setVoiceStatus('connecting');

    const deviceId = selectedDeviceId ?? readSelectedMicrophoneId();
    let stream: MediaStream;
    try {
      stream = await acquireMicrophone(deviceId);
    } catch (error) {
      if (sessionTokenRef.current !== token) return;
      setVoiceStatus('idle');
      const attached = (error as { voiceNotice?: VoiceNotice })?.voiceNotice;
      setNotice(attached ?? classifyMediaError(error));
      return;
    }

    if (sessionTokenRef.current !== token) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    streamRef.current = stream;

    const triggerHandsfreeAutoSend = (finalText: string) => {
      if (sessionTokenRef.current !== token) return;
      const trimmed = finalText.trim();
      teardownAll();
      if (trimmed) {
        onAutoSendRef.current?.(trimmed);
      }
    };

    // ─── Mode A: OpenAI Realtime WebSocket (true word-by-word streaming) ───
    if (latestConfig.mode === 'openai-realtime') {
      const wsUrl = voiceSocketUrl();
      if (!wsUrl) {
        teardownAll();
        setNotice({ kind: 'error', message: 'Authentication token is missing.' });
        return;
      }

      const ws = new WebSocket(wsUrl);
      ws.binaryType = 'arraybuffer';
      wsRef.current = ws;

      const completedOrder: string[] = [];
      const completedMap = new Map<string, string>();
      const deltaMap = new Map<string, string>();
      let pendingInt16: Int16Array[] = [];
      let pendingSamples = 0;
      let isSocketReady = false;

      const renderRealtimeText = (): string => {
        let committed = '';
        for (const id of completedOrder) {
          const piece = completedMap.get(id);
          if (piece) committed = joinTranscriptSegments(committed, piece);
        }
        let interim = '';
        for (const [id, piece] of deltaMap.entries()) {
          if (!completedMap.has(id) && piece.trim()) {
            interim = joinTranscriptSegments(interim, piece);
          }
        }
        committedTextRef.current = committed;
        const merged = mergeTranscriptText(baseTextRef.current, committed, interim);
        onTextChangeRef.current(merged);
        return merged;
      };

      const flushPendingPcm = () => {
        if (!isSocketReady || ws.readyState !== WebSocket.OPEN || pendingSamples === 0) return;
        const combined = new Int16Array(pendingSamples);
        let offset = 0;
        for (const chunk of pendingInt16) {
          combined.set(chunk, offset);
          offset += chunk.length;
        }
        pendingInt16 = [];
        pendingSamples = 0;
        ws.send(combined.buffer);
      };

      const scheduleIdleWatchdog = () => {
        if (nextIntent !== 'handsfree') return;
        if (idleTimerRef.current !== null) window.clearTimeout(idleTimerRef.current);
        idleTimerRef.current = window.setTimeout(() => {
          if (sessionTokenRef.current === token && !committedTextRef.current.trim()) {
            teardownAll();
          }
        }, HANDSFREE_IDLE_TIMEOUT_MS);
      };

      ws.onmessage = (event) => {
        if (sessionTokenRef.current !== token || typeof event.data !== 'string') return;
        let frame: { type?: string; itemId?: string; delta?: string; transcript?: string; message?: string };
        try {
          frame = JSON.parse(event.data);
        } catch {
          return;
        }

        switch (frame.type) {
          case 'ready':
            isSocketReady = true;
            setVoiceStatus('listening');
            flushPendingPcm();
            scheduleIdleWatchdog();
            break;

          case 'speech_started':
            if (autoSendTimerRef.current !== null) {
              window.clearTimeout(autoSendTimerRef.current);
              autoSendTimerRef.current = null;
            }
            if (idleTimerRef.current !== null) {
              window.clearTimeout(idleTimerRef.current);
              idleTimerRef.current = null;
            }
            break;

          case 'delta': {
            const id = frame.itemId || '__live__';
            if (!completedOrder.includes(id)) completedOrder.push(id);
            deltaMap.set(id, (deltaMap.get(id) ?? '') + (frame.delta ?? ''));
            renderRealtimeText();
            break;
          }

          case 'completed': {
            const id = frame.itemId || `item_${completedOrder.length}`;
            if (!completedOrder.includes(id)) completedOrder.push(id);
            deltaMap.delete(id);
            completedMap.set(id, (frame.transcript ?? '').trim());
            const fullText = renderRealtimeText();

            if (nextIntent === 'handsfree' && fullText.trim()) {
              if (autoSendTimerRef.current !== null) window.clearTimeout(autoSendTimerRef.current);
              autoSendTimerRef.current = window.setTimeout(() => {
                triggerHandsfreeAutoSend(fullText);
              }, REALTIME_HANDSFREE_SETTLE_MS);
            }
            break;
          }

          case 'stopped':
            teardownAll();
            break;

          case 'error':
            teardownAll();
            setNotice({ kind: 'error', message: frame.message || 'Voice transcription error.' });
            break;

          default:
            break;
        }
      };

      ws.onerror = () => {
        if (sessionTokenRef.current !== token) return;
        teardownAll();
        setNotice({ kind: 'error', message: 'Failed to connect to realtime voice service.' });
      };

      ws.onclose = () => {
        if (sessionTokenRef.current !== token) return;
        teardownAll();
      };

      try {
        captureRef.current = await startPcmCapture(stream, (samples, inputRate) => {
          if (sessionTokenRef.current !== token) return;
          const rms = computeRms(samples);
          setAudioLevel(Math.min(1, rms * 5.2));

          const resampled = downsampleFloat32(samples, inputRate, REALTIME_TARGET_SAMPLE_RATE);
          const int16 = float32ToInt16(resampled);
          pendingInt16.push(int16);
          pendingSamples += int16.length;

          if (pendingSamples >= REALTIME_FLUSH_SAMPLES) {
            flushPendingPcm();
          }
        });
      } catch (error) {
        if (sessionTokenRef.current !== token) return;
        teardownAll();
        setNotice(classifyMediaError(error));
      }
      return;
    }

    // ─── Mode B: OpenAI-Compatible REST with Client-Side VAD Incremental Streaming ───
    const abortController = new AbortController();
    abortControllerRef.current = abortController;
    restQueueRef.current = Promise.resolve();

    const silenceTriggerMs = Math.max(300, Math.min(3000, latestConfig.vadSilenceMs || 700));
    const handsfreeAutoSendSilenceMs = Math.max(silenceTriggerMs + 550, 1250);

    const preroll: Int16Array[] = [];
    let speechChunks: Int16Array[] = [];
    let speechDurationMs = 0;
    let silenceDurationMs = 0;
    let inSpeech = false;
    let hasSpoken = false;
    let pendingUploads = 0;
    let handsfreeSendPending = false;

    const enqueueSegmentUpload = (chunks: Int16Array[]) => {
      if (chunks.length === 0) return;
      const wavBlob = encodeWavPcm16(chunks, REST_TARGET_SAMPLE_RATE);
      pendingUploads += 1;

      restQueueRef.current = restQueueRef.current.then(async () => {
        try {
          if (sessionTokenRef.current !== token || abortController.signal.aborted) return;
          const response = await api.voice.transcribe(wavBlob, {
            filename: 'speech.wav',
            prompt: committedTextRef.current.slice(-200) || undefined,
            language: latestConfig.language || undefined,
            signal: abortController.signal,
          });
          const payload = await response.json() as { text?: string; error?: unknown; message?: unknown };
          if (sessionTokenRef.current !== token || abortController.signal.aborted) return;

          if (!response.ok) {
            const errMsg = readApiErrorMessage(payload) || `Voice transcription failed (${response.status})`;
            teardownAll();
            setNotice({ kind: 'error', message: errMsg });
            return;
          }

          const piece = typeof payload.text === 'string' ? payload.text.trim() : '';
          if (piece) {
            committedTextRef.current = joinTranscriptSegments(committedTextRef.current, piece);
            const merged = mergeTranscriptText(baseTextRef.current, committedTextRef.current);
            onTextChangeRef.current(merged);
          }
        } catch (error) {
          if (abortController.signal.aborted || sessionTokenRef.current !== token) return;
          teardownAll();
          setNotice({
            kind: 'error',
            message: error instanceof Error ? error.message : 'Voice transcription request failed.',
          });
        } finally {
          pendingUploads = Math.max(0, pendingUploads - 1);
          if (
            nextIntent === 'handsfree'
            && handsfreeSendPending
            && pendingUploads === 0
            && sessionTokenRef.current === token
          ) {
            const finalText = mergeTranscriptText(baseTextRef.current, committedTextRef.current);
            if (finalText.trim()) {
              triggerHandsfreeAutoSend(finalText);
            } else {
              handsfreeSendPending = false;
            }
          }
        }
      });
    };

    const flushSpeechBuffer = () => {
      if (speechChunks.length > 0 && speechDurationMs >= REST_MIN_SPEECH_MS) {
        enqueueSegmentUpload(speechChunks);
      }
      speechChunks = [];
      speechDurationMs = 0;
      inSpeech = false;
    };

    restFlushRef.current = flushSpeechBuffer;

    if (nextIntent === 'handsfree') {
      idleTimerRef.current = window.setTimeout(() => {
        if (sessionTokenRef.current === token && !hasSpoken) {
          teardownAll();
        }
      }, HANDSFREE_IDLE_TIMEOUT_MS);
    }

    try {
      captureRef.current = await startPcmCapture(stream, (samples, inputRate) => {
        if (sessionTokenRef.current !== token) return;
        const rms = computeRms(samples);
        setAudioLevel(Math.min(1, rms * 5.2));

        const chunkMs = (samples.length / inputRate) * 1000;
        const resampled = downsampleFloat32(samples, inputRate, REST_TARGET_SAMPLE_RATE);
        const int16 = float32ToInt16(resampled);

        if (rms >= VAD_RMS_THRESHOLD) {
          if (!inSpeech) {
            inSpeech = true;
            hasSpoken = true;
            handsfreeSendPending = false;
            if (idleTimerRef.current !== null) {
              window.clearTimeout(idleTimerRef.current);
              idleTimerRef.current = null;
            }
            speechChunks = [...preroll, int16];
            speechDurationMs = chunkMs * (preroll.length + 1);
          } else {
            speechChunks.push(int16);
            speechDurationMs += chunkMs;
          }
          silenceDurationMs = 0;

          if (speechDurationMs >= REST_MAX_SEGMENT_MS) {
            flushSpeechBuffer();
          }
        } else {
          if (inSpeech) {
            speechChunks.push(int16);
            speechDurationMs += chunkMs;
            silenceDurationMs += chunkMs;
            if (silenceDurationMs >= silenceTriggerMs) {
              flushSpeechBuffer();
            }
          } else {
            preroll.push(int16);
            if (preroll.length > REST_PREROLL_CHUNKS) {
              preroll.shift();
            }
            if (nextIntent === 'handsfree' && hasSpoken) {
              silenceDurationMs += chunkMs;
              if (silenceDurationMs >= handsfreeAutoSendSilenceMs && !handsfreeSendPending) {
                handsfreeSendPending = true;
                if (pendingUploads === 0) {
                  const finalText = mergeTranscriptText(baseTextRef.current, committedTextRef.current);
                  if (finalText.trim()) {
                    triggerHandsfreeAutoSend(finalText);
                  } else {
                    handsfreeSendPending = false;
                  }
                }
              }
            }
          }
        }
      });

      if (sessionTokenRef.current === token) {
        setVoiceStatus('listening');
      }
    } catch (error) {
      if (sessionTokenRef.current !== token) return;
      teardownAll();
      setNotice(classifyMediaError(error));
    }
  }, [acquireMicrophone, config, refresh, selectedDeviceId, setVoiceStatus, stopVoice, teardownAll]);

  return {
    config,
    status,
    intent,
    isActive: status !== 'idle',
    audioLevel,
    notice,
    dismissNotice,
    startDictation: useCallback(() => { void startVoice('dictation'); }, [startVoice]),
    startHandsfree: useCallback(() => { void startVoice('handsfree'); }, [startVoice]),
    stopVoice,
    cancelVoice,
  };
}
