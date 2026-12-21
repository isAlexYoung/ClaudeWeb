import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { i18n } from '@/modules/i18n';
import WorkspaceProjectPicker from '@/modules/project-workspace/WorkspaceProjectPicker';
import { WorkspaceExperienceProvider, useWorkspaceExperience } from '@/shared/context/WorkspaceExperienceContext';
import { readUserPreference, resetUserPreferences, writeUserPreference } from '@/shared/userSettings';

const fixture = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('@/modules/project-workspace/context/ProjectsStateContext', () => ({ useProjectSidebarState: () => ({ sidebarSharedProps: {
  onRefresh: fixture.refresh,
  projects: [
    { projectId: 'chat', fullPath: '/home/claudeweb', displayName: 'Chat' },
    { projectId: 'r', fullPath: '/home/claudeweb/Research', displayName: 'Research' },
    { projectId: 'code', fullPath: '/home/claudeweb/Code', displayName: 'Code' },
    { projectId: 'api', fullPath: '/home/claudeweb/projects/api', displayName: 'API' },
  ],
} }) }));
vi.mock('@/modules/project-creation-wizard', () => ({ ProjectCreationWizard: ({ onClose, onProjectCreated }: { onClose: () => void; onProjectCreated: (project: unknown) => void }) =>
  <div role="dialog" aria-label="Create project"><button onClick={onClose}>Cancel creation</button><button onClick={() => onProjectCreated({ projectId: 'new', fullPath: '/home/claudeweb/projects/new', displayName: 'New folder' })}>Finish creation</button></div>,
}));

beforeEach(async () => { resetUserPreferences(); fixture.refresh.mockClear(); await i18n.changeLanguage('en'); });

function ResearchPicker() {
  const {openHome} = useWorkspaceExperience();
  return <><button onClick={()=>openHome('research')}>Research mode</button><WorkspaceProjectPicker /></>;
}

describe('Workspace landing folder menu', () => {
  it('isolates folders across modes and records new research folders before their first session', () => {
    writeUserPreference('workspaceSessions',{researchProjectIds:['api']});
    render(<ResearchPicker />, {wrapper:WorkspaceExperienceProvider});
    fireEvent.click(screen.getByRole('button',{name:'Choose folder'}));
    expect(screen.queryByRole('menuitemradio',{name:/API/})).toBeNull();
    fireEvent.keyDown(window,{key:'Escape'});
    fireEvent.click(screen.getByText('Research mode'));
    const trigger = screen.getByRole('button',{name:'Choose folder'});
    expect(trigger.title).toBe('/home/claudeweb/Research');
    fireEvent.click(trigger);
    expect(screen.getByRole('menuitemradio',{name:/API/})).toBeTruthy();
    expect(screen.queryByRole('menuitemradio',{name:/Code/})).toBeNull();
    fireEvent.click(screen.getByRole('menuitem',{name:'Create project'}));
    fireEvent.click(screen.getByRole('button',{name:'Finish creation'}));
    expect(readUserPreference('workspaceSessions',{})).toMatchObject({researchProjectIds:['api','new']});
  });

  it('fits the Research folder menu below a tall draft toolbar and above a low one', () => {
    const view = render(
      <div className="workspace-research-home"><WorkspaceProjectPicker /></div>,
      { wrapper: WorkspaceExperienceProvider },
    );
    const home = view.container.firstElementChild!;
    const trigger = screen.getByRole('button', { name: 'Choose folder' });
    vi.spyOn(home, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 60, 500, 500));
    const position = vi.spyOn(trigger.parentElement!, 'getBoundingClientRect');
    position.mockReturnValue(new DOMRect(20, 130, 100, 30));
    fireEvent.click(trigger);
    expect(screen.getByRole('menu').dataset.side).toBe('bottom');
    expect(screen.getByRole('menu').style.maxHeight).toBe('360px');
    fireEvent.keyDown(window, { key: 'Escape' });
    position.mockReturnValue(new DOMRect(20, 355, 100, 30));
    fireEvent.click(trigger);
    expect(screen.getByRole('menu').dataset.side).toBe('top');
    expect(screen.getByRole('menu').style.maxHeight).toBe('279px');
  });

  it('offers the default folder, existing projects and create, with no duplicated reserved directories', () => {
    render(<WorkspaceProjectPicker />, { wrapper: WorkspaceExperienceProvider });
    fireEvent.click(screen.getByRole('button', { name: 'Choose folder' }));
    expect(screen.getAllByRole('menuitemradio')).toHaveLength(2);
    expect(screen.getByRole('menuitemradio', { name: /Default folder/ }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByRole('menuitemradio', { name: /API/ }));
    expect(screen.getByRole('button', { name: 'API' })).toBeTruthy();
    expect(screen.queryByRole('menu')).toBeNull();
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
