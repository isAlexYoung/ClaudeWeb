import { fireEvent, render, waitFor } from '@testing-library/react';
import { createRef } from 'react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import ChatComposer from '@/modules/chat/composer/ChatComposer';
import {
  computeRms,
  downsampleFloat32,
  encodeWavPcm16,
  float32ToInt16,
  mergeTranscriptText,
} from '@/modules/chat/voice/pcmEncoder';
import { resetVoiceConfigCache } from '@/modules/chat/voice/voiceConfigStore';
import { i18n } from '@/modules/i18n';
import type { VoiceConfig } from '@/shared/types';

vi.mock('@/modules/plugins', () => ({
  PluginIcon: () => null,
  PluginViewHost: () => null,
  usePluginActions: () => [],
  usePluginViews: () => [],
}));

vi.mock('@/modules/chat/hooks/useComposerAuthentication', () => ({
  useComposerAuthentication: () => true,
}));

const voiceApi = vi.hoisted(() => ({
  getConfig: vi.fn(),
  transcribe: vi.fn(),
}));

vi.mock('@/shared/api', async (original) => ({
  ...await original<Record<string, unknown>>(),
  api: {
    voice: voiceApi,
    user: {
      preferences: vi.fn().mockResolvedValue(new Response(JSON.stringify({ preferences: {} }))),
      savePreferences: vi.fn().mockResolvedValue({ ok: true }),
    },
  },
}));

const UNCONFIGURED: VoiceConfig = {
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

const CONFIGURED: VoiceConfig = {
  ...UNCONFIGURED,
  enabled: true,
  hasApiKey: true,
  apiKeyPreview: 'sk-123…abcd',
  configured: true,
};

function makeBaseProps(overrides: Partial<React.ComponentProps<typeof ChatComposer>> = {}) {
  return {
    composerVariant: 'chat' as const,
    isChatHome: true,
    pendingPermissionRequests: [],
    handlePermissionDecision: vi.fn(),
    handleGrantToolPermission: vi.fn(() => ({ success: true })),
    isLoading: false,
    onAbortSession: vi.fn(),
    permissionMode: 'default' as const,
    availablePermissionModes: ['default' as const],
    onSelectPermissionMode: vi.fn(),
    providerLabel: 'Claude',
    effort: 'medium',
    availableEffortOptions: [],
    onSelectEffort: vi.fn(),
    model: 'sonnet',
    availableModelOptions: [],
    onSelectModel: vi.fn(),
    modelsLoading: false,
    tokenBudget: null,
    onShowTokenUsage: vi.fn(),
    slashCommandsCount: 0,
    onToggleCommandMenu: vi.fn(),
    hasInput: false,
    onClearInput: vi.fn(),
    onSubmit: vi.fn((e) => e.preventDefault?.()),
    queuedDraft: null,
    isEditingSentMessage: false,
    onCancelEditMessage: vi.fn(),
    scheduledMessages: [],
    onScheduleMessage: vi.fn(),
    onCancelScheduledMessage: vi.fn(),
    onEditQueuedDraft: vi.fn(),
    onDeleteQueuedDraft: vi.fn(),
    attachedFiles: [],
    onRemoveAttachment: vi.fn(),
    fileErrors: new Map<string, string>(),
    showFileDropdown: false,
    filteredFiles: [],
    selectedFileIndex: 0,
    onSelectFile: vi.fn(),
    filteredCommands: [],
    selectedCommandIndex: 0,
    onCommandSelect: vi.fn(),
    onCloseCommandMenu: vi.fn(),
    isCommandMenuOpen: false,
    frequentCommands: [],
    getInputProps: () => ({}),
    openAttachmentPicker: vi.fn(),
    inputHighlightRef: createRef<HTMLDivElement>(),
    renderInputWithMentions: (text: string) => text,
    textareaRef: createRef<HTMLTextAreaElement>(),
    input: '',
    onInputChange: vi.fn(),
    onTextareaClick: vi.fn(),
    onTextareaKeyDown: vi.fn(),
    onTextareaPaste: vi.fn(),
    onTextareaScrollSync: vi.fn(),
    onTextareaInput: vi.fn(),
    placeholder: 'Type / for commands',
    showQuotaRing: false,
    isTextareaExpanded: false,
    ...overrides,
  };
}

beforeAll(async () => {
  await i18n.changeLanguage('en');
});

beforeEach(() => {
  resetVoiceConfigCache();
  voiceApi.getConfig.mockReset().mockImplementation(async () => new Response(JSON.stringify({ success: true, config: UNCONFIGURED })));
  voiceApi.transcribe.mockReset();
});

describe('pcmEncoder helpers', () => {
  it('downsamples, converts PCM16, and writes a valid RIFF WAVE header', async () => {
    const input = new Float32Array([0, 0.5, 1, -0.5, -1, 0]);
    const resampled = downsampleFloat32(input, 48000, 16000);
    expect(resampled.length).toBe(2);
    expect(computeRms(input)).toBeGreaterThan(0.5);

    const pcm = float32ToInt16(resampled);
    const wav = encodeWavPcm16([pcm], 16000);
    expect(wav.type).toBe('audio/wav');
    expect(wav.size).toBe(44 + pcm.length * 2);
  });

  it('merges Latin and CJK transcripts with natural spacing', () => {
    expect(mergeTranscriptText('hello', 'world')).toBe('hello world');
    expect(mergeTranscriptText('你好', '世界')).toBe('你好世界');
    expect(mergeTranscriptText('hello', '你好')).toBe('hello你好');
    expect(mergeTranscriptText('hello', 'world', 'today')).toBe('hello world today');
  });
});

describe('ChatComposer voice UI states', () => {
  it('renders Chat empty state with Mic, microphone selector, and Waveform (no Send)', () => {
    const view = render(<ChatComposer {...makeBaseProps({ composerVariant: 'chat', input: '' })} />);
    expect(view.getByRole('button', { name: 'Voice dictation' })).toBeTruthy();
    expect(view.getByRole('button', { name: 'Select microphone' })).toBeTruthy();
    expect(view.getByRole('button', { name: 'Voice mode (auto-send)' })).toBeTruthy();
    expect(view.queryByRole('button', { name: 'Send' })).toBeNull();
  });

  it('renders Chat typing state with Mic, selector, and terracotta Send button (no Waveform)', () => {
    const view = render(<ChatComposer {...makeBaseProps({ composerVariant: 'chat', input: 'hello', hasInput: true })} />);
    expect(view.getByRole('button', { name: 'Voice dictation' })).toBeTruthy();
    expect(view.getByRole('button', { name: 'Select microphone' })).toBeTruthy();
    expect(view.getByRole('button', { name: 'Send' })).toBeTruthy();
    expect(view.queryByRole('button', { name: 'Voice mode (auto-send)' })).toBeNull();
  });

  it('renders Code empty state with only Mic and Code typing state with Send + Mic', () => {
    const empty = render(<ChatComposer {...makeBaseProps({ composerVariant: 'code', isChatHome: false, input: '' })} />);
    expect(empty.getByRole('button', { name: 'Voice dictation' })).toBeTruthy();
    expect(empty.queryByRole('button', { name: 'Select microphone' })).toBeNull();
    expect(empty.queryByRole('button', { name: 'Voice mode (auto-send)' })).toBeNull();
    expect(empty.queryByRole('button', { name: 'Send' })).toBeNull();
    empty.unmount();

    const typing = render(<ChatComposer {...makeBaseProps({ composerVariant: 'code', isChatHome: false, input: 'hello', hasInput: true })} />);
    expect(typing.getByRole('button', { name: 'Send' })).toBeTruthy();
    expect(typing.getByRole('button', { name: 'Voice dictation' })).toBeTruthy();
  });

  it('shows setup guidance popover when clicking Mic before API config is filled in', async () => {
    const openSettings = vi.fn();
    const view = render(<ChatComposer {...makeBaseProps({ onOpenTasksSettings: openSettings })} />);

    fireEvent.click(view.getByRole('button', { name: 'Voice dictation' }));
    expect(await view.findByText('Voice input not configured')).toBeTruthy();

    fireEvent.click(view.getByRole('button', { name: 'Open settings' }));
    expect(openSettings).toHaveBeenCalledTimes(1);
  });

  it('shows No microphone found popover when configured but no audio input exists', async () => {
    voiceApi.getConfig.mockImplementation(async () => new Response(JSON.stringify({ success: true, config: CONFIGURED })));
    vi.stubGlobal('isSecureContext', true);
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        enumerateDevices: vi.fn().mockResolvedValue([]),
        getUserMedia: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });

    const view = render(<ChatComposer {...makeBaseProps()} />);
    fireEvent.click(view.getByRole('button', { name: 'Voice dictation' }));

    expect(await view.findByText('No microphone found')).toBeTruthy();
    expect(view.getByText('Connect a microphone, then try again.')).toBeTruthy();
    fireEvent.click(view.getByRole('button', { name: 'Got it' }));
    await waitFor(() => expect(view.queryByText('No microphone found')).toBeNull());
  });

  it('shows No devices found in the microphone selector popover when no devices exist', async () => {
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        enumerateDevices: vi.fn().mockResolvedValue([]),
        getUserMedia: vi.fn().mockRejectedValue(new DOMException('Missing', 'NotFoundError')),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });

    const view = render(<ChatComposer {...makeBaseProps()} />);
    fireEvent.click(view.getByRole('button', { name: 'Select microphone' }));

    expect(await view.findByText('No devices found')).toBeTruthy();
  });
});
