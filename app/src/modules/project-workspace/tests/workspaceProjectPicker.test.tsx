import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { i18n } from '@/modules/i18n';
import WorkspaceProjectPicker from '@/modules/project-workspace/WorkspaceProjectPicker';
import { WorkspaceExperienceProvider } from '@/shared/context/WorkspaceExperienceContext';
import { resetUserPreferences } from '@/shared/userSettings';

const fixture = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('@/modules/project-workspace/context/ProjectsStateContext', () => ({ useProjectSidebarState: () => ({ sidebarSharedProps: {
  onRefresh: fixture.refresh,
  projects: [
    { projectId: 'chat', fullPath: '/home/claudeweb', displayName: 'Chat' },
    { projectId: 'code', fullPath: '/home/claudeweb/Code', displayName: 'Code' },
    { projectId: 'api', fullPath: '/home/claudeweb/projects/api', displayName: 'API' },
  ],
} }) }));
vi.mock('@/modules/project-creation-wizard', () => ({ ProjectCreationWizard: ({ onClose, onProjectCreated }: { onClose: () => void; onProjectCreated: (project: unknown) => void }) =>
  <div role="dialog" aria-label="Create project"><button onClick={onClose}>Cancel creation</button><button onClick={() => onProjectCreated({ projectId: 'new', fullPath: '/home/claudeweb/projects/new', displayName: 'New folder' })}>Finish creation</button></div>,
}));

beforeEach(async () => { resetUserPreferences(); fixture.refresh.mockClear(); await i18n.changeLanguage('en'); });

describe('Code landing folder menu', () => {
  it('offers the default folder, existing projects and create, with no duplicated reserved directories', () => {
    render(<WorkspaceProjectPicker />, { wrapper: WorkspaceExperienceProvider });
    fireEvent.click(screen.getByRole('button', { name: 'Choose folder' }));
    expect(screen.getAllByRole('menuitemradio')).toHaveLength(2);
    expect(screen.getByRole('menuitemradio', { name: /Default folder/ }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByRole('menuitemradio', { name: /API/ }));
    expect(screen.getByRole('button', { name: 'API' })).toBeTruthy();
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('uses the available space below or above the Code folder button on resize', () => {
    const view = render(<WorkspaceProjectPicker />, { wrapper: WorkspaceExperienceProvider });
    const picker = view.container.querySelector('.workspace-folder-picker')!;
    const rect = vi.spyOn(picker, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 18, 80, 32));
    fireEvent.click(screen.getByRole('button', { name: 'Choose folder' }));
    const menu = screen.getByRole('menu');
    expect(menu.dataset.side).toBe('bottom');
    rect.mockReturnValue(new DOMRect(20, 302, 80, 32));
    fireEvent.resize(window);
    expect(parseInt(menu.style.maxHeight)).toBeLessThanOrEqual(360);
    rect.mockReturnValue(new DOMRect(20, window.innerHeight - 70, 80, 32));
    fireEvent.resize(window);
    expect(menu.dataset.side).toBe('top');
    rect.mockRestore();
  });

  it('Escape dismisses the upward menu and restores the trigger focus', async () => {
    render(<WorkspaceProjectPicker />, { wrapper: WorkspaceExperienceProvider });
    const trigger = screen.getByRole('button', { name: 'Choose folder' });
    fireEvent.click(trigger);
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(document.activeElement).toBe(trigger);
  });

  it('creates at page level, refreshes the project list and selects the created folder in place', () => {
    const view = render(<WorkspaceProjectPicker />, { wrapper: WorkspaceExperienceProvider });
    fireEvent.click(screen.getByRole('button', { name: 'Choose folder' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Create project' }));
    const dialog = screen.getByRole('dialog', { name: 'Create project' });
    expect(dialog.parentElement).toBe(document.body);
    expect(view.container.querySelector('[role="dialog"]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Finish creation' }));
    expect(fixture.refresh).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'New folder' })).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
