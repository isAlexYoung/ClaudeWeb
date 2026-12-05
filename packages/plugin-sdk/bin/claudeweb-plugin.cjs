#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const { checkPlugin, computeIntegrity } = require('../lib/check.cjs');

const HELP = `claudeweb-plugin <command> [dir]

Commands:
  check [dir]                 Validate manifest.json, declared files and build.integrity
  integrity [dir] [--write]   Print SHA-256 digests of the declared files; --write stores them
                              in manifest.json under build.integrity
  help                        Show this message

[dir] defaults to the current directory. To try a plugin in ClaudeWeb without publishing it,
open Settings > Extensions > Add > Plugin > "Load a plugin from a development folder".`;

function run(argv, io = { out: console.log, err: console.error }) {
  const [command = 'help', ...rest] = argv;
  const flags = new Set(rest.filter((arg) => arg.startsWith('--')));
  const dir = path.resolve(rest.find((arg) => !arg.startsWith('--')) || '.');

  if (command === 'help' || command === '--help' || command === '-h') {
    io.out(HELP);
    return 0;
  }

  if (command === 'check') {
    const { manifest, errors, warnings } = checkPlugin(dir);
    for (const warning of warnings) io.err(`warning: ${warning}`);
    for (const error of errors) io.err(`error: ${error}`);
    if (errors.length) {
      io.err(`✖ ${errors.length} error(s)`);
      return 1;
    }
    io.out(`✔ ${manifest.name}@${manifest.version || '0.0.0'} looks installable${warnings.length ? ` (${warnings.length} warning(s))` : ''}`);
    return 0;
  }

  if (command === 'integrity') {
    const manifestPath = path.join(dir, 'manifest.json');
    let raw;
    let manifest;
    try {
      raw = fs.readFileSync(manifestPath, 'utf8');
      manifest = JSON.parse(raw);
    } catch (error) {
      io.err(`error: cannot read ${manifestPath}: ${error.message}`);
      return 1;
    }
    const integrity = computeIntegrity(dir, manifest);
    if (Object.keys(integrity).length === 0) {
      io.err('error: none of the declared files exist yet; build the plugin first');
      return 1;
    }
    if (!flags.has('--write')) {
      io.out(JSON.stringify(integrity, null, 2));
      return 0;
    }
    manifest.build = { ...(manifest.build && typeof manifest.build === 'object' ? manifest.build : {}), integrity };
    const eol = raw.includes('\r\n') ? '\r\n' : '\n';
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2).replace(/\n/g, eol) + eol);
    io.out(`✔ wrote ${Object.keys(integrity).length} digest(s) to manifest.json`);
    return 0;
  }

  io.err(`Unknown command "${command}"\n\n${HELP}`);
  return 1;
}

if (require.main === module) {
  process.exitCode = run(process.argv.slice(2));
}

module.exports = { run };
