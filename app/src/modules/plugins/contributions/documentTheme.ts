import { useSyncExternalStore } from 'react';

export type DocumentThemeName = 'warm' | 'light' | 'dark';

// ThemeProvider writes the resolved theme to <html data-theme> (and the `dark` class).
// Reading it from the DOM keeps plugin views and `when` clauses working anywhere,
// with or without the provider in the tree.
function subscribeTheme(onChange: () => void): () => void {
  if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return () => {};
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class'] });
  return () => observer.disconnect();
}

export function readDocumentTheme(): DocumentThemeName {
  if (typeof document === 'undefined') return 'warm';
  const root = document.documentElement;
  const value = root.dataset.theme;
  if (value === 'warm' || value === 'dark' || value === 'light') return value;
  return root.classList.contains('dark') ? 'dark' : 'warm';
}

/** The theme currently applied to the page, kept current as the user switches it. */
export function useDocumentTheme(): DocumentThemeName {
  return useSyncExternalStore(subscribeTheme, readDocumentTheme, (): DocumentThemeName => 'warm');
}
