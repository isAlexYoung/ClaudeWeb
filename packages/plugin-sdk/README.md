# @claudeweb/plugin-sdk

Types, manifest schema, a backend host client and a checker for ClaudeWeb plugins. It targets
plugin API v3 and has no runtime dependencies.

> Not published to npm yet. Until it is, install it from the repository:
> `npm install --save-dev <path-to-ClaudeWeb>/packages/plugin-sdk`, or copy
> `index.d.ts` and `manifest.schema.json` into your plugin.

The quickest start is the scaffolder in `packages/create-claudeweb-plugin`.

## Types

```ts
import type { ClaudeWebPluginModule, PluginHostApi } from '@claudeweb/plugin-sdk';

const plugin: ClaudeWebPluginModule = {
  async activate(host: PluginHostApi) {
    if (host.storage.server) {
      const { value } = await host.storage.server.get<{ count: number }>('state');
      host.log?.('info', `restored ${value?.count ?? 0}`);
    }
  },
};
export default plugin;
```

The same declarations are in `doc/plugin-sdk/claudeweb-plugin.d.ts`. That copy is for plugins that
vendor the file.

## Manifest schema

Add `"$schema": "https://raw.githubusercontent.com/isAlexYoung/ClaudeWeb/main/doc/plugin-sdk/manifest.schema.json"`
to `manifest.json` for completion in your editor, or point at `node_modules/@claudeweb/plugin-sdk/manifest.schema.json`.

## Backend host client

ClaudeWeb starts a plugin backend with `CLAUDEWEB_HOST_URL` and `CLAUDEWEB_PLUGIN_TOKEN` set. The
client reads both from the environment:

```js
const { createHostClient, reportReady } = require('@claudeweb/plugin-sdk/server');

const host = createHostClient();
const info = await host.info();                 // name, API version, granted permissions
await host.storage.set('state', { count: 1 });  // needs the storage:server permission
reportReady(port);                              // prints {"ready":true,"port":...}
```

Errors are `HostApiError` with `status` and `code` (`PLUGIN_PERMISSION_DENIED`,
`PLUGIN_STORAGE_CONFLICT`, `PLUGIN_STORAGE_QUOTA`, `PLUGIN_TOKEN_INVALID`, ...).

The browser (`host.storage.server`) and the backend share the same store. When either one writes,
`host.storage.server.onChange` fires in every open browser.

## Permissions

| Permission | Risk | Available in API v3 |
| --- | --- | --- |
| `storage:server` | low | yes |
| `notifications` | low | reserved |
| `sessions:read` | medium | yes (`host.sessions`, backend `sessions`) |
| `chat:read`, `chat:write` | high | yes (transcripts and event text; `host.chat`, backend `chat`) |
| `claude:query`, `claude:plugin` | high | yes (`host.claude`, backend `claude`; `claudePlugin`, `contributes.systemPromptAppend`) |
| `agent:hooks`, `agent:tools` | high | yes (`agentHooks`, `contributes.tools`; answer them with `createAgentRequestHandler`) |

Declare what you need in `manifest.permissions` and set `"minPluginApi": 3`. The user grants
permissions in Settings > Extensions > Details, and the server checks them on every call. Any
other string in `permissions` (for example `"media"`) is shown to the user for information only.

## CLI

```
npx claudeweb-plugin check [dir]               # validate manifest, files and integrity
npx claudeweb-plugin integrity [dir] --write   # store SHA-256 digests in build.integrity
```

`check` applies the same rules ClaudeWeb applies on install. To try a plugin before you publish it,
load its folder in Settings > Extensions > Add > Plugin > "Load a plugin from a development folder".
ClaudeWeb loads the folder in place, skips integrity checks and reloads the plugin when its files
change.

## License

MIT. ClaudeWeb itself is AGPL-3.0-or-later; this package is MIT so plugins can use it under any license.
