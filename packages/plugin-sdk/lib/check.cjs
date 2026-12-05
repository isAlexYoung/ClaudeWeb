'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { HOST_CAPABILITIES, PLUGIN_API_VERSION, PLUGIN_PERMISSIONS, PLUGIN_SLOTS } = require('../contract.cjs');
const { hasAgentContributions, validateAgent } = require('./agent.cjs');
const { validateContributes } = require('./contributes.cjs');
const { validateEcosystem } = require('./ecosystem.cjs');

const NAME_PATTERN = /^[a-zA-Z0-9_-]+$/;
const INTEGRITY_PATTERN = /^sha256-([a-f0-9]{64}|[A-Za-z0-9+/]{43}=)$/;
const FONT_EXTENSIONS = ['.woff2', '.woff', '.ttf', '.otf'];
const FONT_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;

/** Same rule as the host: relative, POSIX, no `..`, no control characters. */
function isSafeRelativePath(value) {
  return typeof value === 'string'
    && value.trim().length > 0
    && !value.includes('..')
    && !value.includes('\\')
    && !/[\x00-\x1f\x7f]/.test(value)
    && !path.isAbsolute(value)
    && !/^[a-zA-Z]:/.test(value);
}

/** Same rule as the host: any non-empty views, commands, keybindings or themes list, an agent contribution, settings or services. */
function hasContributes(manifest) {
  if (hasAgentContributions(manifest)) return true;
  if (manifest.configSchema && typeof manifest.configSchema === 'object') return true;
  if (Array.isArray(manifest.provides) && manifest.provides.length > 0) return true;
  const raw = manifest.contributes;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  return ['views', 'commands', 'keybindings', 'themes'].some((field) => Array.isArray(raw[field]) && raw[field].length > 0);
}

function normalizedSlots(manifest) {
  if (Array.isArray(manifest.slots)) return manifest.slots;
  if (manifest.slot === null) return [];
  if (typeof manifest.slot === 'string') return [manifest.slot];
  // Plugins that only contribute views, commands or themes get no implicit tab page.
  if (hasContributes(manifest)) return [];
  return Array.isArray(manifest.fonts) && manifest.fonts.length > 0 ? [] : ['tab'];
}

/** Files the host requires to exist: entry, server and font faces. */
function declaredArtifacts(manifest) {
  const files = [];
  if (typeof manifest.entry === 'string' && manifest.entry) files.push(manifest.entry);
  if (typeof manifest.server === 'string' && manifest.server) files.push(manifest.server);
  for (const font of Array.isArray(manifest.fonts) ? manifest.fonts : []) {
    for (const face of Array.isArray(font && font.faces) ? font.faces : []) {
      if (face && typeof face.src === 'string') files.push(face.src);
    }
  }
  return [...new Set(files)];
}

function sha256Base64(file) {
  return `sha256-${crypto.createHash('sha256').update(fs.readFileSync(file)).digest('base64')}`;
}

function digestMatches(file, expected) {
  const value = expected.slice('sha256-'.length);
  const encoding = value.length === 64 ? 'hex' : 'base64';
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest(encoding) === value;
}

function resolveInside(dir, relativePath) {
  if (!isSafeRelativePath(relativePath)) return null;
  const target = path.resolve(dir, relativePath);
  if (!fs.existsSync(target)) return null;
  const root = fs.realpathSync(dir);
  const real = fs.realpathSync(target);
  if (!real.startsWith(root + path.sep)) return null;
  return fs.statSync(real).isFile() ? real : null;
}

function validateManifestShape(manifest, errors, warnings) {
  for (const field of ['name', 'displayName']) {
    if (!manifest[field] || typeof manifest[field] !== 'string') errors.push(`"${field}" is required and must be a string`);
  }
  if (typeof manifest.name === 'string' && !NAME_PATTERN.test(manifest.name)) {
    errors.push('"name" may only contain letters, numbers, hyphens and underscores');
  }
  if (manifest.version === undefined) warnings.push('"version" is missing; the host shows 0.0.0');
  for (const field of ['manifestVersion', 'minPluginApi']) {
    if (manifest[field] !== undefined && (!Number.isInteger(manifest[field]) || manifest[field] < 1)) {
      errors.push(`"${field}" must be a positive integer`);
    }
  }
  if (Number.isInteger(manifest.minPluginApi) && manifest.minPluginApi > PLUGIN_API_VERSION) {
    warnings.push(`"minPluginApi": ${manifest.minPluginApi} is newer than this SDK knows (v${PLUGIN_API_VERSION}); older hosts will mark the plugin incompatible`);
  }
  if (manifest.type !== undefined && manifest.type !== 'module' && manifest.type !== 'react') {
    errors.push('"type" must be "module" or "react"');
  }
  if (manifest.slot !== undefined && manifest.slot !== null && !PLUGIN_SLOTS.includes(manifest.slot)) {
    errors.push(`"slot" must be one of: ${PLUGIN_SLOTS.join(', ')}`);
  }
  const hasFonts = Array.isArray(manifest.fonts) && manifest.fonts.length > 0;
  if (manifest.slots !== undefined) {
    if (!Array.isArray(manifest.slots) || (manifest.slots.length === 0 && !hasFonts && !hasContributes(manifest))) {
      errors.push('"slots" must be a non-empty array of slot names');
    } else {
      for (const slot of manifest.slots) {
        if (!PLUGIN_SLOTS.includes(slot)) errors.push(`Unknown slot "${String(slot)}" (allowed: ${PLUGIN_SLOTS.join(', ')})`);
      }
    }
  }
  const slots = normalizedSlots(manifest);
  // Fonts and themes are declarative; views and commands need code (see contributes.cjs).
  const requiresEntry = slots.length > 0 || (!hasFonts && !hasContributes(manifest));
  if (manifest.entry === undefined || manifest.entry === null || manifest.entry === '') {
    if (requiresEntry) errors.push('"entry" is required when the plugin declares UI slots');
  } else if (!isSafeRelativePath(manifest.entry)) {
    errors.push('"entry" must be a relative POSIX path without ".."');
  }
  if (manifest.server !== undefined && manifest.server !== null && !isSafeRelativePath(manifest.server)) {
    errors.push('"server" must be a relative POSIX path without ".."');
  }
  if (manifest.panel !== undefined && manifest.panel !== null) {
    if (typeof manifest.panel !== 'object' || Array.isArray(manifest.panel)) errors.push('"panel" must be an object');
    else if (manifest.panel.mode !== undefined && manifest.panel.mode !== 'drawer' && manifest.panel.mode !== 'modal') {
      errors.push('"panel.mode" must be "drawer" or "modal"');
    }
  }
  if (manifest.publicAppearance !== undefined && typeof manifest.publicAppearance !== 'boolean') {
    errors.push('"publicAppearance" must be a boolean');
  }
  if (manifest.fonts !== undefined) {
    if (!Array.isArray(manifest.fonts)) errors.push('"fonts" must be an array');
    else {
      const ids = new Set();
      manifest.fonts.forEach((font, index) => {
        if (!font || typeof font !== 'object') { errors.push(`fonts[${index}] must be an object`); return; }
        if (typeof font.id !== 'string' || !FONT_ID_PATTERN.test(font.id)) errors.push(`fonts[${index}].id is invalid`);
        else if (ids.has(font.id)) errors.push(`Duplicate font id "${font.id}"`);
        else ids.add(font.id);
        if (typeof font.label !== 'string' || !font.label.trim()) errors.push(`fonts[${index}].label is required`);
        if (typeof font.family !== 'string' || !font.family.trim()) errors.push(`fonts[${index}].family is required`);
        if (!Array.isArray(font.faces) || font.faces.length === 0) errors.push(`fonts[${index}].faces must not be empty`);
        else font.faces.forEach((face, faceIndex) => {
          const src = face && face.src;
          if (!isSafeRelativePath(src) || !FONT_EXTENSIONS.some((ext) => String(src).toLowerCase().endsWith(ext))) {
            errors.push(`fonts[${index}].faces[${faceIndex}].src must be a relative .woff2/.woff/.ttf/.otf path`);
          }
        });
      });
    }
  }
  if (manifest.build !== undefined && manifest.build !== null) {
    if (typeof manifest.build !== 'object' || Array.isArray(manifest.build)) errors.push('"build" must be an object');
    else {
      if (manifest.build.mode !== undefined && manifest.build.mode !== 'auto' && manifest.build.mode !== 'prebuilt') {
        errors.push('"build.mode" must be "auto" or "prebuilt"');
      }
      const integrity = manifest.build.integrity;
      if (integrity !== undefined) {
        if (!integrity || typeof integrity !== 'object' || Array.isArray(integrity)) errors.push('"build.integrity" must be an object');
        else for (const [file, digest] of Object.entries(integrity)) {
          if (!isSafeRelativePath(file) || typeof digest !== 'string' || !INTEGRITY_PATTERN.test(digest)) {
            errors.push(`Invalid build.integrity entry for "${file}"`);
          }
        }
      }
    }
  }
  if (manifest.requiredCapabilities !== undefined) {
    if (!Array.isArray(manifest.requiredCapabilities) || !manifest.requiredCapabilities.every((cap) => typeof cap === 'string' && cap.trim())) {
      errors.push('"requiredCapabilities" must be an array of non-empty strings');
    } else {
      for (const capability of manifest.requiredCapabilities) {
        if (!HOST_CAPABILITIES.includes(capability)) {
          warnings.push(`Capability "${capability}" is unknown to this SDK; hosts without it will mark the plugin incompatible`);
        }
      }
    }
  }
  if (manifest.permissions !== undefined) {
    if (!Array.isArray(manifest.permissions) || !manifest.permissions.every((item) => typeof item === 'string')) {
      errors.push('"permissions" must be an array of strings');
    } else {
      for (const permission of manifest.permissions) {
        const meta = PLUGIN_PERMISSIONS[permission];
        if (!meta) warnings.push(`Permission "${permission}" is informational (the host does not enforce it)`);
        else if (!meta.available) warnings.push(`Permission "${permission}" is reserved; this host version has no API for it yet`);
      }
      const usesV3 = manifest.permissions.some((permission) => PLUGIN_PERMISSIONS[permission]);
      if (usesV3 && !(Number.isInteger(manifest.minPluginApi) && manifest.minPluginApi >= 3)) {
        warnings.push('Enforced permissions need plugin API v3; set "minPluginApi": 3 so older hosts report the plugin as incompatible');
      }
    }
  }
}

/**
 * Validates a plugin directory the way ClaudeWeb does on install: manifest fields, declared
 * artifacts and `build.integrity`. Returns errors (install would fail) and warnings.
 */
function checkPlugin(dir) {
  const errors = [];
  const warnings = [];
  const manifestPath = path.join(dir, 'manifest.json');
  let manifest = null;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (error) {
    errors.push(error && error.code === 'ENOENT' ? `No manifest.json in ${dir}` : `manifest.json is not valid JSON: ${error.message}`);
    return { manifest: null, errors, warnings };
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    errors.push('manifest.json must contain a JSON object');
    return { manifest: null, errors, warnings };
  }
  validateManifestShape(manifest, errors, warnings);
  validateContributes(manifest, errors, warnings, dir);
  validateAgent(manifest, errors, warnings, dir);
  validateEcosystem(manifest, errors, warnings);
  if (errors.length === 0) {
    for (const file of declaredArtifacts(manifest)) {
      if (!resolveInside(dir, file)) {
        errors.push(`Declared file "${file}" does not exist${manifest.build && manifest.build.mode === 'prebuilt' ? '' : ' (build the plugin first)'}`);
      }
    }
    const integrity = manifest.build && manifest.build.integrity;
    if (integrity && typeof integrity === 'object') {
      for (const [file, digest] of Object.entries(integrity)) {
        const target = resolveInside(dir, file);
        if (!target) errors.push(`Integrity: "${file}" is missing`);
        else if (!digestMatches(target, digest)) errors.push(`Integrity: SHA-256 mismatch for "${file}" (run "claudeweb-plugin integrity --write")`);
      }
    } else if (manifest.build && manifest.build.mode === 'prebuilt') {
      warnings.push('"build.mode" is "prebuilt" without "build.integrity"; run "claudeweb-plugin integrity --write"');
    }
  }
  return { manifest, errors, warnings };
}

/** SHA-256 digests (base64 form) for every declared artifact that exists. */
function computeIntegrity(dir, manifest) {
  const result = {};
  for (const file of declaredArtifacts(manifest)) {
    const target = resolveInside(dir, file);
    if (target) result[file] = sha256Base64(target);
  }
  return result;
}

module.exports = { checkPlugin, computeIntegrity, declaredArtifacts, isSafeRelativePath };
