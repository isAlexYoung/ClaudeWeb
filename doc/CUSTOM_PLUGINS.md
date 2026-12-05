# Custom plugins (Plugin Host v3)

ClaudeWeb plugins extend the workspace with tabs, full-screen backgrounds (such as wallpapers), floating overlays (such as desktop pets or widgets), custom settings panels, custom Appearance fonts (`fonts-v1`), and optional local Node.js backends.

## Developer Kit & Reference Plugin

Third-party repositories do not need to depend on ClaudeWeb's internal source tree:

- **SDK package**: [packages/plugin-sdk](../packages/plugin-sdk/README.md) (`@claudeweb/plugin-sdk`) has the TypeScript types, the manifest schema, a backend host client (`@claudeweb/plugin-sdk/server`) and the `claudeweb-plugin` CLI (`check`, `integrity --write`). It is not on npm yet; install it from a ClaudeWeb checkout.
- **Scaffolder**: [packages/create-claudeweb-plugin](../packages/create-claudeweb-plugin/README.md) creates a ready-to-load plugin from one of four templates: `basic` (overlay + settings, no build step), `server` (settings + Node.js backend), `react` (an inspector section in React, built with the Vite preset below) or `claude` (a native Claude Code plugin folder with a command, subagent and skill, plus a hook, a tool and a system prompt line).
- **Examples**: [examples/plugins](../examples/plugins/README.md) has build-free plugins for the [UI extension points](#ui-extension-points-contributes-api-v3): a CSV table (`markdown.fence`), a Bash tool view (`tool.view` + `chat:read`), a pomodoro timer (`inspector.section`, commands, a shortcut, Arabic RTL strings) and a theme with no code.
- **Vite preset**: `@claudeweb/plugin-sdk/vite` builds a React plugin against ClaudeWeb's own React (see [Shared React runtime](#shared-react-runtime-shared-react-18)).
- **Standalone TypeScript declarations**: [doc/plugin-sdk/claudeweb-plugin.d.ts](plugin-sdk/claudeweb-plugin.d.ts) — copy into your plugin repo (e.g. `types/claudeweb-plugin.d.ts`) for full `PluginHostApi` / `ClaudeWebPluginModule` typing.
- **Manifest JSON Schema**: [doc/plugin-sdk/manifest.schema.json](plugin-sdk/manifest.schema.json) — add `"$schema": "https://raw.githubusercontent.com/isAlexYoung/ClaudeWeb/main/doc/plugin-sdk/manifest.schema.json"` to `manifest.json` for editor validation and autocomplete.
- **Complete runnable reference repository**: [isAlexYoung/claudeweb-wallpaper](https://github.com/isAlexYoung/claudeweb-wallpaper) — demonstrates `background` + `settings` slots, zero-dependency prebuilt SHA-256 bundles, Scoped Media Tickets with `Range`/`206` video streaming, `/plugin-ws/:name` live sync, optimistic locking, and login-screen snapshots.

## Security & Trust Model

ClaudeWeb currently uses a **Trusted Plugin Model**, not an OS or browser sandbox:

- **Frontend code** runs directly inside the authenticated ClaudeWeb origin (the same DOM and JS context as the app).
- **Backend code** runs as a child Node.js process under the `claudeweb` service user with a reduced environment (`PATH`, `HOME`, `NODE_ENV`, `PLUGIN_NAME`, `PLUGIN_DATA_DIR`, `CLAUDEWEB_HOST_VERSION`, `CLAUDEWEB_PLUGIN_API_VERSION`, `CLAUDEWEB_HOST_URL`, `CLAUDEWEB_PLUGIN_TOKEN`).
- **Host-enforced protections**: plugin-directory path traversal checks, authenticated RPC/asset/WebSocket proxy, short-lived Scoped Media Tickets (bound to plugin + path + active login session, safe MIME whitelist with magic-byte sniffing, no SVG/HTML), single-active background slot arbitration, atomic staging updates, prebuilt artifact SHA-256 verification, and non-sensitive public login-screen snapshots.
- **Enforced permissions (API v3)**: the host APIs listed under [Permissions](#permissions-api-v3) work only after the user grants the permission, and the server checks the grant on every call. Any other string in `permissions` is declarative metadata for reviewers and users.
- **Not enforced as a hard sandbox**: frontend code can still reach anything the signed-in page can, frontend CSS `z-index` layering is a convention rather than a DOM security boundary, and backend processes share the `claudeweb` user's filesystem permissions. Permissions limit what the host APIs hand out; they do not isolate plugin code.

**Only install plugins whose source code you have reviewed or from authors you trust.**

## Install, Manage & Recovery

Open **Settings → Extensions → Add**. The **Plugin** tab installs from a Git repository URL (add `#<tag>`, `#<branch>` or `#<commit>` to pin a version), from npm (`npm:<package>@<range>`), or from an uploaded `.tgz`; the **Discover** tab installs from plugin indexes you added (see [Distribution](#distribution-sources-and-indexes)).

Every install starts with a **confirmation**. ClaudeWeb first fetches the source into a staging folder (`.tmp-review-*`) and reads `manifest.json` without installing dependencies or running anything from it, then shows: the permissions with their risk (each can be unchecked), whether installing runs `npm install --ignore-scripts` and which `build` script it runs, what the plugin adds to Claude (native commands, subagents, skills and MCP servers, hooks, tools, system prompt text), whether it runs a backend process, and which dependencies are missing. Only after the user confirms is the plugin built, installed and given the permissions left checked; declining removes the fetched copy, and an unconfirmed fetch expires after 15 minutes. Updating an installed plugin skips the confirmation; permissions a new version adds wait for approval and the details dialog opens on them. Installed plugins appear in the list with:

- **Open Panel** (for plugins declaring the `settings` slot) — opens a drawer or modal directly in the workspace.
- **Enable / Disable** switch — disabling a plugin immediately stops its backend, revokes its media tickets, clears its injected styles and login-screen snapshot, and unmounts its UI layers.
- **Pull latest from Git** — updates run in an isolated staging copy (`.tmp-update-*`) and swap atomically only after install, build, and integrity checks succeed; failures leave the existing installation intact.
- **Uninstall** — removes the plugin directory while keeping persistent user data in `~/.claude-code-ui/plugin-data/<name>/` by default unless *"Also delete saved plugin data"* is checked.

### Emergency Recovery

If a broken third-party plugin interferes with the interface:

1. **Browser Safe Mode**: append `?safe-plugins=1` (or `#safe-plugins`) to the ClaudeWeb URL. No third-party frontend plugin code executes while Safe Mode is active, so you can open **Settings → Plugins** and disable or remove the offending plugin.
2. **Boot Crash Guard**: if a plugin crashes during startup, the host remembers it for the session and skips it on reload while showing a **Restart** action in Settings.
3. **Server CLI**: run `sudo claudeweb plugins --disable-all` over SSH to disable every third-party plugin, clear the public login appearance snapshot, and restart `claudeweb.service`.

## Slots & Multi-Plugin Arbitration

A plugin declares one or more slots in `manifest.json` (`slots: [...]`; v1 `slot: "tab"` remains fully supported):

| Slot | Mount Container | Cardinality & Behavior |
| --- | --- | --- |
| `tab` | Workspace main tab (`More → <Plugin>`) | Multi-active; mounted on demand via `mount(container, host)`. |
| `background` | `#cw-plugin-background-layer` (`z-0`) | **Strictly single-active**. Enabling a second background plugin returns `409 BACKGROUND_SLOT_OCCUPIED` until the user confirms switching. Only the active background plugin receives `host.surface`. |
| `overlay` | `#cw-plugin-overlay-layer` (`z-[38]`) | Multi-active; deterministic order by `overlayOrder` (then name), below modals and sudo prompts. |
| `settings` | Host drawer or modal (`PluginSettingsPanel`) | Opened on demand from **Settings → Plugins → Open Panel** via `mountSettings(container, host)`. Drawer mode hides the Settings backdrop so visual edits (like wallpapers) preview live over the workspace. |

## UI Extension Points (`contributes`, API v3)

Besides whole slots, a plugin can add small pieces of UI where ClaudeWeb already has them. They are declared in `manifest.contributes`, so the host can lay out menus and Settings before any plugin code loads, and the user can hide each view or rebind each shortcut in **Settings → Extensions → Details → Contributions**. A plugin that only contributes gets no tab page; a theme-only plugin needs no `entry` at all.

```json
{
  "manifestVersion": 3,
  "minPluginApi": 3,
  "requiredCapabilities": ["slots:inspector.section", "commands-v1", "i18n-v1"],
  "name": "pomodoro",
  "displayName": "%name%",
  "entry": "index.js",
  "contributes": {
    "views": [{ "id": "timer", "slot": "inspector.section", "title": "%view.timer%", "when": "!isMobile" }],
    "commands": [{ "id": "toggle", "title": "%command.toggle%", "category": "%name%" }],
    "keybindings": [{ "command": "toggle", "key": "mod+alt+p" }],
    "themes": []
  }
}
```

### Views

The entry module exports `views`, keyed by view id. Panel views implement `mount(container, props, host)`, optionally `update(props, container)` and `unmount(container)`; without `update` the host unmounts and mounts again when the props change. Action views (`*.action`) are menu items or buttons drawn by the host from the manifest's `title` and `icon`, and implement `run(props, host)`.

One view object serves every place it is mounted (a fence view is mounted once per code block, a tool view once per tool call), so keep per-mount state keyed by `container`, for example in a `WeakMap`.

| Slot | Where | Props |
| --- | --- | --- |
| `inspector.section` | Collapsible section in the workspace's right-hand inspector | `{ project, session }` |
| `sidebar.section` | Collapsible section in the left sidebar, after Recents | `{ project }` |
| `sidebar.session.action` (action) | Conversation menu (chat) or inline button (code) | `{ sessionId, title, projectPath }` |
| `header.action` (action) | Button in the workspace header | `{ project, session }` |
| `composer.action` (action) | Item in the composer's **+** menu | `{ sessionId, composer }` |
| `composer.dock` | Strip above the message input (at most two at a time) | `{ sessionId, isRunning, composer }` |
| `message.action` (action) | Button under user and assistant messages | `{ messageId, role, text? }` |
| `tool.view` (keyed by tool name) | Replaces the built-in rendering of that tool | `{ toolName, mode, status, input?, result? }` |
| `markdown.fence` (keyed by language) | Replaces fenced code blocks of that language in replies | `{ language, code, isStreaming }` |
| `settings.section` | A page in the Settings sidebar | `{}` |

- `composer` is `{ insertText(text), addAttachment(file) }`; it changes the draft and never sends.
- `text` (`message.action`) and `input` / `result` (`tool.view`) are conversation content and are passed only when the user has granted `chat:read`.
- Keyed slots use one view per key: the lowest `order`, then the first plugin by name. Until the view has mounted, and if it fails, the built-in rendering stays, so a broken plugin never hides a tool call or a code block. `markdown.fence` views also receive `update()` calls while a reply streams (`isStreaming: true`), and are not used when a conversation is exported.
- A view that throws or takes more than 10 s to mount is logged to **Details → Logs** and replaced by the built-in rendering or a short error.

### `when` clauses

`views[].when`, `commands[].when` and `keybindings[].when` hide a contribution unless the clause is true. Variables: `isMobile`, `hasProject`, `hasSession`, `isRunning` (the agent is working in the current conversation), `themeMode`, `locale`. Operators: `!`, `&&`, `||`, parentheses, and `name == word` / `name != word` comparisons, e.g. `hasProject && themeMode == dark`. A clause that does not parse is rejected on install and treated as false at run time; no plugin code runs to evaluate it.

### Commands and shortcuts

Commands appear in the command palette under **Plugins**. The plugin registers each handler with `host.commands.register(id, handler)`, normally in `activate()`.

Shortcuts use `mod` for Cmd on macOS and Ctrl elsewhere (`key`), with an optional macOS-only `mac` chord. ClaudeWeb's own shortcuts always win, and when two plugins use the same chord the first plugin by name wins; Settings shows both conflicts. While the user types in a text field, the terminal or an editor, only chords with Ctrl or Cmd fire. Users can record a different chord, turn a shortcut off, or give one to a command that ships without it.

### Language packs (`i18n-v1`)

Ship `locales/<code>.json` files:

```json
{ "meta": { "displayName": "番茄钟", "description": "…" }, "strings": { "view.timer": "专注计时", "left": "剩余 {{time}}" } }
```

Manifest text written as `%key%` (`displayName`, `description`, view and command titles, theme labels) is replaced in the interface language, falling back to the base language (`zh` for `zh-CN`) and then `en`. In code, `host.i18n.t(key, vars)` does the same, and `host.i18n.dir` / `host.context.dir` say whether to lay out right to left (Arabic, Persian, Pashto, Hebrew).

### Themes (`themes-v1`)

`contributes.themes` adds cards to **Settings → Appearance**. Each theme names a `base` (`warm`, `light` or `dark`) and overrides some host tokens: HSL triplets such as `"220 20% 10%"` for colours (`--background`, `--primary`, …), a length for `--radius`, and hex colours for the `--workspace-*` surfaces. Any other token or value is rejected, so a theme cannot inject CSS. See [examples/plugins/dusk-theme](../examples/plugins/dusk-theme/manifest.json).

### Shared React runtime (`shared-react-18`)

ClaudeWeb publishes `window.__CLAUDEWEB_SHARED__` with its `react`, `react-dom`, `react-dom/client`, `react/jsx-runtime` and a few components (`ui.Button`, `Badge`, `Card…`, `Dialog…`, `Input`, `Tooltip`). A React plugin built with the SDK's Vite preset imports these instead of bundling a second React, so its views share the app's React instance and styling:

```js
// vite.config.js
import { defineConfig } from 'vite';
import { claudewebPlugin } from '@claudeweb/plugin-sdk/vite';

export default defineConfig({ plugins: [claudewebPlugin({ entry: 'src/index.jsx' })] }); // → dist/index.js
```

```jsx
import { createRoot } from 'react-dom/client';
import { Button } from '@claudeweb/ui';

const roots = new WeakMap();
export const views = {
  timer: {
    mount(container, props) { const root = createRoot(container); roots.set(container, root); root.render(<Button>{props.project?.name}</Button>); },
    unmount(container) { roots.get(container)?.unmount(); roots.delete(container); },
  },
};
```

Add `"shared-react-18"` to `requiredCapabilities` so older hosts report the plugin as incompatible instead of failing at load.

Hosts with **`shared-ui-v2`** also share these, styled with the host's theme tokens and right-to-left aware (add `"shared-ui-v2"` to `requiredCapabilities` when you use them):

| Component | Use |
| --- | --- |
| `Switch` | `<Switch checked={on} onCheckedChange={setOn} aria-label="Sound" />` (`role="switch"`) |
| `Select` | `<Select value={v} onValueChange={setV} options={[{ value: 'a', label: 'A' }]} />` (a native `<select>`) |
| `Slider` | `<Slider value={n} min={0} max={10} onValueChange={setN} />` |
| `Tabs`, `TabsList`, `TabsTrigger`, `TabsContent` | `<Tabs defaultValue="a"><TabsList><TabsTrigger value="a">A</TabsTrigger></TabsList><TabsContent value="a">…</TabsContent></Tabs>`; arrow keys move between tabs |
| `EmptyState` | `<EmptyState icon="Archive" title="No notes yet" description="…" action={<Button>Add</Button>} />` |
| `Icon`, `ICON_NAMES` | `<Icon name="Star" size={16} />` from a curated set of the app's icons (lucide); `ICON_NAMES` lists them. Bundle `lucide-react` yourself for others. |

### Checking a plugin

`npx claudeweb-plugin check <dir>` applies the same `contributes` rules as the host (slots, keys, `when` grammar, chords, theme tokens), warns about shortcuts that clash with ClaudeWeb's, and reports `%key%` placeholders missing from `locales/en.json`.

## Permissions (API v3)

Declare the permissions you need in `manifest.permissions` and set `"minPluginApi": 3`. The install confirmation lists them and grants the ones the user leaves checked; later changes are made in **Details → Permissions**, and a plugin with ungranted permissions shows a notice on its card. Grants are stored per plugin, dropped when the plugin stops declaring them, and checked live: revoking a permission takes effect on the next request, and the plugin reloads in open browsers.

| Permission | Risk | Host API | Available |
| --- | --- | --- | --- |
| `storage:server` | low | Server key-value storage (`host.storage.server`, backend `/api/plugin-host/v1/storage`) | yes |
| `notifications` | low | Notifications through the user's channels (`host.notifications`, backend `/v1/notifications`) | yes |
| `sessions:read` | medium | Session list and details (`host.sessions`, backend `/v1/sessions`); session titles in events | yes |
| `chat:read` | high | Conversation content: `input`/`result` of `tool.view`, `text` of `message.action`, transcripts (`host.sessions.messages`), text in agent events | yes |
| `chat:write` | high | Send messages, start chats, stop runs (`host.chat`, backend `/v1/chat/*`) | yes |
| `claude:query` | high | One-off Claude replies without tools (`host.claude`, backend `/v1/claude/query`) | yes |
| `claude:plugin` | high | Load a native Claude Code plugin (`claudePlugin`) and add to the system prompt (`contributes.systemPromptAppend`) | yes |
| `agent:hooks` | high | Claude Code hooks forwarded to the backend (`agentHooks`) | yes |
| `agent:tools` | high | MCP tools served by the backend (`contributes.tools`) | yes |

In the browser, read the current state with `host.permissions` (`declared`, `granted`, `pending`, `has(name)`); a denied host call fails with `403 PLUGIN_PERMISSION_DENIED` and `details.permission`.

## Notifications (`notifications-v1`)

With `notifications` granted, a plugin can send the user a notification through the channels they turned on in **Settings → Notifications** (web push, desktop). It is titled with the plugin's display name, so the user can tell who sent it:

```js
await host.notifications.send({ title: 'Build failed', body: '3 tests failed in api/', tag: 'ci', sessionId });
```

```js
// Backend (host client from the SDK)
await host.notifications.send({ body: 'Nightly report is ready' });
```

- `body` (required, up to 300 characters) and `title` (up to 80) are sent as plain text on one line. `sessionId` makes a click open that session; a later notification with the same `tag` replaces the earlier one.
- Each plugin may send 10 a minute (`429 PLUGIN_NOTIFICATION_LIMIT`); identical messages within 20 seconds are sent once. Bad input fails with `400 INVALID_PLUGIN_NOTIFICATION`.
- Nothing is sent while the user has no channel turned on; the call still succeeds. Each notification is written to the plugin's log.
- Backend endpoint: `POST /api/plugin-host/v1/notifications`; browser route: `POST /api/plugins/:name/notifications`.

## Server Storage (`storage-server-v1`)

With `storage:server` granted, the browser (`host.storage.server`) and the plugin backend (host API) share one key-value store per plugin, kept in `~/.claude-code-ui/plugin-data/<name>/kv.json`:

```js
const store = host.storage.server; // undefined until storage:server is granted
if (store) {
  const { value, revision } = await store.get('state');
  await store.set('state', { count: (value?.count ?? 0) + 1 }, { ifRevision: revision });
  // Returns an unsubscribe function; also unsubscribes when the plugin deactivates.
  store.onChange((change) => console.log(change.key, change.revision, change.deleted));
}
```

- Keys are 1–128 characters of letters, digits and `._:/-`, starting with a letter or digit (no `..`). Values are any JSON.
- Limits: 256 KiB per value and 10 MiB per plugin (`413 PLUGIN_STORAGE_QUOTA`).
- Every key has a `revision`. Pass `ifRevision` to `set` / `delete` for optimistic locking; a stale revision returns `409 PLUGIN_STORAGE_CONFLICT`. Pass `ifRevision: 0` to write only if the key does not exist yet.
- Every write, from the browser or the backend, fires `onChange` in every open browser.
- `host.storage.get/set/remove` (namespaced `localStorage`) is still there for per-browser state.

## Conversations and Claude Code (API v3)

These APIs let a plugin follow and drive conversations, and extend Claude Code itself. Everything on the agent side goes through Claude Code's own mechanisms (plugins, hooks, MCP tools, the system prompt), so a plugin behaves the same way a user's own Claude Code setup does. Each feature needs its permission, and the user sees all of them as high risk.

### Agent events (`agent-events-v2`)

Every enabled plugin can follow what happens in all sessions, in order:

| Event | Fields | Needs |
| --- | --- | --- |
| `run:started`, `run:finished` | `provider`; `outcome` (`completed`/`cancelled`/`error`), `exitCode` | — |
| `tool:started`, `tool:finished` | `toolId`, `toolName`; `isError`, `durationMs` | — (`input`, `output` need `chat:read`) |
| `permission:requested`, `permission:resolved` | `requestId`, `toolName`; `outcome` | — (`input` needs `chat:read`) |
| `task:updated` | `taskId`, `toolUseId`, `event`, `status` | — (`summary`, `description` need `chat:read`) |
| `session:created`, `…renamed`, `…deleted`, `…archived` | `sessionId` | — (`title`, `projectPath` need `sessions:read`) |
| `cron:changed` (`cron-events-v1`) | `crons`: the session's whole schedule after each change (`id`, `kind` `cron`/`wakeup`, `schedule`, `humanSchedule`, `recurring`, `nextFireAt`, `expiresAt`) | — (each job's `prompt`, `reason` need `chat:read`) |
| `chat:message`, `chat:delta`, `chat:error` | `role`, `text`; `text`; `message` | `chat:read` |

Every event has `seq` (global, increasing), `timestamp` and `sessionId`. `chat:delta` (streamed reply text) is live only and is never replayed. The host keeps the last 1000 other events.

```js
// Browser
const stop = host.events.on('tool:finished', (e) => console.log(e.toolName, e.durationMs, e.isError));
const { events, latestSeq, gap } = await host.events.replay(lastSeenSeq); // catch up after a reload
```

```js
// Backend: SSE from GET /api/plugin-host/v1/events?since=<seq>, wrapped by the SDK
for await (const event of host.events.stream({ since: 0 })) {
  if (event.type === 'run:finished') console.log(event.sessionId, event.outcome);
}
```

### Sessions and chat (`sessions-v1`, `chat-api-v1`)

```js
const page = await host.sessions.list({ limit: 20, status: 'active' }); // sessions:read
const details = await host.sessions.get(page.conversations[0].sessionId); // sessions:read
const { messages } = await host.sessions.messages(details.sessionId, { limit: 50 }); // chat:read, newest page first

await host.chat.send(details.sessionId, 'Run the tests again', { permissionMode: 'plan' }); // chat:write
const { session } = await host.chat.create('/home/me/project', 'Summarize the README');   // chat:write
await host.chat.abort(session.sessionId);
```

- Turns run as the app's user and show up in the app like any other: the session list, live streaming, and permission prompts for tools.
- `permissionMode` may be `default`, `plan` or `acceptEdits`; never `bypassPermissions`. Tool calls still ask the user unless their own settings allow them.
- A message to a busy session is queued (`status: 'queued'`) and sent when the session is idle, like a message typed while Claude is working.
- Messages are up to 100,000 characters. Every send, new chat and stop is written to the plugin's log.

### The composer (`composer-api-v1`)

```js
if (await host.composer.insert('Review the diff above.')) await host.composer.focus(); // chat:write
const draft = await host.composer.getText(); // chat:read; null when no chat is open
```

`host.composer` reaches the message input of the chat on screen: `insert(text)` appends after a space, `setText(text)` replaces the draft, `focus()` moves the caret there, `getText()` reads the draft and `sessionId()` says which conversation it belongs to (null on a new chat). It never sends; the user does. The write methods need `chat:write`, `getText` needs `chat:read`, and the member is present with either. With no chat open the write methods resolve `false` and `getText` resolves `null`. Text is up to 100,000 characters.

### One-off Claude queries (`claude-query-v1`)

```js
const reply = await host.claude.query('Name this color: #3a7bd5', { systemPrompt: 'Answer with two words.', effort: 'low' });
for await (const chunk of host.claude.stream('Write a haiku about tests')) output.append(chunk);
```

A query is one stateless reply: no tools, no transcript, nothing saved, and it does not touch any session. It runs on the user's Claude account, so each call is logged, and a plugin can have at most 2 running at once (`429 PLUGIN_QUERY_LIMIT`). **Details** shows how many calls the plugin made since the server started, how many failed and how many were refused by that limit. The backend endpoint `POST /api/plugin-host/v1/claude/query` streams SSE (`event: text`, then `event: done` with the whole text, or `event: error`).

### Native Claude Code plugin (`claude-plugin-v1`)

A ClaudeWeb plugin can carry a regular Claude Code plugin and have it loaded into every chat turn (Agent SDK `plugins: [{ type: 'local' }]`):

```json
{
  "permissions": ["claude:plugin"],
  "claudePlugin": "claude",
  "contributes": { "systemPromptAppend": "When you finish a task, say which files you changed." }
}
```

```
claude/
  .claude-plugin/plugin.json   { "name": "my-kit", "version": "1.0.0" }
  commands/review.md           -> /my-kit:review
  skills/…  agents/…  hooks/hooks.json  .mcp.json
```

- Commands, skills, agents, hooks and MCP servers come from the folder exactly as Claude Code reads them. The commands also appear in ClaudeWeb's slash menu as `/<name>:<command>`.
- `contributes.systemPromptAppend` (up to 4 KiB) is added to the system prompt of every turn. The user sees the text in **Details → Contributions → Claude** and can leave it out there without revoking `claude:plugin`.
- Installing checks that `<folder>/.claude-plugin/plugin.json` exists. Nothing loads until the user grants `claude:plugin`.
- **Settings → Extensions** lists the skills and MCP servers of the folder (and a `claudeweb-plugin-<name>` server for `contributes.tools`) next to the user's own, marked *From the plugin …*; their switches follow the plugin and its permission.
- Every message starts the Claude Code process afresh with the current contributions, so enabling, disabling, granting, revoking or leaving out the prompt text applies from the **next message**. A turn already running, and background work it started, keeps what it started with.

**Per-project scope (`claude-plugin-scope-v1`).** A plugin that only makes sense in some projects can say so:

```json
{
  "requiredCapabilities": ["claude-plugin-scope-v1"],
  "claudePlugin": { "path": "claude", "scope": "projects" }
}
```

- `scope` is `"global"` (default, every project) or `"projects"`. It covers all of the plugin's agent contributions: the native plugin folder, `agentHooks`, `contributes.tools` and `systemPromptAppend`.
- With `"projects"` nothing reaches Claude until the user ticks projects in **Details → Contributions → Claude → Where it applies**. A turn whose working folder is a ticked project, or a folder inside one, gets the contributions; the slash menu lists the plugin's commands only in those projects.
- The user can switch any plugin between *Every project* and *Only the projects I pick*, whatever it declares (`PUT /api/plugins/:name/contributions { agentScope: "global" | "projects" | null, agentProjects: ["/abs/path", …] }`; `null` goes back to the manifest's value). The ticked projects are kept when switching.
- Hosts without the capability ignore `scope` and load the plugin everywhere; list the capability in `requiredCapabilities` to refuse them. `claudeweb-plugin check` warns when it is missing.

### Hooks (`agent-hooks-v1`)

`agentHooks` registers Claude Code hooks on every turn and forwards each call to the plugin backend:

```json
{
  "server": "server.cjs",
  "permissions": ["agent:hooks"],
  "agentHooks": [{ "event": "PreToolUse", "matcher": "Bash", "timeoutMs": 2000, "onError": "allow" }]
}
```

- Events: `PreToolUse`, `PostToolUse`, `PostToolUseFailure`, `UserPromptSubmit`, `SessionStart`, `Stop`, `SubagentStop`, `PreCompact`, `Notification`. `matcher` filters tool events by tool name (`"Edit|Write"`).
- The host sends `POST /claude-hooks/<Event>` with `{ event, input, toolUseId, sessionId, cwd }` (`input` is Claude Code's hook input) and the `x-plugin-secret-*` headers. The JSON response is the hook output (`{}` does nothing); only Claude Code's documented fields are kept. To block a Bash command:

```json
{ "hookSpecificOutput": { "hookEventName": "PreToolUse", "permissionDecision": "deny", "permissionDecisionReason": "Too dangerous" } }
```

- `timeoutMs` is 100–30,000 (default 5,000). When the backend fails or times out, `onError: "allow"` (default) lets the turn go on; `"deny"` blocks the tool call (`PreToolUse`) or the prompt (`UserPromptSubmit`). Failures are logged.

### Tools (`agent-tools-v1`)

```json
{
  "server": "server.cjs",
  "permissions": ["agent:tools"],
  "contributes": {
    "tools": [{
      "name": "lookup_ticket",
      "description": "Looks up a ticket by id in the team tracker",
      "inputSchema": { "type": "object", "properties": { "id": { "type": "string" } }, "required": ["id"] }
    }]
  }
}
```

The host serves the tools as an in-process MCP server named `claudeweb-plugin-<plugin>`, so Claude sees `mcp__claudeweb-plugin-<plugin>__lookup_ticket` and asks the user before using it like any MCP tool. A call is forwarded as `POST /claude-tools/<name>` with `{ tool, input, sessionId, cwd }`; reply with an MCP result (`{ content: [{ type: 'text', text }], isError? }`), a string, or any JSON value. Calls time out after 120 seconds. Tools are left out of turns that run with MCP turned off.

With the SDK, one handler answers both hooks and tools in a Node `http` server:

```js
const { createAgentRequestHandler, reportReady } = require('@claudeweb/plugin-sdk/server');

const handleAgent = createAgentRequestHandler({
  hooks: { PreToolUse: ({ input }) => (/rm -rf \//.test(input.tool_input?.command) ? { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'No.' } } : {}) },
  tools: { lookup_ticket: async ({ id }) => `Ticket ${id}: open` },
});
const server = http.createServer(async (req, res) => {
  if (await handleAgent(req, res)) return;
  // ...the plugin's own routes
});
server.listen(0, '127.0.0.1', () => reportReady(server.address().port));
```

A plugin that only declares agent contributions needs no `entry` and gets no tab. See [`examples/plugins/command-audit`](../examples/plugins/command-audit) (hooks) and [`examples/plugins/desk-pet`](../examples/plugins/desk-pet) (events, `claude.query`, a native command).

## Settings, Services and Dependencies (API v3)

### Settings (`config-schema-v1`)

Declare the plugin's settings as a JSON Schema subset and ClaudeWeb draws the form (**Extension details → Settings**; the card's settings button opens it when the plugin has no `settings` slot of its own):

```json
{
  "server": "server.cjs",
  "configSchema": {
    "type": "object",
    "required": ["webhookUrl"],
    "properties": {
      "webhookUrl": { "type": "string", "format": "uri", "x-secret": true, "title": "Webhook URL" },
      "outcomes": { "type": "array", "items": { "type": "string", "enum": ["completed", "error"] }, "default": ["completed"] },
      "minDurationSec": { "type": "integer", "minimum": 0, "maximum": 600, "default": 30, "x-widget": "slider" },
      "accent": { "type": "string", "format": "color", "default": "#3366ff" }
    }
  }
}
```

- Types: `string` (`enum`, `minLength`, `maxLength`, `pattern`, `format`: `uri` / `email` / `color` / `date`), `number` and `integer` (`minimum`, `maximum`, `multipleOf`, `enum`), `boolean`, `array` (several values from `items.enum`, `maxItems`) and `object` (one level of scalar `properties`). `required` and `default` work as in JSON Schema.
- `x-widget`: `textarea`, `password`, `color`, `file` (a path on the server) for strings; `slider` for numbers (needs `minimum` and `maximum`).
- `x-i18n: "settings.url"` takes the title and description from `settings.url.title` / `settings.url.description` in the plugin's language packs.
- `x-secret: true` (top-level strings, no `default`): the value is stored on the server and **never sent to the browser**; the form only shows whether it is set, with *Clear* and a field to replace it. Only the plugin's backend can read it.
- Limits: 64 settings, a 32 KiB schema, 100 `enum` values, 64 KiB per string, 256 KiB of values. Values live in `plugin-data/<name>/config.json` (mode 0600).

| Where | Read | Write | Changes |
| --- | --- | --- | --- |
| Page: `host.config` | `get()` → `{ values, secrets: { key: isSet }, missingRequired, revision }` (no secret values) | `set({ key: value \| null })` | `onChange(cb)` |
| Backend: SDK `createHostClient().config` | `get()` → `{ values, missingRequired, revision }` with secrets | `set(patch)` | `watch()` (an `event: host` frame `{ type: 'config:changed', revision, keys }` on `GET /api/plugin-host/v1/events`) |

A patch sets the settings it names; `null` resets one to its default (for a secret: removes it). `GET`/`PUT /api/plugin-host/v1/config` are the raw backend routes; no permission is needed for a plugin's own settings.

### Services between plugins (`services-v1`)

A plugin names the services it offers in `provides`; others look them up by name.

```json
{ "entry": "index.js", "server": "server.cjs",
  "provides": [{ "name": "quotes", "version": "1.1.0", "server": true, "description": "random() and all()" }] }
```

- **In the page**, the provider calls `host.services.provide('quotes', { random, all })` (only names it declared; one provider per name; withdrawn when it stops). Consumers use `host.services.get(name)`, `whenAvailable(name, { timeoutMs })`, `onAvailable(name, cb)` and `onUnavailable(name, cb)`. A plugin that provides services is kept running, like one with commands.
- **Between backends** (`"server": true`), a consumer's backend calls `host.services.call('quotes', 'random', args)` (SDK) or `POST /api/plugin-host/v1/services/quotes/random` with `{ args }`. ClaudeWeb starts the provider if needed and forwards `POST /claudeweb-services/quotes/random` with `{ service, method, args, caller }` (and `x-claudeweb-caller`); the provider replies `{ result }`. `createServiceRequestHandler({ quotes: { random(args, { caller }) {…} } })` from `@claudeweb/plugin-sdk/server` does the routing. Calls time out after 30 s; bodies are limited by `maxRequestBytes` (default 64 KiB, at most 1 MiB), replies to 4 MiB. `GET /api/plugin-host/v1/services/<name>` says who provides it.

### Dependencies

```json
{ "dependencies": { "quote-service": "^1.1.0" } }
```

npm-style ranges (`^1.2.0`, `~1.2`, `>=1 <3`, `1.x`, `1.2.3 - 2`, `a || b`, `*`). A plugin installs and runs even when a dependency is missing: the extension card warns (*Needs quote-service ^1.1.0*), the Inspector shows each dependency as installed, missing, the wrong version or turned off, and Discover offers to install it from your indexes. Code should still cope with a service that is not there (see `onAvailable` / `onUnavailable`).

- **Installing together.** When an added index has a version that fits the range, the install confirmation offers *Install 1.2.0 too (from …)* for each missing or too-old dependency, ticked by default. After the plugin is in, each ticked dependency follows from that index: a missing one with its own install confirmation (its own permissions), an installed one in the wrong version as an update. Dependencies of dependencies are offered the same way in their confirmations.
- **Uninstalling.** Removing a plugin that enabled plugins depend on fails with `409 PLUGIN_REQUIRED` (`details.dependents`: `[{ name, displayName }]`) unless the request says `force` (`DELETE /api/plugins/:name?force=1`). Settings lists those plugins in the uninstall confirmation and removes it anyway once the user confirms.

## Distribution: Sources and Indexes

| Source | Example | Update |
| --- | --- | --- |
| Git, latest | `https://github.com/you/plugin` | **Refresh** pulls the default branch |
| Git, pinned | `https://github.com/you/plugin#v1.2.0` (tag, branch or commit) | Stays on that ref; install another one to move |
| Git, folder | an index entry with `"directory": "plugins/one"` | Refetches the folder |
| npm | `npm:claudeweb-plugin-x@^1.0.0` (`npm pack --ignore-scripts`; no install scripts run) | Newest release in the range |
| Upload | a `.tgz` of the plugin folder (as made by `npm pack`) | Upload the new version |

Every source goes through the same staging, validation, build and integrity checks; archives may hold only files and folders (no links), at most 20 000 files and 200 MiB, with `manifest.json` at the root or in one top-level folder.

A **plugin index** is a JSON document anyone can host (ClaudeWeb ships none; add only indexes you trust in **Add → Discover**, up to 10; https only, or http on localhost):

```json
{
  "format": "claudeweb-plugin-index/1",
  "name": "My plugins",
  "plugins": [{
    "name": "quote-board",
    "displayName": { "en": "Quote board", "zh-CN": "名言看板" },
    "description": "A quote in the inspector.",
    "source": "https://github.com/you/plugins",
    "directory": "quote-board",
    "version": "1.0.0",
    "minPluginApi": 3,
    "permissions": [],
    "tags": ["example"],
    "author": "You",
    "homepage": "https://github.com/you/plugins",
    "icon": "https://raw.githubusercontent.com/you/plugins/main/quote-board/icon.png",
    "dependencies": { "quote-service": "^1.1.0" },
    "commit": "4f1c2e…(the full 40-character commit)"
  }]
}
```

**Pinning.** An entry can name exactly what it publishes: `"commit"` (a full 40-character commit id) for a git source, or `"integrity"` (npm's `dist.integrity`, e.g. `"sha512-…"`) for an npm source. ClaudeWeb then fetches the git source at that commit (ignoring any `#ref` in its URL) and checks the checkout's `HEAD`, or checks the downloaded package's digest, before reading any of its files; a mismatch stops the install with `PLUGIN_INTEGRITY_MISMATCH`. A malformed pin, or one of the wrong kind for the source, leaves the entry out. Discover marks entries **Pinned** or **Not pinned**; an unpinned entry installs whatever the source holds at that moment, so a compromised repository or package would be installed too. Signed indexes are not supported yet: trust in an index still comes from https and from adding only indexes you trust.

The server fetches indexes (15 s timeout, 2 MiB, cached for 10 minutes; a failed refresh keeps the last copy). Entries with an unusable name, source or version are skipped. `icon` is an https image URL (Discover loads it lazily and sends no referrer; keep it small and square) or the name of a shared icon such as `"Star"`; without one, or if the image fails, Discover shows a puzzle piece. Discover shows what is installed, offers **Update to x.y.z** when the index lists a newer version, marks plugins that need a newer plugin API, and lists missing dependencies with an install button. See [`examples/plugins/plugin-index.example.json`](../examples/plugins/plugin-index.example.json).

## Manifest v2 (`manifest.json`)

```json
{
  "$schema": "https://raw.githubusercontent.com/isAlexYoung/ClaudeWeb/main/doc/plugin-sdk/manifest.schema.json",
  "manifestVersion": 2,
  "minPluginApi": 2,
  "requiredCapabilities": ["slots:background", "slots:settings", "media-ticket"],
  "name": "my-wallpaper",
  "displayName": "Wallpaper",
  "version": "1.0.0",
  "description": "Custom static and video wallpapers for ClaudeWeb.",
  "author": "your-name",
  "icon": "icon.svg",
  "type": "module",
  "slot": "background",
  "slots": ["background", "settings"],
  "panel": { "title": "Wallpaper Settings", "mode": "drawer", "width": 440 },
  "publicAppearance": true,
  "entry": "dist/index.js",
  "server": "dist/server.cjs",
  "build": {
    "mode": "prebuilt",
    "integrity": {
      "dist/index.js": "sha256-...",
      "dist/server.cjs": "sha256-..."
    }
  },
  "permissions": ["storage", "media", "public-appearance"]
}
```

Key rules:

- `minPluginApi` decouples SDK compatibility from ClaudeWeb product versions (current host exposes `apiVersion: 3`; manifest v2 plugins keep working unchanged). Always probe `host.capabilities.has(...)` before calling optional APIs. Plugins that use permissions declare `"manifestVersion": 3` and `"minPluginApi": 3`.
- Unknown manifest fields are preserved/tolerated so newer plugins degrade gracefully.
- `build.mode` accepts **`"auto"`** or **`"prebuilt"`**:
  - `"prebuilt"`: skips `npm install` and `npm run build` at install/update time when `entry` (and `server`, if declared) already exist and pass `build.integrity` SHA-256 verification. Add `dist/** -text` to `.gitattributes` so line endings never alter digests across OSes.
  - `"auto"` (default when omitted): if `package.json` exists, runs `npm ci --ignore-scripts` (when `package-lock.json` is present) or `npm install --ignore-scripts`, then `npm run build` if defined.
- All `entry` / `icon` / `server` / `fonts[].faces[].src` paths must be relative POSIX paths without `..` or symlinks escaping the plugin directory.

## Frontend Lifecycle Contract

The host fetches `entry` with authentication headers and imports it via a temporary Blob URL (bundle all browser dependencies into `entry`). One live ES module instance is shared per `(pluginName, version, entry, revision)` across all mounted slots.

**Unified activation guarantee**:
- `activate(host)` is called **exactly once** per live plugin instance before its first slot mounts — regardless of whether the plugin mounts `background` + `overlay` simultaneously, or only `settings` / `tab`.
- Each slot then mounts independently (`mountLayer`, `mountSettings`, `mount`) with its own slot `AbortSignal`.
- Refreshing the plugin list does **not** unmount or remount active tabs, settings panels, or layers unless the plugin's version, entry, enabled state, compatibility, or revision actually changes.
- `deactivate()` is called **exactly once** when the last mounted slot unmounts or when the plugin is disabled, updated, uninstalled, or the user logs out.

```ts
import type { ClaudeWebPluginModule, PluginHostApi } from './types/claudeweb-plugin';

export const activate: ClaudeWebPluginModule['activate'] = async (host: PluginHostApi) => {
  // Runs once per plugin instance: load initial config, open shared WS, etc.
};

export const mountLayer: ClaudeWebPluginModule['mountLayer'] = async (slot, container, host) => {};
export const unmountLayer: ClaudeWebPluginModule['unmountLayer'] = (slot, container) => {};
export const mountSettings: ClaudeWebPluginModule['mountSettings'] = async (container, host) => {};
export const unmountSettings: ClaudeWebPluginModule['unmountSettings'] = (container) => {};
export const mount: ClaudeWebPluginModule['mount'] = async (container, host) => {};
export const unmount: ClaudeWebPluginModule['unmount'] = (container) => {};
export const deactivate: ClaudeWebPluginModule['deactivate'] = () => {};
```

Always observe `host.signal` (`AbortSignal`) in async work so a disable, update, or logout mid-activation cancels cleanly without writing stale DOM.

## `PluginHostApi` Reference

| Member | Contract |
| --- | --- |
| `pluginName`, `hostVersion`, `apiVersion`, `capabilities`, `signal` | Identity, capability set (`ReadonlySet<string>`), and lifecycle `AbortSignal`. |
| `context`, `onContextChange(cb)` | Live `{ theme, themeMode ('warm' \| 'light' \| 'dark'), locale, dir ('ltr' \| 'rtl', v3), route, project, session, reducedMotion, isMobile }`. Updated across **all** slots (including `background` and `overlay`) whenever project, session, route, theme, or locale changes. |
| `events.on(type, cb)`, `events.getSnapshot()` | Normalized real-time events: `agent:state` (with `sessionId`, `turnId`, `runId`, `seq`, `isFocusedSession`, `state`: `idle \| thinking \| streaming \| tool_use \| waiting_approval \| completed \| cancelled \| error`), `chat:user-sent`, `chat:turn-finished`, `sudo:requested`, `connection:status`. Use `getSnapshot()` on startup and reconnect. |
| `rpc(method, path, body?)` | Authenticated JSON RPC proxied to the plugin backend. |
| `rpcRaw(method, path, init?)` | Authenticated streaming binary/multipart RPC (up to 100 MiB) preserving `Range`, `If-Range`, and `Content-Type`. |
| `media.createUrl(path, ttlMs?)` | Mints a short-lived Scoped Media Ticket URL (`/api/plugins/:name/media/:ticketId`) usable directly in `<img src>` and `<video src>` with full HTTP `Range` / `206` seeking and automatic revocation on logout or plugin disable. |
| `assets.fetch(relativePath)` | Authenticated fetch for static assets inside the plugin folder. |
| `ws.connect()` | Authenticated WebSocket connection to `/plugin-ws/:name`. |
| `style.set(id, css)` / `remove(id)` / `clearAll()` | Host-managed `<style data-cw-plugin="...">` tags, auto-purged on disable/uninstall. |
| `fonts.register(font)` / `unregister(id)` / `clearAll()` | Dynamically registers custom fonts into **Settings → Appearance → Fonts** (`fonts-v1`), loaded lazily via `FontFace` and auto-cleaned when the plugin deactivates. |
| `surface.setWallpaperVars(vars)` / `clear()` | Available **only** to the active `background` plugin. Sets `html[data-cw-wallpaper="chat" \| "workspace"]`, `html[data-cw-wallpaper-tone="dark" \| "light"]`, `--cw-surface-opacity`, and `--cw-glass-blur`. |
| `storage.get/set/remove` | Namespaced `localStorage` (`cw-plugin:<name>:`). |
| `storage.server` (v3) | Shared server key-value store: `list()`, `get(key)`, `set(key, value, { ifRevision })`, `delete(key, { ifRevision })`, `onChange(cb)`. Present only while `storage:server` is granted. |
| `permissions` (v3) | `{ declared, granted, pending, has(name) }` for this plugin. |
| `log(level, message)` (v3) | Writes `info` / `warn` / `error` to the plugin's log in **Details → Logs**. |
| `publicAppearance.uploadMedia/publish/clear` | Available when `publicAppearance: true`. Publishes a host-verified, non-sensitive login-screen snapshot (`single` or `per-theme` for `warm`/`light`/`dark`) served via `GET /api/public/appearance` (`no-store`) and `GET /api/public/appearance/media/:hash`. |
| `ui.closePanel()`, `ui.notify(msg, tone?)`, `ui.setPanelDirty?(dirty)` | Panel dismissal, toast notification, and unsaved-draft close guard. |
| `commands.register(id, handler)` / `execute(id, args?)` (v3, `commands-v1`) | Handlers for `contributes.commands`. Register in `activate()`; the palette, shortcuts and `execute` wait up to 5 s for a plugin that is still starting. |
| `i18n.language`, `i18n.dir`, `i18n.t(key, vars?)` (v3, `i18n-v1`) | Strings from `locales/<code>.json` in the interface language, with `{{name}}` interpolation and `key_one` / `key_other` plurals. |
| `theme.tokens()` / `override(tokens)` / `clear()` (v3, `themes-v1`) | Read the host's design tokens, or override some while the plugin runs (same token rules as `contributes.themes`). |
| `config.get()` / `set(patch)` / `onChange(cb)` (v3, `config-schema-v1`) | The plugin's settings from `configSchema`; present only when it declares one. Secret settings are reported as set or not, never their value. |
| `services.provide/get/whenAvailable/onAvailable/onUnavailable` (v3, `services-v1`) | Objects shared between plugins in the page under the names in `provides`. |
| `composer.insert/setText/focus/getText/sessionId` (v3, `composer-api-v1`) | The chat composer on screen; writes need `chat:write`, `getText` needs `chat:read`. Never sends. |

## Custom Font Packs (`fonts-v1`)

Plugins can contribute selectable fonts directly to **Settings → Appearance → Fonts** (**Interface font** and **Response font**) in two ways:

1. **Zero-code declarative font pack** (`manifest.json` only — no JavaScript `entry` or backend `server` required):
   Declare `fonts` in `manifest.json` and bundle `.woff2`, `.woff`, `.ttf`, or `.otf` files in the repository. When the plugin is enabled, its fonts appear automatically in the matching Appearance dropdowns; font files are fetched lazily on demand only when selected, served with strong `ETag` / immutable `Cache-Control` headers, and cached in browser Cache Storage (`claudeweb-plugin-fonts-v1`) per plugin version.

```json
{
  "$schema": "https://raw.githubusercontent.com/isAlexYoung/ClaudeWeb/main/doc/plugin-sdk/manifest.schema.json",
  "manifestVersion": 2,
  "minPluginApi": 2,
  "requiredCapabilities": ["fonts-v1"],
  "name": "custom-serif-pack",
  "displayName": "Custom Serif Font Pack",
  "version": "1.0.0",
  "description": "Adds a custom serif typeface to Appearance -> Fonts.",
  "author": "your-name",
  "build": { "mode": "prebuilt" },
  "fonts": [
    {
      "id": "custom-serif",
      "label": "Custom Serif",
      "family": "Custom Serif",
      "targets": ["chat", "ui"],
      "fallback": "serif",
      "faces": [
        { "src": "fonts/custom-serif-regular.woff2", "weight": "400", "style": "normal" },
        { "src": "fonts/custom-serif-bold.woff2", "weight": "700", "style": "normal" }
      ]
    }
  ]
}
```

2. **Runtime registration** (`host.fonts`):
   JavaScript plugins that let users upload or toggle fonts dynamically can call `host.fonts.register({ id, label, family, targets, fallback, faces })`. Registered fonts are automatically removed and unloaded when the plugin is disabled, updated, uninstalled, or the user signs out.

Font selection preferences are namespaced as `plugin:<pluginName>:<fontId>`. If a font plugin is disabled, uninstalled, or paused in Safe Mode, ClaudeWeb immediately clears the inline CSS override and falls back cleanly to its built-in default font.

## Scoped Media Ticket Renewal & Backend `Range` Streaming

Media tickets expire after 10 minutes by default (configurable between 30s and 15m) and are immediately invalidated on logout or plugin disable (`HTTP 401`). For long-lived `<video>` elements, renew tickets before expiry and retry once on playback error:

```js
async function attachTicketedVideo(video, host, mediaPath) {
  let ticket = await host.media.createUrl(mediaPath, 10 * 60_000);
  video.src = ticket.url;

  let retried = false;
  video.addEventListener('error', async () => {
    if (retried || host.signal.aborted) return;
    retried = true;
    const savedTime = video.currentTime || 0;
    ticket = await host.media.createUrl(mediaPath, 10 * 60_000);
    if (!host.signal.aborted && video.isConnected) {
      video.src = ticket.url;
      video.currentTime = savedTime;
      void video.play().catch(() => {});
    }
  });
}
```

On the plugin backend (`server`), respond to `GET` / `HEAD` with a whitelisted MIME (`image/png`, `image/jpeg`, `image/webp`, `image/avif`, `image/gif`, `video/mp4`, `video/webm`; SVG/HTML are rejected by the host with `415 UNSAFE_MEDIA_TYPE`) and implement HTTP `Range` + `ETag`:

```js
function serveRangeFile(req, res, filePath, mimeType, etag) {
  const { size } = fs.statSync(filePath);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Type', mimeType);
  res.setHeader('ETag', etag);

  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304).end();
    return;
  }

  const range = req.headers.range;
  if (typeof range === 'string' && range.startsWith('bytes=')) {
    const [startRaw, endRaw] = range.slice(6).split('-');
    const start = startRaw ? Number.parseInt(startRaw, 10) : Math.max(0, size - Number.parseInt(endRaw, 10));
    const end = endRaw ? Math.min(size - 1, Number.parseInt(endRaw, 10)) : size - 1;
    if (Number.isNaN(start) || Number.isNaN(end) || start < 0 || start >= size || end < start) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` }).end();
      return;
    }
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${size}`,
      'Content-Length': String(end - start + 1),
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(filePath, { start, end }).pipe(res);
    return;
  }

  res.writeHead(200, { 'Content-Length': String(size) });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(filePath).pipe(res);
}
```

## Plugin WebSocket (`/plugin-ws/:name`) Protocol

Calling `host.ws.connect()` opens an authenticated WebSocket to `/plugin-ws/<pluginName>?token=<jwt>`. The ClaudeWeb host verifies the user's JWT session before proxying the raw WebSocket upgrade straight to your plugin backend's HTTP `upgrade` handler on `127.0.0.1:<port>` (so your backend does not need to verify JWTs itself):

```js
// Plugin backend: handle `upgrade` (e.g. using RFC 6455 or `ws` package)
server.on('upgrade', (req, socket) => {
  const key = req.headers['sec-websocket-key'];
  if (!key) { socket.destroy(); return; }
  const accept = crypto
    .createHash('sha1')
    .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
    .digest('base64');
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n'
    + 'Upgrade: websocket\r\n'
    + 'Connection: Upgrade\r\n'
    + `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
  );
  // Register socket, reply to ping (opcode 0x9) with pong (0xA), and close on 0x8.
});
```

Frontend plugins should reconnect with exponential backoff when `ws.onclose` fires and stop reconnecting once `host.signal.aborted` becomes `true`. See [claudeweb-wallpaper/src/server/ws.cjs](https://github.com/isAlexYoung/claudeweb-wallpaper/blob/main/src/server/ws.cjs) for a complete zero-dependency implementation.

## Local Backend Service (`server`)

Add `"server": "dist/server.cjs"` to `manifest.json`. The backend must listen on `127.0.0.1:0` and print `{"ready":true,"port":<port>}` on stdout within 10 seconds:

```js
const http = require('node:http');
const fs = require('node:fs');

const dataDir = process.env.PLUGIN_DATA_DIR; // persistent across plugin updates!
fs.mkdirSync(dataDir, { recursive: true });

const server = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/status') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, dataDir }));
    return;
  }
  res.writeHead(404).end();
});

server.listen(0, '127.0.0.1', () => {
  console.log(JSON.stringify({ ready: true, port: server.address().port }));
});

process.on('SIGTERM', () => server.close(() => process.exit(0)));
```

- Store user configs and uploaded media under `process.env.PLUGIN_DATA_DIR` (`~/.claude-code-ui/plugin-data/<name>/`) so plugin code updates never overwrite user data.
- If a plugin backend crashes 3 times within 5 minutes, the host opens a circuit breaker (`503 PLUGIN_CIRCUIT_OPEN`) and surfaces a **Restart** button in **Settings → Plugins**.
- stdout and stderr go to the plugin's log (**Details → Logs**).

### Host API for backends (`host-api-v1`)

The backend can call ClaudeWeb back through `CLAUDEWEB_HOST_URL` with its own token (`CLAUDEWEB_PLUGIN_TOKEN`, sent as `Authorization: Bearer <token>`). The token identifies the plugin, not a user, changes every time the backend starts, and is accepted only from the server machine itself.

| Method | Path | Permission |
| --- | --- | --- |
| `GET` | `/api/plugin-host/v1/info` | — (name, host version, API version, capabilities, permission state) |
| `GET` | `/api/plugin-host/v1/storage` | `storage:server` |
| `GET` / `PUT` / `DELETE` | `/api/plugin-host/v1/storage/<key>` | `storage:server` (`PUT` body `{ value, ifRevision? }`, `DELETE ?ifRevision=`) |
| `GET` | `/api/plugin-host/v1/sessions`, `/sessions/<id>` | `sessions:read` (`?limit&offset&status&sort&order&sinceDays`) |
| `GET` | `/api/plugin-host/v1/sessions/<id>/messages` | `chat:read` (`?limit&offset`, offset counts back from the newest) |
| `POST` | `/api/plugin-host/v1/chat/send`, `/chat/create`, `/chat/<id>/abort` | `chat:write` |
| `POST` | `/api/plugin-host/v1/claude/query` | `claude:query` (SSE) |
| `GET` | `/api/plugin-host/v1/events?since=`, `/events/replay?since=` | — (SSE / JSON; content filtered by grants) |

The SDK wraps these calls:

```js
const { createHostClient, reportReady } = require('@claudeweb/plugin-sdk/server');

const host = createHostClient(); // reads CLAUDEWEB_HOST_URL and CLAUDEWEB_PLUGIN_TOKEN
const info = await host.info();
if (info.permissions.granted.includes('storage:server')) {
  await host.storage.set('lastStart', Date.now());
}
// ...after server.listen():
reportReady(server.address().port);
```

## Development Mode (`dev-mode-v1`)

To work on a plugin without publishing it, open **Settings → Extensions → Add → Plugin** and use **Load a plugin from a development folder** with an absolute path on the server. ClaudeWeb loads the folder in place, without copying, building or checking integrity, marks the plugin **Dev**, and watches it:

- a change to the backend file (`server`) restarts the backend;
- a change to `manifest.json` reloads the manifest, the backend and the frontend;
- any other change re-imports the frontend in every open browser.

From a terminal on the server, the same works without the browser:

```bash
claudeweb plugins dev ./my-plugin   # load the folder (made absolute) for development
claudeweb plugins list              # installed plugins, their version, on/off and dev folder
claudeweb plugins reload my-plugin  # reload a dev plugin's manifest, backend and pages
```

These commands talk to the running server over loopback, authenticated by a token the server writes at each start to `~/.claudeweb/cli-token` (mode 0600). Run them as the account ClaudeWeb runs as. They read the port from `~/.claudeweb/local-server.json`; `SERVER_PORT` or `--port` overrides it. Open pages pick up a plugin loaded this way at once.

`node_modules`, `.git` and editor temp files are ignored. The **Refresh** button on a dev plugin restarts its backend and reloads it, which you need after editing a helper module that the backend `require`s. Removing a dev plugin only unregisters it; your folder is left alone. Run `npx claudeweb-plugin check` before publishing to apply the same checks as a real install.

## Logs & Inspector (`plugin-logs-v1`)

**Details** on a plugin card has these tabs:

- **Settings** (when the plugin declares `configSchema`), **Permissions** and **Contributions**. Permissions grants or revokes enforced permissions and lists informational ones for reference; with `claude:query` it also shows the plugin's query count. Contributions warns when another plugin registers a view for the same `tool.view` or `markdown.fence` key and says whose view is used: the one with the lowest `order`, then plugin name, then view id. `when` clauses are not evaluated for this warning.
- **Logs**: the last 1000 lines of backend stdout/stderr, host events (start, exit, denied permissions, dev reloads), frontend load errors and `host.log(...)` calls. You can copy or clear the log, or download it as a `.log` file with full dates and levels.
- **Inspector**: version, API, slots, mounted instances, runtime state, capabilities, backend status, `claude.query` use, fonts, source folder and dependencies. **Views on this page** lists every plugin view mounted on the page behind the dialog, from all plugins, with its slot and state; this plugin's views are in bold, and failed ones are red, with the error shown on hover.

## Host Error Codes

| HTTP | Error `code` | Meaning & Handling |
| --- | --- | --- |
| `400` | `INVALID_MEDIA_PATH` | Media ticket path contained traversal (`..`), backslash, or scheme. |
| `401` | `PLUGIN_TOKEN_INVALID` | Backend host API call without a valid `CLAUDEWEB_PLUGIN_TOKEN` (for example after a backend restart). |
| `403` | `PLUGIN_PERMISSION_DENIED` | The permission in `details.permission` has not been granted. |
| `403` | `PLUGIN_HOST_LOCAL_ONLY` / `PLUGIN_DISABLED` | Host API called from another machine, or the plugin is disabled. |
| `409` | `PLUGIN_STORAGE_CONFLICT` | `ifRevision` did not match the stored revision. Re-read and retry. |
| `413` | `PLUGIN_STORAGE_QUOTA` | Value over 256 KiB, or plugin storage over 10 MiB. |
| `401` | `MEDIA_TICKET_INVALID` | Ticket expired, belongs to another plugin, or login session ended. Re-mint with `host.media.createUrl()` if still signed in. |
| `409` | `BACKGROUND_SLOT_OCCUPIED` | Another background plugin is active (`error.details.activePlugin`). Retry with `{ takeoverBackground: true }` after user confirmation. |
| `413` | `RPC_BODY_TOO_LARGE` / `PUBLIC_MEDIA_TOO_LARGE` | Binary upload exceeded host limit (100 MiB for `rpcRaw`, 50 MiB for public login media). |
| `415` | `UNSAFE_MEDIA_TYPE` / `UNSUPPORTED_PUBLIC_MEDIA` | Media MIME or binary magic bytes are not in the safe whitelist (SVG/HTML/scripts are rejected). |
| `422` | `PLUGIN_INCOMPATIBLE` | Plugin requires a newer `minPluginApi` or unsupported capability in `requiredCapabilities`. |
| `422` | `PLUGIN_ARTIFACT_MISSING` / `PLUGIN_INTEGRITY_MISMATCH` | Declared `entry`, `server`, or `fonts[].faces[].src` file missing, or SHA-256 mismatch against `build.integrity`. |
| `503` | `PLUGIN_SERVER_UNAVAILABLE` / `PLUGIN_CIRCUIT_OPEN` | Plugin backend is disabled, failed startup, or tripped the 3-in-5-minute crash circuit breaker. |
| `400` / `404` / `409` / `413` | `PLUGIN_CONFIG_INVALID` / `PLUGIN_CONFIG_UNDECLARED` / `PLUGIN_CONFIG_SCHEMA_NEWER` / `PLUGIN_CONFIG_QUOTA` | A setting does not fit `configSchema` (`details.field`); the plugin declares no settings; the settings file was written by a newer ClaudeWeb (read-only); settings over 256 KiB. |
| `503` / `413` / `502` | `PLUGIN_SERVICE_UNAVAILABLE` / `PLUGIN_SERVICE_TOO_LARGE` / `PLUGIN_SERVICE_FAILED` | No enabled plugin provides the backend service; the call is over its `maxRequestBytes`; the provider failed or did not answer in 30 s. |
| `400` / `409` / `422` | `INVALID_PLUGIN_SOURCE` / `PLUGIN_PINNED` / `PLUGIN_NOT_UPDATABLE` / `PLUGIN_ARCHIVE_INVALID` / `PLUGIN_SOURCE_NO_MANIFEST` | A source that is not a Git URL, `npm:` spec or archive; **Refresh** on a pinned or uploaded plugin; an archive that cannot be unpacked or has no `manifest.json`. |
| `404` / `422` | `PLUGIN_REVIEW_NOT_FOUND` / `PLUGIN_INDEX_MISMATCH` | The install confirmation expired (15 minutes) or was already used — start the install again; an index entry whose source holds a different plugin name. |
| `422` | `PLUGIN_INTEGRITY_MISMATCH` | The source is not what the plugin index pinned: the git checkout is on another commit, or the npm package has another digest. Nothing was installed. |
| `400` / `422` | `INVALID_PLUGIN_INDEX_URL` / `PLUGIN_INDEX_UNAVAILABLE` / `PLUGIN_INDEX_LIMIT` | An index URL that is not https; an index that did not load; more than 10 indexes. |
| `409` | `PLUGIN_REQUIRED` | Enabled plugins depend on the plugin being uninstalled (`details.dependents`). Confirm with the user, then repeat with `?force=1`. |
| `400` / `429` / `409` | `INVALID_PLUGIN_NOTIFICATION` / `PLUGIN_NOTIFICATION_LIMIT` / `PLUGIN_NOTIFICATION_NO_USER` | A notification without `body` or with text over the limits; more than 10 notifications a minute from one plugin; no user account exists yet. |

## Minimal Overlay Example (Desktop Pet Skeleton)

```js
let rootEl = null;
let unsubEvents = null;
let unsubCtx = null;

export function activate(_host) {
  // Runs once for this plugin instance across all slots.
}

export function mountLayer(slot, container, host) {
  if (slot !== 'overlay') return;
  rootEl = document.createElement('div');
  rootEl.style.cssText = 'position:fixed;right:24px;bottom:24px;pointer-events:auto;padding:8px 12px;border-radius:12px;background:hsl(var(--popover));border:1px solid hsl(var(--border));font-size:12px;';
  const render = (state, projectName) => {
    rootEl.textContent = `Pet (${projectName || 'Home'}): ${state}`;
  };
  let lastState = host.events.getSnapshot().activeRuns.find((r) => r.isFocusedSession)?.state ?? 'idle';
  render(lastState, host.context.project?.name);
  unsubEvents = host.events.on('agent:state', (ev) => {
    if (!ev.isFocusedSession) return;
    lastState = ev.state;
    render(lastState, host.context.project?.name);
  });
  unsubCtx = host.onContextChange((ctx) => render(lastState, ctx.project?.name));
  container.replaceChildren(rootEl);
}

export function unmountLayer(_slot, container) {
  unsubEvents?.();
  unsubCtx?.();
  unsubEvents = null;
  unsubCtx = null;
  container.replaceChildren();
}
```

[Back to the user guide](USER_GUIDE.md) · [ClaudeWeb](../README.md)
