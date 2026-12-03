import type { KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Check } from 'lucide-react';

import { languages } from '@/modules/i18n/languages';
import { MenuSelect } from '@/modules/scheduled-tasks';

type LanguageSelectorProps = {
  /**
   * 'row': a settings row with a dropdown (Settings > Appearance).
   * 'grid': every language laid out as a tile at once (the sidebar account menu's language dialog).
   */
  layout?: 'row' | 'grid';
};

/** Arrow keys move between the tiles; picking one stays on Enter/Space so browsing does not reload the UI each step. */
function moveBetweenTiles(event: KeyboardEvent<HTMLDivElement>) {
  const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
  if (!step) return;
  const tiles = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]'));
  const current = tiles.indexOf(document.activeElement as HTMLButtonElement);
  const next = tiles[(current + step + tiles.length) % tiles.length];
  if (!next) return;
  event.preventDefault();
  next.focus();
}

/**
 * The application language picker. Changing it updates i18n at once, which
 * also persists it as a user preference.
 *
 * Used by the settings module (appearance tab, 'row') and the sidebar's
 * account menu (language dialog, 'grid').
 */
export default function LanguageSelector({ layout = 'row' }: LanguageSelectorProps) {
  const { i18n, t } = useTranslation('settings');
  const current = languages.some((lang) => lang.value === i18n.language) ? i18n.language : (i18n.resolvedLanguage ?? i18n.language);

  if (layout === 'grid') {
    const currentListed = languages.some((lang) => lang.value === current);
    return (
      <div className="workspace-language-picker">
        <div className="workspace-language-head">
          <strong>{t('account.languageLabel')}</strong>
          <span>{t('account.languageDescription')}</span>
        </div>
        <div role="radiogroup" aria-label={t('account.languageLabel')} className="workspace-language-grid" onKeyDown={moveBetweenTiles}>
          {languages.map((lang, index) => {
            const selected = lang.value === current;
            return (
              <button
                key={lang.value}
                type="button"
                role="radio"
                aria-checked={selected}
                // One tab stop for the group: the current language, or the first tile when none matches.
                tabIndex={selected || (!currentListed && index === 0) ? 0 : -1}
                className="workspace-language-option"
                onClick={() => { if (!selected) void i18n.changeLanguage(lang.value); }}
              >
                <span className="workspace-language-native" lang={lang.value}>{lang.nativeName}</span>
                {lang.label !== lang.nativeName && <span className="workspace-language-english">{lang.label}</span>}
                {selected && <Check size={16} className="workspace-language-check" aria-hidden="true" />}
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  return (
    <div className="flex items-center justify-between px-4 py-3.5">
      <div>
        <div className="text-sm font-medium text-foreground">
          {t('account.languageLabel')}
        </div>
        <div className="mt-0.5 text-xs text-muted-foreground">
          {t('account.languageDescription')}
        </div>
      </div>
      <MenuSelect
        className="w-36"
        align="end"
        ariaLabel={t('account.languageLabel')}
        value={current}
        onChange={(value) => void i18n.changeLanguage(value)}
        options={languages.map((lang) => ({ value: lang.value, label: lang.nativeName }))}
      />
    </div>
  );
}
