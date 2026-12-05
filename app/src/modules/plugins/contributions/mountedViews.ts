import { useSyncExternalStore } from 'react';

/** One plugin view mounted somewhere on the page right now (for the Inspector). */
export type MountedPluginView = {
  id: number;
  slot: string;
  pluginName: string;
  viewId: string;
  status: 'loading' | 'ready' | 'failed';
  error: string | null;
};

let mounted: readonly MountedPluginView[] = [];
let nextId = 0;
const listeners = new Set<() => void>();

function emit(next: readonly MountedPluginView[]) {
  mounted = next;
  for (const listener of listeners) listener();
}

/** Records a mounted view; call `update` when its state changes and `remove` when it unmounts. */
export function registerMountedView(entry: Omit<MountedPluginView, 'id'>): {
  update(patch: Partial<Pick<MountedPluginView, 'status' | 'error'>>): void;
  remove(): void;
} {
  nextId += 1;
  const id = nextId;
  emit([...mounted, { ...entry, id }]);
  return {
    update(patch) {
      emit(mounted.map((view) => (view.id === id ? { ...view, ...patch } : view)));
    },
    remove() {
      emit(mounted.filter((view) => view.id !== id));
    },
  };
}

export function listMountedViews(): readonly MountedPluginView[] {
  return mounted;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Every plugin view on the page, in mount order; updates as views come and go. */
export function useMountedPluginViews(): readonly MountedPluginView[] {
  return useSyncExternalStore(subscribe, listMountedViews, listMountedViews);
}
