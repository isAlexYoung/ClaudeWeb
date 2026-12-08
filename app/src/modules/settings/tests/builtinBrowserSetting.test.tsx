import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, expect, test, vi } from 'vitest';

import { i18n } from '@/modules/i18n';
import BuiltinBrowserSetting from '@/modules/settings/BuiltinBrowserSetting';
import { api } from '@/shared/api';
import type { BuiltinBrowser } from '@/shared/types';

beforeAll(async () => { await i18n.changeLanguage('en'); });
afterEach(() => { vi.restoreAllMocks(); });

test('the browser selector reads the saved engine and waits for the server before showing a new one', async () => {
  let selected: BuiltinBrowser = 'chromium';
  const reply = () => Response.json({ selected, installed: { firefox: true, chromium: true } });
  vi.spyOn(api.browser, 'settings').mockImplementation(async () => reply());
  const save = vi.spyOn(api.browser, 'select').mockImplementation(async (engine) => {
    selected = engine;
    return reply();
  });
  const view = render(<BuiltinBrowserSetting />);
  fireEvent.click(await screen.findByRole('button', { name: 'Built-in browser Chromium' }));
  fireEvent.click(screen.getByText('Firefox'));
  expect(save).toHaveBeenCalledWith('firefox');
  await screen.findByRole('button', { name: 'Built-in browser Firefox' });
  view.unmount();

  render(<BuiltinBrowserSetting />);
  await screen.findByRole('button', { name: 'Built-in browser Firefox' });
});

test('uninstalled engines are shown but cannot be selected', async () => {
  vi.spyOn(api.browser, 'settings').mockResolvedValue(Response.json({
    selected: 'firefox', installed: { firefox: true, chromium: false },
  }));
  const save = vi.spyOn(api.browser, 'select');
  render(<BuiltinBrowserSetting />);
  fireEvent.click(await screen.findByRole('button', { name: 'Built-in browser Firefox' }));
  const missing = screen.getByText('Chromium (not installed)').closest('button');
  expect(missing?.disabled).toBe(true);
  fireEvent.click(missing!);
  await waitFor(() => expect(save).not.toHaveBeenCalled());
});
