import { fireEvent, render, waitFor } from '@testing-library/react';
import { beforeAll, beforeEach, expect, it, vi } from 'vitest';

import { i18n } from '@/modules/i18n';
import TasksSettingsTab from '@/modules/settings/tabs/tasks-settings/TasksSettingsTab';
import { UiPreferencesProvider } from '@/shared/context/UiPreferencesContext';
import { readNewConversationDefaults, readUserPreference, resetUserPreferences } from '@/shared/userSettings';

/** The next-prompt suggestion switch lives in Settings > Tasks and sessions, beside the archive. */

vi.mock('@/modules/task-master', () => ({
  useTasksSettings: () => ({ tasksEnabled: false, setTasksEnabled: vi.fn(), isTaskMasterInstalled: false, isCheckingInstallation: false }),
}));
vi.mock('@/modules/settings/tabs/tasks-settings/ArchivedSessionsSection', () => ({ default: () => <div data-testid="archive" /> }));
const preferenceApi = vi.hoisted(() => ({ preferences: vi.fn(), savePreferences: vi.fn() }));
const providerApi = vi.hoisted(() => ({ models: vi.fn(), capabilities: vi.fn() }));
vi.mock('@/shared/api', async (original) => ({
  ...await original<Record<string, unknown>>(),
  api: { user: preferenceApi, providers: providerApi },
}));

beforeAll(async () => { await i18n.changeLanguage('en'); });
beforeEach(() => {
  preferenceApi.preferences.mockReset().mockImplementation(async () => new Response(JSON.stringify({ preferences: {} })));
  preferenceApi.savePreferences.mockReset().mockResolvedValue({ ok: true });
  providerApi.models.mockReset().mockResolvedValue(new Response(JSON.stringify({ success: true, data: {} })));
  providerApi.capabilities.mockReset().mockResolvedValue(new Response(JSON.stringify({ success: true, data: {} })));
});

it('uses available account models and saves new conversation defaults separately', async () => {
  resetUserPreferences();
  providerApi.models.mockResolvedValueOnce(new Response(JSON.stringify({
    success: true,
    data: { models: { DEFAULT: 'sonnet', OPTIONS: [
      { value: 'sonnet', label: 'Sonnet', effort: { values: [{ value: 'high' }] } },
      { value: 'opus', label: 'Opus', effort: { values: [{ value: 'max' }] } },
      { value: 'fable', label: 'Fable', unavailable: 'subscription' },
    ] } },
  })));
  const view = render(<UiPreferencesProvider><TasksSettingsTab /></UiPreferencesProvider>);
  const chatModel = view.getByRole('button', { name: 'Chat Default model Last used' });
  await waitFor(() => expect(chatModel.hasAttribute('disabled')).toBe(false));
  fireEvent.click(chatModel);
  expect(view.getAllByRole('menuitemradio').map((item) => item.textContent)).toEqual(['Last used', 'Sonnet', 'Opus']);
  fireEvent.click(view.getByRole('menuitemradio', { name: 'Opus' }));
  fireEvent.click(view.getByRole('button', { name: 'Chat Default reasoning effort Last used' }));
  expect(view.queryByRole('menuitemradio', { name: 'High' })).toBeNull();
  fireEvent.click(view.getByRole('menuitemradio', { name: 'Max' }));
  fireEvent.click(view.getByRole('button', { name: 'Code Default permissions Last used' }));
  fireEvent.click(view.getByRole('menuitemradio', { name: 'Plan' }));
  expect(readNewConversationDefaults('chat')).toEqual({ model: 'opus', effort: 'max' });
  expect(readNewConversationDefaults('project')).toEqual({ permissionMode: 'plan' });
});

it('shows the suggestion switch above the archive and toggles the preference', () => {
  const view = render(<UiPreferencesProvider><TasksSettingsTab /></UiPreferencesProvider>);
  const toggle = view.getByRole('switch', { name: 'Next-prompt suggestions' });
  expect(toggle.getAttribute('aria-checked')).toBe('true');
  expect(toggle.compareDocumentPosition(view.getByTestId('archive')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.click(toggle);
  expect(toggle.getAttribute('aria-checked')).toBe('false');
});

it('stores the inactive-session archive period the server archiver reads', () => {
  resetUserPreferences();
  const view = render(<UiPreferencesProvider><TasksSettingsTab /></UiPreferencesProvider>);
  const field = view.getByRole('button', { name: 'Archive inactive sessions Never' });
  fireEvent.click(field);
  const options = view.getAllByRole('menuitemradio');
  expect(options.map((option) => option.textContent)).toEqual(['Never', 'After 1 day', 'After 3 days', 'After 7 days', 'After 14 days', 'After 30 days']);
  // The list opens on the current choice, so the keyboard starts there.
  expect(document.activeElement).toBe(options[0]);
  fireEvent.keyDown(options[0], { key: 'ArrowDown' });
  expect(document.activeElement).toBe(options[1]);
  fireEvent.keyDown(options[1], { key: 'End' });
  expect(document.activeElement).toBe(options[5]);
  fireEvent.click(view.getByRole('menuitemradio', { name: 'After 7 days' }));
  expect(readUserPreference('autoArchiveInactiveDays', 0)).toBe(7);
  expect(view.queryByRole('menu')).toBeNull();
  expect(view.getByRole('button', { name: 'Archive inactive sessions After 7 days' })).toBe(document.activeElement);
});

it('toggles each reply card independently in Chat and Code', () => {
  const view = render(<UiPreferencesProvider><TasksSettingsTab /></UiPreferencesProvider>);
  const toggles = ['Chat · Output file cards', 'Chat · Change summary card', 'Code · Output file cards', 'Code · Change summary card']
    .map(name => view.getByRole('switch', { name }));
  const checked = () => toggles.map(toggle => toggle.getAttribute('aria-checked') === 'true');
  expect(checked()).toEqual([true, true, true, true]);
  fireEvent.click(toggles[1]);
  fireEvent.click(toggles[2]);
  expect(checked()).toEqual([true, false, false, true]);
  [toggles[0], toggles[3]].forEach(toggle => fireEvent.click(toggle));
  expect(checked()).toEqual([false, false, false, false]);
  expect(readUserPreference('uiPreferences', {})).toMatchObject({
    chatChangeSummaryEnabled: false, chatOutputsEnabled: false, codeOutputsEnabled: false, changeSummaryEnabled: false,
  });
});

it('moves the permission mode here while preserving existing saved tool rules', () => {
  const change = vi.fn();
  const permissions = { skipPermissions: false, allowedTools: ['Read'], disallowedTools: ['Bash(rm:*)'] };
  const view = render(<UiPreferencesProvider><TasksSettingsTab claudePermissions={permissions} onClaudePermissionsChange={change} /></UiPreferencesProvider>);
  expect(view.getByText(/Applies globally\./)).toBeTruthy();
  fireEvent.click(view.getByRole('switch', { name: /Skip permission prompts/i }));
  expect(change).toHaveBeenCalledWith({ ...permissions, skipPermissions: true });
  expect(view.queryByText('Allowed tools')).toBeNull();
  expect(view.queryByText('Blocked tools')).toBeNull();
});

it('keeps the privacy switch off by default and only changes it after the server saves it', async () => {
  const props = {
    claudePermissions: { skipPermissions: false, allowedTools: [], disallowedTools: [] },
    onClaudePermissionsChange: vi.fn(),
  };
  const view = render(<UiPreferencesProvider><TasksSettingsTab {...props} /></UiPreferencesProvider>);
  const toggle = view.getByRole('switch', { name: 'Skip privacy confirmations' });
  await waitFor(() => expect(toggle.hasAttribute('disabled')).toBe(false));
  expect(toggle.getAttribute('aria-checked')).toBe('false');

  preferenceApi.savePreferences.mockResolvedValueOnce({ ok: false });
  fireEvent.click(toggle);
  expect((await view.findByRole('alert')).textContent).toContain('Could not save the privacy confirmation setting.');
  expect(toggle.getAttribute('aria-checked')).toBe('false');

  fireEvent.click(toggle);
  await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
  expect(preferenceApi.savePreferences).toHaveBeenLastCalledWith({ skipSensitiveAccessConfirmation: true });
  expect(props.onClaudePermissionsChange).not.toHaveBeenCalled();

  fireEvent.click(toggle);
  await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'));
  expect(preferenceApi.savePreferences).toHaveBeenLastCalledWith({ skipSensitiveAccessConfirmation: false });
});
