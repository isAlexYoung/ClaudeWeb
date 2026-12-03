import { api } from '@/shared/api';
import type {
  Plugin,
  PluginFontDisplay,
  PluginFontFallback,
  PluginFontManifestEntry,
  PluginFontRegistration,
  PluginFontStyle,
  PluginFontTarget,
} from '@/shared/types';
import {
  isPluginFontId,
  type PluginFontId,
  type WorkspaceFonts,
} from '@/shared/workspacePreferences';

export type NormalizedPluginFontFace = {
  src: string;
  weight: string;
  style: PluginFontStyle;
  display: PluginFontDisplay;
  unicodeRange?: string;
};

export type ResolvedPluginFont = {
  id: PluginFontId;
  fontId: string;
  pluginName: string;
  pluginDisplayName: string;
  version: string;
  label: string;
  family: string;
  targets: PluginFontTarget[];
  fallback: PluginFontFallback;
  faces: NormalizedPluginFontFace[];
  source: 'manifest' | 'runtime';
};

type RuntimeFontRecord = {
  fontId: string;
  pluginName: string;
  pluginDisplayName: string;
  version: string;
  label: string;
  family: string;
  targets: PluginFontTarget[];
  fallback: PluginFontFallback;
  faces: NormalizedPluginFontFace[];
};

const PLUGIN_FONT_CACHE_NAME = 'claudeweb-plugin-fonts-v1';
const PLUGIN_FONT_CACHE_ORIGIN = 'https://claudeweb-plugin-fonts.local';
const FONT_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;
const FONT_EXT_PATTERN = /\.(?:woff2|woff|ttf|otf)$/i;
const RESERVED_CSS_KEYWORDS = new Set(['inherit', 'initial', 'unset', 'revert', 'revert-layer', 'default']);
const UNICODE_RANGE_TOKEN_PATTERN = /^U\+[0-9A-Fa-f?]{1,6}(?:-[0-9A-Fa-f]{1,6})?$/;
const ALLOWED_TARGETS = new Set<PluginFontTarget>(['ui', 'chat']);
const ALLOWED_FALLBACKS = new Set<PluginFontFallback>(['serif', 'sans-serif', 'monospace', 'system-ui']);
const ALLOWED_STYLES = new Set<PluginFontStyle>(['normal', 'italic', 'oblique']);
const ALLOWED_DISPLAYS = new Set<PluginFontDisplay>(['auto', 'block', 'swap', 'fallback', 'optional']);
const MAX_RUNTIME_FONTS_PER_PLUGIN = 16;
const MAX_FACES_PER_FONT = 32;

const runtimeFontsByPlugin = new Map<string, Map<string, RuntimeFontRecord>>();
const runtimeListeners = new Set<() => void>();
let runtimeStoreVersion = 0;

const loadedFontPromises = new Map<string, Promise<void>>();
const registeredFacesByPlugin = new Map<string, Set<FontFace>>();
const pluginFontGenerations = new Map<string, number>();

function notifyRuntimeFontListeners(): void {
  runtimeStoreVersion += 1;
  for (const listener of runtimeListeners) {
    try {
      listener();
    } catch {
      // Isolate subscriber errors.
    }
  }
}

function getPluginFontGeneration(pluginName: string): number {
  return pluginFontGenerations.get(pluginName) ?? 0;
}

function bumpPluginFontGeneration(pluginName: string): number {
  const next = getPluginFontGeneration(pluginName) + 1;
  pluginFontGenerations.set(pluginName, next);
  return next;
}

/** Builds a namespaced workspace font identifier (`plugin:<pluginName>:<fontId>`). */
export function makePluginFontId(pluginName: string, fontId: string): PluginFontId {
  return `plugin:${pluginName}:${fontId}`;
}

/** Parses a `plugin:<pluginName>:<fontId>` identifier into its components, or null if built-in/invalid. */
export function parsePluginFontId(value: string): { pluginName: string; fontId: string } | null {
  if (!isPluginFontId(value)) return null;
  const [, pluginName, fontId] = value.split(':');
  if (!pluginName || !fontId) return null;
  return { pluginName, fontId };
}

function isSafeFontFamily(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 80) return false;
  if (/[;{}()"'\\<>/*:,\x00-\x1f\x7f]/.test(trimmed)) return false;
  if (RESERVED_CSS_KEYWORDS.has(trimmed.toLowerCase())) return false;
  return true;
}

function normalizeFontWeight(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return '400';
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 1 || value > 1000) return null;
    return String(Math.round(value));
  }
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().replace(/\s+/g, ' ');
  if (trimmed === 'normal' || trimmed === 'bold') return trimmed;
  const parts = trimmed.split(' ');
  if (parts.length !== 1 && parts.length !== 2) return null;
  const nums = parts.map((part) => (/^\d{1,4}$/.test(part) ? Number.parseInt(part, 10) : Number.NaN));
  if (nums.some((n) => !Number.isFinite(n) || n < 1 || n > 1000)) return null;
  if (nums.length === 2 && nums[0]! > nums[1]!) return null;
  return nums.join(' ');
}

function isSafeUnicodeRange(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 2048) return false;
  const tokens = trimmed.split(',').map((token) => token.trim());
  return tokens.length > 0 && tokens.every((token) => UNICODE_RANGE_TOKEN_PATTERN.test(token));
}

function isSafeRuntimeFontSrc(pluginName: string, value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || /[\x00-\x1f\x7f]/.test(trimmed)) return false;
  if (trimmed.startsWith('blob:')) return true;
  const pluginPrefix = `/api/plugins/${encodeURIComponent(pluginName)}/`;
  if (trimmed.startsWith(pluginPrefix) && !trimmed.includes('..')) {
    return true;
  }
  if (
    trimmed.includes('..')
    || trimmed.includes('\\')
    || trimmed.startsWith('/')
    || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)
  ) {
    return false;
  }
  return FONT_EXT_PATTERN.test(trimmed);
}

function normalizeFaces(pluginName: string, faces: unknown, allowRuntimeUrls: boolean): NormalizedPluginFontFace[] {
  if (!Array.isArray(faces) || faces.length === 0 || faces.length > MAX_FACES_PER_FONT) {
    throw new Error(`Font registration must include 1-${MAX_FACES_PER_FONT} font face definitions`);
  }
  const normalized: NormalizedPluginFontFace[] = [];
  for (let i = 0; i < faces.length; i++) {
    const face = faces[i] as Record<string, unknown> | null;
    if (!face || typeof face !== 'object' || Array.isArray(face)) {
      throw new Error(`faces[${i}] must be an object`);
    }
    const src = typeof face.src === 'string' ? face.src.trim() : '';
    const validSrc = allowRuntimeUrls
      ? isSafeRuntimeFontSrc(pluginName, src)
      : (
          Boolean(src)
          && !src.includes('..')
          && !src.includes('\\')
          && !src.startsWith('/')
          && !/^[a-zA-Z]:/.test(src)
          && !/[\x00-\x1f\x7f]/.test(src)
          && FONT_EXT_PATTERN.test(src)
        );
    if (!validSrc) {
      throw new Error(`faces[${i}].src is not a valid plugin font asset path`);
    }
    const weight = normalizeFontWeight(face.weight);
    if (!weight) {
      throw new Error(`faces[${i}].weight is invalid`);
    }
    const style: PluginFontStyle = face.style === undefined ? 'normal' : face.style as PluginFontStyle;
    if (!ALLOWED_STYLES.has(style)) {
      throw new Error(`faces[${i}].style must be normal, italic, or oblique`);
    }
    const display: PluginFontDisplay = face.display === undefined ? 'swap' : face.display as PluginFontDisplay;
    if (!ALLOWED_DISPLAYS.has(display)) {
      throw new Error(`faces[${i}].display is invalid`);
    }
    let unicodeRange: string | undefined;
    if (face.unicodeRange !== undefined && face.unicodeRange !== null && face.unicodeRange !== '') {
      if (!isSafeUnicodeRange(face.unicodeRange)) {
        throw new Error(`faces[${i}].unicodeRange is invalid`);
      }
      unicodeRange = face.unicodeRange.trim();
    }
    normalized.push({
      src,
      weight,
      style,
      display,
      ...(unicodeRange ? { unicodeRange } : {}),
    });
  }
  return normalized;
}

/** Registers a runtime font for an active plugin via `host.fonts.register(...)`. */
export function registerRuntimePluginFont(
  pluginName: string,
  pluginDisplayName: string,
  version: string,
  registration: PluginFontRegistration,
): () => void {
  if (!registration || typeof registration !== 'object') {
    throw new Error('Font registration must be an object');
  }
  if (typeof registration.id !== 'string' || !FONT_ID_PATTERN.test(registration.id)) {
    throw new Error('Font id must be 1-64 characters of letters, numbers, hyphens, or underscores');
  }
  if (typeof registration.label !== 'string') {
    throw new Error('Font label must be a non-empty string');
  }
  const label = registration.label.trim();
  if (!label || label.length > 80 || /[\x00-\x1f\x7f]/.test(label)) {
    throw new Error('Font label must be 1-80 printable characters');
  }
  if (!isSafeFontFamily(registration.family)) {
    throw new Error('Font family must be a safe CSS font-family name');
  }
  const family = registration.family.trim();

  let targets: PluginFontTarget[];
  if (registration.targets === undefined) {
    targets = ['ui', 'chat'];
  } else {
    if (!Array.isArray(registration.targets) || registration.targets.length === 0) {
      throw new Error('Font targets must be a non-empty array of "ui" and/or "chat"');
    }
    const deduped = new Set<PluginFontTarget>();
    for (const target of registration.targets) {
      if (!ALLOWED_TARGETS.has(target)) {
        throw new Error(`Invalid font target: ${String(target)}`);
      }
      deduped.add(target);
    }
    targets = [...deduped];
  }

  let fallback: PluginFontFallback;
  if (registration.fallback === undefined) {
    fallback = targets.length === 1 && targets[0] === 'chat' ? 'serif' : 'sans-serif';
  } else if (ALLOWED_FALLBACKS.has(registration.fallback)) {
    fallback = registration.fallback;
  } else {
    throw new Error(`Invalid font fallback: ${String(registration.fallback)}`);
  }

  const faces = normalizeFaces(pluginName, registration.faces, true);

  let pluginMap = runtimeFontsByPlugin.get(pluginName);
  if (!pluginMap) {
    pluginMap = new Map<string, RuntimeFontRecord>();
    runtimeFontsByPlugin.set(pluginName, pluginMap);
  }
  if (!pluginMap.has(registration.id) && pluginMap.size >= MAX_RUNTIME_FONTS_PER_PLUGIN) {
    throw new Error(`Plugin "${pluginName}" exceeded maximum of ${MAX_RUNTIME_FONTS_PER_PLUGIN} registered fonts`);
  }

  pluginMap.set(registration.id, {
    fontId: registration.id,
    pluginName,
    pluginDisplayName: pluginDisplayName || pluginName,
    version: version || '0.0.0',
    label,
    family,
    targets,
    fallback,
    faces,
  });
  notifyRuntimeFontListeners();

  return () => {
    unregisterRuntimePluginFont(pluginName, registration.id);
  };
}

/** Removes a single runtime-registered font for a plugin. */
export function unregisterRuntimePluginFont(pluginName: string, fontId: string): void {
  const pluginMap = runtimeFontsByPlugin.get(pluginName);
  if (!pluginMap || !pluginMap.has(fontId)) return;
  pluginMap.delete(fontId);
  if (pluginMap.size === 0) {
    runtimeFontsByPlugin.delete(pluginName);
  }
  notifyRuntimeFontListeners();
}

/** Removes every runtime-registered font belonging to a plugin. */
export function clearRuntimePluginFonts(pluginName: string): void {
  if (!runtimeFontsByPlugin.delete(pluginName)) return;
  notifyRuntimeFontListeners();
}

/** Removes all runtime-registered plugin fonts (sign-out or test reset). */
export function clearAllRuntimePluginFonts(): void {
  if (runtimeFontsByPlugin.size === 0) return;
  runtimeFontsByPlugin.clear();
  notifyRuntimeFontListeners();
}

export function subscribeRuntimePluginFonts(listener: () => void): () => void {
  runtimeListeners.add(listener);
  return () => {
    runtimeListeners.delete(listener);
  };
}

export function getRuntimePluginFontsVersion(): number {
  return runtimeStoreVersion;
}

function normalizeManifestFontEntry(
  plugin: Plugin,
  entry: PluginFontManifestEntry,
): ResolvedPluginFont | null {
  try {
    if (!FONT_ID_PATTERN.test(entry.id) || !isSafeFontFamily(entry.family)) return null;
    const label = typeof entry.label === 'string' ? entry.label.trim() : '';
    if (!label || label.length > 80 || /[\x00-\x1f\x7f]/.test(label)) return null;
    const targets = Array.isArray(entry.targets) && entry.targets.length > 0
      ? [...new Set(entry.targets.filter((target): target is PluginFontTarget => ALLOWED_TARGETS.has(target)))]
      : (['ui', 'chat'] as PluginFontTarget[]);
    if (targets.length === 0) return null;
    const fallback: PluginFontFallback = ALLOWED_FALLBACKS.has(entry.fallback)
      ? entry.fallback
      : (targets.length === 1 && targets[0] === 'chat' ? 'serif' : 'sans-serif');
    const faces = normalizeFaces(plugin.name, entry.faces, false);
    return {
      id: makePluginFontId(plugin.name, entry.id),
      fontId: entry.id,
      pluginName: plugin.name,
      pluginDisplayName: plugin.displayName || plugin.name,
      version: plugin.version || '0.0.0',
      label,
      family: entry.family.trim(),
      targets,
      fallback,
      faces,
      source: 'manifest',
    };
  } catch {
    return null;
  }
}

/**
 * Resolves all currently available plugin fonts (both manifest-declared and runtime-registered)
 * from enabled, compatible plugins while respecting Safe Mode and boot-blocked state.
 */
export function resolveAvailablePluginFonts(
  plugins: readonly Plugin[],
  options: { safeMode?: boolean; bootBlockedPlugins?: ReadonlySet<string> } = {},
): ResolvedPluginFont[] {
  if (options.safeMode) return [];
  const bootBlocked = options.bootBlockedPlugins;
  const activePlugins = plugins
    .filter((plugin) => (
      plugin.enabled
      && plugin.compatible !== false
      && !(bootBlocked?.has(plugin.name))
    ))
    .sort((a, b) => (a.displayName || a.name).localeCompare(b.displayName || b.name) || a.name.localeCompare(b.name));

  const resolved: ResolvedPluginFont[] = [];

  for (const plugin of activePlugins) {
    const byFontId = new Map<string, ResolvedPluginFont>();

    if (Array.isArray(plugin.fonts)) {
      for (const manifestFont of plugin.fonts) {
        const normalized = normalizeManifestFontEntry(plugin, manifestFont);
        if (normalized) {
          byFontId.set(normalized.fontId, normalized);
        }
      }
    }

    const runtimeMap = runtimeFontsByPlugin.get(plugin.name);
    if (runtimeMap) {
      for (const runtimeFont of runtimeMap.values()) {
        byFontId.set(runtimeFont.fontId, {
          id: makePluginFontId(plugin.name, runtimeFont.fontId),
          fontId: runtimeFont.fontId,
          pluginName: plugin.name,
          pluginDisplayName: plugin.displayName || runtimeFont.pluginDisplayName,
          version: plugin.version || runtimeFont.version,
          label: runtimeFont.label,
          family: runtimeFont.family,
          targets: runtimeFont.targets,
          fallback: runtimeFont.fallback,
          faces: runtimeFont.faces,
          source: 'runtime',
        });
      }
    }

    for (const font of byFontId.values()) {
      resolved.push(font);
    }
  }

  return resolved;
}

/** Builds a CSS font-family stack placing the plugin font first, with CJK and generic fallbacks. */
export function buildPluginFontStack(family: string, fallback: PluginFontFallback): string {
  const quoted = `"${family}"`;
  switch (fallback) {
    case 'serif':
      return `${quoted}, var(--workspace-cjk-sans), Georgia, serif`;
    case 'monospace':
      return `${quoted}, ui-monospace, SFMono-Regular, Menlo, monospace`;
    case 'system-ui':
      return `${quoted}, var(--workspace-system-font)`;
    case 'sans-serif':
    default:
      return `${quoted}, var(--workspace-cjk-sans), system-ui, sans-serif`;
  }
}

/**
 * Applies or clears the inline `--workspace-ui-font` and `--workspace-chat-font` overrides on
 * `<html>` according to the current preference and enabled plugin fonts, returning whichever
 * plugin fonts are actively selected so they can be loaded on demand.
 */
export function applyPluginWorkspaceFontVars(
  fonts: WorkspaceFonts,
  availableFonts: readonly ResolvedPluginFont[],
): { uiFont: ResolvedPluginFont | null; chatFont: ResolvedPluginFont | null } {
  const root = typeof document !== 'undefined' ? document.documentElement : null;

  const uiMatch = isPluginFontId(fonts.uiFont)
    ? availableFonts.find((candidate) => candidate.id === fonts.uiFont && candidate.targets.includes('ui')) ?? null
    : null;
  const chatMatch = isPluginFontId(fonts.chatFont)
    ? availableFonts.find((candidate) => candidate.id === fonts.chatFont && candidate.targets.includes('chat')) ?? null
    : null;

  if (root) {
    if (uiMatch) {
      root.style.setProperty('--workspace-ui-font', buildPluginFontStack(uiMatch.family, uiMatch.fallback));
    } else {
      root.style.removeProperty('--workspace-ui-font');
    }

    if (chatMatch) {
      root.style.setProperty('--workspace-chat-font', buildPluginFontStack(chatMatch.family, chatMatch.fallback));
    } else {
      root.style.removeProperty('--workspace-chat-font');
    }
  }

  return { uiFont: uiMatch, chatFont: chatMatch };
}

/** Removes any plugin-driven inline font variable overrides from `<html>`. */
export function clearPluginWorkspaceFontVars(): void {
  if (typeof document === 'undefined') return;
  document.documentElement.style.removeProperty('--workspace-ui-font');
  document.documentElement.style.removeProperty('--workspace-chat-font');
}

function buildFontCacheKey(pluginName: string, version: string, src: string): string {
  const cleanSrc = src.replace(/^\/+/, '');
  return `${PLUGIN_FONT_CACHE_ORIGIN}/${encodeURIComponent(pluginName)}/${encodeURIComponent(version)}/${cleanSrc}`;
}

async function openPluginFontCache(): Promise<Cache | null> {
  if (typeof caches === 'undefined') return null;
  try {
    return await caches.open(PLUGIN_FONT_CACHE_NAME);
  } catch {
    return null;
  }
}

async function pruneStalePluginFontCacheEntries(cache: Cache, pluginName: string, activeVersion: string): Promise<void> {
  try {
    const pluginPrefix = `${PLUGIN_FONT_CACHE_ORIGIN}/${encodeURIComponent(pluginName)}/`;
    const activePrefix = `${pluginPrefix}${encodeURIComponent(activeVersion)}/`;
    const keys = await cache.keys();
    await Promise.all(
      keys
        .filter((request) => request.url.startsWith(pluginPrefix) && !request.url.startsWith(activePrefix))
        .map((request) => cache.delete(request)),
    );
  } catch {
    // Best-effort cache cleanup.
  }
}

async function fetchPluginFontBuffer(pluginName: string, version: string, src: string): Promise<ArrayBuffer> {
  // Ephemeral blob: URLs or pre-authenticated plugin API URLs are fetched directly without Cache Storage.
  if (src.startsWith('blob:') || src.startsWith('/api/plugins/')) {
    const response = await fetch(src);
    if (!response.ok) {
      throw new Error(`Failed to fetch plugin font "${src}" (HTTP ${response.status})`);
    }
    return response.arrayBuffer();
  }

  const cacheKey = buildFontCacheKey(pluginName, version, src);
  const cache = await openPluginFontCache();
  if (cache) {
    try {
      const cached = await cache.match(cacheKey);
      if (cached) {
        return await cached.arrayBuffer();
      }
    } catch {
      // Ignore cache read failures and fall back to network fetch.
    }
  }

  const response = await api.plugins.asset(pluginName, src, { version });
  if (!response.ok) {
    throw new Error(`Failed to fetch plugin font asset "${src}" (HTTP ${response.status})`);
  }

  if (cache) {
    try {
      await cache.put(cacheKey, response.clone());
      void pruneStalePluginFontCacheEntries(cache, pluginName, version);
    } catch {
      // Ignore cache quota / storage failures.
    }
  }

  return response.arrayBuffer();
}

function buildFontLoadKey(font: ResolvedPluginFont): string {
  const faceSig = font.faces
    .map((face) => `${face.src}|${face.weight}|${face.style}|${face.display}|${face.unicodeRange ?? ''}`)
    .join(';');
  return `${font.id}@${font.version}|${font.family}|${faceSig}`;
}

/**
 * Lazily fetches and registers all `@font-face` sources for a selected plugin font using the
 * browser `FontFace` API, deduplicating concurrent requests and caching plugin assets in
 * Cache Storage so large font files are downloaded once per plugin version.
 */
export function ensurePluginFontLoaded(font: ResolvedPluginFont): Promise<void> {
  if (typeof FontFace !== 'function' || typeof document === 'undefined' || !document.fonts) {
    return Promise.resolve();
  }

  const loadKey = buildFontLoadKey(font);
  const existing = loadedFontPromises.get(loadKey);
  if (existing) return existing;

  const generation = getPluginFontGeneration(font.pluginName);

  const loadPromise = (async () => {
    const loadedFaces = await Promise.all(
      font.faces.map(async (face) => {
        const buffer = await fetchPluginFontBuffer(font.pluginName, font.version, face.src);
        if (getPluginFontGeneration(font.pluginName) !== generation) {
          return null;
        }
        const descriptors: FontFaceDescriptors = {
          weight: face.weight,
          style: face.style,
          display: face.display,
          ...(face.unicodeRange ? { unicodeRange: face.unicodeRange } : {}),
        };
        const fontFace = new FontFace(font.family, buffer, descriptors);
        return fontFace.load();
      }),
    );

    if (getPluginFontGeneration(font.pluginName) !== generation) {
      return;
    }

    let tracked = registeredFacesByPlugin.get(font.pluginName);
    if (!tracked) {
      tracked = new Set<FontFace>();
      registeredFacesByPlugin.set(font.pluginName, tracked);
    }
    for (const face of loadedFaces) {
      if (!face) continue;
      document.fonts.add(face);
      tracked.add(face);
    }
  })().catch((error) => {
    loadedFontPromises.delete(loadKey);
    throw error;
  });

  loadedFontPromises.set(loadKey, loadPromise);
  return loadPromise;
}

/** Unloads all `FontFace` instances previously added for a plugin and invalidates its load cache. */
export function unloadPluginFontFaces(pluginName: string): void {
  bumpPluginFontGeneration(pluginName);

  const prefix = `plugin:${pluginName}:`;
  for (const key of [...loadedFontPromises.keys()]) {
    if (key.startsWith(prefix)) {
      loadedFontPromises.delete(key);
    }
  }

  const tracked = registeredFacesByPlugin.get(pluginName);
  if (tracked) {
    if (typeof document !== 'undefined' && document.fonts) {
      for (const face of tracked) {
        try {
          document.fonts.delete(face);
        } catch {
          // Ignore already-removed faces.
        }
      }
    }
    registeredFacesByPlugin.delete(pluginName);
  }
}

/** Unloads every plugin `FontFace` instance and resets the loader cache (sign-out / test teardown). */
export function unloadAllPluginFontFaces(): void {
  for (const pluginName of [...new Set([...registeredFacesByPlugin.keys(), ...pluginFontGenerations.keys()])]) {
    bumpPluginFontGeneration(pluginName);
  }
  loadedFontPromises.clear();
  if (typeof document !== 'undefined' && document.fonts) {
    for (const tracked of registeredFacesByPlugin.values()) {
      for (const face of tracked) {
        try {
          document.fonts.delete(face);
        } catch {
          // Ignore already-removed faces.
        }
      }
    }
  }
  registeredFacesByPlugin.clear();
}
