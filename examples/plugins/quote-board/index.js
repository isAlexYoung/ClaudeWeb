// Quote board: uses a service another plugin provides. `dependencies` in the manifest
// tells ClaudeWeb that it needs quote-service ^1.1.0 (Discover offers to install it;
// the extension card warns while it is missing). In the page the service is looked up
// by name; it can appear and disappear at any time, so the view follows both.

/** @typedef {import('@claudeweb/plugin-sdk').PluginHostApi} PluginHostApi */
/** @typedef {import('@claudeweb/plugin-sdk').PluginView<'inspector.section'>} SectionView */
/** @typedef {{ random(): Promise<{ text: string, author: string }> }} QuotesService */

/** @type {PluginHostApi | null} */
let host = null;
/** @type {QuotesService | null} */
let quotes = null;
const sections = new Map();

/** One line for a quote. */
export function formatQuote(quote) {
  return quote && quote.text ? `“${quote.text}” — ${quote.author || 'unknown'}` : '';
}

function renderAll() {
  for (const render of sections.values()) void render();
}

/** @param {PluginHostApi} api */
export function activate(api) {
  host = api;
  // Both listeners end by themselves when this plugin stops.
  api.services?.onAvailable('quotes', (service) => { quotes = service; renderAll(); });
  api.services?.onUnavailable('quotes', () => { quotes = null; renderAll(); });
}

export function deactivate() {
  host = null;
  quotes = null;
  sections.clear();
}

/** @type {SectionView} */
const board = {
  mount(container) {
    const root = document.createElement('div');
    root.style.cssText = 'display:flex;flex-direction:column;gap:8px;padding:6px 4px;font:13px/1.5 system-ui,sans-serif';
    container.appendChild(root);
    const render = async () => {
      if (!quotes) {
        const waiting = document.createElement('div');
        waiting.style.color = 'hsl(var(--muted-foreground))';
        waiting.textContent = host?.services ? 'Turn on the Quote service plugin to see quotes.' : 'This ClaudeWeb has no plugin services.';
        root.replaceChildren(waiting);
        return;
      }
      let text;
      try {
        text = formatQuote(await quotes.random());
      } catch (error) {
        text = `Could not get a quote: ${error.message}`;
      }
      const quote = document.createElement('blockquote');
      quote.style.cssText = 'margin:0;font-style:italic';
      quote.textContent = text;
      const again = document.createElement('button');
      again.type = 'button';
      again.textContent = 'Another one';
      again.style.cssText = 'align-self:flex-start;padding:2px 10px;border:1px solid hsl(var(--border));border-radius:calc(var(--radius) - 4px);background:transparent;color:inherit;font:inherit;cursor:pointer';
      again.addEventListener('click', () => void render());
      root.replaceChildren(quote, again);
    };
    sections.set(container, render);
    void render();
  },
  unmount(container) {
    sections.delete(container);
    container.replaceChildren();
  },
};

export const views = { board };
