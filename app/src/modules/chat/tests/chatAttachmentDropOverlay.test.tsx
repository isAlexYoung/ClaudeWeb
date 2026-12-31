import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useDropzone } from 'react-dropzone';
import { expect, test, vi } from 'vitest';

import ChatAttachmentDropOverlay from '@/modules/chat/composer/ChatAttachmentDropOverlay';
import { i18n } from '@/modules/i18n';

function DropWorkspace({ attach }: { attach: (files: File[]) => void }) {
  const { getRootProps } = useDropzone({ onDropAccepted: attach, preventDropOnDocument: false });
  return (
    <>
      <aside>Sidebar</aside>
      <ChatAttachmentDropOverlay getRootProps={getRootProps} onEarlyDrop={attach} />
    </>
  );
}

test('an open report form can receive materials without the chat overlay stealing the drop', async () => {
  await i18n.changeLanguage('en');
  const attach = vi.fn();
  const receive = vi.fn();
  render(<><DropWorkspace attach={attach} />
    <div data-own-file-drop="true" onDrop={event => { event.preventDefault(); receive(); }}>Report</div>
  </>);
  const dataTransfer = { types: ['Files'], files: [new File(['paper'], 'source.md')] };
  fireEvent.dragEnter(screen.getByText('Sidebar'), { dataTransfer });
  expect(screen.queryByText('Drop files to attach')).toBeNull();
  fireEvent.drop(screen.getByText('Report'), { dataTransfer });
  expect(receive).toHaveBeenCalledOnce();
  expect(attach).not.toHaveBeenCalled();
});

test('a file drag from outside the composer shows a viewport-wide drop target and attaches once', async () => {
  await i18n.changeLanguage('en');
  const attach = vi.fn();
  render(<DropWorkspace attach={attach} />);
  const file = new File(['hello'], 'notes.txt', { type: 'text/plain' });
  const dataTransfer = { types: ['Files'], files: [file] };

  fireEvent.dragEnter(screen.getByText('Sidebar'), { dataTransfer });
  const prompt = screen.getByText('Drop files to attach');
  const overlay = prompt.closest('.fixed');
  expect(overlay?.parentNode).toBe(document.body);
  expect(overlay?.classList.contains('backdrop-blur-sm')).toBe(true);
  fireEvent.drop(overlay!, { dataTransfer });

  await waitFor(() => expect(attach).toHaveBeenCalledTimes(1));
  expect(attach.mock.calls[0][0]).toEqual([file]);
  expect(screen.queryByText('Drop files to attach')).toBeNull();
});

test('moving into the file tree hands the drop to that pane, leaving the rest of chat available', async () => {
  await i18n.changeLanguage('en');
  const attach = vi.fn();
  render(<><DropWorkspace attach={attach} /><div data-local-file-drop="true"><span>Folder</span></div></>);
  const dataTransfer = { types: ['Files'], files: [new File(['data'], 'table.csv')] };
  fireEvent.dragEnter(screen.getByText('Sidebar'), { dataTransfer });
  expect(screen.getByText('Drop files to attach')).toBeTruthy();
  fireEvent.dragOver(screen.getByText('Folder'), { dataTransfer });
  expect(screen.queryByText('Drop files to attach')).toBeNull();
  fireEvent.drop(screen.getByText('Folder'), { dataTransfer });
  expect(attach).not.toHaveBeenCalled();
  fireEvent.drop(screen.getByText('Sidebar'), { dataTransfer });
  expect(attach).toHaveBeenCalledOnce();
});

test('text drags pass through and a modal keeps its own file drop', async () => {
  await i18n.changeLanguage('en');
  const attach = vi.fn();
  render(<DropWorkspace attach={attach} />);
  fireEvent.dragEnter(screen.getByText('Sidebar'), { dataTransfer: { types: ['text/plain'], files: [] } });
  expect(screen.queryByText('Drop files to attach')).toBeNull();

  render(<div role="dialog" aria-modal="true">Upload files</div>);
  const dataTransfer = { types: ['Files'], files: [new File(['hello'], 'notes.txt')] };
  fireEvent.dragEnter(screen.getByRole('dialog'), { dataTransfer });
  fireEvent.drop(screen.getByRole('dialog'), { dataTransfer });
  expect(screen.queryByText('Drop files to attach')).toBeNull();
  expect(attach).not.toHaveBeenCalled();
});
