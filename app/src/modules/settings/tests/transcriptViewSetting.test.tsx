import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';

import { i18n } from '@/modules/i18n';
import AppearanceSettingsTab from '@/modules/settings/tabs/AppearanceSettingsTab';
import { UiPreferencesProvider, useUiPreferences } from '@/shared/context/UiPreferencesContext';
import { readUserPreference, resetUserPreferences, writeUserPreference } from '@/shared/userSettings';

/** Appearance > Default transcript view sets the two transcript preferences together, like Claude Code's Normal / Thinking / Verbose. */

vi.mock('@/modules/settings/ThemeCards', () => ({ default: () => null }));
vi.mock('@/modules/i18n', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), LanguageSelector: () => null }));
const desktopAvailable = vi.hoisted(() => vi.fn());
vi.mock('@/shared/api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  api: {
    user: { savePreferences: async () => ({ ok: true }) },
    desktop: { available: desktopAvailable },
    browser: { settings: async () => Response.json({ selected: 'firefox', installed: { firefox: true, chromium: false } }) },
  },
}));

beforeAll(async () => { await i18n.changeLanguage('en'); });
beforeEach(() => {
  desktopAvailable.mockReset().mockImplementation(async () => Response.json({ installed: false, available: false }));
});
afterEach(() => { resetUserPreferences(); });

function Probe() {
  const { showThinking, showRawParameters } = useUiPreferences();
  return <span data-testid="probe">{`${showThinking}/${showRawParameters}`}</span>;
}

const noop = () => {};
const renderTab = () => render(
  <UiPreferencesProvider>
    <AppearanceSettingsTab
      projectSortOrder="name"
      onProjectSortOrderChange={noop}
      codeEditorSettings={{ theme: 'dark', wordWrap: false, showMinimap: false, lineNumbers: true, fontSize: '14' } as never}
      onCodeEditorWordWrapChange={noop}
      onCodeEditorShowMinimapChange={noop}
      onCodeEditorLineNumbersChange={noop}
      onCodeEditorFontSizeChange={noop}
    />
    <Probe />
  </UiPreferencesProvider>,
);

it('starts on Thinking and maps each view onto showThinking and showRawParameters', async () => {
  renderTab();
  await screen.findByText(/ClaudeDesktop is not installed/);
  fireEvent.click(screen.getByRole('button', { name: 'Default transcript view Thinking' }));
  expect(screen.getAllByRole('menuitemradio').map((option) => option.textContent)).toEqual(['Normal', 'Thinking', 'Verbose']);

  fireEvent.click(screen.getByRole('menuitemradio', { name: 'Verbose' }));
  expect(screen.getByTestId('probe').textContent).toBe('true/true');
  expect(screen.getByText(/raw parameters of each tool call/)).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'Default transcript view Verbose' }));
  fireEvent.click(screen.getByRole('menuitemradio', { name: 'Normal' }));
  expect(screen.getByTestId('probe').textContent).toBe('false/false');
  expect(screen.getByRole('button', { name: 'Default transcript view Normal' })).toBeTruthy();
});

it('keeps the ClaudeDesktop switch disabled until the server has installed it', async () => {
  renderTab();
  const toggle = screen.getByRole<HTMLButtonElement>('switch', { name: 'Show ClaudeDesktop' });
  await screen.findByText(/ClaudeDesktop is not installed.*claudeweb download-claudedesktop/);
  expect(toggle.disabled).toBe(true);
  expect(toggle.getAttribute('aria-checked')).toBe('false');

  desktopAvailable.mockImplementation(async () => Response.json({ installed: true, available: true }));
  fireEvent.focus(window);
  await waitFor(() => expect(toggle.disabled).toBe(false));
  expect(toggle.getAttribute('aria-checked')).toBe('false');
});

it('defaults an existing installation to hidden and persists explicit changes', async () => {
  writeUserPreference('uiPreferences', { showThinking: false });
  desktopAvailable.mockImplementation(async () => Response.json({ installed: true, available: true }));
  const view = renderTab();
  const toggle = screen.getByRole<HTMLButtonElement>('switch', { name: 'Show ClaudeDesktop' });
  await waitFor(() => expect(toggle.disabled).toBe(false));
  expect(toggle.getAttribute('aria-checked')).toBe('false');

  fireEvent.click(toggle);
  expect(readUserPreference('uiPreferences', {})).toMatchObject({ showClaudeDesktop: true });
  view.unmount();
  renderTab();
  const reopened = screen.getByRole<HTMLButtonElement>('switch', { name: 'Show ClaudeDesktop' });
  await waitFor(() => expect(reopened.getAttribute('aria-checked')).toBe('true'));
  fireEvent.click(reopened);
  expect(readUserPreference('uiPreferences', {})).toMatchObject({ showClaudeDesktop: false });
});
