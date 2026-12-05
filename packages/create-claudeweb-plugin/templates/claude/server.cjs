// __DISPLAY_NAME__ backend. ClaudeWeb starts it with `node server.cjs` and forwards
// Claude's hooks and tool calls here (plugin API v3):
//   POST /claude-hooks/PostToolUse  { event, input, toolUseId, sessionId, cwd }   (agent:hooks)
//   POST /claude-tools/count_todos  { tool, input: { path }, sessionId, cwd }     (agent:tools)
// The `claude/` folder (commands, agents, skills) is loaded by Claude Code itself
// (claude:plugin); it needs no code here. Everything printed goes to the plugin's log.
'use strict';

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const { createAgentRequestHandler, reportReady } = require('./host-client.cjs');

const MAX_BYTES = 2 * 1024 * 1024;
const MARKER = /\b(TODO|FIXME)\b[:\s]*(.*)/;

/** `file` inside `cwd`, or null when it points outside the project. */
function insideProject(cwd, file) {
  if (!cwd || typeof file !== 'string' || !file) return null;
  const base = path.resolve(cwd);
  const target = path.resolve(base, file);
  const relative = path.relative(base, target);
  return relative && !relative.startsWith('..') && !path.isAbsolute(relative) ? target : null;
}

/** The TODO/FIXME lines of a file's text. Pure, for tests. */
function findTodos(text) {
  return String(text).split(/\r?\n/).flatMap((line, index) => {
    const match = MARKER.exec(line);
    return match ? [{ line: index + 1, kind: match[1], text: match[2].trim().slice(0, 200) }] : [];
  });
}

const handleAgentRequest = createAgentRequestHandler({
  hooks: {
    // Runs after Claude edits or writes a file. Returning {} changes nothing; see the
    // Claude Code hooks reference for what a PostToolUse hook may answer.
    async PostToolUse(payload) {
      const file = payload.input && payload.input.tool_input && payload.input.tool_input.file_path;
      console.log(`${payload.input && payload.input.tool_name} ${file || '(no path)'} [session ${payload.sessionId || '-'}]`);
      return {};
    },
  },
  tools: {
    async count_todos(input, payload) {
      const file = insideProject(payload.cwd, input.path);
      if (!file) return { content: [{ type: 'text', text: 'Give a path inside the project folder.' }], isError: true };
      const stat = await fs.promises.stat(file).catch(() => null);
      if (!stat || !stat.isFile()) return { content: [{ type: 'text', text: `${input.path} is not a file.` }], isError: true };
      if (stat.size > MAX_BYTES) return { content: [{ type: 'text', text: `${input.path} is too large to scan.` }], isError: true };
      const todos = findTodos(await fs.promises.readFile(file, 'utf8'));
      if (todos.length === 0) return `${input.path}: no TODO or FIXME.`;
      return [`${input.path}: ${todos.length} found`, ...todos.map((todo) => `  line ${todo.line}: ${todo.kind} ${todo.text}`)].join('\n');
    },
  },
});

if (require.main === module) {
  const server = http.createServer(async (req, res) => {
    try {
      if (await handleAgentRequest(req, res)) return;
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found' }));
    } catch (error) {
      console.error(error.message);
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: error.message }));
    }
  });
  server.listen(0, '127.0.0.1', () => reportReady(server.address().port));
}

module.exports = { findTodos, insideProject };
