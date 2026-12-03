import { fireEvent, render, waitFor } from '@testing-library/react';
import { beforeAll, beforeEach, expect, it, vi } from 'vitest';

import { i18n } from '@/modules/i18n';
import TasksSettingsTab from '@/modules/settings/tabs/tasks-settings/TasksSettingsTab';
import { UiPreferencesProvider } from '@/shared/context/UiPreferencesContext';
import { readUserPreference, resetUserPreferences } from '@/shared/userSettings';

/** The next-prompt suggestion switch lives in Settings > Tasks and sessions, beside the archive. */

vi.mock('@/modules/task-master', () => ({
  useTasksSettings: () => ({ tasksEnabled: false, setTasksEnabled: vi.fn(), isTaskMasterInstalled: false, isCheckingInstallation: false }),
}));
vi.mock('@/modules/settings/tabs/tasks-settings/ArchivedSessionsSection', () => ({ default: () => <div data-testid="archive" /> }));
const preferenceApi = vi.hoisted(() => ({ preferences: vi.fn(), savePreferences: vi.fn() }));
vi.mock('@/shared/api', async (original) => ({
  ...await original<Record<string, unknown>>(),
  api: { user: preferenceApi },
}));

beforeAll(async () => { await i18n.changeLanguage('en'); });
beforeEach(() => {
  preferenceApi.preferences.mockReset().mockImplementation(async () => new Response(JSON.stringify({ preferences: {} })));
  preferenceApi.savePreferences.mockReset().mockResolvedValue({ ok: true });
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

it('turns the change summary card off and on', () => {
  const view = render(<UiPreferencesProvider><TasksSettingsTab /></UiPreferencesProvider>);
  const toggle = view.getByRole('switch', { name: 'Change summary card' });
  expect(toggle.getAttribute('aria-checked')).toBe('true');
  fireEvent.click(toggle);
  expect(toggle.getAttribute('aria-checked')).toBe('false');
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
