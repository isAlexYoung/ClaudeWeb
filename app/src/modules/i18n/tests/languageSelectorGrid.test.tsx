import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it } from 'vitest';

import { i18n } from '@/modules/i18n';
import LanguageSelector from '@/modules/i18n/LanguageSelector';
import { languages } from '@/modules/i18n/languages';

/** The account menu's language dialog lays every language out as a tile instead of a dropdown. */

beforeEach(async () => { await i18n.changeLanguage('en'); });
afterEach(async () => { await i18n.changeLanguage('en'); });

it('shows every language at once, marks the current one, and switches on click', async () => {
  render(<LanguageSelector layout="grid" />);
  const group = screen.getByRole('radiogroup', { name: 'Display Language' });
  const tiles = screen.getAllByRole('radio');
  expect(tiles).toHaveLength(languages.length);
  expect(screen.queryByRole('button', { expanded: false })).toBeNull();
  expect(group).toBeTruthy();

  const english = screen.getByRole('radio', { name: 'English' });
  expect(english.getAttribute('aria-checked')).toBe('true');
  // Only the current language is a tab stop; arrows move between tiles without switching.
  expect(tiles.filter((tile) => tile.tabIndex === 0)).toEqual([english]);
  english.focus();
  fireEvent.keyDown(english, { key: 'ArrowRight' });
  expect(document.activeElement).toBe(tiles[1]);
  expect(i18n.language).toBe('en');

  await act(async () => { fireEvent.click(screen.getByRole('radio', { name: /Deutsch/ })); });
  expect(i18n.language).toBe('de');
  expect(screen.getByRole('radio', { name: /Deutsch/ }).getAttribute('aria-checked')).toBe('true');
});
