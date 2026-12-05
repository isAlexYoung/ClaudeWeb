# create-claudeweb-plugin

Creates a ready-to-load ClaudeWeb plugin (plugin API v3).

```
npm create claudeweb-plugin my-plugin
npm create claudeweb-plugin my-notes -- --template server --display-name "My Notes"
npm create claudeweb-plugin my-panel -- --template react
npm create claudeweb-plugin my-helper -- --template claude
```

> Not published to npm yet. From a ClaudeWeb checkout, run
> `node packages/create-claudeweb-plugin/index.cjs my-plugin --template server`.

| Template | What you get |
| --- | --- |
| `basic` | Overlay badge and settings panel. Plain ES module, no build step. Uses events, server storage and logs. |
| `server` | Settings panel with a Node.js backend. The backend reads and writes server storage through the host API. |
| `react` | Inspector section and a command-palette command in React. Vite (with the SDK's preset) builds `src/index.jsx` into `dist/index.js` against ClaudeWeb's own React and `@claudeweb/ui`. Run `npm install` and `npm run dev` before loading it. |
| `claude` | Extends Claude itself: a native Claude Code plugin folder (`claude/`: slash command, subagent, skill), a hook after each Edit/Write, a `count_todos` tool and a system prompt line, answered by a backend that needs no `npm install`. |

Until `@claudeweb/plugin-sdk` is on npm, the `react` template's `package.json` links the SDK
from the checkout the scaffolder runs from (`file:…/packages/plugin-sdk`).

Load the generated folder in Settings > Extensions > Add > Plugin > "Load a plugin from a development
folder". ClaudeWeb reloads the plugin when a file changes. Before publishing, run
`npx claudeweb-plugin check` from `@claudeweb/plugin-sdk`.

## License

MIT. ClaudeWeb itself is AGPL-3.0-or-later; this package is MIT so plugins can use it under any license.
