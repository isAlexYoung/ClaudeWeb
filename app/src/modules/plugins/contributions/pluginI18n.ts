import { useEffect, useSyncExternalStore } from 'react';

import { api } from '@/shared/api';
import type { Plugin } from '@/shared/types';

/**
 * Plugin language packs (`i18n-v1`). A plugin ships `locales/<code>.json`:
 *   { "meta": { "displayName": "…", "description": "…" }, "strings": { "key": "Text {{name}}" } }
 * Manifest titles written as `%key%` are replaced with `strings[key]` in the interface
 * language, falling back to the base language (`zh` for `zh-CN`), then to `en`, then to the key.
 */

type LocaleFile = {
  meta: { displayName?: string; description?: string };
  strings: Record<string, string>;
};

const MAX_STRINGS = 4000;
const files = new Map<string, LocaleFile | null>();
const pending = new Map<string, Promise<void>>();
const listeners = new Set<() => void>();
let storeVersion = 0;

type PluginLocaleSource = Pick<Plugin, 'name' | 'version' | 'locales'>;

function cacheKey(plugin: PluginLocaleSource, code: string): string {
  return `${plugin.name}@${plugin.version}:${code}`;
}

function emit(): void {
  storeVersion += 1;
  for (const listener of [...listeners]) listener();
}

/** Locale files to consult, best match first. */
export function localeChain(available: readonly string[] | undefined, language: string): string[] {
  const codes = available ?? [];
  const chain: string[] = [];
  const add = (code: string | undefined) => {
    if (code && codes.includes(code) && !chain.includes(code)) chain.push(code);
  };
  add(language);
  add(codes.find((code) => code.toLowerCase() === language.toLowerCase()));
  const base = language.split('-')[0];
  add(base);
  add(codes.find((code) => code.split('-')[0] === base));
  add('en');
  return chain;
}

function parseLocaleFile(raw: unknown): LocaleFile | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const strings: Record<string, string> = {};
  if (record.strings && typeof record.strings === 'object' && !Array.isArray(record.strings)) {
    for (const [key, value] of Object.entries(record.strings as Record<string, unknown>).slice(0, MAX_STRINGS)) {
      if (typeof value === 'string') strings[key] = value;
    }
  }
  const meta: LocaleFile['meta'] = {};
  if (record.meta && typeof record.meta === 'object') {
    const rawMeta = record.meta as Record<string, unknown>;
    if (typeof rawMeta.displayName === 'string') meta.displayName = rawMeta.displayName.slice(0, 80);
    if (typeof rawMeta.description === 'string') meta.description = rawMeta.description.slice(0, 500);
  }
  return { meta, strings };
}

async function fetchLocale(plugin: PluginLocaleSource, code: string): Promise<void> {
  const key = cacheKey(plugin, code);
  try {
    const res = await api.plugins.asset(plugin.name, `locales/${code}.json`);
    files.set(key, res.ok ? parseLocaleFile(await res.json()) : null);
  } catch {
    files.set(key, null);
  }
  pending.delete(key);
  emit();
}

/** Loads the locale files a plugin needs for `language`. Resolves once they are cached. */
export function loadPluginLocale(plugin: PluginLocaleSource, language: string): Promise<void> {
  const jobs = localeChain(plugin.locales, language).map((code) => {
    const key = cacheKey(plugin, code);
    if (files.has(key)) return Promise.resolve();
    let job = pending.get(key);
    if (!job) {
      job = fetchLocale(plugin, code);
      pending.set(key, job);
    }
    return job;
  });
  return Promise.all(jobs).then(() => undefined);
}

function lookup(plugin: PluginLocaleSource, language: string, pick: (file: LocaleFile) => string | undefined): string | undefined {
  for (const code of localeChain(plugin.locales, language)) {
    const file = files.get(cacheKey(plugin, code));
    const value = file ? pick(file) : undefined;
    if (value !== undefined) return value;
  }
  return undefined;
}

function interpolate(template: string, vars?: Record<string, string | number>): string {
  if (!vars) return template;
  return template.replace(/\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g, (match, name: string) => (
    Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : match
  ));
}

/** Translates a plugin string; `vars.count` picks `key_one` / `key_other` (CLDR plural rules). */
export function translatePlugin(
  plugin: PluginLocaleSource,
  language: string,
  key: string,
  vars?: Record<string, string | number>,
): string {
  if (!plugin.locales?.length) return interpolate(key, vars);
  void loadPluginLocale(plugin, language);
  const candidates: string[] = [];
  if (typeof vars?.count === 'number') {
    let category = 'other';
    try { category = new Intl.PluralRules(language).select(vars.count); } catch { /* unknown locale */ }
    candidates.push(`${key}_${category}`, `${key}_other`);
  }
  candidates.push(key);
  for (const candidate of candidates) {
    const value = lookup(plugin, language, (file) => file.strings[candidate]);
    if (value !== undefined) return interpolate(value, vars);
  }
  return interpolate(key, vars);
}

/** Replaces `%key%` placeholders in manifest text. Text without placeholders is returned as is. */
export function resolvePluginText(plugin: PluginLocaleSource, language: string, text: string): string {
  if (!text.includes('%')) return text;
  return text.replace(/%([A-Za-z0-9_.-]+)%/g, (_match, key: string) => translatePlugin(plugin, language, key));
}

export function pluginDisplayName(plugin: PluginLocaleSource & Pick<Plugin, 'displayName'>, language: string): string {
  return lookup(plugin, language, (file) => file.meta.displayName) ?? resolvePluginText(plugin, language, plugin.displayName);
}

export function pluginDescription(plugin: PluginLocaleSource & Pick<Plugin, 'description'>, language: string): string {
  return lookup(plugin, language, (file) => file.meta.description) ?? resolvePluginText(plugin, language, plugin.description);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Re-renders when plugin strings arrive, and starts loading the language packs of
 * `plugins` for `language`. Returns a version number to use as a memo dependency.
 */
export function usePluginStrings(plugins: readonly PluginLocaleSource[], language: string): number {
  const version = useSyncExternalStore(subscribe, () => storeVersion, () => storeVersion);
  const signature = plugins.filter((plugin) => plugin.locales?.length).map((plugin) => `${plugin.name}@${plugin.version}`).join(',');
  useEffect(() => {
    for (const plugin of plugins) {
      if (plugin.locales?.length) void loadPluginLocale(plugin, language);
    }
    // `signature` stands in for `plugins`, whose identity changes on every list refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature, language]);
  return version;
}

/** Test helper: forgets every cached language pack. */
export function resetPluginStrings(): void {
  files.clear();
  pending.clear();
  emit();
}
