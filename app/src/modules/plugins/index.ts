export { PluginsProvider, useOptionalPlugins, usePlugins } from '@/modules/plugins/context/PluginsContext';
export { default as GlobalPluginsRunner } from '@/modules/plugins/GlobalPluginsRunner';
export { default as PluginIcon } from '@/modules/plugins/PluginIcon';
export { default as PluginSettingsPanel } from '@/modules/plugins/PluginSettingsPanel';
export { default as PluginSettingsTab } from '@/modules/plugins/PluginSettingsTab';
export { default as ExtensionsSettingsPage } from '@/modules/plugins/ExtensionsSettingsPage';
export { default as PluginsPage } from '@/modules/plugins/PluginsPage';
export { default as PluginTabContent } from '@/modules/plugins/PluginTabContent';
export { default as PublicLoginAppearance } from '@/modules/plugins/PublicLoginAppearance';
export { getPluginSlots } from '@/modules/plugins/pluginRuntime';
export { installPluginSharedRuntime } from '@/modules/plugins/sharedRuntime';
export type { ClaudeWebSharedRuntime } from '@/modules/plugins/sharedRuntime';
export { useAvailablePluginFonts } from '@/modules/plugins/useAvailablePluginFonts';
export type { ResolvedPluginFont } from '@/modules/plugins/pluginFonts';
export { default as PluginViewHost } from '@/modules/plugins/contributions/PluginViewHost';
export { default as PluginContributionSections } from '@/modules/plugins/contributions/PluginContributionSections';
export { default as PluginThemeCards } from '@/modules/plugins/contributions/PluginThemeCards';
export { default as PluginMessageActions } from '@/modules/plugins/contributions/PluginMessageActions';
export { pluginCanReadChat } from '@/modules/plugins/contributions/chatAccess';
export { registerComposerBridge } from '@/modules/plugins/composerBridge';
export { default as PluginSettingsSection } from '@/modules/plugins/contributions/PluginSettingsSection';
export {
  pluginSettingsTabId,
  usePluginActions,
  usePluginCommands,
  usePluginKeyedView,
  usePluginViews,
  useSessionRunning,
} from '@/modules/plugins/contributions/usePluginContributions';
export type { PluginActionItem, ResolvedPluginCommand, ResolvedPluginView } from '@/modules/plugins/contributions/usePluginContributions';
export { useAvailablePluginThemes, useSelectedPluginTheme } from '@/modules/plugins/contributions/usePluginThemes';
