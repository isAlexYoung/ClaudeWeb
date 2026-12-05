// Desk pet: a small companion in the overlay layer that follows the conversation
// through `host.events` (agent-events-v2) and, when clicked, asks Claude for a word of
// encouragement with `host.claude.query` (needs `claude:query`). The `claude/` folder is a
// native Claude Code plugin (loaded with `claude:plugin`) that adds the /desk-pet:pet command.
// Plain ES module, no build step.

/** @typedef {import('@claudeweb/plugin-sdk').PluginHostApi} PluginHostApi */
/** @typedef {import('@claudeweb/plugin-sdk').PluginAgentEvent} PluginAgentEvent */

const FACES = { idle: '(-.-)zz', thinking: '(o.o)?', working: '(•̀ᴗ•́)و', oops: '(._.)', done: '(^o^)/', stopped: '(-_-)' };
const SETTLE_MS = 6000;

/**
 * The pet's mood after an event, or null to keep the current one. Pure, so it is easy to test.
 * @param {PluginAgentEvent} event
 * @returns {{ mood: keyof typeof FACES, tool?: string } | null}
 */
export function moodFor(event) {
  switch (event.type) {
    case 'run:started':
      return { mood: 'thinking' };
    case 'tool:started':
      return { mood: 'working', tool: event.toolName };
    case 'tool:finished':
      return event.isError ? { mood: 'oops', tool: event.toolName ?? 'A tool' } : { mood: 'thinking' };
    case 'run:finished':
      return { mood: event.outcome === 'completed' ? 'done' : event.outcome === 'cancelled' ? 'stopped' : 'oops', tool: 'The run' };
    default:
      return null;
  }
}

const pets = new WeakMap();

/** @param {PluginHostApi} host */
function render(state, host) {
  const t = (key, vars) => host.i18n?.t(key, vars) ?? key;
  state.face.textContent = FACES[state.mood];
  state.bubble.textContent = state.speech ?? t(`mood.${state.mood}`, { tool: state.tool ?? '' });
}

/**
 * @param {'background' | 'overlay'} slot
 * @param {HTMLElement} container
 * @param {PluginHostApi} host
 */
export function mountLayer(slot, container, host) {
  if (slot !== 'overlay') return;
  const t = (key, vars) => host.i18n?.t(key, vars) ?? key;
  const root = document.createElement('button');
  root.type = 'button';
  root.setAttribute('aria-label', t('label'));
  root.style.cssText = [
    'position:absolute', 'inset-inline-end:20px', 'bottom:88px', 'pointer-events:auto',
    'display:flex', 'flex-direction:column', 'align-items:center', 'gap:4px',
    'background:none', 'border:0', 'cursor:pointer', 'font:inherit',
  ].join(';');
  const bubble = document.createElement('span');
  bubble.style.cssText = [
    'max-width:220px', 'padding:4px 8px', 'border-radius:var(--radius)', 'font-size:12px',
    'background:hsl(var(--popover))', 'color:hsl(var(--popover-foreground))', 'border:1px solid hsl(var(--border))',
  ].join(';');
  const face = document.createElement('span');
  face.style.cssText = 'font-size:18px;color:hsl(var(--foreground));transition:transform .2s';
  root.append(bubble, face);
  container.append(root);

  const state = { mood: 'idle', tool: undefined, speech: null, face, bubble, root, timer: 0, stops: [] };
  pets.set(container, state);
  render(state, host);

  const settle = () => {
    clearTimeout(state.timer);
    state.timer = setTimeout(() => {
      state.mood = 'idle';
      state.speech = null;
      render(state, host);
    }, SETTLE_MS);
  };

  const onEvent = (event) => {
    // Only the conversation on screen, when there is one.
    const focused = host.context.session?.id;
    if (focused && event.sessionId !== focused) return;
    const next = moodFor(event);
    if (!next) return;
    state.mood = next.mood;
    state.tool = next.tool;
    state.speech = null;
    render(state, host);
    if (next.mood === 'done' || next.mood === 'oops' || next.mood === 'stopped') settle();
  };
  for (const type of ['run:started', 'run:finished', 'tool:started', 'tool:finished']) {
    state.stops.push(host.events.on(type, onEvent));
  }

  root.addEventListener('click', async () => {
    face.style.transform = 'scale(1.25)';
    setTimeout(() => { face.style.transform = ''; }, 200);
    if (!host.claude) {
      state.speech = t('cheer.fallback');
      render(state, host);
      settle();
      return;
    }
    state.speech = '…';
    render(state, host);
    try {
      const reply = await host.claude.query(t('cheer.prompt', { language: host.i18n?.language ?? 'en' }), {
        systemPrompt: 'You are a tiny desk pet. Answer with one short sentence and nothing else.',
        effort: 'low',
        signal: host.signal,
      });
      state.speech = reply.trim().slice(0, 200) || t('cheer.fallback');
    } catch (error) {
      host.log?.('warn', `claude.query failed: ${error.message}`);
      state.speech = t('cheer.fallback');
    }
    render(state, host);
    settle();
  });
}

/** @param {'background' | 'overlay'} _slot @param {HTMLElement} container */
export function unmountLayer(_slot, container) {
  const state = pets.get(container);
  if (!state) return;
  clearTimeout(state.timer);
  for (const stop of state.stops) stop();
  state.root.remove();
  pets.delete(container);
}
