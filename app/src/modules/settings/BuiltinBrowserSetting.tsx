import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { MenuSelect } from '@/modules/scheduled-tasks';
import SettingsRow from '@/modules/settings/SettingsRow';
import { api } from '@/shared/api';
import type { BuiltinBrowser, BuiltinBrowserSettings } from '@/shared/types';

const BROWSER_LABELS = { firefox: 'Firefox', chromium: 'Chromium' } as const;
const BROWSERS: BuiltinBrowser[] = ['firefox', 'chromium'];

async function readSettings(response: Response): Promise<BuiltinBrowserSettings> {
  if (!response.ok) throw new Error('Browser settings are unavailable');
  return response.json();
}

/** Settings → Appearance uses this row to choose the engine for the next browser session. */
export default function BuiltinBrowserSetting() {
  const { t } = useTranslation('settings');
  // Keep the last server-confirmed selection and executable availability.
  const [settings, setSettings] = useState<BuiltinBrowserSettings | null>(null);
  // Block additional writes while the server is saving a selection.
  const [saving, setSaving] = useState(false);
  // Surface load and write failures while keeping any confirmed choice visible.
  const [error, setError] = useState<'loadFailed' | 'saveFailed' | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void api.browser.settings(controller.signal).then(readSettings).then((data) => {
      if (!controller.signal.aborted) setSettings(data);
    }).catch(() => {
      if (!controller.signal.aborted) setError('loadFailed');
    });
    return () => controller.abort();
  }, []);

  async function select(engine: BuiltinBrowser) {
    setSaving(true);
    setError(null);
    try {
      setSettings(await readSettings(await api.browser.select(engine)));
    } catch {
      setError('saveFailed');
    } finally {
      setSaving(false);
    }
  }

  const label = t('appearanceSettings.builtinBrowser.label');
  return (
    <SettingsRow label={label} description={t('appearanceSettings.builtinBrowser.description')}>
      <div className="w-full sm:w-48">
        <MenuSelect<BuiltinBrowser | ''>
          ariaLabel={label}
          value={settings?.selected ?? ''}
          disabled={saving || !settings}
          className="w-full"
          align="end"
          onChange={(engine) => { if (engine) void select(engine); }}
          options={settings ? BROWSERS.map((engine) => ({
            value: engine,
            label: settings.installed[engine]
              ? BROWSER_LABELS[engine]
              : t('appearanceSettings.builtinBrowser.notInstalled', { browser: BROWSER_LABELS[engine] }),
            disabled: !settings.installed[engine],
          })) : [{ value: '', label: t(`appearanceSettings.builtinBrowser.${error ?? 'loading'}`) }]}
        />
        {error === 'saveFailed' && (
          <p role="alert" className="mt-1 text-xs text-destructive">{t('appearanceSettings.builtinBrowser.saveFailed')}</p>
        )}
      </div>
    </SettingsRow>
  );
}
