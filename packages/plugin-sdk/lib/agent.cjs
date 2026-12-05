'use strict';

const fs = require('node:fs');
const path = require('node:path');

const { AGENT_HOOK_EVENTS } = require('../contract.cjs');

/**
 * The same agent-side rules the host applies on install
 * (app/server/modules/plugins/plugin-agent-contract.ts): `claudePlugin`,
 * `agentHooks`, `contributes.tools` and `contributes.systemPromptAppend`.
 */

const TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_HOOKS = 16;
const MAX_TOOLS = 32;
const MAX_PROMPT_BYTES = 4096;
const MAX_SCHEMA_BYTES = 16 * 1024;

const isPlainObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function contributesOf(manifest) {
  return isPlainObject(manifest.contributes) ? manifest.contributes : {};
}

/** Same rule as the host: does the manifest add anything to Claude Code itself? */
function hasAgentContributions(manifest) {
  const contributes = contributesOf(manifest);
  return (manifest.claudePlugin !== undefined && manifest.claudePlugin !== null)
    || (Array.isArray(manifest.agentHooks) && manifest.agentHooks.length > 0)
    || (Array.isArray(contributes.tools) && contributes.tools.length > 0)
    || (typeof contributes.systemPromptAppend === 'string' && contributes.systemPromptAppend.trim().length > 0);
}

function normalizeFolder(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().replace(/\\/g, '/').replace(/\/+$/, '');
  if (!trimmed || trimmed.startsWith('/') || /^[A-Za-z]:/.test(trimmed)) return null;
  const segments = trimmed.split('/');
  if (segments.some((segment) => segment === '..' || segment === '')) return null;
  return segments.filter((segment) => segment !== '.').join('/') || '.';
}

function validateAgent(manifest, errors, warnings, dir) {
  const contributes = contributesOf(manifest);
  const permissions = new Set(Array.isArray(manifest.permissions) ? manifest.permissions : []);
  const hasServer = typeof manifest.server === 'string' && manifest.server.trim().length > 0;

  let folder = null;
  if (manifest.claudePlugin !== undefined && manifest.claudePlugin !== null) {
    folder = normalizeFolder(isPlainObject(manifest.claudePlugin) ? manifest.claudePlugin.path : manifest.claudePlugin);
    if (!folder) errors.push('"claudePlugin" must be a relative folder (or { "path": "<folder>" }) inside the plugin');
    else if (dir && !fs.existsSync(path.join(dir, folder, '.claude-plugin', 'plugin.json'))) {
      errors.push(`"claudePlugin": ${folder}/.claude-plugin/plugin.json does not exist`);
    }
    const scope = isPlainObject(manifest.claudePlugin) ? manifest.claudePlugin.scope : undefined;
    if (scope !== undefined && scope !== 'global' && scope !== 'projects') {
      errors.push('"claudePlugin.scope" must be "global" or "projects"');
    } else if (scope === 'projects') {
      const caps = Array.isArray(manifest.requiredCapabilities) ? manifest.requiredCapabilities : [];
      if (!caps.includes('claude-plugin-scope-v1')) {
        warnings.push('"claudePlugin.scope": "projects" needs ClaudeWeb with "claude-plugin-scope-v1"; older hosts load the plugin in every project. Add it to requiredCapabilities to refuse those hosts.');
      }
    }
  }

  const hooks = manifest.agentHooks;
  if (hooks !== undefined && hooks !== null) {
    if (!Array.isArray(hooks)) errors.push('"agentHooks" must be an array');
    else {
      if (hooks.length > MAX_HOOKS) errors.push(`"agentHooks" may list at most ${MAX_HOOKS} hooks`);
      hooks.forEach((hook, index) => {
        const label = `agentHooks[${index}]`;
        if (!isPlainObject(hook)) { errors.push(`${label} must be an object`); return; }
        if (!AGENT_HOOK_EVENTS.includes(hook.event)) errors.push(`${label}.event must be one of: ${AGENT_HOOK_EVENTS.join(', ')}`);
        if (hook.matcher !== undefined && hook.matcher !== null
          && (typeof hook.matcher !== 'string' || !hook.matcher.trim() || hook.matcher.length > 200)) {
          errors.push(`${label}.matcher must be a non-empty string of at most 200 characters`);
        }
        if (hook.timeoutMs !== undefined && (!Number.isInteger(hook.timeoutMs) || hook.timeoutMs < 100 || hook.timeoutMs > 30000)) {
          errors.push(`${label}.timeoutMs must be an integer from 100 to 30000`);
        }
        if (hook.onError !== undefined && hook.onError !== 'allow' && hook.onError !== 'deny') {
          errors.push(`${label}.onError must be "allow" or "deny"`);
        }
        if (hook.onError === 'deny' && hook.event !== 'PreToolUse' && hook.event !== 'UserPromptSubmit') {
          warnings.push(`${label}.onError "deny" only has an effect on PreToolUse and UserPromptSubmit`);
        }
      });
    }
  }

  const tools = contributes.tools;
  if (tools !== undefined && tools !== null) {
    if (!Array.isArray(tools)) errors.push('"contributes.tools" must be an array');
    else {
      if (tools.length > MAX_TOOLS) errors.push(`"contributes.tools" may list at most ${MAX_TOOLS} tools`);
      const names = new Set();
      tools.forEach((entry, index) => {
        const label = `contributes.tools[${index}]`;
        if (!isPlainObject(entry)) { errors.push(`${label} must be an object`); return; }
        if (typeof entry.name !== 'string' || !TOOL_NAME.test(entry.name)) errors.push(`${label}.name must be 1-64 letters, digits, "_" or "-"`);
        else if (names.has(entry.name)) errors.push(`${label}.name "${entry.name}" is declared twice`);
        else names.add(entry.name);
        if (typeof entry.description !== 'string' || !entry.description.trim() || entry.description.length > 1024) {
          errors.push(`${label}.description must be a non-empty string of at most 1024 characters`);
        }
        if (entry.inputSchema !== undefined) {
          if (!isPlainObject(entry.inputSchema) || entry.inputSchema.type !== 'object') {
            errors.push(`${label}.inputSchema must be a JSON Schema with "type": "object"`);
          } else if (Buffer.byteLength(JSON.stringify(entry.inputSchema), 'utf8') > MAX_SCHEMA_BYTES) {
            errors.push(`${label}.inputSchema must be at most ${MAX_SCHEMA_BYTES} bytes of JSON`);
          }
        }
      });
    }
  }

  const prompt = contributes.systemPromptAppend;
  if (prompt !== undefined && prompt !== null) {
    if (typeof prompt !== 'string') errors.push('"contributes.systemPromptAppend" must be a string');
    else if (Buffer.byteLength(prompt.trim(), 'utf8') > MAX_PROMPT_BYTES) {
      errors.push(`"contributes.systemPromptAppend" must be at most ${MAX_PROMPT_BYTES} bytes`);
    }
  }

  const hasHooks = Array.isArray(hooks) && hooks.length > 0;
  const hasTools = Array.isArray(tools) && tools.length > 0;
  const hasPrompt = typeof prompt === 'string' && prompt.trim().length > 0;
  const need = (permission, what) => {
    if (!permissions.has(permission)) errors.push(`${what} needs "${permission}" in "permissions"`);
  };
  if (folder || hasPrompt) need('claude:plugin', 'claudePlugin / contributes.systemPromptAppend');
  if (hasHooks) need('agent:hooks', 'agentHooks');
  if (hasTools) need('agent:tools', 'contributes.tools');
  if ((hasHooks || hasTools) && !hasServer) errors.push('"agentHooks" and "contributes.tools" need a "server" entry to forward to');
}

module.exports = { hasAgentContributions, validateAgent };
