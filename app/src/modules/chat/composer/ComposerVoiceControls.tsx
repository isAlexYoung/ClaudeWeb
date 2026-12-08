import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Mic, Settings } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import type { MicrophoneDevice } from '@/modules/chat/voice/useMicrophoneDevices';
import type {
  VoiceNotice,
  VoiceSessionIntent,
  VoiceSessionStatus,
} from '@/modules/chat/voice/useVoiceInput';
import { useExitSnapshot } from '@/shared/hooks/useExitSnapshot';
import { useSurfacePresence } from '@/shared/hooks/useSurfacePresence';

const VIEWPORT_MARGIN = 10;
const POPOVER_GAP = 10;

/** 5-bar symmetric voice waveform glyph matching the Chat composer's hands-free trigger. */
export function VoiceWaveformIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <rect x="2.25" y="9" width="1.75" height="2" rx="0.875" fill="currentColor" />
      <rect x="5.75" y="6" width="1.75" height="8" rx="0.875" fill="currentColor" />
      <rect x="9.125" y="3" width="1.75" height="14" rx="0.875" fill="currentColor" />
      <rect x="12.5" y="6" width="1.75" height="8" rx="0.875" fill="currentColor" />
      <rect x="16" y="9" width="1.75" height="2" rx="0.875" fill="currentColor" />
    </svg>
  );
}

type FloatingRect = {
  left: number;
  top?: number;
  bottom?: number;
  placement: 'above' | 'below';
};

function computePopoverRect(
  trigger: HTMLElement | null,
  preferredWidth: number,
  estimatedHeight: number,
  preferredPlacement: 'above' | 'below',
  align: 'center' | 'end',
): FloatingRect | null {
  if (!trigger) return null;
  const rect = trigger.getBoundingClientRect();
  const viewportWidth = window.visualViewport?.width ?? window.innerWidth;
  const viewportHeight = window.visualViewport?.height ?? window.innerHeight;
  const width = Math.min(preferredWidth, Math.max(200, viewportWidth - VIEWPORT_MARGIN * 2));

  const rawLeft = align === 'center'
    ? rect.left + rect.width / 2 - width / 2
    : rect.right - width;
  const left = Math.max(VIEWPORT_MARGIN, Math.min(viewportWidth - VIEWPORT_MARGIN - width, rawLeft));

  const spaceBelow = viewportHeight - rect.bottom - POPOVER_GAP - VIEWPORT_MARGIN;
  const spaceAbove = rect.top - POPOVER_GAP - VIEWPORT_MARGIN;

  let placement = preferredPlacement;
  if (preferredPlacement === 'below' && spaceBelow < estimatedHeight && spaceAbove > spaceBelow) {
    placement = 'above';
  } else if (preferredPlacement === 'above' && spaceAbove < estimatedHeight && spaceBelow > spaceAbove) {
    placement = 'below';
  }

  if (placement === 'below') {
    return {
      left,
      top: Math.min(viewportHeight - VIEWPORT_MARGIN - 60, rect.bottom + POPOVER_GAP),
      placement,
    };
  }
  return {
    left,
    bottom: Math.max(VIEWPORT_MARGIN, viewportHeight - rect.top + POPOVER_GAP),
    placement,
  };
}

type VoiceNoticePopoverProps = {
  notice: VoiceNotice | null;
  anchorEl: HTMLElement | null;
  onDismiss: () => void;
  onOpenSettings?: () => void;
};

/** Notice card rendered above the mic button (e.g. "No microphone found" / "Not configured"). */
export function ComposerVoiceNoticePopover({
  notice,
  anchorEl,
  onDismiss,
  onOpenSettings,
}: VoiceNoticePopoverProps) {
  const { t } = useTranslation('chat');
  const isOpen = notice !== null;
  const { isPresent, presenceProps } = useSurfacePresence(isOpen);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const [coords, setCoords] = useState<FloatingRect | null>(null);
  const displayedNotice = useExitSnapshot(notice, isOpen);

  const updateCoords = useCallback(() => {
    setCoords(computePopoverRect(anchorEl, 292, 136, 'above', 'end'));
  }, [anchorEl]);

  useLayoutEffect(() => {
    if (!isOpen) return undefined;
    updateCoords();

    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!popoverRef.current?.contains(target) && !anchorEl?.contains(target)) {
        onDismiss();
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onDismiss();
      }
    };

    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, { capture: true });
    window.addEventListener('resize', updateCoords);
    window.addEventListener('scroll', updateCoords, true);

    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, { capture: true });
      window.removeEventListener('resize', updateCoords);
      window.removeEventListener('scroll', updateCoords, true);
    };
  }, [anchorEl, isOpen, onDismiss, updateCoords]);

  if (!isPresent || !displayedNotice || !coords) {
    return null;
  }

  let title = '';
  let description = '';
  switch (displayedNotice.kind) {
    case 'no-microphone':
      title = t('voice.noMicTitle');
      description = t('voice.noMicDescription');
      break;
    case 'permission-denied':
      title = t('voice.permissionDeniedTitle');
      description = t('voice.permissionDeniedDescription');
      break;
    case 'insecure-context':
      title = t('voice.httpsRequiredTitle');
      description = t('voice.httpsRequiredDescription');
      break;
    case 'not-configured':
      title = t('voice.notConfiguredTitle');
      description = t('voice.notConfiguredDescription');
      break;
    case 'error':
      title = t('voice.errorTitle');
      description = displayedNotice.message;
      break;
  }

  return createPortal(
    <div
      ref={popoverRef}
      {...presenceProps}
      data-escape-layer=""
      role="dialog"
      aria-label={title}
      className="workspace-voice-notice motion-surface"
      style={{
        left: coords.left,
        ...(coords.placement === 'above' ? { bottom: coords.bottom } : { top: coords.top }),
      }}
    >
      <div className="workspace-voice-notice-title">{title}</div>
      <p className="workspace-voice-notice-body">{description}</p>
      <div className="workspace-voice-notice-actions">
        {displayedNotice.kind === 'not-configured' && onOpenSettings && (
          <button
            type="button"
            className="workspace-voice-notice-primary"
            onClick={() => {
              onDismiss();
              onOpenSettings();
            }}
          >
            <Settings className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{t('voice.openSettings')}</span>
          </button>
        )}
        <button
          type="button"
          className="workspace-voice-notice-dismiss"
          onClick={onDismiss}
        >
          {t('voice.gotIt')}
        </button>
      </div>
    </div>,
    document.body,
  );
}

type MicSelectorButtonProps = {
  isOpen: boolean;
  onToggle: () => void;
  onClose: () => void;
  devices: MicrophoneDevice[];
  selectedDeviceId: string;
  onSelectDevice: (deviceId: string) => void;
  audioLevel: number;
  loading: boolean;
  disabled?: boolean;
};

/** Chevron dropdown + live audio level meter & microphone list popover (Chat composer). */
export function ComposerMicSelector({
  isOpen,
  onToggle,
  onClose,
  devices,
  selectedDeviceId,
  onSelectDevice,
  audioLevel,
  loading,
  disabled = false,
}: MicSelectorButtonProps) {
  const { t } = useTranslation('chat');
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const { isPresent, presenceProps } = useSurfacePresence(isOpen);
  const [coords, setCoords] = useState<FloatingRect | null>(null);

  const updateCoords = useCallback(() => {
    setCoords(computePopoverRect(triggerRef.current, 256, 150, 'below', 'end'));
  }, []);

  useLayoutEffect(() => {
    if (!isOpen) return undefined;
    updateCoords();

    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!menuRef.current?.contains(target) && !triggerRef.current?.contains(target)) {
        onClose();
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        triggerRef.current?.focus();
      }
    };

    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, { capture: true });
    window.addEventListener('resize', updateCoords);
    window.addEventListener('scroll', updateCoords, true);

    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, { capture: true });
      window.removeEventListener('resize', updateCoords);
      window.removeEventListener('scroll', updateCoords, true);
    };
  }, [isOpen, onClose, updateCoords]);

  const effectiveSelectedId = selectedDeviceId && devices.some((d) => d.deviceId === selectedDeviceId)
    ? selectedDeviceId
    : devices[0]?.deviceId ?? '';

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        data-open={isOpen ? 'true' : undefined}
        className="workspace-voice-chevron"
        aria-label={t('voice.selectMicrophone')}
        title={t('voice.selectMicrophone')}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        onClick={() => {
          updateCoords();
          onToggle();
        }}
      >
        <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
      </button>

      {isPresent && coords && createPortal(
        <div
          ref={menuRef}
          {...presenceProps}
          data-escape-layer=""
          role="menu"
          aria-label={t('voice.selectMicrophone')}
          className="workspace-voice-mic-menu motion-surface"
          style={{
            left: coords.left,
            ...(coords.placement === 'below' ? { top: coords.top } : { bottom: coords.bottom }),
          }}
        >
          <div className="workspace-voice-meter-row" aria-hidden="true">
            <Mic className="h-4 w-4 shrink-0 text-muted-foreground" />
            <div className="workspace-voice-meter-track">
              <div
                className="workspace-voice-meter-fill"
                style={{ width: `${Math.round(Math.min(1, Math.max(0, audioLevel)) * 100)}%` }}
              />
            </div>
          </div>

          <div className="workspace-voice-device-list">
            {loading && devices.length === 0 ? (
              <div className="workspace-voice-device-empty">{t('voice.loadingDevices')}</div>
            ) : devices.length === 0 ? (
              <div className="workspace-voice-device-empty">{t('voice.noDevicesFound')}</div>
            ) : (
              devices.map((device) => {
                const isSelected = device.deviceId === effectiveSelectedId;
                return (
                  <button
                    key={device.deviceId}
                    type="button"
                    role="menuitemradio"
                    aria-checked={isSelected}
                    className="workspace-voice-device-item"
                    onClick={() => {
                      onSelectDevice(device.deviceId);
                      onClose();
                    }}
                  >
                    <span className="truncate">{device.label}</span>
                    {isSelected && <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
                  </button>
                );
              })
            )}
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}

type VoiceActivePillProps = {
  status: VoiceSessionStatus;
  intent: VoiceSessionIntent;
  audioLevel: number;
  onStop: () => void;
  onCancel: () => void;
};

/** Connecting / listening pill rendered in place of right-hand composer actions while voice is active. */
export function ComposerVoiceActiveControls({
  status,
  intent,
  audioLevel,
  onStop,
  onCancel,
}: VoiceActivePillProps) {
  const { t } = useTranslation('chat');
  const isListening = status === 'listening';
  const showDoneButton = intent === 'dictation' && isListening;
  // Gently modulate live dot scale with mic volume during active listening.
  const dotBoost = isListening ? 1 + Math.min(0.45, audioLevel * 0.5) : 1;

  return (
    <div className="workspace-voice-active-group">
      {showDoneButton && (
        <button
          type="button"
          className="workspace-voice-done-btn"
          aria-label={t('voice.finishDictation')}
          title={t('voice.finishDictation')}
          onClick={onStop}
        >
          <Check className="h-4 w-4" aria-hidden="true" />
        </button>
      )}
      <button
        type="button"
        className="workspace-voice-cancel-pill"
        data-state={status}
        onClick={onCancel}
        aria-label={t('voice.cancel')}
      >
        <span
          className="workspace-voice-dots"
          aria-hidden="true"
          style={{ '--voice-dot-scale': String(dotBoost) } as React.CSSProperties}
        >
          <i />
          <i />
          <i />
        </span>
        <span>{t('voice.cancel')}</span>
      </button>
    </div>
  );
}
