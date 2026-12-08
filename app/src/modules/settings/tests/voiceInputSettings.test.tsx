import { fireEvent, render, waitFor } from '@testing-library/react';
import { beforeAll, beforeEach, expect, it, vi } from 'vitest';

import { i18n } from '@/modules/i18n';
import VoiceInputSettingsSection from '@/modules/settings/tabs/tasks-settings/VoiceInputSettingsSection';
import type { VoiceConfig } from '@/shared/types';

const voiceApi = vi.hoisted(() => ({
  getConfig: vi.fn(),
  updateConfig: vi.fn(),
  testConnection: vi.fn(),
}));

vi.mock('@/shared/api', async (original) => ({
  ...await original<Record<string, unknown>>(),
  api: { voice: voiceApi },
}));

const INITIAL_CONFIG: VoiceConfig = {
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

beforeAll(async () => {
  await i18n.changeLanguage('en');
});

beforeEach(() => {
  voiceApi.getConfig.mockReset().mockResolvedValue(
    new Response(JSON.stringify({ success: true, config: INITIAL_CONFIG })),
  );
  voiceApi.updateConfig.mockReset();
  voiceApi.testConnection.mockReset();
});

it('switches recommended model on protocol change, auto-enables on first key save, and tests connectivity', async () => {
  const savedConfig: VoiceConfig = {
    enabled: true,
    mode: 'openai-realtime',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini-transcribe',
    language: '',
    vadSilenceMs: 700,
    hasApiKey: true,
    apiKeyPreview: 'sk-tes…1234',
    configured: true,
  };
  voiceApi.updateConfig.mockResolvedValueOnce(
    new Response(JSON.stringify({ success: true, config: savedConfig })),
  );
  voiceApi.testConnection.mockResolvedValueOnce(
    new Response(JSON.stringify({ success: true, latencyMs: 145, mode: 'openai-realtime' })),
  );

  const view = render(<VoiceInputSettingsSection />);
  const docsLink = view.getByRole('link', { name: 'Voice input guide' });
  expect(docsLink.getAttribute('href')).toBe('https://github.com/isAlexYoung/ClaudeWeb/blob/main/doc/VOICE_INPUT.md');

  const modelInput = view.getByLabelText('Model') as HTMLInputElement;
  await waitFor(() => expect(modelInput.disabled).toBe(false));
  expect(modelInput.value).toBe('whisper-1');

  // Switch protocol to Realtime -> auto-suggests gpt-4o-mini-transcribe.
  fireEvent.click(view.getByRole('button', { name: /Transcription protocol/i }));
  fireEvent.click(view.getByRole('menuitemradio', { name: 'OpenAI Realtime (WebSocket)' }));
  expect(modelInput.value).toBe('gpt-4o-mini-transcribe');

  // Enter API Key and save -> auto-enables on first key save.
  fireEvent.change(view.getByLabelText('API Key'), { target: { value: 'sk-test-secret-1234' } });
  fireEvent.click(view.getByRole('button', { name: 'Save' }));

  await waitFor(() => expect(voiceApi.updateConfig).toHaveBeenCalledWith({
    enabled: true,
    mode: 'openai-realtime',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini-transcribe',
    language: '',
    vadSilenceMs: 700,
    apiKey: 'sk-test-secret-1234',
  }));
  expect(await view.findByText('Voice settings saved.')).toBeTruthy();

  // Test connection shows latency.
  fireEvent.click(view.getByRole('button', { name: 'Test connection' }));
  expect(await view.findByText('Connected (145 ms).')).toBeTruthy();
});
