import { useProjectSidebarState } from '@/modules/project-workspace/context/ProjectsStateContext';
import { useWorkspaceExperience } from '@/shared/context/WorkspaceExperienceContext';
import { CHAT_WORKSPACE_PATH, CODE_WORKSPACE_PATH, RESEARCH_WORKSPACE_PATH } from '@/shared/constants';
import { projectWorkspaceMode } from '@/shared/utils';

const RESERVED = [CHAT_WORKSPACE_PATH, CODE_WORKSPACE_PATH, RESEARCH_WORKSPACE_PATH];

/** Used by Code and Research landing pages for the folder picker and folder list: the projects a new task can start in, minus the reserved workspaces. */
export function useHomeFolders() {
  const { sidebarSharedProps: sidebar } = useProjectSidebarState();
  const { mode, researchSessionIds, researchProjectIds, homeProject, selectHomeProject } = useWorkspaceExperience();
  const research = mode === 'research';
  const projects = sidebar.projects.filter((project) =>
    projectWorkspaceMode(project, researchProjectIds, researchSessionIds) === (research ? 'research' : 'project') &&
    !RESERVED.includes((project.fullPath || project.path || '').replace(/\/+$/, '')));
  return { sidebar, projects, homeProject, selectHomeProject,
    defaultPath: research ? RESEARCH_WORKSPACE_PATH : CODE_WORKSPACE_PATH };
}
