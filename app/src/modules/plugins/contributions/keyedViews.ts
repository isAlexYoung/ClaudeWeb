import type { Plugin, PluginViewContribution } from '@/shared/types';

/** Slots where one view replaces the built-in rendering of a key (a tool name, a code fence language). */
export const KEYED_VIEW_SLOTS: ReadonlySet<string> = new Set(['tool.view', 'markdown.fence']);

export type KeyedViewClaim = { pluginName: string; pluginLabel: string; viewId: string };

export type KeyedViewConflict = {
  /** True when this view is the one shown; the others are never used. */
  wins: boolean;
  /** The view that is shown (this one when `wins`). */
  winner: KeyedViewClaim;
  /** Every other view registered for the same slot and key. */
  others: KeyedViewClaim[];
};

/**
 * Other enabled plugins' views for the same keyed slot and key as `view`. Only
 * the first one (by `order`, then plugin name, then view id, as the slot picks
 * it) is shown, so the rest are dead. `when` clauses are not evaluated: two
 * views with exclusive conditions are still reported. Null when there is no clash.
 */
export function keyedViewConflict(plugins: Plugin[], plugin: Plugin, view: PluginViewContribution): KeyedViewConflict | null {
  if (!KEYED_VIEW_SLOTS.has(view.slot) || !view.key) return null;
  if ((plugin.hiddenViews ?? []).includes(view.id)) return null;
  const key = view.key.toLowerCase();
  const claims: Array<KeyedViewClaim & { order: number }> = [];
  for (const candidate of plugins) {
    const own = candidate.name === plugin.name;
    if (!own && (!candidate.enabled || candidate.compatible === false)) continue;
    const hidden = new Set(candidate.hiddenViews ?? []);
    for (const other of candidate.contributes?.views ?? []) {
      if (other.slot !== view.slot || (other.key ?? '').toLowerCase() !== key || hidden.has(other.id)) continue;
      claims.push({ pluginName: candidate.name, pluginLabel: candidate.displayName || candidate.name, viewId: other.id, order: other.order });
    }
  }
  if (claims.length < 2) return null;
  claims.sort((a, b) => a.order - b.order || a.pluginName.localeCompare(b.pluginName) || a.viewId.localeCompare(b.viewId));
  const strip = ({ pluginName, pluginLabel, viewId }: KeyedViewClaim) => ({ pluginName, pluginLabel, viewId });
  const winner = strip(claims[0]);
  const wins = winner.pluginName === plugin.name && winner.viewId === view.id;
  return {
    wins,
    winner,
    others: claims.filter((claim) => !(claim.pluginName === plugin.name && claim.viewId === view.id)).map(strip),
  };
}
