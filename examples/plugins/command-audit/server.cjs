// Command audit: a backend-only plugin. ClaudeWeb forwards Claude Code's hooks for the
// Bash tool here (manifest `agentHooks`, permission `agent:hooks`):
//   POST /claude-hooks/PreToolUse         -> allow, or deny with a reason
//   POST /claude-hooks/PostToolUseFailure -> just logged
// Everything printed goes to Settings > Extensions > Command audit > Logs.
// No dependencies; with @claudeweb/plugin-sdk installed, createAgentRequestHandler()
// from '@claudeweb/plugin-sdk/server' does the routing below for you.
'use strict';

const http = require('node:http');

/** Commands that are almost never what anyone wants an assistant to run. */
const RULES = [
  { pattern: /\brm\s+(-[a-zA-Z]*[rR][a-zA-Z]*\s+)*(-[a-zA-Z]*f[a-zA-Z]*\s+)*(\/|~|\$HOME)(\s|$|\*)/, reason: 'deletes the root or home folder' },
  { pattern: /\brm\s+-[a-zA-Z]*(rf|fr)[a-zA-Z]*\s+(\/|~|\$HOME)(\s|$|\*)/, reason: 'deletes the root or home folder' },
  { pattern: /\bmkfs(\.\w+)?\b/, reason: 'formats a disk' },
  { pattern: /\bdd\b[^|;&]*\bof=\/dev\/(sd|nvme|hd|disk)/, reason: 'overwrites a disk device' },
  { pattern: /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/, reason: 'is a fork bomb' },
  { pattern: /\b(curl|wget)\b[^|]*\|\s*(sudo\s+)?(ba|z)?sh\b/, reason: 'pipes a download straight into a shell' },
  { pattern: /\bgit\s+push\b[^;&|]*(--force\b|-f\b)[^;&|]*\b(main|master)\b/, reason: 'force-pushes to main' },
  { pattern: /\bchmod\s+(-R\s+)?777\s+\/(\s|$)/, reason: 'opens up permissions on the root folder' },
];

/** The reason to block a command, or null to let it run. */
function checkCommand(command) {
  const text = String(command || '');
  for (const rule of RULES) {
    if (rule.pattern.test(text)) return rule.reason;
  }
  return null;
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1024 * 1024) reject(new Error('Body too large'));
    });
    req.on('end', () => {
      try { resolve(raw ? JSON.parse(raw) : {}); } catch (error) { reject(error); }
    });
    req.on('error', reject);
  });
}

function reply(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

const oneLine = (text) => String(text || '').replace(/\s+/g, ' ').trim().slice(0, 300);

async function handle(req, res) {
  if (req.method !== 'POST') return reply(res, 404, { error: 'Not found' });
  const payload = await readJson(req);
  const input = payload.input || {};
  const command = input.tool_input && input.tool_input.command;
  const where = payload.sessionId ? ` [session ${payload.sessionId}]` : '';

  if (req.url === '/claude-hooks/PreToolUse') {
    const reason = checkCommand(command);
    if (reason) {
      console.warn(`BLOCKED${where}: ${oneLine(command)} (${reason})`);
      return reply(res, 200, {
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason: `Command audit blocked this command because it ${reason}. Ask the user to run it themselves if it is really needed.`,
        },
      });
    }
    console.log(`ran${where}: ${oneLine(command)}`);
    return reply(res, 200, {});
  }
  if (req.url === '/claude-hooks/PostToolUseFailure') {
    console.log(`failed${where}: ${oneLine(command)} -> ${oneLine(input.error)}`);
    return reply(res, 200, {});
  }
  return reply(res, 404, { error: 'Not found' });
}

if (require.main === module) {
  const server = http.createServer((req, res) => {
    handle(req, res).catch((error) => {
      console.error(error.message);
      reply(res, 500, { error: error.message });
    });
  });
  server.listen(0, '127.0.0.1', () => {
    // ClaudeWeb waits for this line to learn the port.
    process.stdout.write(`${JSON.stringify({ ready: true, port: server.address().port })}\n`);
  });
}

module.exports = { checkCommand };
