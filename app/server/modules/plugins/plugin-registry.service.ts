// @ts-nocheck -- the registry's dynamic manifest schema is narrowed by Plugins service adapters.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { spawn } from 'cross-spawn';

import { AppError } from '@/shared/utils.js';

import {
  emptyAgentContributions,
  hasDeclaredAgentContributions,
  validateAndNormalizeAgentContributions,
} from './plugin-agent-contract.js';
import { installDependenciesIfNeeded, runBuildIfNeeded } from './plugin-build.service.js';
import {
  ALLOWED_PLUGIN_SLOTS,
  computePermissionState,
  HOST_CAPABILITY_SET,
  isGrantablePermission,
  PLUGIN_API_VERSION,
  validateAndNormalizeManifestFonts,
} from './plugin-contract.js';
import { localeCodesFromFiles, normalizeKeyChord, validateAndNormalizeContributes } from './plugin-contributes.js';
import {
  compareSemver,
  computeDependencyState,
  validateAndNormalizeConfigSchema,
  validateAndNormalizeDependencies,
  validateAndNormalizeProvides,
} from './plugin-ecosystem-contract.js';
import { readClaudePluginInventory } from './plugin-claude-inventory.js';
import {
  createPluginGitError, createPluginGitSpawnError, getPluginGitSpawnOptions, stopPluginGitOnServerExit,
} from './plugin-git.service.js';
import {
  cloneGitSource,
  describePluginSource,
  directoryNameForSource,
  extractPluginArchive,
  fileMatchesIntegrity,
  packNpmSource,
  parsePluginSource,
  readGitHead,
} from './plugin-sources.service.js';

const PLUGINS_DIR = path.join(os.homedir(), '.claude-code-ui', 'plugins');
const PLUGIN_DATA_ROOT = path.join(os.homedir(), '.claude-code-ui', 'plugin-data');
const PLUGINS_CONFIG_PATH = path.join(os.homedir(), '.claude-code-ui', 'plugins.json');

const REQUIRED_MANIFEST_FIELDS = ['name', 'displayName'];
const ALLOWED_TYPES = ['react', 'module'];
const ALLOWED_SLOTS = [...ALLOWED_PLUGIN_SLOTS];
const INTEGRITY_PATTERN = /^sha256-([a-f0-9]{64}|[A-Za-z0-9+/]{43}=)$/;

/** Strip embedded credentials from a repo URL before exposing it to the client. */
function sanitizeRepoUrl(raw) {
  try {
    const u = new URL(raw);
    u.username = '';
    u.password = '';
    return u.toString().replace(/\/$/, '');
  } catch {
    // Not a parseable URL (e.g. SSH shorthand) — strip user:pass@ segment
    return raw.replace(/\/\/[^@/]+@/, '//');
  }
}

function isSafeRelativePath(value) {
  return typeof value === 'string'
    && value.trim().length > 0
    && !value.includes('..')
    && !value.includes('\\')
    && !/[\x00-\x1f\x7f]/.test(value)
    && !path.isAbsolute(value);
}

export function getPluginsDir() {
  if (!fs.existsSync(PLUGINS_DIR)) {
    fs.mkdirSync(PLUGINS_DIR, { recursive: true });
  }
  return PLUGINS_DIR;
}

export function getPluginDataDir(name) {
  if (typeof name !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(name)) {
    throw new AppError('Invalid plugin name', { code: 'INVALID_PLUGIN_NAME', statusCode: 400 });
  }
  const resolved = path.resolve(PLUGIN_DATA_ROOT, name);
  if (!resolved.startsWith(path.resolve(PLUGIN_DATA_ROOT) + path.sep)) {
    throw new AppError('Invalid plugin data directory', { code: 'INVALID_PLUGIN_NAME', statusCode: 400 });
  }
  return resolved;
}

export function ensurePluginDataDir(name) {
  const dir = getPluginDataDir(name);
  if (!fs.existsSync(PLUGIN_DATA_ROOT)) {
    fs.mkdirSync(PLUGIN_DATA_ROOT, { recursive: true, mode: 0o700 });
  }
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  return dir;
}

export function getPluginsConfig() {
  try {
    if (fs.existsSync(PLUGINS_CONFIG_PATH)) {
      return JSON.parse(fs.readFileSync(PLUGINS_CONFIG_PATH, 'utf-8'));
    }
  } catch {
    // Corrupted config, start fresh
  }
  return {};
}

export function savePluginsConfig(config) {
  const dir = path.dirname(PLUGINS_CONFIG_PATH);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  const temp = `${PLUGINS_CONFIG_PATH}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(temp, JSON.stringify(config, null, 2), { mode: 0o600 });
    fs.renameSync(temp, PLUGINS_CONFIG_PATH);
  } finally {
    try { fs.unlinkSync(temp); } catch { /* ignore */ }
  }
}

/**
 * Whether the manifest declares any API v3 contribution: views, commands, shortcuts,
 * themes, or agent-side ones (a Claude Code plugin, hooks, tools, a system prompt addition).
 */
function hasDeclaredContributes(manifest) {
  if (hasDeclaredAgentContributions(manifest)) return true;
  // Settings and services need no page of their own either.
  if (manifest.configSchema && typeof manifest.configSchema === 'object') return true;
  if (Array.isArray(manifest.provides) && manifest.provides.length > 0) return true;
  const raw = manifest.contributes;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  return ['views', 'commands', 'keybindings', 'themes'].some((field) => Array.isArray(raw[field]) && raw[field].length > 0);
}

export function normalizeManifestSlots(manifest) {
  const hasFonts = Array.isArray(manifest.fonts) && manifest.fonts.length > 0;
  // A plugin that only contributes views, commands or themes gets no implicit `tab` page.
  const hasContributes = hasDeclaredContributes(manifest);
  if (Array.isArray(manifest.slots)) {
    if (manifest.slots.length > 0) {
      return [...new Set(manifest.slots)];
    }
    if (hasFonts || hasContributes) {
      return [];
    }
  }
  if (manifest.slot) {
    return [manifest.slot];
  }
  if (hasFonts && !manifest.entry) {
    return [];
  }
  if (hasContributes) {
    return [];
  }
  return ['tab'];
}

export function normalizePanelConfig(panel) {
  if (!panel || typeof panel !== 'object' || Array.isArray(panel)) {
    return { mode: 'drawer', width: 520 };
  }
  const mode = panel.mode === 'modal' ? 'modal' : 'drawer';
  const width = typeof panel.width === 'number' && Number.isFinite(panel.width)
    ? Math.min(960, Math.max(320, Math.round(panel.width)))
    : 520;
  return {
    ...(typeof panel.title === 'string' && panel.title.trim() ? { title: panel.title.trim().slice(0, 80) } : {}),
    mode,
    width,
  };
}

/**
 * Validates plugin manifest (v1 and v2).
 * Unknown optional fields are tolerated for forward compatibility.
 */
export function validateManifest(manifest) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return { valid: false, error: 'Manifest must be a JSON object' };
  }

  for (const field of REQUIRED_MANIFEST_FIELDS) {
    if (!manifest[field] || typeof manifest[field] !== 'string') {
      return { valid: false, error: `Missing or invalid required field: ${field}` };
    }
  }

  // Sanitize name — only allow alphanumeric, hyphens, underscores
  if (!/^[a-zA-Z0-9_-]+$/.test(manifest.name)) {
    return { valid: false, error: 'Plugin name must only contain letters, numbers, hyphens, and underscores' };
  }

  if (manifest.manifestVersion !== undefined) {
    if (!Number.isInteger(manifest.manifestVersion) || manifest.manifestVersion < 1) {
      return { valid: false, error: 'manifestVersion must be a positive integer' };
    }
  }

  if (manifest.minPluginApi !== undefined) {
    if (!Number.isInteger(manifest.minPluginApi) || manifest.minPluginApi < 1) {
      return { valid: false, error: 'minPluginApi must be a positive integer' };
    }
  }

  if (manifest.requiredCapabilities !== undefined) {
    if (
      !Array.isArray(manifest.requiredCapabilities)
      || !manifest.requiredCapabilities.every((cap) => typeof cap === 'string' && cap.trim().length > 0)
    ) {
      return { valid: false, error: 'requiredCapabilities must be an array of non-empty strings' };
    }
  }

  const fontsResult = validateAndNormalizeManifestFonts(manifest.fonts);
  if (!fontsResult.valid) {
    return { valid: false, error: fontsResult.error };
  }
  const hasDeclaredFonts = fontsResult.fonts.length > 0;

  if (manifest.type && !ALLOWED_TYPES.includes(manifest.type)) {
    return { valid: false, error: `Invalid plugin type: ${manifest.type}. Must be one of: ${ALLOWED_TYPES.join(', ')}` };
  }

  if (manifest.slot !== undefined && manifest.slot !== null && !ALLOWED_SLOTS.includes(manifest.slot)) {
    return { valid: false, error: `Invalid plugin slot: ${manifest.slot}. Must be one of: ${ALLOWED_SLOTS.join(', ')}` };
  }

  if (manifest.slots !== undefined) {
    if (!Array.isArray(manifest.slots) || (manifest.slots.length === 0 && !hasDeclaredFonts && !hasDeclaredContributes(manifest))) {
      return { valid: false, error: 'slots must be a non-empty array of slot names' };
    }
    for (const s of manifest.slots) {
      if (typeof s !== 'string' || !ALLOWED_SLOTS.includes(s)) {
        return { valid: false, error: `Invalid plugin slot: ${String(s)}. Must be one of: ${ALLOWED_SLOTS.join(', ')}` };
      }
    }
  }

  if (manifest.panel !== undefined && manifest.panel !== null) {
    if (typeof manifest.panel !== 'object' || Array.isArray(manifest.panel)) {
      return { valid: false, error: 'panel must be an object' };
    }
    if (manifest.panel.mode !== undefined && manifest.panel.mode !== 'drawer' && manifest.panel.mode !== 'modal') {
      return { valid: false, error: 'panel.mode must be "drawer" or "modal"' };
    }
    if (manifest.panel.width !== undefined && (typeof manifest.panel.width !== 'number' || !Number.isFinite(manifest.panel.width))) {
      return { valid: false, error: 'panel.width must be a number' };
    }
  }

  if (manifest.publicAppearance !== undefined && typeof manifest.publicAppearance !== 'boolean') {
    return { valid: false, error: 'publicAppearance must be a boolean' };
  }

  const normalizedSlots = normalizeManifestSlots(manifest);
  // Fonts and themes are declarative; views and commands need code (checked after contributes).
  const requiresEntry = normalizedSlots.length > 0 || (!hasDeclaredFonts && !hasDeclaredContributes(manifest));
  if (manifest.entry === undefined || manifest.entry === null || manifest.entry === '') {
    if (requiresEntry) {
      return { valid: false, error: 'Missing or invalid required field: entry' };
    }
  } else if (typeof manifest.entry !== 'string') {
    return { valid: false, error: 'Missing or invalid required field: entry' };
  } else if (!isSafeRelativePath(manifest.entry)) {
    // Validate entry is a relative path without traversal
    return { valid: false, error: 'Entry must be a relative path without ".."' };
  }

  if (manifest.server !== undefined && manifest.server !== null) {
    if (!isSafeRelativePath(manifest.server)) {
      return { valid: false, error: 'Server entry must be a relative path string without ".."' };
    }
  }

  if (manifest.icon !== undefined && manifest.icon !== null && typeof manifest.icon !== 'string') {
    return { valid: false, error: 'Icon must be a string' };
  }

  if (manifest.build !== undefined && manifest.build !== null) {
    if (typeof manifest.build !== 'object' || Array.isArray(manifest.build)) {
      return { valid: false, error: 'build must be an object' };
    }
    if (manifest.build.mode !== undefined && manifest.build.mode !== 'auto' && manifest.build.mode !== 'prebuilt') {
      return { valid: false, error: 'build.mode must be "auto" or "prebuilt"' };
    }
    if (manifest.build.integrity !== undefined) {
      if (!manifest.build.integrity || typeof manifest.build.integrity !== 'object' || Array.isArray(manifest.build.integrity)) {
        return { valid: false, error: 'build.integrity must be an object mapping file paths to sha256 digests' };
      }
      for (const [relPath, digest] of Object.entries(manifest.build.integrity)) {
        if (!isSafeRelativePath(relPath) || typeof digest !== 'string' || !INTEGRITY_PATTERN.test(digest)) {
          return { valid: false, error: `Invalid build.integrity entry for "${relPath}"` };
        }
      }
    }
  }

  if (manifest.permissions !== undefined) {
    if (!Array.isArray(manifest.permissions) || !manifest.permissions.every(p => typeof p === 'string')) {
      return { valid: false, error: 'Permissions must be an array of strings' };
    }
  }

  const contributesResult = validateAndNormalizeContributes(manifest.contributes);
  if (!contributesResult.valid) {
    return { valid: false, error: contributesResult.error };
  }
  const contributes = contributesResult.contributes;
  const hasCodeContributions = contributes.views.length > 0 || contributes.commands.length > 0;
  if (hasCodeContributions && !manifest.entry) {
    return { valid: false, error: 'contributes.views and contributes.commands need an entry module' };
  }

  const agentResult = validateAndNormalizeAgentContributions(manifest);
  if (!agentResult.valid) {
    return { valid: false, error: agentResult.error };
  }

  for (const result of [
    validateAndNormalizeConfigSchema(manifest.configSchema),
    validateAndNormalizeProvides(manifest),
    validateAndNormalizeDependencies(manifest),
  ]) {
    if (!result.valid) return { valid: false, error: result.error };
  }
  if (manifest.version !== undefined && (typeof manifest.version !== 'string' || !manifest.version.trim())) {
    return { valid: false, error: 'version must be a string' };
  }

  return { valid: true };
}

/** Lists `locales/<code>.json` files shipped with a plugin. */
function readPluginLocales(dir) {
  try {
    return localeCodesFromFiles(fs.readdirSync(path.join(dir, 'locales')));
  } catch {
    return [];
  }
}

/** User choices about a plugin's contributions: hidden view ids and rebound or disabled shortcuts. */
function readContributionPreferences(entry) {
  const hiddenViews = Array.isArray(entry?.hiddenViews)
    ? entry.hiddenViews.filter((item) => typeof item === 'string')
    : [];
  const keybindings = {};
  if (entry?.keybindings && typeof entry.keybindings === 'object' && !Array.isArray(entry.keybindings)) {
    for (const [command, chord] of Object.entries(entry.keybindings)) {
      if (chord === null) keybindings[command] = null;
      else {
        const normalized = normalizeKeyChord(chord);
        if (normalized) keybindings[command] = normalized;
      }
    }
  }
  return { hiddenViews, keybindings };
}

const MAX_AGENT_PROJECTS = 200;

/** The user's choice (`agentScope` in plugins.json) or else what `claudePlugin.scope` declares. */
function readAgentScope(entry, agent) {
  if (entry?.agentScope === 'global' || entry?.agentScope === 'projects') return entry.agentScope;
  return agent?.claudePlugin?.scope === 'projects' ? 'projects' : 'global';
}

function hasAgentContributions(agent) {
  return Boolean(agent && (agent.claudePlugin || agent.hooks?.length > 0 || agent.tools?.length > 0 || agent.systemPromptAppend));
}

/** Projects (absolute paths) the user turned a project-scoped plugin on for. */
function readAgentProjects(entry) {
  if (!Array.isArray(entry?.agentProjects)) return [];
  return entry.agentProjects.filter((item) => typeof item === 'string' && path.isAbsolute(item)).slice(0, MAX_AGENT_PROJECTS);
}

function normalizeAgentProjects(value) {
  if (!Array.isArray(value)) {
    throw new AppError('"agentProjects" must be an array of absolute project paths', { code: 'INVALID_PLUGIN_CONTRIBUTIONS', statusCode: 400 });
  }
  const projects = [];
  const seen = new Set();
  for (const item of value) {
    if (typeof item !== 'string' || !item.trim() || item.length > 4096 || /[\x00-\x1f\x7f]/.test(item) || !path.isAbsolute(item.trim())) {
      throw new AppError('"agentProjects" must be an array of absolute project paths', { code: 'INVALID_PLUGIN_CONTRIBUTIONS', statusCode: 400 });
    }
    const resolved = path.resolve(item.trim());
    const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    if (seen.has(key)) continue;
    seen.add(key);
    projects.push(resolved);
  }
  if (projects.length > MAX_AGENT_PROJECTS) {
    throw new AppError(`"agentProjects" may list at most ${MAX_AGENT_PROJECTS} projects`, { code: 'INVALID_PLUGIN_CONTRIBUTIONS', statusCode: 400 });
  }
  return projects;
}

export function checkPluginCompatibility(manifest) {
  if (typeof manifest.minPluginApi === 'number' && manifest.minPluginApi > PLUGIN_API_VERSION) {
    return {
      compatible: false,
      reason: `Requires plugin API v${manifest.minPluginApi}, but this ClaudeWeb host provides API v${PLUGIN_API_VERSION}. Please update ClaudeWeb.`,
    };
  }
  if (Array.isArray(manifest.requiredCapabilities)) {
    const missing = manifest.requiredCapabilities.filter((cap) => !HOST_CAPABILITY_SET.has(cap));
    if (missing.length > 0) {
      return {
        compatible: false,
        reason: `Requires host capabilities not supported by this ClaudeWeb version: ${missing.join(', ')}.`,
      };
    }
  }
  return { compatible: true, reason: null };
}

function resolveRegularFileInside(rootDir, relativePath) {
  if (!isSafeRelativePath(relativePath)) return null;
  const candidate = path.resolve(rootDir, relativePath);
  if (!fs.existsSync(candidate)) return null;
  const realRoot = fs.realpathSync(rootDir);
  const realTarget = fs.realpathSync(candidate);
  if (!realTarget.startsWith(realRoot + path.sep)) return null;
  const stat = fs.statSync(realTarget);
  if (!stat.isFile()) return null;
  return realTarget;
}

/**
 * Verifies declared entry/server/font artifacts exist inside the plugin directory,
 * and checks SHA-256 digests when `build.integrity` is provided.
 */
export function verifyPluginArtifacts(pluginDir, manifest) {
  const fontsResult = validateAndNormalizeManifestFonts(manifest.fonts);
  if (!fontsResult.valid) {
    throw new AppError(`Invalid plugin fonts declaration: ${fontsResult.error}`, {
      code: 'INVALID_PLUGIN_MANIFEST',
      statusCode: 422,
    });
  }

  if (manifest.entry || (fontsResult.fonts.length === 0 && !hasDeclaredContributes(manifest))) {
    const entryPath = resolveRegularFileInside(pluginDir, manifest.entry);
    if (!entryPath) {
      throw new AppError(`Plugin entry file "${manifest.entry}" was not found after installation`, {
        code: 'PLUGIN_ARTIFACT_MISSING',
        statusCode: 422,
      });
    }
  }
  if (manifest.server) {
    const serverPath = resolveRegularFileInside(pluginDir, manifest.server);
    if (!serverPath) {
      throw new AppError(`Plugin server file "${manifest.server}" was not found after installation`, {
        code: 'PLUGIN_ARTIFACT_MISSING',
        statusCode: 422,
      });
    }
  }
  const agentResult = validateAndNormalizeAgentContributions(manifest);
  const claudePlugin = agentResult.valid ? agentResult.agent.claudePlugin : null;
  if (claudePlugin) {
    const pluginJson = path.posix.join(claudePlugin.path, '.claude-plugin', 'plugin.json');
    if (!resolveRegularFileInside(pluginDir, pluginJson)) {
      throw new AppError(`Claude Code plugin manifest "${pluginJson}" was not found after installation`, {
        code: 'PLUGIN_ARTIFACT_MISSING',
        statusCode: 422,
      });
    }
  }
  for (const font of fontsResult.fonts) {
    for (const face of font.faces) {
      const fontPath = resolveRegularFileInside(pluginDir, face.src);
      if (!fontPath) {
        throw new AppError(`Plugin font file "${face.src}" was not found after installation`, {
          code: 'PLUGIN_ARTIFACT_MISSING',
          statusCode: 422,
        });
      }
    }
  }

  const integrity = manifest.build?.integrity;
  if (integrity && typeof integrity === 'object') {
    for (const [relPath, expected] of Object.entries(integrity)) {
      const target = resolveRegularFileInside(pluginDir, relPath);
      if (!target) {
        throw new AppError(`Integrity check failed: "${relPath}" is missing`, {
          code: 'PLUGIN_INTEGRITY_MISMATCH',
          statusCode: 422,
        });
      }
      const rawBytes = fs.readFileSync(target);
      const digestValue = expected.slice('sha256-'.length);
      const encoding = digestValue.length === 64 ? 'hex' : 'base64';
      const actual = crypto.createHash('sha256').update(rawBytes).digest(encoding);
      const actualBuf = Buffer.from(actual, 'utf8');
      const expectedBuf = Buffer.from(digestValue, 'utf8');
      if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
        throw new AppError(`Integrity check failed: SHA-256 mismatch for "${relPath}"`, {
          code: 'PLUGIN_INTEGRITY_MISMATCH',
          statusCode: 422,
        });
      }
    }
  }
}

export function shouldSkipBuild(pluginDir, manifest) {
  if (manifest.build?.mode === 'prebuilt') return true;
  return !fs.existsSync(path.join(pluginDir, 'package.json'));
}

function preparePluginDirectory(dir, manifest) {
  return new Promise((resolve, reject) => {
    const compat = checkPluginCompatibility(manifest);
    if (!compat.compatible) {
      return reject(new AppError(compat.reason, { code: 'PLUGIN_INCOMPATIBLE', statusCode: 422 }));
    }
    if (shouldSkipBuild(dir, manifest)) {
      try {
        verifyPluginArtifacts(dir, manifest);
        return resolve();
      } catch (err) {
        return reject(err);
      }
    }

    const packageJsonPath = path.join(dir, 'package.json');
    installDependenciesIfNeeded(
      dir,
      packageJsonPath,
      () => {
        runBuildIfNeeded(
          dir,
          packageJsonPath,
          () => {
            try {
              verifyPluginArtifacts(dir, manifest);
              resolve();
            } catch (err) {
              reject(err);
            }
          },
          reject,
        );
      },
      reject,
    );
  });
}

/** Absolute directories registered in developer mode (Settings > Plugins > local directory). */
export function getDevPluginPaths(config = getPluginsConfig()) {
  const raw = config._host?.devPlugins;
  return Array.isArray(raw)
    ? [...new Set(raw.filter((item) => typeof item === 'string' && path.isAbsolute(item)))]
    : [];
}

export function scanPlugins() {
  const pluginsDir = getPluginsDir();
  const config = getPluginsConfig();
  const activeBackgroundPlugin = typeof config._host?.activeBackgroundPlugin === 'string'
    ? config._host.activeBackgroundPlugin
    : null;
  const overlayOrder = Array.isArray(config._host?.overlayOrder) ? config._host.overlayOrder : [];
  const plugins = [];

  // Developer-mode directories come first so a plugin under development shadows nothing
  // silently: installing a git plugin with the same name is rejected as a duplicate.
  const candidates = getDevPluginPaths(config).map((dir) => ({ dir, dirName: path.basename(dir), bundled: false, dev: true }));

  // The integrated build ships reviewed quota code read-only; a user's own
  // installation of the same plugin takes precedence.
  const roots = [pluginsDir, process.env.CLAUDEWEB_BUNDLED_PLUGINS_DIR].filter(Boolean);
  for (const root of roots) {
    let entries = [];
    try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { /* missing root */ }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      // Skip transient temp directories from in-progress installs/updates
      if (entry.name.startsWith('.tmp-')) continue;
      candidates.push({ dir: path.join(root, entry.name), dirName: entry.name, bundled: root !== pluginsDir, dev: false });
    }
  }

  const seenNames = new Set();

  for (const { dir, dirName, bundled, dev } of candidates) {
    const manifestPath = path.join(dir, 'manifest.json');
    if (!fs.existsSync(manifestPath)) {
      if (dev) console.warn(`[Plugins] Development plugin directory has no manifest.json: ${dir}`);
      continue;
    }

    try {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
      const validation = validateManifest(manifest);
      if (!validation.valid) {
        console.warn(`[Plugins] Skipping ${dirName}: ${validation.error}`);
        continue;
      }

      // Skip duplicate manifest names
      if (seenNames.has(manifest.name)) {
        console.warn(`[Plugins] Skipping ${dirName}: duplicate plugin name "${manifest.name}"`);
        continue;
      }
      seenNames.add(manifest.name);

      // Try to read git remote URL
      let repoUrl = null;
      try {
        const gitConfigPath = path.join(dir, '.git', 'config');
        if (fs.existsSync(gitConfigPath)) {
          const gitConfig = fs.readFileSync(gitConfigPath, 'utf-8');
          const match = gitConfig.match(/url\s*=\s*(.+)/);
          if (match) {
            repoUrl = match[1].trim().replace(/\.git$/, '');
            // Convert SSH URLs to HTTPS
            if (repoUrl.startsWith('git@')) {
              repoUrl = repoUrl.replace(/^git@([^:]+):/, 'https://$1/');
            }
            // Strip embedded credentials (e.g. https://user:pass@host/...)
            repoUrl = sanitizeRepoUrl(repoUrl);
          }
        }
      } catch { /* ignore */ }

      const slots = normalizeManifestSlots(manifest);
      const fontsResult = validateAndNormalizeManifestFonts(manifest.fonts);
      const fonts = fontsResult.valid ? fontsResult.fonts : [];
      const compat = checkPluginCompatibility(manifest);
      const enabled = compat.compatible && config[manifest.name]?.enabled !== false;
      const overlayIndex = overlayOrder.indexOf(manifest.name);
      const permissionState = computePermissionState(manifest.permissions, config[manifest.name]?.grantedPermissions);
      const contributesResult = validateAndNormalizeContributes(manifest.contributes);
      const contributes = contributesResult.valid ? contributesResult.contributes : { views: [], commands: [], keybindings: [], themes: [] };
      const preferences = readContributionPreferences(config[manifest.name]);
      const agentResult = validateAndNormalizeAgentContributions(manifest);
      const configSchemaResult = validateAndNormalizeConfigSchema(manifest.configSchema);
      const providesResult = validateAndNormalizeProvides(manifest);
      const dependenciesResult = validateAndNormalizeDependencies(manifest);
      const source = readPluginSource(config[manifest.name]);
      if (!repoUrl && source?.kind === 'git' && source.url.startsWith('https://')) {
        repoUrl = sanitizeRepoUrl(source.url.replace(/\.git$/, ''));
      }

      plugins.push({
        name: manifest.name,
        displayName: manifest.displayName,
        version: manifest.version || '0.0.0',
        description: manifest.description || '',
        author: manifest.author || '',
        icon: manifest.icon || 'Puzzle',
        type: manifest.type || 'module',
        slot: slots[0] ?? null,
        slots,
        fonts,
        manifestVersion: manifest.manifestVersion || 1,
        minPluginApi: manifest.minPluginApi ?? 1,
        requiredCapabilities: manifest.requiredCapabilities || [],
        panel: slots.includes('settings') ? normalizePanelConfig(manifest.panel) : null,
        publicAppearance: manifest.publicAppearance === true,
        compatible: compat.compatible,
        incompatibilityReason: compat.reason,
        activeBackground: enabled && slots.includes('background') && activeBackgroundPlugin === manifest.name,
        overlayOrder: overlayIndex >= 0 ? overlayIndex : null,
        entry: manifest.entry || null,
        server: manifest.server || null,
        permissions: permissionState.declared,
        grantedPermissions: permissionState.granted,
        pendingPermissions: permissionState.pending,
        contributes,
        agent: agentResult.valid ? agentResult.agent : emptyAgentContributions(),
        // What the native Claude Code plugin folder adds (Extensions lists, details, install confirmation).
        claudeInventory: agentResult.valid && agentResult.agent.claudePlugin ? readClaudePluginInventory(dir, agentResult.agent.claudePlugin.path) : null,
        // The user can leave a plugin's system prompt text out without revoking claude:plugin.
        systemPromptEnabled: config[manifest.name]?.systemPromptDisabled !== true,
        // Where its agent contributions apply: every project, or the projects the user picked.
        agentScope: readAgentScope(config[manifest.name], agentResult.valid ? agentResult.agent : null),
        agentProjects: readAgentProjects(config[manifest.name]),
        configSchema: configSchemaResult.valid ? configSchemaResult.schema : null,
        provides: providesResult.valid ? providesResult.provides : [],
        dependencies: dependenciesResult.valid ? dependenciesResult.dependencies : {},
        dependencyState: [],
        source: dev ? null : source,
        sourceLabel: dev || !source ? null : describePluginSource(source),
        pinned: !dev && source?.kind === 'git' && Boolean(source.ref),
        locales: readPluginLocales(dir),
        hiddenViews: preferences.hiddenViews.filter((id) => contributes.views.some((view) => view.id === id)),
        keybindingOverrides: Object.fromEntries(
          Object.entries(preferences.keybindings).filter(([command]) => contributes.commands.some((item) => item.id === command)),
        ),
        enabled,
        dirName,
        bundled,
        dev,
        devPath: dev ? dir : null,
        repoUrl: dev ? null : repoUrl,
      });
    } catch (err) {
      console.warn(`[Plugins] Failed to read manifest for ${dirName}:`, err.message);
    }
  }

  // Dependencies are judged against everything installed, so this waits for the full list.
  for (const plugin of plugins) {
    plugin.dependencyState = computeDependencyState(plugin.dependencies, plugins);
  }

  return plugins;
}

/** The recorded install source of a plugin (plugins.json), or null for older installs. */
function readPluginSource(entry) {
  const source = entry && typeof entry === 'object' ? entry.source : null;
  if (!source || typeof source !== 'object') return null;
  if (source.kind === 'git' && typeof source.url === 'string') {
    return { kind: 'git', url: source.url, ref: typeof source.ref === 'string' ? source.ref : null, directory: typeof source.directory === 'string' ? source.directory : null };
  }
  if (source.kind === 'npm' && typeof source.spec === 'string' && typeof source.package === 'string') {
    return { kind: 'npm', spec: source.spec, package: source.package, range: typeof source.range === 'string' ? source.range : null };
  }
  if (source.kind === 'archive') return { kind: 'archive', filename: typeof source.filename === 'string' ? source.filename : null };
  return null;
}

function savePluginSource(name, source) {
  const config = getPluginsConfig();
  const entry = config[name] && typeof config[name] === 'object' ? config[name] : {};
  config[name] = { ...entry, source };
  savePluginsConfig(config);
}

export function getPluginDir(name) {
  const plugins = scanPlugins();
  const plugin = plugins.find(p => p.name === name);
  if (!plugin) return null;
  if (plugin.dev) return plugin.devPath;
  return path.join(plugin.bundled ? process.env.CLAUDEWEB_BUNDLED_PLUGINS_DIR : getPluginsDir(), plugin.dirName);
}

/** Stores which declared permissions the user granted; unknown or undeclared names are dropped. */
export function savePluginPermissions(name, granted) {
  const plugin = scanPlugins().find((candidate) => candidate.name === name);
  if (!plugin) {
    throw new AppError('Plugin not found', { code: 'PLUGIN_NOT_FOUND', statusCode: 404 });
  }
  if (!Array.isArray(granted) || !granted.every((item) => typeof item === 'string')) {
    throw new AppError('"granted" must be an array of permission names', { code: 'INVALID_PLUGIN_PERMISSIONS', statusCode: 400 });
  }
  const declared = new Set(plugin.permissions);
  const next = [...new Set(granted)].filter((permission) => declared.has(permission) && isGrantablePermission(permission));
  const config = getPluginsConfig();
  const entry = config[name] && typeof config[name] === 'object' ? config[name] : {};
  config[name] = { ...entry, grantedPermissions: next };
  savePluginsConfig(config);
  return computePermissionState(plugin.permissions, next);
}

/**
 * Stores the user's choices about a plugin's contributions: which views are hidden,
 * and which shortcuts are rebound (a chord) or turned off (`null`). Omitted fields
 * keep their stored value; `keybindings[command] = undefined` restores the default.
 */
export function savePluginContributionPreferences(name, update) {
  const plugin = scanPlugins().find((candidate) => candidate.name === name);
  if (!plugin) {
    throw new AppError('Plugin not found', { code: 'PLUGIN_NOT_FOUND', statusCode: 404 });
  }
  if (!update || typeof update !== 'object' || Array.isArray(update)) {
    throw new AppError('Expected { hiddenViews?, keybindings?, systemPrompt?, agentScope?, agentProjects? }', { code: 'INVALID_PLUGIN_CONTRIBUTIONS', statusCode: 400 });
  }
  const config = getPluginsConfig();
  const entry = config[name] && typeof config[name] === 'object' ? config[name] : {};
  const next = { ...entry };
  if (update.hiddenViews !== undefined) {
    if (!Array.isArray(update.hiddenViews) || !update.hiddenViews.every((item) => typeof item === 'string')) {
      throw new AppError('"hiddenViews" must be an array of view ids', { code: 'INVALID_PLUGIN_CONTRIBUTIONS', statusCode: 400 });
    }
    const viewIds = new Set(plugin.contributes.views.map((view) => view.id));
    next.hiddenViews = [...new Set(update.hiddenViews)].filter((id) => viewIds.has(id));
  }
  if (update.keybindings !== undefined) {
    if (!update.keybindings || typeof update.keybindings !== 'object' || Array.isArray(update.keybindings)) {
      throw new AppError('"keybindings" must map command ids to a shortcut or null', { code: 'INVALID_PLUGIN_CONTRIBUTIONS', statusCode: 400 });
    }
    const commandIds = new Set(plugin.contributes.commands.map((command) => command.id));
    const stored = { ...readContributionPreferences(entry).keybindings };
    for (const [command, chord] of Object.entries(update.keybindings)) {
      if (!commandIds.has(command)) {
        throw new AppError(`Unknown command "${command}"`, { code: 'INVALID_PLUGIN_CONTRIBUTIONS', statusCode: 400 });
      }
      if (chord === undefined || chord === '') {
        delete stored[command];
      } else if (chord === null) {
        stored[command] = null;
      } else {
        const normalized = normalizeKeyChord(chord);
        if (!normalized) {
          throw new AppError(`"${String(chord)}" is not a valid shortcut`, { code: 'INVALID_PLUGIN_SHORTCUT', statusCode: 400 });
        }
        stored[command] = normalized;
      }
    }
    next.keybindings = stored;
  }
  if (update.systemPrompt !== undefined) {
    if (typeof update.systemPrompt !== 'boolean') {
      throw new AppError('"systemPrompt" must be true or false', { code: 'INVALID_PLUGIN_CONTRIBUTIONS', statusCode: 400 });
    }
    if (update.systemPrompt) delete next.systemPromptDisabled;
    else next.systemPromptDisabled = true;
  }
  if (update.agentScope !== undefined) {
    // `null` goes back to what the manifest declares.
    if (update.agentScope === null) delete next.agentScope;
    else if (update.agentScope === 'global' || update.agentScope === 'projects') next.agentScope = update.agentScope;
    else throw new AppError('"agentScope" must be "global", "projects" or null', { code: 'INVALID_PLUGIN_CONTRIBUTIONS', statusCode: 400 });
  }
  if (update.agentProjects !== undefined) {
    next.agentProjects = normalizeAgentProjects(update.agentProjects);
  }
  config[name] = next;
  savePluginsConfig(config);
  const preferences = readContributionPreferences(next);
  return {
    hiddenViews: preferences.hiddenViews,
    keybindingOverrides: preferences.keybindings,
    ...(plugin.agent?.systemPromptAppend ? { systemPromptEnabled: next.systemPromptDisabled !== true } : {}),
    ...(hasAgentContributions(plugin.agent) ? { agentScope: readAgentScope(next, plugin.agent), agentProjects: readAgentProjects(next) } : {}),
  };
}

/**
 * Registers a local directory on this server as a development plugin. Nothing is
 * copied, installed or built: the developer runs their own build (or watch) and
 * ClaudeWeb reloads the plugin when its files change. Integrity is not checked.
 */
export function registerDevPlugin(dirInput) {
  if (typeof dirInput !== 'string' || !dirInput.trim()) {
    throw new AppError('Enter the absolute path of the plugin directory on the server', { code: 'INVALID_DEV_PLUGIN_PATH', statusCode: 400 });
  }
  const trimmed = dirInput.trim();
  if (!path.isAbsolute(trimmed) || /[\x00-\x1f\x7f]/.test(trimmed)) {
    throw new AppError('The plugin directory must be an absolute path on the server', { code: 'INVALID_DEV_PLUGIN_PATH', statusCode: 400 });
  }
  let dir;
  try {
    dir = fs.realpathSync(trimmed);
    if (!fs.statSync(dir).isDirectory()) throw new Error('not a directory');
  } catch {
    throw new AppError(`Directory not found on the server: ${trimmed}`, { code: 'DEV_PLUGIN_NOT_FOUND', statusCode: 404 });
  }
  const realPluginsDir = fs.realpathSync(getPluginsDir());
  if (dir === realPluginsDir || dir.startsWith(realPluginsDir + path.sep)) {
    throw new AppError('Installed plugins cannot be registered for development', { code: 'INVALID_DEV_PLUGIN_PATH', statusCode: 400 });
  }

  const manifestPath = path.join(dir, 'manifest.json');
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
  } catch {
    throw new AppError(`No valid manifest.json in ${dir}`, { code: 'INVALID_PLUGIN_MANIFEST', statusCode: 422 });
  }
  const validation = validateManifest(manifest);
  if (!validation.valid) {
    throw new AppError(`Invalid manifest: ${validation.error}`, { code: 'INVALID_PLUGIN_MANIFEST', statusCode: 422 });
  }
  const compat = checkPluginCompatibility(manifest);
  if (!compat.compatible) {
    throw new AppError(compat.reason, { code: 'PLUGIN_INCOMPATIBLE', statusCode: 422 });
  }

  const config = getPluginsConfig();
  const devPaths = getDevPluginPaths(config);
  const existing = scanPlugins().find((plugin) => plugin.name === manifest.name);
  if (existing && existing.devPath !== dir) {
    throw new AppError(`A plugin named "${manifest.name}" is already installed`, { code: 'PLUGIN_ALREADY_INSTALLED', statusCode: 409 });
  }
  // Built artifacts must exist; integrity hashes are for published bundles only.
  verifyPluginArtifacts(dir, { ...manifest, build: undefined });

  if (!devPaths.includes(dir)) {
    config._host = config._host && typeof config._host === 'object' ? config._host : {};
    config._host.devPlugins = [...devPaths, dir];
    savePluginsConfig(config);
  }
  return { ...manifest, devPath: dir };
}

export function resolvePluginAssetPath(name, assetPath) {
  const pluginDir = getPluginDir(name);
  if (!pluginDir) return null;

  const resolved = path.resolve(pluginDir, assetPath);

  // Prevent path traversal — canonicalize via realpath to defeat symlink bypasses
  if (!fs.existsSync(resolved)) return null;

  const realResolved = fs.realpathSync(resolved);
  const realPluginDir = fs.realpathSync(pluginDir);
  if (!realResolved.startsWith(realPluginDir + path.sep) && realResolved !== realPluginDir) {
    return null;
  }

  return realResolved;
}

async function renameWithRetry(source, target) {
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(source, target);
      return;
    } catch (err) {
      if (['EBUSY', 'EPERM', 'EACCES'].includes(err.code) && attempt < 10) {
        await new Promise((resolve) => setTimeout(resolve, 150));
      } else {
        throw err;
      }
    }
  }
}

async function rmDirWithRetry(target) {
  for (let attempt = 0; ; attempt++) {
    try {
      fs.rmSync(target, { recursive: true, force: true });
      return;
    } catch (err) {
      if (['EBUSY', 'EPERM', 'EACCES'].includes(err.code) && attempt < 6) {
        await new Promise((resolve) => setTimeout(resolve, 250));
      } else {
        throw err;
      }
    }
  }
}

/** Reads, validates and builds a staged plugin; returns its manifest. */
/** Reads and validates the manifest of a fetched source; nothing in the folder is run. */
function readStagedManifest(root, { replacing = null } = {}) {
  const manifestPath = path.join(root, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    throw new AppError('The plugin source does not contain a manifest.json', { code: 'PLUGIN_SOURCE_NO_MANIFEST', statusCode: 422 });
  }
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
  } catch {
    throw new AppError('manifest.json is not valid JSON', { code: 'INVALID_PLUGIN_MANIFEST', statusCode: 422 });
  }
  const validation = validateManifest(manifest);
  if (!validation.valid) {
    throw new AppError(`Invalid manifest: ${validation.error}`, { code: 'INVALID_PLUGIN_MANIFEST', statusCode: 422 });
  }
  if (replacing) {
    if (manifest.name !== replacing) {
      throw new AppError(`The new version is a different plugin ("${manifest.name}", not "${replacing}")`, { code: 'PLUGIN_NAME_CHANGED', statusCode: 422 });
    }
  } else {
    const existing = scanPlugins().find((plugin) => plugin.name === manifest.name);
    if (existing) {
      throw new AppError(`A plugin named "${manifest.name}" is already installed (in "${existing.dirName}")`, { code: 'PLUGIN_ALREADY_INSTALLED', statusCode: 409 });
    }
  }
  return manifest;
}

async function prepareStagedPlugin(root, options = {}) {
  const manifest = readStagedManifest(root, options);
  await preparePluginDirectory(root, manifest);
  return manifest;
}

const integrityMismatch = (message) => new AppError(message, { code: 'PLUGIN_INTEGRITY_MISMATCH', statusCode: 422 });

/**
 * Fetches a source into a fresh staging folder; returns the plugin root inside it.
 * `expect` holds what a plugin index pinned: the commit a git source must be on, or
 * the digest an npm package must have. Anything else fails before a file of it is used.
 */
async function stageSource(source, stageDir, upload, expect = {}) {
  const destination = path.join(stageDir, 'src');
  if (source.kind === 'git') {
    const root = await cloneGitSource(source, destination);
    if (expect.commit) {
      const head = await readGitHead(destination);
      if (head !== String(expect.commit).toLowerCase()) {
        throw integrityMismatch(`The repository is on commit ${head.slice(0, 12)}, not the ${String(expect.commit).slice(0, 12)} the plugin index pinned`);
      }
    }
    return root;
  }
  if (source.kind === 'npm') {
    const workDir = path.join(stageDir, 'pack');
    fs.mkdirSync(workDir);
    const packed = await packNpmSource(source, workDir);
    if (expect.integrity && !fileMatchesIntegrity(packed.tarball, expect.integrity)) {
      throw integrityMismatch(`The downloaded package ${packed.name}@${packed.version ?? '?'} does not match the digest the plugin index pinned`);
    }
    return { root: await extractPluginArchive(packed.tarball, destination), version: packed.version };
  }
  const archive = path.join(stageDir, 'upload.tgz');
  fs.writeFileSync(archive, upload);
  return extractPluginArchive(archive, destination);
}

/**
 * Installs a plugin from a git repository (optionally pinned with `#<tag|commit>`
 * and/or a `directory` inside it), an npm package (`npm:<name>@<range>`) or an
 * uploaded archive. Everything happens in a staging folder that scanPlugins()
 * ignores; the plugin appears only once it validated and built.
 */
function sourceFromOptions(input, options) {
  return options.upload
    ? { kind: 'archive', filename: typeof options.filename === 'string' ? path.basename(options.filename).slice(0, 200) : null }
    : parsePluginSource(input, { directory: options.directory, anyGitScheme: true });
}

function installTarget(source, manifest) {
  const pluginsDir = getPluginsDir();
  const dirName = directoryNameForSource(source) ?? manifest.name;
  const targetDir = path.resolve(pluginsDir, dirName);
  if (!targetDir.startsWith(pluginsDir + path.sep)) {
    throw new AppError('Invalid plugin directory path', { code: 'INVALID_PLUGIN_SOURCE', statusCode: 400 });
  }
  if (fs.existsSync(targetDir)) {
    throw new AppError(`Plugin directory "${dirName}" already exists`, { code: 'PLUGIN_ALREADY_INSTALLED', statusCode: 409 });
  }
  return targetDir;
}

/** Builds a staged plugin (dependencies, `npm run build`, integrity) and moves it into the plugins folder. */
async function installStagedPlugin(source, root) {
  const manifest = await prepareStagedPlugin(root);
  const targetDir = installTarget(source, manifest);
  try {
    await renameWithRetry(root, targetDir);
  } catch (err) {
    throw new Error(`Failed to move plugin into place: ${err.message}`);
  }
  savePluginSource(manifest.name, source);
  return manifest;
}

export async function installPluginFromSource(input, options = {}) {
  const source = sourceFromOptions(input, options);
  const pluginsDir = getPluginsDir();
  const label = (directoryNameForSource(source) ?? source.kind).replace(/[^a-zA-Z0-9_.-]/g, '-');
  const stageDir = fs.mkdtempSync(path.join(pluginsDir, `.tmp-${label}-`));
  try {
    const staged = await stageSource(source, stageDir, options.upload, options.expect);
    return await installStagedPlugin(source, typeof staged === 'string' ? staged : staged.root);
  } finally {
    await rmDirWithRetry(stageDir).catch(() => { /* removed on the next start */ });
  }
}

const REVIEW_TTL_MS = 15 * 60_000;
const MAX_PENDING_REVIEWS = 8;
/** Sources fetched for the install confirmation, by review id. */
const pendingReviews = new Map();

function dropReview(id) {
  const review = pendingReviews.get(id);
  if (!review) return null;
  pendingReviews.delete(id);
  clearTimeout(review.timer);
  return review;
}

/** Text of the manifest in the user's language (`%key%` and `meta` of `locales/<code>.json`). */
function localizeStagedText(root, manifest, language) {
  const codes = readPluginLocales(root);
  const chain = [];
  const add = (code) => { if (code && codes.includes(code) && !chain.includes(code)) chain.push(code); };
  if (typeof language === 'string' && /^[A-Za-z0-9-]{1,20}$/.test(language)) {
    add(language);
    add(language.split('-')[0]);
  }
  add('en');
  const files = chain.map((code) => {
    try { return JSON.parse(fs.readFileSync(path.join(root, 'locales', `${code}.json`), 'utf8')); } catch { return null; }
  }).filter((file) => file && typeof file === 'object');
  const pick = (read) => {
    for (const file of files) {
      const value = read(file);
      if (typeof value === 'string') return value;
    }
    return undefined;
  };
  const resolve = (text) => String(text ?? '').replace(/%([A-Za-z0-9_.-]+)%/g, (match, key) => pick((file) => file.strings?.[key]) ?? match);
  return {
    displayName: (pick((file) => file.meta?.displayName) ?? resolve(manifest.displayName)).slice(0, 80),
    description: (pick((file) => file.meta?.description) ?? resolve(manifest.description)).slice(0, 500),
  };
}

/** What installing runs: `npm install --ignore-scripts` for dependencies and the `build` script. */
function describeBuild(root, manifest) {
  if (shouldSkipBuild(root, manifest)) return { installsDependencies: false, buildScript: null };
  let pkg = null;
  try { pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')); } catch { /* unreadable: nothing runs */ }
  const dependencies = { ...(pkg?.dependencies ?? {}), ...(pkg?.devDependencies ?? {}) };
  const script = typeof pkg?.scripts?.build === 'string' ? pkg.scripts.build.trim().slice(0, 300) : null;
  return { installsDependencies: Object.keys(dependencies).length > 0, buildScript: script || null };
}

/**
 * First step of an install: fetches the source into a staging folder and reads its
 * manifest, without installing dependencies or running any of its scripts. The user
 * confirms what it asks for (installReviewedPlugin) or drops it (discardPluginReview);
 * unconfirmed reviews are removed after 15 minutes.
 */
/** Review folders left behind by a restart (their ids died with the process). */
function removeStaleReviewDirs(pluginsDir) {
  const live = new Set([...pendingReviews.values()].map((review) => review.stageDir));
  let entries = [];
  try { entries = fs.readdirSync(pluginsDir, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith('.tmp-review-')) continue;
    const dir = path.join(pluginsDir, entry.name);
    if (live.has(dir)) continue;
    try {
      if (Date.now() - fs.statSync(dir).mtimeMs > REVIEW_TTL_MS) void rmDirWithRetry(dir).catch(() => {});
    } catch { /* already gone */ }
  }
}

export async function stagePluginForReview(input, options = {}) {
  const source = sourceFromOptions(input, options);
  const pluginsDir = getPluginsDir();
  removeStaleReviewDirs(pluginsDir);
  const label = (directoryNameForSource(source) ?? source.kind).replace(/[^a-zA-Z0-9_.-]/g, '-');
  const stageDir = fs.mkdtempSync(path.join(pluginsDir, `.tmp-review-${label}-`));
  try {
    const staged = await stageSource(source, stageDir, options.upload, options.expect);
    const root = typeof staged === 'string' ? staged : staged.root;
    const manifest = readStagedManifest(root);
    const compat = checkPluginCompatibility(manifest);
    if (!compat.compatible) throw new AppError(compat.reason, { code: 'PLUGIN_INCOMPATIBLE', statusCode: 422 });
    installTarget(source, manifest);

    while (pendingReviews.size >= MAX_PENDING_REVIEWS) {
      const oldest = pendingReviews.keys().next().value;
      void discardPluginReview(oldest);
    }
    const id = crypto.randomBytes(16).toString('hex');
    const expiresAt = Date.now() + REVIEW_TTL_MS;
    const timer = setTimeout(() => { void discardPluginReview(id); }, REVIEW_TTL_MS);
    timer.unref?.();
    pendingReviews.set(id, { id, source, stageDir, root, manifest, expiresAt, timer });

    const agentResult = validateAndNormalizeAgentContributions(manifest);
    const agent = agentResult.valid ? agentResult.agent : emptyAgentContributions();
    const contributesResult = validateAndNormalizeContributes(manifest.contributes);
    const contributes = contributesResult.valid ? contributesResult.contributes : { views: [], commands: [], keybindings: [], themes: [] };
    const dependenciesResult = validateAndNormalizeDependencies(manifest);
    const dependencies = dependenciesResult.valid ? dependenciesResult.dependencies : {};
    const providesResult = validateAndNormalizeProvides(manifest);
    const text = localizeStagedText(root, manifest, options.language);
    return {
      id,
      expiresAt,
      source: describePluginSource(source),
      plugin: {
        name: manifest.name,
        displayName: text.displayName || manifest.name,
        description: text.description,
        version: manifest.version || '0.0.0',
        author: typeof manifest.author === 'string' ? manifest.author.slice(0, 200) : '',
        icon: manifest.icon || 'Puzzle',
        permissions: computePermissionState(manifest.permissions, []).declared,
        server: Boolean(manifest.server),
        entry: Boolean(manifest.entry),
        slots: normalizeManifestSlots(manifest),
        views: contributes.views.map((view) => view.slot).filter((slot, index, all) => all.indexOf(slot) === index),
        commands: contributes.commands.length,
        themes: contributes.themes.length,
        provides: providesResult.valid ? providesResult.provides.map((item) => item.name) : [],
        configFields: validateAndNormalizeConfigSchema(manifest.configSchema).schema?.fields.length ?? 0,
        agent: {
          claudePlugin: agent.claudePlugin ? readClaudePluginInventory(root, agent.claudePlugin.path) ?? { name: null, commands: [], agents: [], skills: [], mcpServers: [], hooks: false } : null,
          hooks: [...new Set(agent.hooks.map((hook) => hook.event))],
          tools: agent.tools.map((item) => item.name),
          systemPromptAppend: agent.systemPromptAppend,
        },
      },
      build: describeBuild(root, manifest),
      dependencies: computeDependencyState(dependencies, scanPlugins()),
    };
  } catch (err) {
    await rmDirWithRetry(stageDir).catch(() => { /* removed on the next start */ });
    throw err;
  }
}

function takeReview(id) {
  const review = typeof id === 'string' ? dropReview(id) : null;
  if (!review) {
    throw new AppError('This install confirmation expired; start the install again', { code: 'PLUGIN_REVIEW_NOT_FOUND', statusCode: 404 });
  }
  return review;
}

/** Second step: the user agreed. Builds the reviewed source and installs it; returns the manifest. */
export async function installReviewedPlugin(id) {
  const review = takeReview(id);
  try {
    return await installStagedPlugin(review.source, review.root);
  } finally {
    await rmDirWithRetry(review.stageDir).catch(() => { /* removed on the next start */ });
  }
}

/** The user declined (or the review expired): removes the fetched source. */
export async function discardPluginReview(id) {
  const review = typeof id === 'string' ? dropReview(id) : null;
  if (!review) return false;
  await rmDirWithRetry(review.stageDir).catch(() => { /* removed on the next start */ });
  return true;
}

/** Kept for callers of the git-only installer. */
export function installPluginFromGit(url) {
  return installPluginFromSource(url);
}

/**
 * Replaces an installed plugin with the version at `input` (an index update, or a
 * newer npm release). The running copy stays untouched until the new one built.
 * With `skipSameVersion`, an npm package that is not newer changes nothing.
 */
export async function replacePluginFromSource(name, input, options = {}) {
  const pluginDir = getPluginDir(name);
  const current = scanPlugins().find((plugin) => plugin.name === name);
  if (!pluginDir || !current) throw new AppError(`Plugin "${name}" not found`, { code: 'PLUGIN_NOT_FOUND', statusCode: 404 });
  if (current.bundled) throw new AppError('Bundled plugins are updated with ClaudeWeb.', { code: 'PLUGIN_NOT_UPDATABLE', statusCode: 400 });
  if (current.dev) {
    throw new AppError('Development plugins reload automatically when their files change.', { code: 'DEV_PLUGIN_NOT_UPDATABLE', statusCode: 400 });
  }
  const source = parsePluginSource(input, { directory: options.directory, anyGitScheme: true });
  const pluginsDir = getPluginsDir();
  const dirName = path.basename(pluginDir);
  const stageDir = fs.mkdtempSync(path.join(pluginsDir, `.tmp-update-${dirName}-`));
  try {
    const staged = await stageSource(source, stageDir, undefined, options.expect);
    const root = typeof staged === 'string' ? staged : staged.root;
    if (options.skipSameVersion && typeof staged !== 'string' && staged.version && compareSemver(staged.version, current.version) <= 0) {
      return { ...current, upToDate: true };
    }
    const manifest = await prepareStagedPlugin(root, { replacing: name });
    const backupDir = path.join(pluginsDir, `.tmp-bak-${dirName}-${crypto.randomBytes(4).toString('hex')}`);
    await renameWithRetry(pluginDir, backupDir);
    try {
      await renameWithRetry(root, pluginDir);
    } catch (swapErr) {
      try { await renameWithRetry(backupDir, pluginDir); } catch { /* best-effort restore */ }
      throw new Error(`Failed to activate updated plugin: ${swapErr.message}`);
    }
    await rmDirWithRetry(backupDir).catch(() => { /* cleaned on next restart if locked */ });
    savePluginSource(name, source);
    return manifest;
  } finally {
    await rmDirWithRetry(stageDir).catch(() => { /* removed on the next start */ });
  }
}

/**
 * Updates a git-installed plugin atomically in a staging directory before swapping
 * it into place. A failed pull, incompatible manifest or failed build leaves the
 * currently installed plugin directory untouched.
 */
export async function updatePluginFromGit(name) {
  const config = getPluginsConfig();
  const source = readPluginSource(config[name]);
  if (source?.kind === 'npm') {
    // Follow the range it was installed with (or the latest release).
    return replacePluginFromSource(name, `npm:${source.package}@${source.range ?? 'latest'}`, { skipSameVersion: true });
  }
  if (source?.kind === 'archive') {
    throw new AppError('A plugin installed from an uploaded archive is updated by uploading the new version.', { code: 'PLUGIN_NOT_UPDATABLE', statusCode: 409 });
  }
  if (source?.kind === 'git' && source.ref) {
    throw new AppError(`This plugin is pinned to ${source.ref}. Install another version from Discover, or with ${source.url}#<tag>.`, {
      code: 'PLUGIN_PINNED',
      statusCode: 409,
      details: { ref: source.ref },
    });
  }
  if (source?.kind === 'git' && source.directory) {
    // A plugin taken from a folder of a repository has no checkout of its own to pull.
    return replacePluginFromSource(name, source.url, { directory: source.directory });
  }
  return pullGitPlugin(name);
}

function pullGitPlugin(name) {
  return new Promise((resolve, reject) => {
    const pluginDir = getPluginDir(name);
    if (!pluginDir) {
      return reject(new Error(`Plugin "${name}" not found`));
    }

    const current = scanPlugins().find(plugin => plugin.name === name);
    if (current?.bundled) {
      return reject(new Error('Bundled plugins are updated with ClaudeWeb.'));
    }
    if (current?.dev) {
      return reject(new AppError('Development plugins reload automatically when their files change.', { code: 'DEV_PLUGIN_NOT_UPDATABLE', statusCode: 400 }));
    }

    const pluginsDir = getPluginsDir();
    const dirName = path.basename(pluginDir);
    const stageDir = fs.mkdtempSync(path.join(pluginsDir, `.tmp-update-${dirName}-`));
    const cleanupStage = () => {
      try { fs.rmSync(stageDir, { recursive: true, force: true }); } catch { /* ignore */ }
    };

    try {
      // Copy git checkout (excluding node_modules) so local changes, untracked files,
      // remote config and tracking branch behave identically to pulling in place,
      // without ever mutating the live directory on failure.
      fs.cpSync(pluginDir, stageDir, {
        recursive: true,
        verbatimSymlinks: true,
        filter: (src) => path.basename(src) !== 'node_modules',
      });
    } catch (err) {
      cleanupStage();
      return reject(new Error(`Failed to stage plugin update: ${err.message}`));
    }

    const gitProcess = spawn('git', ['pull', '--ff-only', '--'], {
      cwd: stageDir,
      stdio: ['ignore', 'pipe', 'pipe'],
      ...getPluginGitSpawnOptions(),
    });
    stopPluginGitOnServerExit(gitProcess);

    let stderr = '';
    let gitDidNotStart = false;
    gitProcess.stderr.on('data', (data) => { stderr += data.toString(); });

    gitProcess.on('close', (code) => {
      if (gitDidNotStart) return;
      if (code !== 0) {
        cleanupStage();
        const error = createPluginGitError('update', code, stderr);
        console.error(`[Plugins] git pull failed (exit code ${code}, ${error.code}):\n${error.details.gitOutput}`);
        return reject(error);
      }

      // Re-validate manifest after update
      const manifestPath = path.join(stageDir, 'manifest.json');
      let manifest;
      try {
        manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
      } catch {
        cleanupStage();
        return reject(new Error('manifest.json is not valid JSON after update'));
      }

      const validation = validateManifest(manifest);
      if (!validation.valid) {
        cleanupStage();
        return reject(new Error(`Invalid manifest after update: ${validation.error}`));
      }

      if (manifest.name !== name) {
        cleanupStage();
        return reject(new Error(`Updated manifest changed plugin name from "${name}" to "${manifest.name}"`));
      }

      preparePluginDirectory(stageDir, manifest)
        .then(async () => {
          const backupDir = path.join(pluginsDir, `.tmp-bak-${dirName}-${crypto.randomBytes(4).toString('hex')}`);
          try {
            await renameWithRetry(pluginDir, backupDir);
            try {
              await renameWithRetry(stageDir, pluginDir);
            } catch (swapErr) {
              // Restore previous installation before failing
              try { await renameWithRetry(backupDir, pluginDir); } catch { /* best-effort restore */ }
              throw swapErr;
            }
            await rmDirWithRetry(backupDir).catch(() => { /* cleaned on next restart if locked */ });
            resolve(manifest);
          } catch (err) {
            cleanupStage();
            reject(new Error(`Failed to activate updated plugin: ${err.message}`));
          }
        })
        .catch((err) => {
          cleanupStage();
          reject(err);
        });
    });

    gitProcess.on('error', (err) => {
      gitDidNotStart = true;
      cleanupStage();
      console.error('[Plugins] Failed to spawn git pull:', err.message);
      reject(createPluginGitSpawnError('update', err));
    });
  });
}

export async function uninstallPlugin(name, options = {}) {
  const pluginDir = getPluginDir(name);
  if (!pluginDir) {
    throw new Error(`Plugin "${name}" not found`);
  }

  const plugin = scanPlugins().find(candidate => candidate.name === name);
  if (plugin?.bundled) {
    throw new Error('Bundled plugins are managed by ClaudeWeb; disable this plugin instead.');
  }

  if (plugin?.dev) {
    // A development plugin is the developer's own directory: unregister it, never delete it.
    const config = getPluginsConfig();
    config._host = config._host && typeof config._host === 'object' ? config._host : {};
    config._host.devPlugins = getDevPluginPaths(config).filter((item) => item !== plugin.devPath);
    savePluginsConfig(config);
  } else {
    // On Windows, file handles may be released slightly after process exit.
    // Retry a few times with a short delay before giving up.
    await rmDirWithRetry(pluginDir);
  }

  if (options.removeData === true) {
    const dataDir = getPluginDataDir(name);
    if (fs.existsSync(dataDir)) {
      await rmDirWithRetry(dataDir).catch(() => { /* ignore locked data dir */ });
    }
  }

  // Remove from config and clear any host slot ownership
  const config = getPluginsConfig();
  delete config[name];
  if (config._host?.activeBackgroundPlugin === name) {
    config._host.activeBackgroundPlugin = null;
  }
  if (Array.isArray(config._host?.overlayOrder)) {
    config._host.overlayOrder = config._host.overlayOrder.filter((item) => item !== name);
  }
  savePluginsConfig(config);
}
