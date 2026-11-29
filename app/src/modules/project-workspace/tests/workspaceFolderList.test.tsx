import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { i18n } from '@/modules/i18n';
import WorkspaceFolderList from '@/modules/project-workspace/WorkspaceFolderList';
import WorkspaceProjectPicker from '@/modules/project-workspace/WorkspaceProjectPicker';
import { WorkspaceExperienceProvider } from '@/shared/context/WorkspaceExperienceContext';
import { resetUserPreferences } from '@/shared/userSettings';

const fixture = vi.hoisted(() => ({ count: 3 }));
const reserved = [
  { projectId: 'chat', fullPath: '/home/claudeweb', displayName: 'Chat' },
  { projectId: 'code', fullPath: '/home/claudeweb/Code', displayName: 'Code' },
];
const many = Array.from({ length: 12 }, (_, index) => ({ projectId: `p${index + 1}`, fullPath: `/home/claudeweb/projects/p${index + 1}`, displayName: `Project ${index + 1}` }));
vi.mock('@/modules/project-workspace/context/ProjectsStateContext', () => ({ useProjectSidebarState: () => ({ sidebarSharedProps: {
  onRefresh: vi.fn(),
  projects: [...reserved, ...many.slice(0, fixture.count)],
} }) }));

const names = () => within(screen.getByRole('list', { name: 'Project folders' })).getAllByRole('button').map((button) => button.textContent);

beforeEach(async () => { resetUserPreferences(); fixture.count = 3; await i18n.changeLanguage('en'); });

describe('Code landing folder list', () => {
  it('shows the default folder and the first projects, then the rest on request', () => {
    render(<WorkspaceFolderList />, { wrapper: WorkspaceExperienceProvider });
    expect(names()).toEqual(['Code', 'Project 1', 'Project 2']);
    expect(screen.getByRole('button', { name: 'Code' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Show 1 more folder' }));
    expect(names()).toEqual(['Code', 'Project 1', 'Project 2', 'Project 3']);
    expect(screen.queryByRole('searchbox')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show fewer' }));
    expect(names()).toHaveLength(3);
  });

  it('chooses the folder for the next task, shared with the composer picker, and keeps it visible when folded', () => {
    render(<><WorkspaceFolderList /><WorkspaceProjectPicker /></>, { wrapper: WorkspaceExperienceProvider });
    fireEvent.click(screen.getByRole('button', { name: /Show 1 more/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Project 3' }));
    expect(screen.getByRole('button', { name: 'Project 3', pressed: true })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Code' }).getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: 'Show fewer' }));
    expect(names()).toEqual(['Code', 'Project 1', 'Project 2', 'Project 3']);
    expect(screen.queryByRole('button', { name: /Show .* more/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Project 3', expanded: false })).toBeTruthy();
  });

  it('handles many folders with a count, a scrolling list and a filter', () => {
    fixture.count = 12;
    render(<WorkspaceFolderList />, { wrapper: WorkspaceExperienceProvider });
    fireEvent.click(screen.getByRole('button', { name: 'Show 10 more folders' }));
    expect(names()).toHaveLength(13);
    expect(screen.getByRole('list', { name: 'Project folders' }).hasAttribute('data-expanded')).toBe(true);
    fireEvent.change(screen.getByRole('searchbox', { name: 'Filter folders' }), { target: { value: 'project 1' } });
    expect(names()).toEqual(['Project 1', 'Project 10', 'Project 11', 'Project 12']);
    fireEvent.change(screen.getByRole('searchbox', { name: 'Filter folders' }), { target: { value: 'nothing' } });
    expect(screen.getByText('No matching folders')).toBeTruthy();
  });

  it('has no Show more when every folder already fits', () => {
    fixture.count = 1;
    render(<WorkspaceFolderList />, { wrapper: WorkspaceExperienceProvider });
    expect(names()).toEqual(['Code', 'Project 1']);
    expect(screen.queryByRole('button', { name: /Show/ })).toBeNull();
  });
});
