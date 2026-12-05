import type { Plugin } from '@/shared/types';

/** Enabled plugins that list `name` in their `dependencies` (they may stop working without it). */
export function pluginDependents(plugins: readonly Plugin[], name: string): Plugin[] {
  return plugins.filter((plugin) => (
    plugin.name !== name
    && plugin.enabled
    && Boolean(plugin.dependencies)
    && Object.prototype.hasOwnProperty.call(plugin.dependencies, name)
  ));
}
