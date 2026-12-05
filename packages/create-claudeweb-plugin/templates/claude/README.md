# __DISPLAY_NAME__

A ClaudeWeb plugin (plugin API v3) that extends Claude itself rather than the page:

| What | Where | Permission |
| --- | --- | --- |
| Slash command `/__CLAUDE_NAME__:checklist` | `claude/commands/checklist.md` | `claude:plugin` |
| Subagent `explainer` | `claude/agents/explainer.md` | `claude:plugin` |
| Skill `__CLAUDE_NAME__-conventions` | `claude/skills/…/SKILL.md` | `claude:plugin` |
| Hook after every Edit/Write (logs the file) | `agentHooks` + `server.cjs` | `agent:hooks` |
| Tool `count_todos` | `contributes.tools` + `server.cjs` | `agent:tools` |
| A line added to the system prompt | `contributes.systemPromptAppend` | `claude:plugin` |

The `claude/` folder is an ordinary Claude Code plugin: add `hooks/hooks.json` or `.mcp.json`
there too if you need them. ClaudeWeb's own hooks and tools (`agentHooks`, `contributes.tools`)
are answered by `server.cjs`, which runs without `npm install`.

## Try it

1. In ClaudeWeb, open Settings > Extensions > Add > Plugin > "Load a plugin from a development
   folder" and enter this folder's absolute path.
2. Grant `claude:plugin`, `agent:hooks` and `agent:tools` in the plugin's Details > Permissions.
3. Send a message. Changes reach Claude from the next message; Details > Contributions shows
   what is in effect, and the system prompt line can be turned off there on its own.

Hook and tool output appears in Details > Logs.

## Publish

```
npx claudeweb-plugin check
```

Push the folder to a Git repository. Before installing, ClaudeWeb shows users everything this
plugin adds to Claude and lets them choose which permissions to grant.
