/**
 * Handlers for plugin commands (`commands-v1`). The manifest declares a command
 * (title, icon, shortcut); the plugin registers its handler with
 * `host.commands.register(id, handler)`, normally in `activate()`.
 */

type Handler = (args?: unknown) => void | Promise<void>;

const handlers = new Map<string, Handler>();
const waiters = new Map<string, Set<() => void>>();

const keyOf = (pluginName: string, commandId: string) => `${pluginName}\u0000${commandId}`;

export function registerPluginCommand(pluginName: string, commandId: string, handler: Handler, signal?: AbortSignal): () => void {
  const key = keyOf(pluginName, commandId);
  if (signal?.aborted) return () => {};
  handlers.set(key, handler);
  for (const wake of waiters.get(key) ?? []) wake();
  waiters.delete(key);
  const unregister = () => {
    if (handlers.get(key) === handler) handlers.delete(key);
    signal?.removeEventListener('abort', unregister);
  };
  signal?.addEventListener('abort', unregister, { once: true });
  return unregister;
}

export function hasPluginCommandHandler(pluginName: string, commandId: string): boolean {
  return handlers.has(keyOf(pluginName, commandId));
}

/**
 * Runs a plugin command. A plugin that is still activating gets `waitMs` to
 * register the handler; after that the command fails with a clear error.
 */
export async function executePluginCommand(pluginName: string, commandId: string, args?: unknown, waitMs = 5000): Promise<void> {
  const key = keyOf(pluginName, commandId);
  let handler = handlers.get(key);
  if (!handler) {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        waiters.get(key)?.delete(done);
        resolve();
      }, waitMs);
      function done() {
        clearTimeout(timer);
        resolve();
      }
      let bucket = waiters.get(key);
      if (!bucket) {
        bucket = new Set();
        waiters.set(key, bucket);
      }
      bucket.add(done);
    });
    handler = handlers.get(key);
  }
  if (!handler) {
    throw new Error(`Command "${commandId}" of plugin "${pluginName}" has no handler. The plugin must call host.commands.register("${commandId}", handler).`);
  }
  await handler(args);
}

/** Test helper. */
export function resetPluginCommands(): void {
  handlers.clear();
  waiters.clear();
}
