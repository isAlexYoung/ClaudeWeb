// __DISPLAY_NAME__: a ClaudeWeb plugin (plugin API v3) written in React.
// `npm run build` (or `npm run dev` to rebuild on save) writes dist/index.js, which
// ClaudeWeb imports. React and the @claudeweb/ui components are ClaudeWeb's own.

/** @typedef {import('@claudeweb/plugin-sdk').PluginHostApi} PluginHostApi */
/** @typedef {import('@claudeweb/plugin-sdk').PluginViewProps['inspector.section']} PanelProps */

import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Badge, Button } from '@claudeweb/ui';

const CLICKS_KEY = 'clicks';

/** @type {PluginHostApi | null} */
let host = null;
const cleanups = [];
/** One React root per place the view is mounted. */
const roots = new Map();

/** @param {{ props: PanelProps, api: PluginHostApi }} params */
function Panel({ props, api }) {
  // host.storage keeps small values in this browser; use host.storage.server
  // (permission storage:server) to share them across devices.
  const [clicks, setClicks] = useState(() => api.storage.get(CLICKS_KEY) ?? 0);
  const click = () => {
    const next = clicks + 1;
    api.storage.set(CLICKS_KEY, next);
    setClicks(next);
  };
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '6px 4px', fontSize: 13 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <strong>{props.project?.name ?? 'No project'}</strong>
        {props.session && <Badge variant="secondary">{props.session.title || props.session.id}</Badge>}
      </div>
      <Button size="sm" variant="outline" onClick={click}>Clicked {clicks} time{clicks === 1 ? '' : 's'}</Button>
    </div>
  );
}

function render(container, props) {
  const entry = roots.get(container);
  if (entry && host) entry.root.render(<Panel props={props} api={host} />);
}

/** @param {PluginHostApi} api */
export function activate(api) {
  host = api;
  cleanups.push(api.commands?.register('hello', () => {
    api.ui.notify(`Hello from __DISPLAY_NAME__${api.context.project ? ` in ${api.context.project.name}` : ''}`, 'success');
  }) ?? (() => {}));
  api.log?.('info', '__DISPLAY_NAME__ activated');
}

export function deactivate() {
  while (cleanups.length) cleanups.pop()();
  for (const { root } of roots.values()) root.unmount();
  roots.clear();
  host = null;
}

export const views = {
  panel: {
    /** @param {HTMLElement} container @param {PanelProps} props */
    mount(container, props) {
      roots.set(container, { root: createRoot(container) });
      render(container, props);
    },
    /** The project or conversation changed. @param {PanelProps} props @param {HTMLElement} container */
    update(props, container) {
      render(container, props);
    },
    /** @param {HTMLElement} container */
    unmount(container) {
      roots.get(container)?.root.unmount();
      roots.delete(container);
    },
  },
};
