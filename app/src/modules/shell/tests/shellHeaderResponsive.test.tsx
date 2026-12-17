import assert from 'node:assert/strict';

import { act, render } from '@testing-library/react';
import { test, vi } from 'vitest';

import ShellHeader from '@/modules/shell/ShellHeader';

const baseProps = {
  isConnected: true,
  isInitialized: true,
  isRestarting: false,
  hasSession: true,
  sessionDisplayNameShort: '深色模式字体配色预览',
  onDisconnect: () => {},
  onRestart: () => {},
  statusNewSessionText: 'New session',
  statusInitializingText: 'Initializing',
  statusRestartingText: 'Restarting',
  showThemeRestartHint: false,
  themeRestartHintText: '',
  disconnectLabel: 'Disconnect',
  disconnectTitle: 'Disconnect',
  restartLabel: 'Restart',
  restartTitle: 'Restart',
  disableRestart: false,
  showBypassToggle: true,
  bypassEnabled: false,
  onToggleBypass: () => {},
  bypassLabel: 'Bypass',
  bypassTitle: 'Bypass',
};

test('ShellHeader hides Bypass/Disconnect/Restart with an animated exit when narrow and reveals them when wide', () => {
  const callbacks: ResizeObserverCallback[] = [];
  const originalRO = globalThis.ResizeObserver;
  class FakeResizeObserver {
    constructor(callback: ResizeObserverCallback) { callbacks.push(callback); }
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, value: FakeResizeObserver });
  vi.useFakeTimers();

  try {
    const view = render(<ShellHeader {...baseProps} />);
    assert.ok(view.getByRole('button', { name: 'Bypass' }));
    assert.ok(view.getByRole('button', { name: 'Disconnect' }));
    assert.ok(view.getByRole('button', { name: 'Restart' }));

    // Narrow below 430px: actions enter closed state for the ease-in-out exit, then unmount cleanly.
    act(() => {
      for (const cb of callbacks) cb([{ contentRect: { width: 320 } } as ResizeObserverEntry], {} as ResizeObserver);
    });
    const actionsEl = view.container.querySelector<HTMLElement>('.shell-header-actions');
    assert.ok(actionsEl, 'actions stay mounted during exit animation');
    assert.equal(actionsEl?.dataset.motionState, 'closed');

    act(() => { vi.advanceTimersByTime(360); });
    assert.equal(view.container.querySelector('.shell-header-actions'), null, 'actions unmount after exit animation');
    assert.ok(view.getByText('(深色模式字体配色预览...)'), 'session status remains visible');

    // Widen back to >= 430px: actions re-enter smoothly with data-actions-entering.
    act(() => {
      for (const cb of callbacks) cb([{ contentRect: { width: 500 } } as ResizeObserverEntry], {} as ResizeObserver);
    });
    assert.equal((view.container.firstElementChild as HTMLElement).dataset.actionsEntering, 'true');
    assert.equal(view.container.querySelector<HTMLElement>('.shell-header-actions')?.dataset.motionState, 'open');
    assert.ok(view.getByRole('button', { name: 'Bypass' }));
    assert.ok(view.getByRole('button', { name: 'Disconnect' }));
    assert.ok(view.getByRole('button', { name: 'Restart' }));
    view.unmount();
  } finally {
    vi.useRealTimers();
    if (originalRO) Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, value: originalRO });
    else Reflect.deleteProperty(globalThis, 'ResizeObserver');
  }
});
