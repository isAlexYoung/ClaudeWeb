# __DISPLAY_NAME__

A ClaudeWeb plugin (plugin API v3) with a Node.js backend. The settings panel calls the backend
through `host.rpc`, and the backend keeps notes in server storage through the host API.

- `index.js`: browser module that ClaudeWeb loads into the settings panel.
- `server.cjs`: backend that ClaudeWeb starts. It must print `{"ready":true,"port":...}` within 10 seconds.
- `host-client.cjs`: a copy of `@claudeweb/plugin-sdk/server`, so the plugin needs no `npm install`.

## Try it

1. Put this folder on the machine that runs ClaudeWeb.
2. In ClaudeWeb, open Settings > Extensions > Add > Plugin > "Load a plugin from a development folder"
   and enter the folder's absolute path.
3. Grant `storage:server` when ClaudeWeb asks for it, then open the panel.

ClaudeWeb restarts the backend when you save `server.cjs` and reloads the panel when you save
`index.js`. The backend's console output appears in Settings > Extensions > Details > Logs.

## Check before publishing

```
npx claudeweb-plugin check
```
