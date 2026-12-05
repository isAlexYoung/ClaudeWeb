import type { PluginServiceImplementation } from '@/shared/types';

/**
 * Page half of `host.services` (capability `services-v1`): plugins running in
 * the page offer objects under the names their manifest `provides`, and other
 * plugins look them up. One provider per name; the first one wins until it
 * stops. Backend services go through the server instead (see the SDK).
 */

type Provided = { provider: string; implementation: PluginServiceImplementation; token: symbol };
type AvailableListener = (service: PluginServiceImplementation, provider: string) => void;

const provided = new Map<string, Provided>();
const availableListeners = new Map<string, Set<AvailableListener>>();
const unavailableListeners = new Map<string, Set<() => void>>();

function listenersOf<T>(map: Map<string, Set<T>>, name: string): Set<T> {
  let bucket = map.get(name);
  if (!bucket) {
    bucket = new Set();
    map.set(name, bucket);
  }
  return bucket;
}

function removeListener<T>(map: Map<string, Set<T>>, name: string, listener: T): void {
  const bucket = map.get(name);
  bucket?.delete(listener);
  if (bucket && bucket.size === 0) map.delete(name);
}

function call(fn: () => void): void {
  try { fn(); } catch { /* one plugin's listener must not break another's */ }
}

/**
 * Offers `implementation` as `name` on behalf of `provider`. Returns the dispose
 * function; the offer also ends when `signal` aborts (the plugin stopped).
 */
export function provideService(
  provider: string,
  name: string,
  implementation: PluginServiceImplementation,
  signal: AbortSignal,
): () => void {
  if (signal.aborted) return () => {};
  const current = provided.get(name);
  if (current && current.provider !== provider) {
    throw new Error(`Service "${name}" is already provided by plugin "${current.provider}"`);
  }
  const token = Symbol(name);
  provided.set(name, { provider, implementation, token });
  for (const listener of [...(availableListeners.get(name) ?? [])]) call(() => listener(implementation, provider));
  const dispose = () => {
    signal.removeEventListener('abort', dispose);
    if (provided.get(name)?.token !== token) return;
    provided.delete(name);
    for (const listener of [...(unavailableListeners.get(name) ?? [])]) call(listener);
  };
  signal.addEventListener('abort', dispose, { once: true });
  return dispose;
}

export function getService(name: string): { provider: string; implementation: PluginServiceImplementation } | null {
  const entry = provided.get(name);
  return entry ? { provider: entry.provider, implementation: entry.implementation } : null;
}

/** Calls `listener` now when the service is offered, and each time it is offered again. Ends with `signal`. */
export function onServiceAvailable(name: string, listener: AvailableListener, signal: AbortSignal): () => void {
  if (signal.aborted) return () => {};
  listenersOf(availableListeners, name).add(listener);
  const entry = provided.get(name);
  if (entry) call(() => listener(entry.implementation, entry.provider));
  const unsubscribe = () => {
    signal.removeEventListener('abort', unsubscribe);
    removeListener(availableListeners, name, listener);
  };
  signal.addEventListener('abort', unsubscribe, { once: true });
  return unsubscribe;
}

export function onServiceUnavailable(name: string, listener: () => void, signal: AbortSignal): () => void {
  if (signal.aborted) return () => {};
  listenersOf(unavailableListeners, name).add(listener);
  const unsubscribe = () => {
    signal.removeEventListener('abort', unsubscribe);
    removeListener(unavailableListeners, name, listener);
  };
  signal.addEventListener('abort', unsubscribe, { once: true });
  return unsubscribe;
}

export function whenServiceAvailable(name: string, signal: AbortSignal, timeoutMs = 10_000): Promise<PluginServiceImplementation> {
  const ready = provided.get(name);
  if (ready) return Promise.resolve(ready.implementation);
  return new Promise((resolve, reject) => {
    let unsubscribe = () => {};
    const timer = setTimeout(() => {
      unsubscribe();
      reject(Object.assign(new Error(`No plugin provided the service "${name}" in time`), { code: 'PLUGIN_SERVICE_UNAVAILABLE' }));
    }, timeoutMs);
    const abort = () => {
      clearTimeout(timer);
      unsubscribe();
      reject(Object.assign(new Error('The plugin stopped'), { name: 'AbortError' }));
    };
    if (signal.aborted) {
      abort();
      return;
    }
    signal.addEventListener('abort', abort, { once: true });
    unsubscribe = onServiceAvailable(name, (implementation) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      queueMicrotask(() => unsubscribe());
      resolve(implementation);
    }, signal);
  });
}

/** Names currently offered, with their provider (for the extension details view). */
export function listProvidedServices(): Array<{ name: string; provider: string }> {
  return [...provided.entries()].map(([name, entry]) => ({ name, provider: entry.provider }));
}

/** Test helper. */
export function resetServiceRegistry(): void {
  provided.clear();
  availableListeners.clear();
  unavailableListeners.clear();
}
