import type { AcquiredPluginSlot } from '@/modules/plugins/pluginRuntime';
import type { Plugin, PluginHostContext, PluginViewSlotName } from '@/shared/types';

/**
 * Plugins that contribute commands, shortcuts or action items (menu entries and
 * buttons), or that provide services, are activated at startup and kept running, so a click or a shortcut
 * reaches them at once. This module holds those live instances, and the plugin
 * host context that views mounted anywhere in the app read.
 */

const services = new Map<string, AcquiredPluginSlot>();
const serviceWaiters = new Map<string, Set<(handle: AcquiredPluginSlot) => void>>();

export const ACTION_SLOTS: readonly PluginViewSlotName[] = [
  'sidebar.session.action',
  'header.action',
  'composer.action',
  'message.action',
];

/** Whether a plugin must be running in the background for its contributions to work. */
export function needsPluginService(plugin: Plugin): boolean {
  // A plugin that offers services in the page must be running for others to find them.
  if (plugin.entry && (plugin.provides?.length ?? 0) > 0) return true;
  const contributes = plugin.contributes;
  if (!contributes) return false;
  return contributes.commands.length > 0
    || contributes.views.some((view) => ACTION_SLOTS.includes(view.slot));
}

export function setPluginService(pluginName: string, handle: AcquiredPluginSlot | null): void {
  if (!handle) {
    services.delete(pluginName);
    return;
  }
  services.set(pluginName, handle);
  for (const wake of serviceWaiters.get(pluginName) ?? []) wake(handle);
  serviceWaiters.delete(pluginName);
}

export function getPluginService(pluginName: string): AcquiredPluginSlot | null {
  const handle = services.get(pluginName);
  return handle && !handle.slotSignal.aborted ? handle : null;
}

export function waitForPluginService(pluginName: string, waitMs = 10_000): Promise<AcquiredPluginSlot> {
  const ready = getPluginService(pluginName);
  if (ready) return Promise.resolve(ready);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      serviceWaiters.get(pluginName)?.delete(done);
      reject(new Error(`Plugin "${pluginName}" did not start in time`));
    }, waitMs);
    function done(handle: AcquiredPluginSlot) {
      clearTimeout(timer);
      resolve(handle);
    }
    let bucket = serviceWaiters.get(pluginName);
    if (!bucket) {
      bucket = new Set();
      serviceWaiters.set(pluginName, bucket);
    }
    bucket.add(done);
  });
}

/** Calls `views[viewId].run(props, host)` for an action item the user picked. */
export async function runPluginViewAction(pluginName: string, viewId: string, props: unknown): Promise<void> {
  const handle = await waitForPluginService(pluginName);
  const run = handle.mod.views?.[viewId]?.run;
  if (typeof run !== 'function') {
    throw new Error(`Plugin "${pluginName}" does not export views["${viewId}"].run`);
  }
  await run(props, handle.hostApi);
}

// ---------------------------------------------------------------------------
// Host context shared by every view slot (kept current by GlobalPluginsRunner).

let hostContext: PluginHostContext | null = null;
const contextListeners = new Set<(ctx: PluginHostContext) => void>();

export function publishPluginHostContext(ctx: PluginHostContext): void {
  hostContext = ctx;
  for (const listener of [...contextListeners]) {
    try { listener(ctx); } catch { /* isolate plugin callback errors */ }
  }
}

export function getPluginHostContext(fallback: () => PluginHostContext): PluginHostContext {
  return hostContext ?? fallback();
}

export function subscribePluginHostContext(listener: (ctx: PluginHostContext) => void): () => void {
  contextListeners.add(listener);
  return () => {
    contextListeners.delete(listener);
  };
}

/** Test helper. */
export function resetPluginServices(): void {
  services.clear();
  serviceWaiters.clear();
  hostContext = null;
  contextListeners.clear();
}
