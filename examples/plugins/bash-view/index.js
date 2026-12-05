// Bash view: shows Claude's Bash tool calls as a terminal card with a copy button,
// the exit state and collapsible output. Slot: `tool.view` with key "Bash".
//
// The command and its output are conversation content, so the host passes `input` and
// `result` only after the user grants "chat:read" in Settings > Extensions > Details.
// Until then this view explains what is missing; the user can also hide it there.

/** @typedef {import('@claudeweb/plugin-sdk').PluginHostApi} PluginHostApi */
/** @typedef {import('@claudeweb/plugin-sdk').PluginViewProps['tool.view']} ToolProps */
/** @typedef {import('@claudeweb/plugin-sdk').PluginView<'tool.view'>} ToolView */

const COLLAPSED_LINES = 12;

/** Tool results arrive as a string or as content blocks (`{ type: 'text', text }`). */
export function resultText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((block) => (block && typeof block.text === 'string' ? block.text : '')).join('\n');
  }
  return content == null ? '' : JSON.stringify(content, null, 2);
}

const STATUS_COLOURS = {
  running: 'hsl(var(--muted-foreground))',
  error: 'hsl(var(--destructive))',
  denied: 'hsl(var(--destructive))',
};

/** @param {HTMLElement} container @param {PluginHostApi} host */
function createCard(container, host) {
  const t = (key, vars) => host.i18n?.t(key, vars) ?? key;
  const card = document.createElement('div');
  card.dir = 'ltr'; // shell commands read left to right, also in Arabic or Persian interfaces
  card.style.cssText = [
    'margin:4px 0', 'border:1px solid hsl(var(--border))', 'border-radius:calc(var(--radius) - 2px)',
    'background:hsl(var(--muted) / .5)', 'font:12.5px/1.5 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace',
    'color:hsl(var(--foreground))', 'overflow:hidden',
  ].join(';');
  container.appendChild(card);
  let expanded = false;

  /** @param {ToolProps} props */
  function render(props) {
    card.replaceChildren();
    if (props.input === undefined && props.result === undefined) {
      const hint = document.createElement('div');
      hint.dir = host.i18n?.dir ?? 'ltr';
      hint.style.cssText = 'padding:8px 12px;font-family:system-ui,sans-serif;color:hsl(var(--muted-foreground))';
      hint.textContent = t('needsChatRead');
      card.appendChild(hint);
      return;
    }

    const input = props.input && typeof props.input === 'object' ? props.input : {};
    const command = typeof input.command === 'string' ? input.command : '';
    const header = document.createElement('div');
    header.style.cssText = 'display:flex;align-items:flex-start;gap:8px;padding:6px 10px';
    const prompt = document.createElement('code');
    prompt.style.cssText = 'flex:1;white-space:pre-wrap;word-break:break-word';
    prompt.textContent = `$ ${command}`;
    const status = document.createElement('span');
    status.style.cssText = `font-family:system-ui,sans-serif;font-size:11px;color:${STATUS_COLOURS[props.status] ?? 'hsl(var(--primary))'}`;
    status.textContent = t(`status.${props.status ?? 'running'}`);
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.textContent = t('copy');
    copy.style.cssText = 'all:unset;cursor:pointer;font-family:system-ui,sans-serif;font-size:11px;color:hsl(var(--muted-foreground))';
    copy.addEventListener('click', () => {
      void navigator.clipboard?.writeText(command).then(() => { copy.textContent = t('copied'); });
    });
    header.append(prompt, status, copy);
    card.appendChild(header);

    if (typeof input.description === 'string' && input.description) {
      const description = document.createElement('div');
      description.dir = 'auto';
      description.style.cssText = 'padding:0 10px 6px;font-family:system-ui,sans-serif;color:hsl(var(--muted-foreground))';
      description.textContent = input.description;
      card.appendChild(description);
    }

    if (props.mode !== 'result' || !props.result) return;
    const text = resultText(props.result.content).replace(/\s+$/, '');
    if (!text) return;
    const lines = text.split('\n');
    const output = document.createElement('pre');
    output.style.cssText = [
      'margin:0', 'padding:8px 10px', 'border-top:1px solid hsl(var(--border))', 'white-space:pre-wrap',
      'word-break:break-word', 'max-height:480px', 'overflow:auto',
      props.result.isError ? 'color:hsl(var(--destructive))' : '',
    ].join(';');
    output.textContent = expanded ? text : lines.slice(0, COLLAPSED_LINES).join('\n');
    card.appendChild(output);
    if (lines.length > COLLAPSED_LINES) {
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.style.cssText = 'all:unset;cursor:pointer;display:block;padding:4px 10px 6px;font-family:system-ui,sans-serif;font-size:11px;color:hsl(var(--primary))';
      toggle.textContent = expanded ? t('collapse') : t('expand', { count: lines.length - COLLAPSED_LINES });
      toggle.addEventListener('click', () => { expanded = !expanded; render(props); });
      card.appendChild(toggle);
    }
  }

  return { render, destroy: () => card.remove() };
}

/** One view object serves every Bash call in the conversation; cards are kept per container. */
const cards = new WeakMap();

/** @type {ToolView} */
const bash = {
  mount(container, props, host) {
    const card = createCard(container, host);
    cards.set(container, card);
    card.render(props);
  },
  update(props, container) {
    cards.get(container)?.render(props);
  },
  unmount(container) {
    cards.get(container)?.destroy();
    cards.delete(container);
  },
};

export const views = { bash };
