// CSV table: renders ```csv and ```tsv code blocks in replies as a sortable table.
// Plain ES module, no build step. Slot: `markdown.fence` (one view per fence language).
// While the plugin loads, or if it fails, ClaudeWeb keeps showing the ordinary code block.

/** @typedef {import('@claudeweb/plugin-sdk').PluginHostApi} PluginHostApi */
/** @typedef {import('@claudeweb/plugin-sdk').PluginView<'markdown.fence'>} FenceView */
/** @typedef {import('@claudeweb/plugin-sdk').PluginViewProps['markdown.fence']} FenceProps */

const MAX_ROWS = 500;

/** RFC 4180 style parser: quoted fields, doubled quotes, newlines inside quotes. */
export function parseDelimited(text, delimiter) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') { field += '"'; index++; }
      else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"' && field === '') {
      quoted = true;
    } else if (char === delimiter) {
      row.push(field); field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[index + 1] === '\n') index++;
      row.push(field); field = '';
      if (row.some((cell) => cell !== '')) rows.push(row);
      row = [];
    } else {
      field += char;
    }
  }
  row.push(field);
  if (row.some((cell) => cell !== '')) rows.push(row);
  return rows;
}

function compare(a, b) {
  const x = Number(a);
  const y = Number(b);
  if (a.trim() !== '' && b.trim() !== '' && Number.isFinite(x) && Number.isFinite(y)) return x - y;
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

/**
 * One table per mounted code block. Colours come from the host's design tokens
 * (`hsl(var(--border))` ...), so the table follows light, dark and plugin themes.
 * @param {HTMLElement} container @param {string} delimiter @param {PluginHostApi} host
 */
function createTable(container, delimiter, host) {
  const t = (key, vars) => host.i18n?.t(key, vars) ?? key;
  const root = document.createElement('div');
  root.style.cssText = [
    'margin:8px 0', 'overflow:auto', 'max-height:420px', 'border:1px solid hsl(var(--border))',
    'border-radius:calc(var(--radius) - 2px)', 'font:13px/1.45 system-ui,sans-serif', 'color:hsl(var(--foreground))',
  ].join(';');
  container.appendChild(root);

  let sort = { column: -1, descending: false };
  /** @type {FenceProps | null} */
  let current = null;

  function render() {
    if (!current) return;
    const rows = parseDelimited(current.code, delimiter);
    root.replaceChildren();
    if (rows.length === 0) {
      root.style.padding = '8px 12px';
      root.textContent = t('empty');
      return;
    }
    root.style.padding = '0';
    const [header, ...body] = rows;
    if (sort.column >= 0) {
      body.sort((a, b) => compare(a[sort.column] ?? '', b[sort.column] ?? '') * (sort.descending ? -1 : 1));
    }
    const table = document.createElement('table');
    table.style.cssText = 'border-collapse:collapse;width:100%';
    const head = table.createTHead().insertRow();
    header.forEach((label, column) => {
      const cell = document.createElement('th');
      cell.scope = 'col';
      cell.style.cssText = 'position:sticky;top:0;background:hsl(var(--muted));text-align:start;padding:6px 10px;border-bottom:1px solid hsl(var(--border));white-space:nowrap';
      const button = document.createElement('button');
      button.type = 'button';
      button.style.cssText = 'all:unset;cursor:pointer;font-weight:600';
      button.textContent = label + (sort.column === column ? (sort.descending ? ' ↓' : ' ↑') : '');
      button.title = t('sortBy', { column: label });
      button.addEventListener('click', () => {
        sort = { column, descending: sort.column === column ? !sort.descending : false };
        render();
      });
      cell.appendChild(button);
      head.appendChild(cell);
    });
    const tbody = table.createTBody();
    for (const values of body.slice(0, MAX_ROWS)) {
      const tr = tbody.insertRow();
      header.forEach((_, column) => {
        const td = tr.insertCell();
        td.textContent = values[column] ?? '';
        td.style.cssText = 'padding:4px 10px;border-top:1px solid hsl(var(--border));vertical-align:top';
      });
    }
    root.appendChild(table);
    const note = document.createElement('div');
    note.style.cssText = 'padding:4px 10px;color:hsl(var(--muted-foreground));font-size:12px';
    note.textContent = body.length > MAX_ROWS
      ? t('truncated', { shown: MAX_ROWS, total: body.length })
      : t('rows', { count: body.length }) + (current.isStreaming ? ` · ${t('streaming')}` : '');
    root.appendChild(note);
  }

  return {
    /** @param {FenceProps} props */
    update(props) {
      current = props;
      render();
    },
    destroy() {
      root.remove();
    },
  };
}

/**
 * One view object serves every code block of its language, so each mount's table is
 * kept by container.
 * @param {string} delimiter @returns {FenceView}
 */
function fenceView(delimiter) {
  const tables = new WeakMap();
  return {
    mount(container, props, host) {
      const table = createTable(container, delimiter, host);
      tables.set(container, table);
      table.update(props);
    },
    // Called as the block streams in; re-render in place instead of remounting.
    update(props, container) {
      tables.get(container)?.update(props);
    },
    unmount(container) {
      tables.get(container)?.destroy();
      tables.delete(container);
    },
  };
}

export const views = {
  csv: fenceView(','),
  tsv: fenceView('\t'),
};
