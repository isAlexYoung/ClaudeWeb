import { useCallback, useEffect, useRef, useState } from 'react';

import {
  readSelectedMicrophoneId,
  writeSelectedMicrophoneId,
} from '@/modules/chat/voice/voiceConfigStore';

export type MicrophoneDevice = {
  deviceId: string;
  label: string;
};

type UseMicrophoneDevicesResult = {
  devices: MicrophoneDevice[];
  selectedDeviceId: string;
  selectDevice: (deviceId: string) => void;
  audioLevel: number;
  loading: boolean;
  refreshDevices: () => Promise<void>;
};

/**
 * Enumerates browser audio input devices and runs a lightweight live volume
 * meter while the microphone selector dropdown is open.
 */
export function useMicrophoneDevices(isMenuOpen: boolean): UseMicrophoneDevicesResult {
  const [devices, setDevices] = useState<MicrophoneDevice[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>(() => readSelectedMicrophoneId());
  const [audioLevel, setAudioLevel] = useState(0);
  const [loading, setLoading] = useState(false);

  const monitorCleanupRef = useRef<(() => void) | null>(null);

  const stopMonitor = useCallback(() => {
    monitorCleanupRef.current?.();
    monitorCleanupRef.current = null;
    setAudioLevel(0);
  }, []);

  const enumerateAudioInputs = useCallback(async (): Promise<MicrophoneDevice[]> => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) {
      return [];
    }
    const allDevices = await navigator.mediaDevices.enumerateDevices();
    const audioInputs = allDevices.filter((device) => device.kind === 'audioinput');
    // Browsers return a single placeholder with empty deviceId & label when permission has not been granted.
    const usable = audioInputs.filter((device) => Boolean(device.deviceId || device.label));
    return usable.map((device, index) => ({
      deviceId: device.deviceId,
      label: device.label.trim() || `Microphone ${index + 1}`,
    }));
  }, []);

  const startMonitor = useCallback(async (deviceId: string) => {
    stopMonitor();
    if (
      typeof window === 'undefined'
      || !window.isSecureContext
      || typeof navigator === 'undefined'
      || !navigator.mediaDevices?.getUserMedia
    ) {
      return;
    }

    let cancelled = false;
    let stream: MediaStream | null = null;
    let audioContext: AudioContext | null = null;
    let rafId: number | null = null;

    const cleanup = () => {
      cancelled = true;
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (stream) {
        stream.getTracks().forEach((track) => track.stop());
        stream = null;
      }
      if (audioContext) {
        void audioContext.close().catch(() => undefined);
        audioContext = null;
      }
      setAudioLevel(0);
    };
    monitorCleanupRef.current = cleanup;

    try {
      const constraints: MediaStreamConstraints = {
        audio: deviceId ? { deviceId: { exact: deviceId } } : true,
      };
      try {
        stream = await navigator.mediaDevices.getUserMedia(constraints);
      } catch (error) {
        // Selected device may have been unplugged; retry with system default.
        if (deviceId && error instanceof DOMException && (error.name === 'OverconstrainedError' || error.name === 'NotFoundError')) {
          stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        } else {
          throw error;
        }
      }

      if (cancelled) {
        cleanup();
        return;
      }

      // Permission is now active, so re-enumerate to populate real device labels.
      const list = await enumerateAudioInputs();
      if (!cancelled) {
        setDevices(list);
      }

      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;

      audioContext = new AudioCtx();
      const source = audioContext.createMediaStreamSource(stream);
      const analyser = audioContext.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.7;
      source.connect(analyser);

      const timeData = new Float32Array(analyser.fftSize);
      const tick = () => {
        if (cancelled) return;
        analyser.getFloatTimeDomainData(timeData);
        let sumSq = 0;
        for (let i = 0; i < timeData.length; i += 1) {
          sumSq += timeData[i] * timeData[i];
        }
        const rms = Math.sqrt(sumSq / timeData.length);
        // Scale conversational RMS (~0.02 - 0.25) smoothly into [0, 1].
        const normalized = Math.min(1, Math.max(0, rms * 5.2));
        setAudioLevel(normalized);
        rafId = requestAnimationFrame(tick);
      };
      rafId = requestAnimationFrame(tick);
    } catch {
      if (!cancelled) {
        const list = await enumerateAudioInputs().catch(() => []);
        if (!cancelled) setDevices(list);
      }
      cleanup();
    }
  }, [enumerateAudioInputs, stopMonitor]);

  const refreshDevices = useCallback(async () => {
    setLoading(true);
    try {
      const list = await enumerateAudioInputs();
      setDevices(list);
    } finally {
      setLoading(false);
    }
  }, [enumerateAudioInputs]);

  useEffect(() => {
    if (!isMenuOpen) {
      return undefined;
    }

    let disposed = false;
    void (async () => {
      setLoading(true);
      await startMonitor(selectedDeviceId);
      if (!disposed) {
        setLoading(false);
      }
    })();

    const onDeviceChange = () => {
      void enumerateAudioInputs().then((list) => {
        if (!disposed) setDevices(list);
      });
    };
    navigator.mediaDevices?.addEventListener?.('devicechange', onDeviceChange);

    return () => {
      disposed = true;
      navigator.mediaDevices?.removeEventListener?.('devicechange', onDeviceChange);
      stopMonitor();
    };
  }, [enumerateAudioInputs, isMenuOpen, selectedDeviceId, startMonitor, stopMonitor]);

  const selectDevice = useCallback((deviceId: string) => {
    setSelectedDeviceId(deviceId);
    writeSelectedMicrophoneId(deviceId);
  }, []);

  return {
    devices,
    selectedDeviceId,
    selectDevice,
    audioLevel: isMenuOpen ? audioLevel : 0,
    loading,
    refreshDevices,
  };
}
