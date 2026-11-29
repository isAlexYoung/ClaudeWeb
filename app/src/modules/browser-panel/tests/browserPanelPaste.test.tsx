import assert from 'node:assert/strict';

import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, test, vi } from 'vitest';

import { BrowserPanel } from '@/modules/browser-panel';
import { bindBrowserClipboard } from '@/modules/browser-panel/browserClipboard';

const harness = vi.hoisted(() => ({
  api: { available: vi.fn(), status: vi.fn(), end: vi.fn(), text: vi.fn(), readImage: vi.fn(), writeImage: vi.fn() },
  keys: [] as Array<[number, string, boolean | undefined]>,
  // One function for every render, as react-i18next gives: the panel's clipboard effect depends on it.
  t: (key: string, options?: { count?: number }) => (options?.count === undefined ? key : `${key}:${options.count}`),
}));
vi.mock('@/shared/api', async (importOriginal) => ({
  ...await importOriginal<object>(),
  api: { browser: harness.api },
  graphicalSocketUrl: () => 'ws://example.test/browser',
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: harness.t }) }));
// The panel loads noVNC from the public folder; a stand-in that connects at once.
vi.mock('/novnc/core/rfb.js', () => ({
  boundedDesktopSize: (width: number, height: number) => ({ width, height }),
  default: class {
    scaleViewport = false; resizeSession = false; resizeLimits = { width: 0, height: 0 }; qualityLevel = 0; compressionLevel = 0;
    private listeners = new Map<string, Array<() => void>>();
    constructor() { setTimeout(() => { this.fire('connect'); this.fire('firstframe'); }, 0); }
    addEventListener(name: string, callback: () => void) { this.listeners.set(name, [...(this.listeners.get(name) ?? []), callback]); }
    fire(name: string) { for (const callback of this.listeners.get(name) ?? []) callback(); }
    focus() {}
    disconnect() {}
    sendKey(keysym: number, code: string, down?: boolean) { harness.keys.push([keysym, code, down]); }
  },
}));

const json = (body: unknown) => ({ ok: true, status: 200, json: async () => body, headers: new Headers() });

afterEach(() => { harness.keys.length = 0; vi.clearAllMocks(); });

test('a Ctrl+V that never delivers a paste says so, instead of blaming a copy permission', () => {
  vi.useFakeTimers();
  try {
    const listeners = new Map<string, (event: Record<string, unknown>) => void>();
    const target = { addEventListener: (type: string, handler: (event: Record<string, unknown>) => void) => listeners.set(type, handler), removeEventListener: () => {}, querySelector: () => null, contains: () => false };
    const proxy = { value: '', focus: vi.fn(), addEventListener: () => {}, removeEventListener: () => {} };
    const error = vi.fn();
    const unbind = bindBrowserClipboard({ host: target as unknown as HTMLElement, proxy: proxy as unknown as HTMLTextAreaElement, rfb: { focus: vi.fn(), sendKey: vi.fn() }, copy: vi.fn(), paste: vi.fn(), error });
    listeners.get('keydown')!({ isTrusted: true, key: 'v', code: 'KeyV', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, repeat: false, preventDefault: () => {}, stopImmediatePropagation: () => {} });
    vi.advanceTimersByTime(1600);
    assert.equal((error.mock.calls[0]?.[0] as Error | undefined)?.message, 'PASTE_TIMEOUT');
    unbind();
  } finally { vi.useRealTimers(); }
});

test('Paste text sends what was pasted into its box to the remote browser and presses Ctrl+V there', async () => {
  harness.api.available.mockResolvedValue(json({ available: true }));
  harness.api.status.mockResolvedValue(json({ state: 'open' }));
  harness.api.text.mockResolvedValue(json({ code: 'OK' }));
  harness.api.end.mockResolvedValue(json({ ok: true }));
  const view = render(<BrowserPanel visible />);
  await waitFor(() => assert.equal(view.getByTestId('browser-panel').dataset.status, 'open'));

  fireEvent.click(view.getByTestId('browser-paste-button'));
  const box = view.getByTestId('browser-paste-box');
  const field = box.querySelector('textarea') as HTMLTextAreaElement;
  fireEvent.change(field, { target: { value: 'https://claude.ai/oauth/authorize?code=1' } });
  fireEvent.click(view.getByRole('button', { name: 'workspace.browser.pasteSend' }));

  await waitFor(() => assert.equal(harness.keys.length, 3));
  const request = harness.api.text.mock.calls[0][0] as { op: string; text: string };
  assert.equal(request.op, 'write');
  assert.equal(request.text, 'https://claude.ai/oauth/authorize?code=1');
  assert.deepEqual(harness.keys, [[0xffe3, 'ControlLeft', true], [0x76, 'KeyV', undefined], [0xffe3, 'ControlLeft', false]]);
  assert.equal(view.queryByTestId('browser-paste-box'), null);
  assert.equal(view.getByRole('status').textContent, 'workspace.browser.pasted:40');
  act(() => view.unmount());
});
