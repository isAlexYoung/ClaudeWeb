import fs from 'node:fs';
import path from 'node:path';

/**
 * What a native Claude Code plugin folder (`claudePlugin` in the manifest) adds to
 * Claude: its slash commands, subagents, skills, MCP servers and hooks. Shown before
 * install and in the Extensions lists ("from plugin X"); nothing here is executed.
 */
export type ClaudePluginInventory = {
  /** `name` from `.claude-plugin/plugin.json`; commands appear as `/<name>:<command>`. */
  name: string | null;
  commands: string[];
  agents: string[];
  skills: string[];
  mcpServers: string[];
  hooks: boolean;
};

const MAX_ENTRIES = 100;
const NAME_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;

function readJson(file: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

function listEntries(directory: string): fs.Dirent[] {
  try {
    return fs.readdirSync(directory, { withFileTypes: true });
  } catch {
    return [];
  }
}

/** `commands/a.md` → `a`, `commands/git/push.md` → `git:push` (one level of nesting). */
function listCommands(directory: string): string[] {
  const names: string[] = [];
  for (const entry of listEntries(directory)) {
    if (entry.isFile() && entry.name.endsWith('.md')) names.push(entry.name.slice(0, -3));
    else if (entry.isDirectory() && !entry.name.startsWith('.')) {
      for (const nested of listEntries(path.join(directory, entry.name))) {
        if (nested.isFile() && nested.name.endsWith('.md')) names.push(`${entry.name}:${nested.name.slice(0, -3)}`);
      }
    }
  }
  return names.sort().slice(0, MAX_ENTRIES);
}

function listMarkdownNames(directory: string): string[] {
  return listEntries(directory)
    .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
    .map((entry) => entry.name.slice(0, -3))
    .sort()
    .slice(0, MAX_ENTRIES);
}

function listSkills(directory: string): string[] {
  return listEntries(directory)
    .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(directory, entry.name, 'SKILL.md')))
    .map((entry) => entry.name)
    .sort()
    .slice(0, MAX_ENTRIES);
}

function objectKeys(value: unknown): string[] {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.keys(value) : [];
}

/** The folder `folder` inside `root`, or null when it points outside it or does not exist. */
export function resolveClaudePluginFolder(root: string, folder: string): string | null {
  const base = path.resolve(root);
  const directory = path.resolve(base, folder);
  const relative = path.relative(base, directory);
  if (relative.startsWith('..') || path.isAbsolute(relative)) return null;
  try {
    return fs.statSync(directory).isDirectory() ? directory : null;
  } catch {
    return null;
  }
}

export function readClaudePluginInventory(root: string, folder: string): ClaudePluginInventory | null {
  const directory = resolveClaudePluginFolder(root, folder);
  if (!directory) return null;
  const pluginJson = readJson(path.join(directory, '.claude-plugin', 'plugin.json'));
  const mcpJson = readJson(path.join(directory, '.mcp.json'));
  const name = typeof pluginJson?.name === 'string' && NAME_PATTERN.test(pluginJson.name) ? pluginJson.name : null;
  const mcpServers = [...new Set([
    ...objectKeys(mcpJson?.mcpServers ?? mcpJson),
    ...objectKeys(pluginJson?.mcpServers),
  ])].sort().slice(0, MAX_ENTRIES);
  return {
    name,
    commands: listCommands(path.join(directory, 'commands')),
    agents: listMarkdownNames(path.join(directory, 'agents')),
    skills: listSkills(path.join(directory, 'skills')),
    mcpServers,
    hooks: fs.existsSync(path.join(directory, 'hooks', 'hooks.json')) || pluginJson?.hooks !== undefined,
  };
}
