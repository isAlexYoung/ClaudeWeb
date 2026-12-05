/**
 * Vite preset for ClaudeWeb plugins (`shared-react-18`).
 *
 *   // vite.config.js
 *   import { defineConfig } from 'vite';
 *   import { claudewebPlugin } from '@claudeweb/plugin-sdk/vite';
 *   export default defineConfig({ plugins: [claudewebPlugin({ entry: 'src/index.jsx' })] });
 *
 * `react`, `react-dom`, `react-dom/client`, `react/jsx-runtime` and `@claudeweb/ui` are
 * served from `window.__CLAUDEWEB_SHARED__` instead of being bundled, so plugin views use
 * ClaudeWeb's own React instance and components. Add "shared-react-18" to
 * `requiredCapabilities` so older hosts report the plugin as incompatible, and
 * "shared-ui-v2" as well when you use Switch, Select, Slider, Tabs, EmptyState or Icon.
 */

const PREFIX = '\0claudeweb-shared:';

const REACT_EXPORTS = [
  'Children', 'Component', 'Fragment', 'Profiler', 'PureComponent', 'StrictMode', 'Suspense',
  'cloneElement', 'createContext', 'createElement', 'createFactory', 'createRef', 'forwardRef',
  'isValidElement', 'lazy', 'memo', 'startTransition', 'useCallback', 'useContext', 'useDebugValue',
  'useDeferredValue', 'useEffect', 'useId', 'useImperativeHandle', 'useInsertionEffect',
  'useLayoutEffect', 'useMemo', 'useReducer', 'useRef', 'useState', 'useSyncExternalStore',
  'useTransition', 'version',
];

/** Modules the host shares, with the named exports a plugin may import from each. */
export const SHARED_MODULES = Object.freeze({
  react: REACT_EXPORTS,
  'react-dom': ['createPortal', 'findDOMNode', 'flushSync', 'hydrate', 'render', 'unmountComponentAtNode', 'unstable_batchedUpdates', 'version'],
  'react-dom/client': ['createRoot', 'hydrateRoot'],
  'react/jsx-runtime': ['Fragment', 'jsx', 'jsxs'],
  '@claudeweb/ui': [
    'Badge', 'Button', 'Card', 'CardContent', 'CardFooter', 'CardHeader', 'CardTitle',
    'Dialog', 'DialogContent', 'DialogTitle', 'DialogTrigger', 'Input', 'Tooltip',
    // Hosts with "shared-ui-v2":
    'EmptyState', 'Icon', 'ICON_NAMES', 'Select', 'Slider', 'Switch', 'Tabs', 'TabsContent', 'TabsList', 'TabsTrigger',
  ],
});

/** Source of the virtual module that stands in for `name` (exported for tests). */
export function sharedModuleSource(name) {
  const names = SHARED_MODULES[name];
  if (!names) throw new Error(`Unknown shared module "${name}"`);
  const lookup = name === '@claudeweb/ui' ? 'shared.ui' : `shared[${JSON.stringify(name)}]`;
  return [
    'const shared = globalThis.__CLAUDEWEB_SHARED__;',
    'if (!shared || shared.version !== 1) {',
    `  throw new Error(${JSON.stringify(`This plugin needs ClaudeWeb's shared runtime (shared-react-18) for "${name}".`)});`,
    '}',
    `const mod = ${lookup};`,
    'export default mod;',
    ...names.map((key) => `export const ${key} = mod.${key};`),
    '',
  ].join('\n');
}

/**
 * @param {{ entry?: string, outDir?: string, fileName?: string }} [options]
 *   entry: builds a single ES module (default output `dist/index.js`, matching `manifest.entry`).
 */
export function claudewebPlugin(options = {}) {
  const { entry, outDir = 'dist', fileName = 'index.js' } = options;
  return {
    name: 'claudeweb-plugin',
    enforce: 'pre',
    config() {
      const config = {
        esbuild: { jsx: 'automatic' },
        // The host loads one self-contained module; no code splitting into extra chunks.
        build: { outDir, emptyOutDir: true, target: 'es2020', cssCodeSplit: false },
      };
      if (entry) {
        config.build.lib = { entry, formats: ['es'], fileName: () => fileName };
        config.build.rollupOptions = { output: { inlineDynamicImports: true } };
      }
      return config;
    },
    resolveId(id) {
      return Object.prototype.hasOwnProperty.call(SHARED_MODULES, id) ? PREFIX + id : null;
    },
    load(id) {
      return id.startsWith(PREFIX) ? sharedModuleSource(id.slice(PREFIX.length)) : null;
    },
  };
}

export default claudewebPlugin;
