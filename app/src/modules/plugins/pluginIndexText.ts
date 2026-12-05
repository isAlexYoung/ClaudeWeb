/** Text in the interface language from a plugin index entry (`"text"` or `{ "en": "...", "zh-CN": "..." }`). */
export function indexText(value: string | Record<string, string>, language: string): string {
  if (typeof value === 'string') return value;
  const base = language.split('-')[0];
  return value[language]
    ?? Object.entries(value).find(([code]) => code.split('-')[0] === base)?.[1]
    ?? value.en
    ?? Object.values(value)[0]
    ?? '';
}
