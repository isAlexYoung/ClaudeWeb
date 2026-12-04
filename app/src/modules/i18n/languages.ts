/**
 * Supported Languages Configuration
 *
 * This file contains the list of supported languages for the application.
 * Each language includes:
 * - value: Language code (e.g., 'en', 'zh-CN')
 * - label: Display name in English
 * - nativeName: Native language name for display
 * - dir: 'rtl' for languages written right to left; the whole page is mirrored for them
 */

export type Language = {
  value: string;
  label: string;
  nativeName: string;
  dir?: 'rtl';
};

export const languages: Language[] = [
  {
    value: 'en',
    label: 'English',
    nativeName: 'English',
  },
  {
    value: 'fr',
    label: 'French',
    nativeName: 'Français',
  },
  {
    value: 'es',
    label: 'Spanish',
    nativeName: 'Español',
  },
  {
    value: 'ko',
    label: 'Korean',
    nativeName: '한국어',
  },
  {
    value: 'zh-CN',
    label: 'Simplified Chinese',
    nativeName: '简体中文',
  },
  {
    value: 'zh-TW',
    label: 'Traditional Chinese',
    nativeName: '繁體中文',
  },
  {
    value: 'ja',
    label: 'Japanese',
    nativeName: '日本語',
  },
  {
    value: 'ru',
    label: 'Russian',
    nativeName: 'Русский',
  },
  {
    value: 'be',
    label: 'Belarusian',
    nativeName: 'Беларуская',
  },
  {
    value: 'de',
    label: 'German',
    nativeName: 'Deutsch',
  },
  {
    value: 'tr',
    label: 'Turkish',
    nativeName: 'Türkçe',
  },
  {
    value: 'it',
    label: 'Italian',
    nativeName: 'Italiano',
  },
  {
    value: 'id',
    label: 'Indonesian',
    nativeName: 'Bahasa Indonesia',
  },
  {
    value: 'cs',
    label: 'Czech',
    nativeName: 'Čeština',
  },
  {
    value: 'he',
    label: 'Hebrew',
    nativeName: 'עברית',
    dir: 'rtl',
  },
  {
    value: 'ar',
    label: 'Arabic',
    nativeName: 'العربية',
    dir: 'rtl',
  },
  {
    value: 'fa',
    label: 'Persian',
    nativeName: 'فارسی',
    dir: 'rtl',
  },
  {
    value: 'fa-AF',
    label: 'Dari',
    nativeName: 'دری',
    dir: 'rtl',
  },
  {
    value: 'ps',
    label: 'Pashto',
    nativeName: 'پښتو',
    dir: 'rtl',
  },
  {
    value: 'pt-BR',
    label: 'Portuguese (Brazil)',
    nativeName: 'Português (Brasil)',
  },
  {
    value: 'my',
    label: 'Burmese',
    nativeName: 'မြန်မာ',
  },
];

/** Get language object by value, or undefined when it is not supported. */
export const getLanguage = (value: string): Language | undefined => {
  return languages.find(lang => lang.value === value);
};

/** Get all supported language codes. */
export const getLanguageValues = (): string[] => {
  return languages.map(lang => lang.value);
};

/** Check whether a language code is supported. */
export const isLanguageSupported = (value: string): boolean => {
  return languages.some(lang => lang.value === value);
};

/** Base subtags of the scripts written right to left, for codes that are not listed above (e.g. `ar-EG`). */
const RTL_BASE_LANGUAGES = new Set(['ar', 'fa', 'he', 'ps', 'prs', 'ur', 'ckb', 'sd', 'ug', 'yi', 'dv']);

/** Writing direction of a language code: what `<html dir>` is set to when it is the display language. */
export const getLanguageDirection = (value: string): 'ltr' | 'rtl' => {
  const listed = getLanguage(value);
  if (listed) return listed.dir ?? 'ltr';
  return RTL_BASE_LANGUAGES.has(value.split('-')[0].toLowerCase()) ? 'rtl' : 'ltr';
};
