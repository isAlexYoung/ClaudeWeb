import { fireEvent, render, waitFor } from '@testing-library/react';
import { expect, test, vi } from 'vitest';

import ViewedImages from '@/modules/chat/transcript/ViewedImages';
import { api } from '@/shared/api';
import type { ChatMessage } from '@/shared/types';

vi.mock('@/shared/api', () => ({ api: { readFileBlob: vi.fn() } }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (_: string, options: { count: number }) => options.count }) }));

test('show only successful image reads and open the exact image from a collapsed tool group', async () => {
  const read = (file: string, isError = false, toolName = 'Read'): ChatMessage => ({
    type: 'assistant', timestamp: 1, isToolUse: true, toolName,
    toolInput: JSON.stringify({ file_path: file }), toolResult: { content: 'result', isError },
  });
  const path = '/tmp/claude-1000/scratchpad/m5.jpg';
  const messages = [read(path), read(path), read('a.txt'), read('x.png', true), read('https://test.example/img.png'),
    read('not-an-image.jpg', false, 'Bash')];
  const open = vi.fn();
  const image = new Blob(['image'], { type: 'image/jpeg' });
  vi.mocked(api.readFileBlob).mockResolvedValue({ ok: true, blob: async () => image } as Response);
  const revoke = vi.fn();
  vi.stubGlobal('URL', { createObjectURL: () => 'blob:preview', revokeObjectURL: revoke });
  try {
    const view = render(<ViewedImages messages={messages} projectId="test" onOpen={open} />);
    await waitFor(() => expect(view.container.querySelector('img')?.getAttribute('src')).toBe('blob:preview'));
    expect(api.readFileBlob).toHaveBeenCalledTimes(1);
    expect(view.getAllByRole('button')).toHaveLength(1);
    fireEvent.click(view.getByRole('button', { name: 'm5.jpg' }));
    expect(open).toHaveBeenCalledWith(path);
    view.unmount();
    expect(revoke).toHaveBeenCalledWith('blob:preview');
  } finally {
    vi.unstubAllGlobals();
  }
});
