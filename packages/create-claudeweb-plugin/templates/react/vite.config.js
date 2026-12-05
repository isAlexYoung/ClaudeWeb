import { defineConfig } from 'vite';
import { claudewebPlugin } from '@claudeweb/plugin-sdk/vite';

// Builds src/index.jsx into one ES module, dist/index.js (the manifest's "entry").
// react, react-dom and @claudeweb/ui come from ClaudeWeb at runtime instead of
// being bundled, so the views use the app's own React and components.
export default defineConfig({ plugins: [claudewebPlugin({ entry: 'src/index.jsx' })] });
