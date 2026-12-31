import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import ViewedImages from '@/modules/chat/transcript/ViewedImages';
import { groupTranscriptRows, isImageRow, isToolGroupItem } from '@/modules/chat/utils/toolGrouping';
import { api } from '@/shared/api';
import { resetSessionCaches } from '@/shared/sessionCache';
import type { ChatMessage } from '@/shared/types';

vi.mock('@/shared/api', () => ({ api: { readFileBlob: vi.fn() } }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (_: string, options: { count: number }) => String(options.count) }) }));

const path = '/tmp/claude-1000/scratchpad/m5.jpg';
const image = new Blob(['image'], { type: 'image/jpeg' });
const success = { ok: true, blob: async () => image } as Response;
const revoke = vi.fn();
const read = (file: string, isError = false, toolName = 'Read'): ChatMessage => ({
  type: 'assistant', timestamp: 1, isToolUse: true, toolName,
  toolInput: JSON.stringify({ file_path: file }), toolResult: { content: 'result', isError },
});

beforeEach(() => {
  vi.mocked(api.readFileBlob).mockReset().mockResolvedValue(success);
  vi.stubGlobal('URL', { createObjectURL: () => 'blob:preview', revokeObjectURL: revoke });
});
afterEach(() => {
  cleanup();
  resetSessionCaches();
  vi.unstubAllGlobals();
});

test('successful reads split tool counts in order without losing errors, prose or source anchors', () => {
  const text: ChatMessage = { type: 'assistant', timestamp: 1, content: 'Review' };
  const messages = [read('a.txt'), read(path), read(path), read('plot.PNG'),
    read('x.png', true), read('https://test.example/img.png'), read('command.jpg', false, 'Bash'),
    text, read(path), { ...read('pending.png'), toolResult: null }];
  const rows = groupTranscriptRows(messages, true, true);
  expect(rows.map(row => isImageRow(row) ? row.imagePaths : isToolGroupItem(row) ? row.toolCount : row.content))
    .toEqual([1, [path, 'plot.PNG'], 3, 'Review', [path], 1]);
  expect(rows.flatMap(row => isImageRow(row) || isToolGroupItem(row) ? row.messages : [row])).toEqual(messages);
  expect(groupTranscriptRows(messages, true, false).some(isImageRow)).toBe(false);
  expect(groupTranscriptRows([{ ...text, subagentActivity: [{ ...read(path), timestamp: '1', kind: 'tool' }] }], true, true))
    .toMatchObject([text, { imagePaths: [path] }]);
});

test('fold, scroll away, reopen and view the same snapshot without reloading, clear on sign-out', async () => {
  const open = vi.fn();
  const strip = <ViewedImages paths={[path]} readKey="one" projectId="test" onOpen={open} />;
  const view = render(strip);
  const loaded = () => waitFor(() => expect(view.container.querySelector('img')?.getAttribute('src')).toBe('blob:preview'));
  await loaded();
  fireEvent.click(view.getByRole('button', { name: 'm5.jpg' }));
  expect(open).toHaveBeenCalledWith(path, null, null, 'editor', image);
  fireEvent.click(view.getByRole('button', { name: '1' }));
  expect(view.container.querySelector('img')).toBeNull();
  fireEvent.click(view.getByRole('button', { name: '1' }));
  await loaded();
  view.rerender(<div />);
  expect(revoke).toHaveBeenCalledWith('blob:preview');
  view.rerender(strip);
  await loaded();
  expect(api.readFileBlob).toHaveBeenCalledTimes(1);
  resetSessionCaches();
  view.rerender(<div />);
  view.rerender(strip);
  await loaded();
  expect(api.readFileBlob).toHaveBeenCalledTimes(2);
  view.rerender(<ViewedImages paths={[path]} readKey="two" projectId="test" />);
  await loaded();
  view.rerender(<ViewedImages paths={[path]} readKey="two" projectId="different" />);
  await loaded();
  expect(api.readFileBlob).toHaveBeenCalledTimes(4);
});

test('share in-flight requests, retry transient and decode failures without caching broken bytes', async () => {
  vi.mocked(api.readFileBlob).mockResolvedValueOnce({ ok: false, status: 503 } as Response);
  const strip = <ViewedImages paths={[path]} readKey="one" projectId="test" />;
  const view = render(strip);
  view.rerender(<div />);
  view.rerender(strip);
  await waitFor(() => expect(view.container.querySelector('img')).toBeTruthy(), { timeout: 2000 });
  expect(api.readFileBlob).toHaveBeenCalledTimes(2);
  fireEvent.error(view.container.querySelector('img')!);
  await waitFor(() => expect(view.container.querySelector('img')).toBeTruthy());
  expect(api.readFileBlob).toHaveBeenCalledTimes(3);
  fireEvent.error(view.container.querySelector('img')!);
  fireEvent.click(view.getByText('m5.jpg'));
  await waitFor(() => expect(view.container.querySelector('img')).toBeTruthy());
  expect(api.readFileBlob).toHaveBeenCalledTimes(4);
});
