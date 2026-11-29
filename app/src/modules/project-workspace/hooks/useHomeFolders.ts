import { useProjectSidebarState } from '@/modules/project-workspace/context/ProjectsStateContext';
import { useWorkspaceExperience } from '@/shared/context/WorkspaceExperienceContext';
import { CHAT_WORKSPACE_PATH, CODE_WORKSPACE_PATH } from '@/shared/constants';

const RESERVED = [CHAT_WORKSPACE_PATH, CODE_WORKSPACE_PATH];

/** Used by the Code landing page's folder picker and folder list: the projects a new task can start in, minus the reserved workspaces. */
export function useHomeFolders() {
  const { sidebarSharedProps: sidebar } = useProjectSidebarState();
  const { homeProject, selectHomeProject } = useWorkspaceExperience();
  const projects = sidebar.projects.filter((project) => !RESERVED.includes((project.fullPath || project.path || '').replace(/\/+$/, '')));
  return { sidebar, projects, homeProject, selectHomeProject };
}
