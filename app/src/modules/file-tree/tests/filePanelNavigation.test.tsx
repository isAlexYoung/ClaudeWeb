import assert from 'node:assert/strict';

import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { beforeAll, test, vi } from 'vitest';

import { i18n } from '@/modules/i18n';
import FileTree from '@/modules/file-tree/FileTree';
import type { Project } from '@/shared/types';

const harness = vi.hoisted(() => ({ browse: vi.fn() }));
vi.mock('@/shared/api', () => ({ api: { browseProjectFiles: harness.browse } }));
beforeAll(async () => { await i18n.changeLanguage('zh-CN'); });

test('the file panel browses parents and sibling folders without changing the conversation project', async () => {
  const project: Project = { projectId: 'p1', displayName: 'Project', path: '/home/user/project', fullPath: '/home/user/project' };
  harness.browse.mockImplementation(async (_id: string, requested?: string) => {
    const path = requested || project.path;
    return { ok: true, json: async () => ({ path, projectPath: project.path, parentPath: path === '/home/user' ? null : '/home/user',
      readOnly: false, files: path === '/home/user'
        // Above the project the server lists one level: folders arrive without `children`.
        ? [{ name: 'neighbor', path: '/home/user/neighbor', type: 'directory' }]
        : [{ name: path === project.path ? 'CLAUDE.md' : 'sibling.txt', path: `${path}/file.txt`, type: 'file' }],
    }) };
  });
  const view = render(<FileTree selectedProject={project} />);
  await view.findByText('CLAUDE.md');
  assert.ok(view.getByRole('button', { name: '上传文件（每个文件最大 200MB）' }));
  assert.ok(view.getByRole('button', { name: '折叠全部已展开文件夹' }));
  fireEvent.click(view.getByRole('button', { name: '返回上一级文件夹' }));
  await view.findByText('neighbor');
  assert.equal((view.getByRole('button', { name: '返回上一级文件夹' }) as HTMLButtonElement).disabled, true);
  assert.ok(view.getByRole('button', { name: '新建文件 (Cmd+N)' }));
  // Opening a folder above the project expands it in place, loading its contents on demand.
  fireEvent.click(view.getByText('neighbor'));
  await view.findByText('sibling.txt');
  assert.ok(view.getByText('neighbor'));
  assert.ok(view.getByTitle('/home/user'));
  assert.deepEqual(harness.browse.mock.calls.at(-1)?.slice(0, 2), ['p1', '/home/user/neighbor']);
  fireEvent.click(view.getByText('neighbor'));
  await waitFor(() => assert.equal(view.queryByText('sibling.txt'), null));
  fireEvent.click(view.getByRole('button', { name: '返回项目目录' }));
  await view.findByText('CLAUDE.md');
  await waitFor(() => assert.equal(view.queryByRole('button', { name: '返回项目目录' }), null));
  assert.equal(project.path, '/home/user/project');
  assert.ok(harness.browse.mock.calls.every((args: unknown[]) => args[0] === 'p1'));
});

test('a folder whose contents cannot be read closes again and says so', async () => {
  const project: Project = { projectId: 'p2', displayName: 'Project', path: '/home/user/project', fullPath: '/home/user/project' };
  harness.browse.mockReset();
  harness.browse.mockImplementation(async (_id: string, requested?: string) => requested === '/home/user/locked'
    ? { ok: false, status: 403, json: async () => ({}) }
    : { ok: true, json: async () => ({ path: '/home/user', projectPath: project.path, parentPath: null, readOnly: false,
      files: [{ name: 'locked', path: '/home/user/locked', type: 'directory' }] }) });
  const view = render(<FileTree selectedProject={project} />);
  fireEvent.click(await view.findByText('locked'));
  await view.findByText('无法打开“locked”');
  await waitFor(() => assert.equal(view.container.querySelector('.animate-spin'), null));
});

test('detailed and compact file views omit permissions while keeping name, size, and modified time', async () => {
  const project: Project = { projectId: 'p3', displayName: 'Project', path: '/home/user/project', fullPath: '/home/user/project' };
  harness.browse.mockReset();
  harness.browse.mockResolvedValue({
    ok: true,
    json: async () => ({
      path: project.path,
      projectPath: project.path,
      parentPath: '/home/user',
      readOnly: false,
      files: [
        { name: 'src', path: `${project.path}/src`, type: 'directory', permissionsRwx: 'rwxr-xr-x', modified: '2026-12-16T08:00:00Z' },
        { name: 'notes.md', path: `${project.path}/notes.md`, type: 'file', size: 2048, permissionsRwx: 'rw-r--r--', modified: '2026-12-16T08:00:00Z' },
      ],
    }),
  });
  const view = render(<FileTree selectedProject={project} />);
  await view.findByText('notes.md');

  // Detailed view: shows Name / Size / Modified headers and values, never Permissions.
  fireEvent.click(view.getByRole('button', { name: '详细视图' }));
  assert.ok(view.getByText('名称'));
  assert.ok(view.getByText('大小'));
  assert.ok(view.getByText('修改时间'));
  assert.equal(view.queryByText('权限'), null);
  assert.equal(view.queryByText('rwxr-xr-x'), null);
  assert.equal(view.queryByText('rw-r--r--'), null);
  assert.ok(view.getByText('2 KB'));

  // Compact view: shows file size, never permissions.
  fireEvent.click(view.getByRole('button', { name: '紧凑视图' }));
  assert.ok(view.getByText('2 KB'));
  assert.equal(view.queryByText('rw-r--r--'), null);
  view.unmount();
});

test('onBack replaces the duplicate Files title with a back arrow, narrow mode hides size and modified time, and activeFilePath highlights the open file', async () => {
  const project: Project = { projectId: 'p4', displayName: 'Project', path: '/home/user/project', fullPath: '/home/user/project' };
  const onBack = vi.fn();
  harness.browse.mockReset();
  harness.browse.mockResolvedValue({
    ok: true,
    json: async () => ({
      path: project.path,
      projectPath: project.path,
      parentPath: '/home/user',
      readOnly: false,
      files: [
        { name: 'audit.json', path: `${project.path}/audit.json`, type: 'file', size: 4096, modified: '2026-12-16T08:00:00Z' },
      ],
    }),
  });

  const callbacks: ResizeObserverCallback[] = [];
  const originalRO = globalThis.ResizeObserver;
  class FakeResizeObserver {
    constructor(callback: ResizeObserverCallback) { callbacks.push(callback); }
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, value: FakeResizeObserver });

  try {
    const view = render(
      <FileTree
        selectedProject={project}
        onBack={onBack}
        activeFilePath={`${project.path}/audit.json`}
      />,
    );
    await view.findByText('audit.json');

    // Duplicate "文件" title in the toolbar is replaced by the back arrow button.
    assert.equal(view.queryByRole('heading', { name: '文件' }), null);
    fireEvent.click(view.getByRole('button', { name: '返回上下文与连接器' }));
    assert.equal(onBack.mock.calls.length, 1);

    // Switch to detailed view while wide: Name / Size / Modified are visible.
    fireEvent.click(view.getByRole('button', { name: '详细视图' }));
    assert.ok(view.getByText('名称'));
    assert.ok(view.getByText('4 KB'));

    // Shrink the sidebar below the narrow threshold (e.g., beside an open file preview).
    vi.useFakeTimers();
    try {
      act(() => {
        for (const cb of callbacks) cb([{ contentRect: { width: 236 } } as ResizeObserverEntry], {} as ResizeObserver);
      });
      // During the 320ms exit animation, metadata enters the closed motion state before unmounting.
      assert.equal(view.getByText('名称').closest('.file-tree-columns-wrap')?.getAttribute('data-motion-state'), 'closed');
      assert.equal(view.getByText('4 KB').getAttribute('data-motion-state'), 'closed');
      act(() => { vi.advanceTimersByTime(340); });
      assert.equal(view.queryByText('名称'), null, 'detailed column header unmounts after exit animation');
      assert.equal(view.queryByText('4 KB'), null, 'file size unmounts after exit animation');
      assert.ok(view.getByText('audit.json'), 'file name stays visible when narrow');
      assert.ok(view.getByText('audit.json').closest('.bg-accent\\/85'), 'active open file is highlighted');

      // Widen again: detailed metadata enters and becomes visible automatically.
      act(() => {
        for (const cb of callbacks) cb([{ contentRect: { width: 460 } } as ResizeObserverEntry], {} as ResizeObserver);
      });
      assert.equal(view.getByText('名称').closest('.file-tree-columns-wrap')?.getAttribute('data-motion-state'), 'open');
      assert.equal(view.getByText('4 KB').getAttribute('data-motion-state'), 'open');
    } finally {
      vi.useRealTimers();
    }
    view.unmount();
  } finally {
    if (originalRO) Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, value: originalRO });
    else Reflect.deleteProperty(globalThis, 'ResizeObserver');
  }
});
