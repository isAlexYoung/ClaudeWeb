/** Options for {@link claudewebPlugin}. */
export type ClaudeWebVitePluginOptions = {
  /** Builds this file as one ES module (library mode). Omit to keep your own `build` settings. */
  entry?: string;
  /** Default `dist`. */
  outDir?: string;
  /** Default `index.js`; match it in `manifest.entry` (e.g. `dist/index.js`). */
  fileName?: string;
};

/** A Vite plugin object (typed loosely so the SDK does not depend on Vite). */
export type ClaudeWebVitePlugin = {
  name: string;
  enforce: 'pre';
  config: () => Record<string, unknown>;
  resolveId: (id: string) => string | null;
  load: (id: string) => string | null;
};

/**
 * Serves `react`, `react-dom`, `react-dom/client`, `react/jsx-runtime` and `@claudeweb/ui`
 * from ClaudeWeb's shared runtime (`window.__CLAUDEWEB_SHARED__`) instead of bundling them.
 * Add `"shared-react-18"` to the manifest's `requiredCapabilities`.
 */
export declare function claudewebPlugin(options?: ClaudeWebVitePluginOptions): ClaudeWebVitePlugin;
export default claudewebPlugin;

/** Shared module ids and the named exports a plugin may import from each. */
export declare const SHARED_MODULES: Readonly<Record<'react' | 'react-dom' | 'react-dom/client' | 'react/jsx-runtime' | '@claudeweb/ui', readonly string[]>>;

/** Source of the virtual module that replaces a shared module id. */
export declare function sharedModuleSource(name: keyof typeof SHARED_MODULES): string;
