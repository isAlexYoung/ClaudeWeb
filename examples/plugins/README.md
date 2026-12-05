# Example plugins (plugin API v3)

Small, build-free plugins that each show one part of the API. To try one, open
Settings › Extensions › Developer mode and register its folder (an absolute path on
the ClaudeWeb server), or copy the folder into `~/.claude-code-ui/plugins/`.
Check a folder with `npx claudeweb-plugin check <folder>`.

| Example | Shows |
| --- | --- |
| [csv-table](csv-table) | `markdown.fence`: ```` ```csv ```` and ```` ```tsv ```` blocks as sortable tables; `update()` while a reply streams; language packs |
| [bash-view](bash-view) | `tool.view` for the Bash tool; the `chat:read` permission (input and output are passed only after the user grants it) |
| [pomodoro](pomodoro) | `inspector.section`, `header.action`, `contributes.commands` with a shortcut (`mod+alt+p`), `when`, language packs including Arabic (right to left) |
| [dusk-theme](dusk-theme) | `contributes.themes`: a theme with no code, picked in Settings › Appearance |
| [desk-pet](desk-pet) | `overlay` layer that follows the conversation with `host.events` (`run:*`, `tool:*`); `host.claude.query` (`claude:query`); a native Claude Code plugin in `claude/` (`claude:plugin`) that adds the `/desk-pet:pet` command |
| [command-audit](command-audit) | Backend only, no UI: `agentHooks` (`agent:hooks`) forward Claude Code's `PreToolUse` hook for Bash to `server.cjs`, which denies destructive commands and logs the rest |
| [webhook-notifier](webhook-notifier) | Backend only: `configSchema` with a secret (`x-secret`), a multi-select, a slider and an enum; reads its settings and follows `config:changed` and `run:*` on the backend event stream |
| [quote-service](quote-service) | `provides` a `quotes` service: in the page with `host.services.provide`, and to other backends (`"server": true`) at `POST /claudeweb-services/quotes/<method>` |
| [quote-board](quote-board) | `dependencies` on quote-service `^1.1.0`; an `inspector.section` that follows the service with `onAvailable` / `onUnavailable` |
| [session-notes](session-notes) | Everything around Claude in one plugin: `contributes.tools` (`agent:tools`) that save and list notes per conversation in `server.cjs`, kept in server storage (`storage:server`) shared with the page; `systemPromptAppend` saying when to use them; a native subagent (`claude/agents/note-keeper.md`) and command (`/session-notes:notes`) (`claude:plugin`); the session title (`sessions:read`) and message count from its history (`chat:read`); **Recap** sends a message to the conversation and **New chat with notes** starts one (`chat:write`) |

[`plugin-index.example.json`](plugin-index.example.json) is a plugin index listing the three above (Settings › Extensions › Add › Discover takes the raw URL of a file like it).

Notes that apply to all of them:

- Each view object is shared by every place it is mounted (one per code block, one per
  tool call), so per-mount state is kept in a `WeakMap` keyed by the container, and
  `update(props, container)` says which mount changed.
- Colours use the host's design tokens (`hsl(var(--border))`, `var(--radius)` …), so the
  views follow the light, dark and warm themes and any plugin theme.
- Titles written as `%key%` in `manifest.json` come from `locales/<code>.json`, falling
  back to `en`; inside the code, `host.i18n.t(key, vars)` does the same.
