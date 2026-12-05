'use strict';

const fs = require('node:fs');
const path = require('node:path');

const { PLUGIN_KEYED_SLOTS, PLUGIN_VIEW_SLOTS, THEME_BASES, THEME_TOKENS, WHEN_VARIABLES } = require('../contract.cjs');

/**
 * The same `manifest.contributes` rules the host applies on install
 * (app/server/modules/plugins/plugin-contributes.ts). Errors stop an install.
 */

const ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/;
const KEY_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_.:+#-]{0,127}$/;
const LIMITS = { views: 32, commands: 64, keybindings: 64, themes: 8 };
const MODIFIERS = new Set(['mod', 'ctrl', 'alt', 'shift', 'meta', 'cmd', 'option']);
const NAMED_KEYS = new Set([
  'enter', 'escape', 'space', 'tab', 'backspace', 'delete', 'up', 'down', 'left', 'right',
  'home', 'end', 'pageup', 'pagedown', 'comma', 'period', 'slash', 'backslash', 'semicolon',
  'quote', 'backquote', 'minus', 'equal', 'bracketleft', 'bracketright',
]);
const BUILT_IN_CHORDS = new Set(['mod+shift+p', 'mod+k', 'escape', 'enter', 'mod+enter', 'tab', 'shift+tab']);
const HSL_TRIPLET = /^-?\d{1,3}(\.\d+)?(deg)?\s+\d{1,3}(\.\d+)?%\s+\d{1,3}(\.\d+)?%$/;
const CSS_LENGTH = /^\d{1,3}(\.\d+)?(rem|px|em)$/;
const HEX_COLOR = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const LOCALE_FILE = /^([a-z]{2,3}(?:-[A-Za-z]{2,4})?)\.json$/;

const isPlainObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function printable(value, max) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max || /[\x00-\x1f\x7f]/.test(trimmed)) return null;
  return trimmed;
}

function iconOk(value) {
  if (value === undefined || value === null || value === '') return true;
  if (typeof value !== 'string') return false;
  value = value.trim();
  return !value.includes('..') && !value.includes('\\') && !value.startsWith('/')
    && !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(value) && !/[\x00-\x1f\x7f]/.test(value) && value.length <= 200;
}

function whenOk(value) {
  if (value === undefined || value === null || value === '') return true;
  if (typeof value !== 'string' || value.length > 200) return false;
  const tokens = value.match(/\s*(&&|\|\||==|!=|!|\(|\)|[A-Za-z][A-Za-z0-9_-]*)\s*/g);
  if (!tokens || tokens.join('').replace(/\s+/g, '') !== value.replace(/\s+/g, '')) return false;
  let depth = 0;
  let previous = null;
  for (const raw of tokens) {
    const token = raw.trim();
    if (token === '(') depth += 1;
    if (token === ')' && --depth < 0) return false;
    if (/^[A-Za-z]/.test(token) && previous !== '==' && previous !== '!=' && !WHEN_VARIABLES.includes(token)) return false;
    previous = token;
  }
  return depth === 0;
}

/** `mod+shift+p` style chord in canonical order, or null. */
function normalizeKeyChord(value) {
  if (typeof value !== 'string') return null;
  const parts = value.toLowerCase().split('+').map((part) => part.trim()).filter(Boolean);
  if (parts.length === 0 || parts.length > 5) return null;
  const key = parts[parts.length - 1];
  const modifiers = parts.slice(0, -1).map((part) => (part === 'cmd' ? 'meta' : part === 'option' ? 'alt' : part));
  if (!modifiers.every((part) => MODIFIERS.has(part)) || new Set(modifiers).size !== modifiers.length) return null;
  if (!(/^[a-z0-9]$/.test(key) || /^f([1-9]|1[0-2])$/.test(key) || NAMED_KEYS.has(key))) return null;
  const order = ['mod', 'ctrl', 'meta', 'alt', 'shift'];
  return [...modifiers.sort((a, b) => order.indexOf(a) - order.indexOf(b)), key].join('+');
}

function isValidThemeTokenValue(token, value) {
  if (!THEME_TOKENS.includes(token)) return false;
  if (token === '--radius') return CSS_LENGTH.test(value);
  if (token.startsWith('--workspace-')) return HEX_COLOR.test(value);
  return HSL_TRIPLET.test(value);
}

function checkIds(list, label, errors) {
  const ids = new Set();
  list.forEach((entry, index) => {
    if (!isPlainObject(entry)) { errors.push(`contributes.${label}[${index}] must be an object`); return; }
    if (typeof entry.id !== 'string' || !ID_PATTERN.test(entry.id)) {
      errors.push(`contributes.${label}[${index}].id must be 1-64 letters, digits, ".", "_" or "-"`);
    } else if (ids.has(entry.id)) {
      errors.push(`Duplicate ${label.slice(0, -1)} id "${entry.id}"`);
    } else {
      ids.add(entry.id);
    }
  });
  return ids;
}

function arrayOf(raw, label, errors) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > LIMITS[label]) {
    errors.push(`contributes.${label} must be an array of at most ${LIMITS[label]} entries`);
    return [];
  }
  return raw;
}

/**
 * Checks `manifest.contributes`, the views the entry module must export, and the
 * `%key%` titles against `locales/en.json` when `dir` is given.
 */
function validateContributes(manifest, errors, warnings, dir) {
  const raw = manifest.contributes;
  if (raw === undefined || raw === null) return;
  if (!isPlainObject(raw)) { errors.push('"contributes" must be an object'); return; }

  const views = arrayOf(raw.views, 'views', errors);
  checkIds(views, 'views', errors);
  views.forEach((view, index) => {
    if (!isPlainObject(view)) return;
    const where = `contributes.views[${index}]`;
    if (!PLUGIN_VIEW_SLOTS.includes(view.slot)) errors.push(`${where}.slot must be one of: ${PLUGIN_VIEW_SLOTS.join(', ')}`);
    if (PLUGIN_KEYED_SLOTS.includes(view.slot) && (typeof view.key !== 'string' || !KEY_PATTERN.test(view.key))) {
      errors.push(`${where}.key is required for ${view.slot} (a tool name or fence language)`);
    }
    if (view.title !== undefined && !printable(view.title, 80)) errors.push(`${where}.title must be 1-80 printable characters`);
    if (!iconOk(view.icon)) errors.push(`${where}.icon must be a relative path inside the plugin`);
    if (!whenOk(view.when)) errors.push(`${where}.when is not a valid condition (variables: ${WHEN_VARIABLES.join(', ')})`);
  });

  const commands = arrayOf(raw.commands, 'commands', errors);
  const commandIds = checkIds(commands, 'commands', errors);
  commands.forEach((command, index) => {
    if (!isPlainObject(command)) return;
    const where = `contributes.commands[${index}]`;
    if (!printable(command.title, 80)) errors.push(`${where}.title must be 1-80 printable characters`);
    if (command.category !== undefined && !printable(command.category, 40)) errors.push(`${where}.category must be 1-40 printable characters`);
    if (!iconOk(command.icon)) errors.push(`${where}.icon must be a relative path inside the plugin`);
    if (!whenOk(command.when)) errors.push(`${where}.when is not a valid condition`);
  });

  const keybindings = arrayOf(raw.keybindings, 'keybindings', errors);
  keybindings.forEach((binding, index) => {
    const where = `contributes.keybindings[${index}]`;
    if (!isPlainObject(binding)) { errors.push(`${where} must be an object`); return; }
    if (!commandIds.has(binding.command)) errors.push(`${where}.command must name a command in contributes.commands`);
    const key = normalizeKeyChord(binding.key);
    if (!key) errors.push(`${where}.key must look like "mod+shift+p"`);
    else if (BUILT_IN_CHORDS.has(key)) warnings.push(`${where}.key "${key}" is a ClaudeWeb shortcut; it will never reach the plugin`);
    if (binding.mac !== undefined && !normalizeKeyChord(binding.mac)) errors.push(`${where}.mac must look like "meta+shift+p"`);
    if (!whenOk(binding.when)) errors.push(`${where}.when is not a valid condition`);
  });

  const themes = arrayOf(raw.themes, 'themes', errors);
  checkIds(themes, 'themes', errors);
  themes.forEach((theme, index) => {
    if (!isPlainObject(theme)) return;
    const where = `contributes.themes[${index}]`;
    if (!printable(theme.label, 80)) errors.push(`${where}.label must be 1-80 printable characters`);
    if (!THEME_BASES.includes(theme.base)) errors.push(`${where}.base must be one of: ${THEME_BASES.join(', ')}`);
    if (!isPlainObject(theme.tokens) || Object.keys(theme.tokens).length === 0) {
      errors.push(`${where}.tokens must map host tokens to values`);
      return;
    }
    for (const [token, value] of Object.entries(theme.tokens)) {
      if (!THEME_TOKENS.includes(token)) errors.push(`${where}.tokens: unknown token "${token}"`);
      else if (!isValidThemeTokenValue(token, typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '')) {
        const expected = token === '--radius'
          ? 'a length such as 0.5rem'
          : token.startsWith('--workspace-') ? 'a hex colour such as #f0eee5' : 'an HSL triplet such as "30 20% 98%"';
        errors.push(`${where}.tokens["${token}"] must be ${expected}`);
      }
    }
  });

  if ((views.length > 0 || commands.length > 0) && !manifest.entry) {
    errors.push('"entry" is required when the plugin contributes views or commands');
  }
  if ((views.length > 0 || commands.length > 0) && !(Number.isInteger(manifest.minPluginApi) && manifest.minPluginApi >= 3)) {
    warnings.push('Views and commands need plugin API v3; set "minPluginApi": 3 so older hosts report the plugin as incompatible');
  }

  if (!dir) return;
  // `%key%` titles must exist in the English language pack, the last fallback.
  const localesDir = path.join(dir, 'locales');
  const codes = fs.existsSync(localesDir)
    ? fs.readdirSync(localesDir).map((name) => LOCALE_FILE.exec(name)?.[1]).filter(Boolean)
    : [];
  const placeholders = new Set();
  const collect = (text) => {
    if (typeof text !== 'string') return;
    for (const match of text.matchAll(/%([A-Za-z0-9_.-]+)%/g)) placeholders.add(match[1]);
  };
  [...views, ...commands].forEach((entry) => { if (isPlainObject(entry)) { collect(entry.title); collect(entry.category); } });
  themes.forEach((theme) => { if (isPlainObject(theme)) collect(theme.label); });
  collect(manifest.displayName);
  collect(manifest.description);
  if (placeholders.size === 0) return;
  if (!codes.includes('en')) {
    warnings.push('Titles use %key% placeholders but there is no locales/en.json to fall back on');
    return;
  }
  let english = {};
  try {
    english = JSON.parse(fs.readFileSync(path.join(localesDir, 'en.json'), 'utf8')).strings || {};
  } catch (error) {
    errors.push(`locales/en.json is not valid JSON: ${error.message}`);
    return;
  }
  for (const key of placeholders) {
    if (typeof english[key] !== 'string') warnings.push(`"%${key}%" has no text in locales/en.json`);
  }
}

module.exports = { validateContributes, normalizeKeyChord, isValidThemeTokenValue };
