export const PLUGIN_API_VERSION = 3;

export const ALLOWED_PLUGIN_SLOTS = ['tab', 'background', 'overlay', 'settings'] as const;
export type PluginSlot = (typeof ALLOWED_PLUGIN_SLOTS)[number];

export const HOST_CAPABILITIES = [
  'slots:tab',
  'slots:background',
  'slots:overlay',
  'slots:settings',
  'media-ticket',
  'rpc-raw-stream',
  'agent-events-v1',
  'public-appearance-v1',
  'style-manager',
  'surface-wallpaper-vars',
  'fonts-v1',
  'host-api-v1',
  'storage-server-v1',
  'permissions-enforced-v1',
  'plugin-logs-v1',
  'dev-mode-v1',
  'slots:inspector.section',
  'slots:sidebar.section',
  'slots:sidebar.session.action',
  'slots:header.action',
  'slots:composer.action',
  'slots:composer.dock',
  'slots:message.action',
  'slots:tool.view',
  'slots:markdown.fence',
  'slots:settings.section',
  'commands-v1',
  'keybindings-v1',
  'i18n-v1',
  'themes-v1',
  'shared-react-18',
  'shared-ui-v2',
  'agent-events-v2',
  'sessions-v1',
  'chat-api-v1',
  'claude-query-v1',
  'claude-plugin-v1',
  'claude-plugin-scope-v1',
  'agent-hooks-v1',
  'agent-tools-v1',
  'config-schema-v1',
  'services-v1',
  'notifications-v1',
  'cron-events-v1',
  'composer-api-v1',
] as const;

export type HostCapability = (typeof HOST_CAPABILITIES)[number];
export const HOST_CAPABILITY_SET = new Set<string>(HOST_CAPABILITIES);

export type PluginPermissionRisk = 'low' | 'medium' | 'high';

/**
 * Permissions the host enforces. A plugin declares them in `manifest.permissions`;
 * the user grants them in Settings, and each host API checks the grant on the server.
 * Any other string in `permissions` is informational metadata (shown, never granted).
 * `available` marks permissions whose host APIs exist in this version.
 */
export const PLUGIN_PERMISSIONS: Record<string, { risk: PluginPermissionRisk; available: boolean }> = {
  'storage:server': { risk: 'low', available: true },
  notifications: { risk: 'low', available: true },
  'sessions:read': { risk: 'medium', available: true },
  'chat:read': { risk: 'high', available: true },
  'chat:write': { risk: 'high', available: true },
  'claude:query': { risk: 'high', available: true },
  'claude:plugin': { risk: 'high', available: true },
  'agent:hooks': { risk: 'high', available: true },
  'agent:tools': { risk: 'high', available: true },
};

export function isGrantablePermission(permission: unknown): permission is string {
  return typeof permission === 'string' && Object.prototype.hasOwnProperty.call(PLUGIN_PERMISSIONS, permission);
}

/**
 * Splits a plugin's declared permissions into what the user granted and what still
 * awaits approval. Grants for permissions the plugin no longer declares are dropped.
 */
export function computePermissionState(declared: unknown, granted: unknown): {
  declared: string[];
  granted: string[];
  pending: string[];
} {
  const declaredList = Array.isArray(declared)
    ? [...new Set(declared.filter((item): item is string => typeof item === 'string'))]
    : [];
  const grantable = declaredList.filter(isGrantablePermission);
  const grantedSet = new Set(Array.isArray(granted) ? granted.filter(isGrantablePermission) : []);
  return {
    declared: declaredList,
    granted: grantable.filter((permission) => grantedSet.has(permission)),
    pending: grantable.filter((permission) => !grantedSet.has(permission)),
  };
}

export type PluginPanelMode = 'drawer' | 'modal';

export type PluginPanelConfig = {
  title?: string;
  mode: PluginPanelMode;
  width: number;
};

export type PluginBuildConfig = {
  mode: 'auto' | 'prebuilt';
  integrity?: Record<string, string>;
};

export const SAFE_MEDIA_MIME_TO_EXT: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/avif': '.avif',
  'image/gif': '.gif',
  'video/mp4': '.mp4',
  'video/webm': '.webm',
};

export const SAFE_MEDIA_MIME_TYPES = new Set<string>(Object.keys(SAFE_MEDIA_MIME_TO_EXT));

/**
 * Sniffs safe static/animated image or video MIME types from file magic bytes.
 * Rejects SVG, HTML, scripts and unknown formats.
 */
export function detectSafeMediaMime(buffer: Buffer): string | null {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89
    && buffer[1] === 0x50
    && buffer[2] === 0x4e
    && buffer[3] === 0x47
    && buffer[4] === 0x0d
    && buffer[5] === 0x0a
    && buffer[6] === 0x1a
    && buffer[7] === 0x0a
  ) {
    return 'image/png';
  }

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }

  // GIF: GIF87a or GIF89a
  const gifHeader = buffer.subarray(0, 6).toString('ascii');
  if (gifHeader === 'GIF87a' || gifHeader === 'GIF89a') {
    return 'image/gif';
  }

  // WebP: RIFF....WEBP
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF'
    && buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }

  // WebM / EBML: 1A 45 DF A3
  if (buffer[0] === 0x1a && buffer[1] === 0x45 && buffer[2] === 0xdf && buffer[3] === 0xa3) {
    return 'video/webm';
  }

  // ISO BMFF (AVIF / MP4): ....ftyp<brand>
  if (buffer.subarray(4, 8).toString('ascii') === 'ftyp') {
    const majorBrand = buffer.subarray(8, 12).toString('ascii');
    const compatibleBrands = buffer.subarray(8, Math.min(buffer.length, 64)).toString('ascii');
    if (majorBrand === 'avif' || majorBrand === 'avis' || compatibleBrands.includes('avif') || compatibleBrands.includes('avis')) {
      return 'image/avif';
    }
    if (
      ['isom', 'iso2', 'mp41', 'mp42', 'avc1', 'M4V ', 'qt  ', 'dash', 'msnv'].includes(majorBrand)
      || compatibleBrands.includes('mp41')
      || compatibleBrands.includes('mp42')
      || compatibleBrands.includes('isom')
      || compatibleBrands.includes('avc1')
    ) {
      return 'video/mp4';
    }
  }

  return null;
}

/**
 * Validates that a CSS gradient string contains only safe gradient syntax
 * without url(), CSS injection characters, or script constructs.
 */
export function isSafeCssGradient(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 512) return false;
  if (!/^(?:linear-gradient|radial-gradient|conic-gradient)\([^;{}<>\\]+\)$/i.test(trimmed)) return false;
  if (/(?:url|expression|javascript|@import)/i.test(trimmed)) return false;
  return true;
}

export type PublicAppearanceSlotMediaType = 'none' | 'gradient' | 'image' | 'video';
export type PublicAppearanceFit = 'cover' | 'contain' | 'center';
export type PublicAppearanceScrimMode = 'auto' | 'light' | 'dark';
export type PublicAppearanceThemeKey = 'default' | 'warm' | 'light' | 'dark';

export type PublicAppearanceSlot = {
  mediaType: PublicAppearanceSlotMediaType;
  cssGradient?: string;
  mediaHash?: string;
  mediaMime?: string;
  posterHash?: string;
  posterMime?: string;
  fit: PublicAppearanceFit;
  positionX: number;
  positionY: number;
  blurPx: number;
  scrimOpacity: number;
  scrimMode: PublicAppearanceScrimMode;
  cardOpacity: number;
  videoPlaybackRate?: number;
};

export type PublicAppearanceState = {
  schema: 1;
  enabled: boolean;
  revision: string;
  mode: 'single' | 'per-theme';
  slots: Partial<Record<PublicAppearanceThemeKey, PublicAppearanceSlot>>;
};

export type StoredPublicAppearanceState = PublicAppearanceState & {
  ownerPlugin: string | null;
};

export const ALLOWED_PLUGIN_FONT_TARGETS = ['ui', 'chat'] as const;
export type PluginFontTarget = (typeof ALLOWED_PLUGIN_FONT_TARGETS)[number];

export const ALLOWED_PLUGIN_FONT_FALLBACKS = ['serif', 'sans-serif', 'monospace', 'system-ui'] as const;
export type PluginFontFallback = (typeof ALLOWED_PLUGIN_FONT_FALLBACKS)[number];

export const ALLOWED_PLUGIN_FONT_STYLES = ['normal', 'italic', 'oblique'] as const;
export type PluginFontStyle = (typeof ALLOWED_PLUGIN_FONT_STYLES)[number];

export const ALLOWED_PLUGIN_FONT_DISPLAYS = ['auto', 'block', 'swap', 'fallback', 'optional'] as const;
export type PluginFontDisplay = (typeof ALLOWED_PLUGIN_FONT_DISPLAYS)[number];

export const SAFE_FONT_EXT_TO_MIME: Record<string, string> = {
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
};

export type PluginFontFaceSpec = {
  src: string;
  weight: string;
  style: PluginFontStyle;
  unicodeRange?: string;
  display: PluginFontDisplay;
};

export type PluginFontManifestEntry = {
  id: string;
  label: string;
  family: string;
  targets: PluginFontTarget[];
  fallback: PluginFontFallback;
  faces: PluginFontFaceSpec[];
};

const MAX_PLUGIN_FONTS = 16;
const MAX_PLUGIN_FONT_FACES = 32;
const FONT_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;
const RESERVED_CSS_KEYWORDS = new Set(['inherit', 'initial', 'unset', 'revert', 'revert-layer', 'default']);
const UNICODE_RANGE_TOKEN_PATTERN = /^U\+[0-9A-Fa-f?]{1,6}(?:-[0-9A-Fa-f]{1,6})?$/;

/** Returns the standard MIME type if the path ends with a supported web font extension. */
export function getSafeFontMimeByPath(filePath: string): string | null {
  if (typeof filePath !== 'string') return null;
  const trimmed = filePath.trim().toLowerCase();
  for (const [ext, mimeType] of Object.entries(SAFE_FONT_EXT_TO_MIME)) {
    if (trimmed.endsWith(ext) && trimmed.length > ext.length) {
      return mimeType;
    }
  }
  return null;
}

/** Validates that a CSS font-family name cannot break out of a quoted font-family declaration. */
export function isSafeFontFamilyName(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 80) return false;
  if (/[;{}()"'\\<>/*:,\x00-\x1f\x7f]/.test(trimmed)) return false;
  if (RESERVED_CSS_KEYWORDS.has(trimmed.toLowerCase())) return false;
  return true;
}

/** Validates and normalizes a CSS font-weight descriptor (single weight, variable range, or keyword). */
export function normalizePluginFontWeight(value: unknown): string | null {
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

/** Validates a CSS unicode-range descriptor string (comma-separated U+XXXX[-YYYY] tokens). */
export function isSafeUnicodeRange(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 2048) return false;
  const tokens = trimmed.split(',').map((token) => token.trim());
  return tokens.length > 0 && tokens.every((token) => UNICODE_RANGE_TOKEN_PATTERN.test(token));
}

function isSafeRelativeFontSrc(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (
    !trimmed
    || trimmed.includes('..')
    || trimmed.includes('\\')
    || trimmed.startsWith('/')
    || /^[a-zA-Z]:/.test(trimmed)
    || /[\x00-\x1f\x7f]/.test(trimmed)
  ) {
    return false;
  }
  return getSafeFontMimeByPath(trimmed) !== null;
}

/** Validates and normalizes `manifest.fonts` declarations for the `fonts-v1` SDK capability. */
export function validateAndNormalizeManifestFonts(
  rawFonts: unknown,
): { valid: true; fonts: PluginFontManifestEntry[] } | { valid: false; error: string } {
  if (rawFonts === undefined || rawFonts === null) {
    return { valid: true, fonts: [] };
  }
  if (!Array.isArray(rawFonts)) {
    return { valid: false, error: 'fonts must be an array of font declarations' };
  }
  if (rawFonts.length > MAX_PLUGIN_FONTS) {
    return { valid: false, error: `fonts cannot declare more than ${MAX_PLUGIN_FONTS} font entries` };
  }

  const seenIds = new Set<string>();
  const normalized: PluginFontManifestEntry[] = [];

  for (let i = 0; i < rawFonts.length; i++) {
    const entry = rawFonts[i];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return { valid: false, error: `fonts[${i}] must be an object` };
    }
    const raw = entry as Record<string, unknown>;

    if (typeof raw.id !== 'string' || !FONT_ID_PATTERN.test(raw.id)) {
      return {
        valid: false,
        error: `fonts[${i}].id must be 1-64 characters of letters, numbers, hyphens, or underscores`,
      };
    }
    if (seenIds.has(raw.id)) {
      return { valid: false, error: `Duplicate font id "${raw.id}" in manifest.fonts` };
    }
    seenIds.add(raw.id);

    if (typeof raw.label !== 'string') {
      return { valid: false, error: `fonts[${i}].label must be a non-empty string` };
    }
    const label = raw.label.trim();
    if (!label || label.length > 80 || /[\x00-\x1f\x7f]/.test(label)) {
      return { valid: false, error: `fonts[${i}].label must be 1-80 printable characters` };
    }

    if (!isSafeFontFamilyName(raw.family)) {
      return { valid: false, error: `fonts[${i}].family must be a safe CSS font-family name` };
    }
    const family = raw.family.trim();

    let targets: PluginFontTarget[];
    if (raw.targets === undefined) {
      targets = ['ui', 'chat'];
    } else {
      if (!Array.isArray(raw.targets) || raw.targets.length === 0) {
        return { valid: false, error: `fonts[${i}].targets must be a non-empty array of "ui" and/or "chat"` };
      }
      const dedupedTargets = new Set<PluginFontTarget>();
      for (const target of raw.targets) {
        if (typeof target !== 'string' || !(ALLOWED_PLUGIN_FONT_TARGETS as readonly string[]).includes(target)) {
          return { valid: false, error: `Invalid font target "${String(target)}" in fonts[${i}].targets` };
        }
        dedupedTargets.add(target as PluginFontTarget);
      }
      targets = [...dedupedTargets];
    }

    let fallback: PluginFontFallback;
    if (raw.fallback === undefined) {
      fallback = targets.length === 1 && targets[0] === 'chat' ? 'serif' : 'sans-serif';
    } else if (typeof raw.fallback === 'string' && (ALLOWED_PLUGIN_FONT_FALLBACKS as readonly string[]).includes(raw.fallback)) {
      fallback = raw.fallback as PluginFontFallback;
    } else {
      return {
        valid: false,
        error: `fonts[${i}].fallback must be one of: ${ALLOWED_PLUGIN_FONT_FALLBACKS.join(', ')}`,
      };
    }

    if (!Array.isArray(raw.faces) || raw.faces.length === 0 || raw.faces.length > MAX_PLUGIN_FONT_FACES) {
      return {
        valid: false,
        error: `fonts[${i}].faces must contain between 1 and ${MAX_PLUGIN_FONT_FACES} font face definitions`,
      };
    }

    const faces: PluginFontFaceSpec[] = [];
    for (let j = 0; j < raw.faces.length; j++) {
      const faceRaw = raw.faces[j];
      if (!faceRaw || typeof faceRaw !== 'object' || Array.isArray(faceRaw)) {
        return { valid: false, error: `fonts[${i}].faces[${j}] must be an object` };
      }
      const face = faceRaw as Record<string, unknown>;
      if (!isSafeRelativeFontSrc(face.src)) {
        return {
          valid: false,
          error: `fonts[${i}].faces[${j}].src must be a safe relative path ending in .woff2, .woff, .ttf, or .otf`,
        };
      }
      const weight = normalizePluginFontWeight(face.weight);
      if (!weight) {
        return { valid: false, error: `fonts[${i}].faces[${j}].weight is invalid` };
      }
      let style: PluginFontStyle = 'normal';
      if (face.style !== undefined) {
        if (typeof face.style !== 'string' || !(ALLOWED_PLUGIN_FONT_STYLES as readonly string[]).includes(face.style)) {
          return {
            valid: false,
            error: `fonts[${i}].faces[${j}].style must be one of: ${ALLOWED_PLUGIN_FONT_STYLES.join(', ')}`,
          };
        }
        style = face.style as PluginFontStyle;
      }
      let unicodeRange: string | undefined;
      if (face.unicodeRange !== undefined && face.unicodeRange !== null && face.unicodeRange !== '') {
        if (!isSafeUnicodeRange(face.unicodeRange)) {
          return { valid: false, error: `fonts[${i}].faces[${j}].unicodeRange is invalid` };
        }
        unicodeRange = face.unicodeRange.trim();
      }
      let display: PluginFontDisplay = 'swap';
      if (face.display !== undefined) {
        if (typeof face.display !== 'string' || !(ALLOWED_PLUGIN_FONT_DISPLAYS as readonly string[]).includes(face.display)) {
          return {
            valid: false,
            error: `fonts[${i}].faces[${j}].display must be one of: ${ALLOWED_PLUGIN_FONT_DISPLAYS.join(', ')}`,
          };
        }
        display = face.display as PluginFontDisplay;
      }
      faces.push({
        src: face.src.trim(),
        weight,
        style,
        ...(unicodeRange ? { unicodeRange } : {}),
        display,
      });
    }

    normalized.push({
      id: raw.id,
      label,
      family,
      targets,
      fallback,
      faces,
    });
  }

  return { valid: true, fonts: normalized };
}
