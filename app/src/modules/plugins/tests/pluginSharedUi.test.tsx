import { afterEach, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';

import { installPluginSharedRuntime } from '@/modules/plugins/sharedRuntime';
import { ICON_NAMES } from '@/modules/plugins/sharedIcons';
import { EmptyState, Icon, Select, Slider, Switch, Tabs, TabsContent, TabsList, TabsTrigger } from '@/modules/plugins/sharedUi';

afterEach(() => document.body.replaceChildren());

it('publishes the shared-ui-v2 components to plugins next to the first set', () => {
  installPluginSharedRuntime();
  const ui = (window as unknown as { __CLAUDEWEB_SHARED__: { ui: Record<string, unknown> } }).__CLAUDEWEB_SHARED__.ui;
  for (const name of ['Button', 'Switch', 'Select', 'Slider', 'Tabs', 'TabsList', 'TabsTrigger', 'TabsContent', 'EmptyState', 'Icon', 'ICON_NAMES']) {
    expect(ui[name], name).toBeTruthy();
  }
});

it('Switch, Select and Slider report the new value', () => {
  function Form() {
    const [on, setOn] = useState(false);
    const [mode, setMode] = useState('a');
    const [level, setLevel] = useState(3);
    return (
      <>
        <Switch checked={on} onCheckedChange={setOn} aria-label="Sound" />
        <Select aria-label="Mode" value={mode} onValueChange={setMode} options={[{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }]} />
        <Slider aria-label="Level" value={level} max={10} onValueChange={setLevel} />
        <output>{`${on}/${mode}/${level}`}</output>
      </>
    );
  }
  render(<Form />);
  const toggle = screen.getByRole('switch', { name: 'Sound' });
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  fireEvent.click(toggle);
  expect(toggle.getAttribute('aria-checked')).toBe('true');
  fireEvent.change(screen.getByRole('combobox', { name: 'Mode' }), { target: { value: 'b' } });
  fireEvent.change(screen.getByRole('slider', { name: 'Level' }), { target: { value: '7' } });
  expect(screen.getByText('true/b/7')).toBeTruthy();
});

it('Tabs show one panel at a time and arrow keys move between tabs', () => {
  render(
    <Tabs defaultValue="one">
      <TabsList>
        <TabsTrigger value="one">One</TabsTrigger>
        <TabsTrigger value="two">Two</TabsTrigger>
      </TabsList>
      <TabsContent value="one">First panel</TabsContent>
      <TabsContent value="two">Second panel</TabsContent>
    </Tabs>,
  );
  expect(screen.getByRole('tabpanel').textContent).toBe('First panel');
  const one = screen.getByRole('tab', { name: 'One' });
  one.focus();
  fireEvent.keyDown(one, { key: 'ArrowRight' });
  expect(screen.getByRole('tab', { name: 'Two' }).getAttribute('aria-selected')).toBe('true');
  expect(screen.getByRole('tabpanel').textContent).toBe('Second panel');
  expect(screen.getByRole('tabpanel').getAttribute('aria-labelledby')).toBe(screen.getByRole('tab', { name: 'Two' }).id);
});

it('EmptyState and Icon draw named icons, with the puzzle piece for unknown names', () => {
  expect(ICON_NAMES).toContain('Star');
  render(
    <>
      <EmptyState icon="Star" title="No notes yet" description="Notes appear here." action={<button type="button">Add</button>} />
      <Icon name="no-such-icon" label="Fallback" />
    </>,
  );
  expect(screen.getByText('No notes yet')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Add' })).toBeTruthy();
  expect(screen.getByRole('img', { name: 'Fallback' })).toBeTruthy();
});
