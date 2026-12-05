import { useTranslation } from 'react-i18next';

import PluginViewHost from '@/modules/plugins/contributions/PluginViewHost';
import { pluginSettingsTabId, usePluginViews } from '@/modules/plugins/contributions/usePluginContributions';

const NO_PROPS = Object.freeze({}) as Record<string, never>;

/** A settings page a plugin adds (`settings.section`), shown in the Settings dialog. */
export default function PluginSettingsSection({ tab }: { tab: string }) {
  const { t } = useTranslation('settings');
  const views = usePluginViews('settings.section');
  const view = views.find((candidate) => pluginSettingsTabId(candidate.plugin.name, candidate.id) === tab);
  if (!view) {
    return (
      <p className="text-sm text-muted-foreground">
        {t('pluginSettings.sectionUnavailable', { defaultValue: 'This plugin page is not available. The plugin may be turned off.' })}
      </p>
    );
  }
  return (
    <section className="space-y-4">
      <h2 className="text-lg font-semibold text-foreground">{view.label}</h2>
      <PluginViewHost slot="settings.section" view={view} props={NO_PROPS} className="min-h-16" />
    </section>
  );
}
