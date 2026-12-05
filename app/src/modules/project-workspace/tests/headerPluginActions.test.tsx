import assert from 'node:assert/strict';

import { fireEvent, render, waitFor, within } from '@testing-library/react';
import { beforeAll, test, vi } from 'vitest';

import { i18n } from '@/modules/i18n';
import { WorkspaceExperienceProvider } from '@/shared/context/WorkspaceExperienceContext';
import IntegratedWorkspaceHeader from '@/modules/project-workspace/IntegratedWorkspaceHeader';
import type * as PluginsModule from '@/modules/plugins';

const runs: string[] = [];
const actions = ['one', 'two', 'three', 'four'].map((id) => ({
  id,
  key: null,
  slot: 'header.action',
  order: 0,
  label: `Action ${id}`,
  icon: null,
  when: null,
  plugin: { name: 'demo' },
  run: () => { runs.push(id); },
}));

vi.mock('@/modules/plugins', async (importOriginal) => ({
  ...(await importOriginal<typeof PluginsModule>()),
  usePluginActions: () => actions,
}));

const renderHeader = (options: { mobile?: boolean; compact?: boolean } = {}) => render(
  <WorkspaceExperienceProvider>
    <IntegratedWorkspaceHeader
      project={null}
      session={null}
      mobile={options.mobile ?? false}
      compact={options.compact}
      inspectorOpen
      onMenu={() => {}}
      onInspectorToggle={() => {}}
      onTool={() => {}}
      onTasks={() => {}}
    />
  </WorkspaceExperienceProvider>,
);

beforeAll(async () => {
  await i18n.changeLanguage('en');
});

test('two plugin buttons sit beside the tools and the rest move into More', async () => {
  runs.length = 0;
  const view = renderHeader();
  assert.ok(view.getByRole('button', { name: 'Action one' }));
  assert.ok(view.getByRole('button', { name: 'Action two' }));
  assert.equal(view.queryByRole('button', { name: 'Action three' }), null);

  fireEvent.click(view.getByRole('button', { name: 'More actions' }));
  const menu = view.getByRole('menu');
  assert.equal(within(menu).queryByRole('menuitem', { name: 'Action one' }), null);
  fireEvent.click(within(menu).getByRole('menuitem', { name: 'Action four' }));
  assert.deepEqual(runs, ['four']);
  // Picking one closes the menu.
  await waitFor(() => assert.equal(view.queryByRole('menu'), null));
});

test('on a phone, and in the compact split header, every plugin button is in More', () => {
  for (const options of [{ mobile: true }, { compact: true }]) {
    const view = renderHeader(options);
    assert.equal(view.queryByRole('button', { name: 'Action one' }), null);
    fireEvent.click(view.getByRole('button', { name: 'More actions' }));
    const menu = view.getByRole('menu');
    for (const id of ['one', 'two', 'three', 'four']) assert.ok(within(menu).getByRole('menuitem', { name: `Action ${id}` }));
    view.unmount();
  }
});
