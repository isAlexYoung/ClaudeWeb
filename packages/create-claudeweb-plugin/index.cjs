#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const TEMPLATES = {
  basic: 'Overlay badge + settings panel, browser only (no build step)',
  server: 'Settings panel with a Node.js backend that uses the host API',
  react: 'Inspector section and a command in React, built with Vite against ClaudeWeb\'s React',
  claude: 'Extends Claude: slash command, subagent, skill, a hook, a tool and a system prompt line',
};

/** Templates whose backend uses the SDK's host client, copied in so it runs without `npm install`. */
const NEEDS_HOST_CLIENT = new Set(['server', 'claude']);

/** What to do after scaffolding, per template. */
const NEXT_STEPS = {
  basic: ['Grant storage:server when asked. Saving a file reloads the plugin.'],
  server: ['Grant storage:server when asked. Saving a file reloads the plugin.'],
  react: [
    'Run `npm install` and then `npm run dev` in the folder first: ClaudeWeb loads dist/index.js,',
    '   which `npm run dev` rebuilds on every save (and ClaudeWeb then reloads the plugin).',
  ],
  claude: [
    'Grant claude:plugin, agent:hooks and agent:tools in the plugin\'s Details > Permissions.',
    '   Claude picks the changes up from the next message.',
  ],
};

const HELP = `npm create claudeweb-plugin <directory> [-- --template <name>] [--name <id>] [--display-name "<label>"]

Templates:
${Object.entries(TEMPLATES).map(([name, description]) => `  ${name.padEnd(8)} ${description}`).join('\n')}

The directory must not exist or must be empty. --name defaults to the directory name.`;

function parseArgs(argv) {
  const options = { template: 'basic' };
  const positional = [];
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--template' || arg === '-t') options.template = argv[++index];
    else if (arg === '--name') options.name = argv[++index];
    else if (arg === '--display-name') options.displayName = argv[++index];
    else if (arg.startsWith('--template=')) options.template = arg.slice('--template='.length);
    else if (arg.startsWith('--name=')) options.name = arg.slice('--name='.length);
    else if (arg.startsWith('--display-name=')) options.displayName = arg.slice('--display-name='.length);
    else positional.push(arg);
  }
  options.directory = positional[0];
  return options;
}

function toPluginName(value) {
  return String(value || '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
}

function toDisplayName(name) {
  return name.split(/[-_]+/).filter(Boolean).map((part) => part[0].toUpperCase() + part.slice(1)).join(' ');
}

/**
 * The SDK version range for a generated package.json: the published range when the SDK is
 * installed from npm, otherwise a `file:` link to the checkout this scaffolder runs from.
 */
function resolveSdkSpec() {
  let manifest = null;
  try {
    manifest = require.resolve('@claudeweb/plugin-sdk/package.json');
  } catch {
    const sibling = path.join(__dirname, '..', 'plugin-sdk', 'package.json');
    if (fs.existsSync(sibling)) manifest = sibling;
  }
  if (!manifest) return '^0.3.0';
  const directory = path.dirname(manifest);
  if (directory.split(path.sep).includes('node_modules')) {
    return `^${JSON.parse(fs.readFileSync(manifest, 'utf8')).version}`;
  }
  return `file:${directory.split(path.sep).join('/')}`;
}

/** The backend client ships inside the generated plugin so it runs without `npm install`. */
function resolveHostClient() {
  try {
    return require.resolve('@claudeweb/plugin-sdk/server');
  } catch {
    const sibling = path.join(__dirname, '..', 'plugin-sdk', 'server.cjs');
    return fs.existsSync(sibling) ? sibling : null;
  }
}

function copyTemplate(sourceDir, targetDir, replacements) {
  fs.mkdirSync(targetDir, { recursive: true });
  for (const entry of fs.readdirSync(sourceDir, { withFileTypes: true })) {
    const source = path.join(sourceDir, entry.name);
    let name = entry.name;
    for (const [token, value] of Object.entries(replacements)) name = name.split(token).join(value);
    // npm drops .gitignore from published packages, so templates store it as _gitignore.
    const target = path.join(targetDir, name === '_gitignore' ? '.gitignore' : name);
    if (entry.isDirectory()) {
      copyTemplate(source, target, replacements);
      continue;
    }
    let text = fs.readFileSync(source, 'utf8');
    for (const [token, value] of Object.entries(replacements)) text = text.split(token).join(value);
    fs.writeFileSync(target, text);
  }
}

function create(argv, io = { out: console.log, err: console.error }) {
  const options = parseArgs(argv);
  if (options.help || !options.directory) {
    (options.help ? io.out : io.err)(HELP);
    return options.help ? 0 : 1;
  }
  if (!Object.prototype.hasOwnProperty.call(TEMPLATES, options.template)) {
    io.err(`Unknown template "${options.template}". Choose one of: ${Object.keys(TEMPLATES).join(', ')}`);
    return 1;
  }
  const targetDir = path.resolve(options.directory);
  if (fs.existsSync(targetDir) && fs.readdirSync(targetDir).length > 0) {
    io.err(`${targetDir} is not empty`);
    return 1;
  }
  const name = toPluginName(options.name || path.basename(targetDir));
  if (!name || !/^[a-zA-Z0-9_-]+$/.test(name)) {
    io.err('Could not derive a plugin name; pass --name <letters, numbers, - or _>');
    return 1;
  }
  const displayName = String(options.displayName || toDisplayName(name)).replace(/["\\\r\n]/g, '').trim() || name;

  copyTemplate(path.join(__dirname, 'templates', options.template), targetDir, {
    __PLUGIN_NAME__: name,
    // Claude Code plugin and skill names are kebab-case.
    __CLAUDE_NAME__: name.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'plugin',
    __DISPLAY_NAME__: displayName,
    __SDK_SPEC__: resolveSdkSpec(),
  });

  if (NEEDS_HOST_CLIENT.has(options.template)) {
    const client = resolveHostClient();
    if (!client) {
      io.err('Could not find @claudeweb/plugin-sdk/server to copy into the plugin');
      return 1;
    }
    fs.copyFileSync(client, path.join(targetDir, 'host-client.cjs'));
  }

  io.out(`Created ${name} (${options.template}) in ${targetDir}

Next:
  1. Open ClaudeWeb > Settings > Extensions > Add > Plugin
  2. Under "Load a plugin from a development folder", enter: ${targetDir}
  3. ${NEXT_STEPS[options.template].join('\n')}`);
  return 0;
}

if (require.main === module) {
  process.exitCode = create(process.argv.slice(2));
}

module.exports = { create, resolveSdkSpec, toPluginName, TEMPLATES };
