import { afterEach, describe, expect, test } from 'vitest';

import { i18n } from '@/modules/i18n';
import { getLanguageDirection, languages } from '@/modules/i18n/languages';

/**
 * The languages below are translated in full: every English key has a
 * translation, with the plural forms the language itself needs (Arabic has
 * six, Russian and Belarusian four, Burmese and Korean one). Other locales
 * still fall back to English in places and are not held to this.
 */
const COMPLETE_LOCALES = ['es', 'ko', 'ru', 'be', 'ar', 'fa', 'fa-AF', 'ps', 'my'] as const;

const NAMESPACES = ['common', 'settings', 'auth', 'sidebar', 'chat', 'codeEditor', 'tasks', 'git'] as const;

const PLURAL = /^(.*)_(zero|one|two|few|many|other)$/;

const flatten = (value: unknown, prefix = '', into = new Map<string, unknown>()): Map<string, unknown> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    into.set(prefix, value);
    return into;
  }
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    flatten(child, prefix ? `${prefix}.${key}` : key, into);
  }
  return into;
};

const placeholdersOf = (text: string): string =>
  (text.match(/\{\{\s*[\w.]+\s*\}\}/g) ?? []).map(token => token.replace(/\s+/g, '')).sort().join('|');

describe.each(COMPLETE_LOCALES)('%s is translated in full', locale => {
  test.each(NAMESPACES)('%s: every English key, with this language\'s plural forms', namespace => {
    expect(i18n.hasResourceBundle(locale, namespace)).toBe(true);
    const english = flatten(i18n.getResourceBundle('en', namespace));
    const localized = flatten(i18n.getResourceBundle(locale, namespace));
    const categories = new Intl.PluralRules(locale).resolvedOptions().pluralCategories;

    const missing: string[] = [];
    for (const key of english.keys()) {
      const plural = PLURAL.exec(key);
      if (!plural) {
        if (!localized.has(key)) missing.push(key);
        continue;
      }
      for (const category of categories) {
        const form = `${plural[1]}_${category}`;
        if (!localized.has(form)) missing.push(form);
      }
    }
    expect([...new Set(missing)], `missing ${locale} ${namespace} keys`).toEqual([]);
  });

  test.each(NAMESPACES)('%s: no blank text and the same placeholders as English', namespace => {
    const english = flatten(i18n.getResourceBundle('en', namespace));
    const drifted: string[] = [];
    for (const [key, text] of flatten(i18n.getResourceBundle(locale, namespace))) {
      if (typeof text !== 'string') continue;
      const plural = PLURAL.exec(key);
      const source = english.get(key) ?? (plural ? english.get(`${plural[1]}_other`) : undefined);
      if (typeof source !== 'string') continue;
      if (source.trim() !== '' && text.trim() === '') drifted.push(`${key} (blank)`);
      // A singular form may name the number instead of using {{count}}.
      const expected = placeholdersOf(source).split('|').filter(token => !(plural && token === '{{count}}')).join('|');
      const actual = placeholdersOf(text).split('|').filter(token => !(plural && token === '{{count}}')).join('|');
      if (expected !== actual) drifted.push(key);
    }
    expect(drifted, `placeholder drift in ${locale} ${namespace}`).toEqual([]);
  });
});

describe('page direction follows the display language', () => {
  afterEach(async () => { await i18n.changeLanguage('en'); });

  test('the right-to-left languages are marked so', () => {
    const rtl = languages.filter(lang => lang.dir === 'rtl').map(lang => lang.value).sort();
    expect(rtl).toEqual(['ar', 'fa', 'fa-AF', 'he', 'ps']);
    expect(getLanguageDirection('ar-EG')).toBe('rtl');
    expect(getLanguageDirection('my')).toBe('ltr');
    expect(getLanguageDirection('be')).toBe('ltr');
  });

  test('choosing Arabic mirrors the page and English turns it back', async () => {
    await i18n.changeLanguage('ar');
    expect(document.documentElement.dir).toBe('rtl');
    expect(document.documentElement.lang).toBe('ar');

    await i18n.changeLanguage('fa-AF');
    expect(document.documentElement.dir).toBe('rtl');
    expect(document.documentElement.lang).toBe('fa-AF');

    await i18n.changeLanguage('en');
    expect(document.documentElement.dir).toBe('ltr');
    expect(document.documentElement.lang).toBe('en');
  });

  test('a new language renders its own text, not the English fallback', async () => {
    await i18n.changeLanguage('ar');
    expect(i18n.t('git:tabs.changes')).not.toBe(i18n.getFixedT('en')('git:tabs.changes'));
    expect(/[؀-ۿ]/.test(i18n.t('git:tabs.changes'))).toBe(true);
  });
});
