import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';

import { readUserPreference, subscribeToUserPreferences, writeUserPreference } from '@/shared/userSettings';
import type {
  TranscriptActions,
  ContextUsageDetails, WorkspaceExperience,
  WorkspaceHomeError,
  WorkspaceMode,
  WorkspaceSessionPreferences,
  Project,
} from '@/shared/types';

const Context = createContext<WorkspaceExperience | null>(null);

const readStringList = (value: unknown): string[] => (
  Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : []
);

function readSessions(): WorkspaceSessionPreferences {
  const saved = readUserPreference<Partial<WorkspaceSessionPreferences>>('workspaceSessions', {});
  return {
    chatSessionIds: readStringList(saved.chatSessionIds),
    researchSessionIds: readStringList(saved.researchSessionIds),
    researchProjectIds: readStringList(saved.researchProjectIds),
    pinnedSessionIds: readStringList(saved.pinnedSessionIds),
  };
}

function readResearchWebSearch(): boolean {
  return readUserPreference<boolean>('researchWebSearch', true) !== false;
}

// Record ownership immediately, including empty folders without a first conversation.
function rememberResearchProject(projectId: string) {
  const saved = readSessions();
  const ids = saved.researchProjectIds ?? [];
  if (!ids.includes(projectId)) writeUserPreference('workspaceSessions', { ...saved, researchProjectIds: [...ids, projectId] });
}

/** Mounted by ProjectWorkspaceRoute; shares the approved navigation flow, inspector data and transcript actions. */
export function WorkspaceExperienceProvider({ children }: { children: ReactNode }) {
  // A mode is a navigation choice, independent of the provider/model catalog.
  const [mode, setMode] = useState<WorkspaceMode>('chat');
  // Only the New Chat entry shows the landing experience, never a project's new-session action.
  const [home, setHome] = useState(() => !location.pathname.includes('/session/'));
  // Main-area pages are mutually exclusive and leave the last conversation available to resume.
  const [mainPage, setMainPage] = useState<'workspace' | 'scheduled-tasks' | 'plugins' | 'research-library' | 'artefacts'>('workspace');
  const scheduledTasksOpen = mainPage === 'scheduled-tasks';
  const researchLibraryOpen = mainPage === 'research-library';
  const pluginsOpen = mainPage === 'plugins';
  const artefactsOpen = mainPage === 'artefacts';
  // The artefact currently open in split view alongside its Chat conversation; null shows normal Chat.
  const [openArtefactId, setOpenArtefactId] = useState<string | null>(null);
  // Session bound to the open artefact so passive URL-to-session sync keeps the split pane mounted.
  const openArtefactSessionRef = useRef<string | null>(null);
  // Reopening New Chat must reset an existing draft even when the mode is unchanged.
  const [homeRequest, setHomeRequest] = useState(0);
  // A failed chat-workspace preparation stays visible until a new attempt is requested.
  const [homeError, setHomeError] = useState<WorkspaceHomeError | null>(null);
  // Text another page (scheduled tasks or Research library) wants the next landing composer to start with.
  // It must outlive the navigation: chat only mounts once the workspace directory is ready.
  const [homeDraft, setHomeDraft] = useState<string | null>(null);
  // Each mode remembers the conversation it last displayed; explicit New Chat / New Research clears only its own slot.
  const lastSessions = useRef<Record<WorkspaceMode, string | null>>({ chat: null, project: null, research: null });
  // Routing remains owned by project-workspace; the shared context only issues this navigation intent.
  const [resumeSessionId, setResumeSessionId] = useState<string | null>(null);
  // A Code or Research landing folder can change without throwing away its unsent composer draft.
  const [homeProject, setHomeProject] = useState<Project | null>(null);
  const selectHomeProject = useCallback((project: Project | null) => {
    if (mode === 'research' && project) rememberResearchProject(project.projectId);
    setHomeProject(project);
  }, [mode]);
  // Classifications and pins follow the account across reloads/devices via user preferences.
  const [sessions, setSessions] = useState(readSessions);
  // Research web search toggle, synced across devices via user preferences.
  const [researchWebSearch, setResearchWebSearchState] = useState(readResearchWebSearch);
  // Template selected on New Research or Library; converted into a structured step plan once the new session is created.
  const [pendingResearchTemplateId, setPendingResearchTemplateIdState] = useState<string | null>(null);
  const pendingResearchTemplateRef = useRef<string | null>(null);
  const setPendingResearchTemplateId = useCallback((templateId: string | null) => {
    pendingResearchTemplateRef.current = templateId;
    setPendingResearchTemplateIdState(templateId);
  }, []);
  const consumePendingResearchTemplateId = useCallback(() => {
    const current = pendingResearchTemplateRef.current;
    pendingResearchTemplateRef.current = null;
    setPendingResearchTemplateIdState(null);
    return current;
  }, []);
  // Published by the active chat, then read by the right-hand Context inspector.
  const [contextUsage, setContextUsage] = useState<Record<string, unknown> | null>(null);
  // SDK category snapshots are independent of input/output billing counters.
  const [contextDetails, setContextDetails] = useState<ContextUsageDetails | null>(null);
  // Registered by the open transcript so the header's More menu can copy or export it.
  const [transcriptActions, setTranscriptActions] = useState<TranscriptActions | null>(null);

  useEffect(() => subscribeToUserPreferences(() => {
    setSessions(readSessions());
    setResearchWebSearchState(readResearchWebSearch());
  }), []);

  const openHome = useCallback((nextMode: WorkspaceMode = 'chat') => {
    lastSessions.current[nextMode] = null;
    setResumeSessionId(null);
    setHomeProject(null);
    setMode(nextMode);
    setHome(true);
    setMainPage('workspace');
    openArtefactSessionRef.current = null;
    setOpenArtefactId(null);
    setHomeRequest((value) => value + 1);
    setContextUsage(null);
    setContextDetails(null);
    setHomeError(null);
    // A plain New Chat never inherits a prompt that was meant for an earlier one.
    setHomeDraft(null);
    pendingResearchTemplateRef.current = null;
    setPendingResearchTemplateIdState(null);
  }, []);

  const startChatWithDraft = useCallback((text: string) => {
    openHome('chat');
    // Set after openHome's reset; both updates land in the same render.
    setHomeDraft(text);
  }, [openHome]);

  const setResearchWebSearch = useCallback((enabled: boolean) => {
    setResearchWebSearchState(enabled);
    writeUserPreference('researchWebSearch', enabled);
  }, []);

  const startResearchWithDraft = useCallback((text: string, options?: { webSearch?: boolean; templateId?: string | null }) => {
    openHome('research');
    setHomeDraft(text);
    if (options?.templateId !== undefined) {
      setPendingResearchTemplateId(options.templateId);
    }
    if (typeof options?.webSearch === 'boolean') {
      setResearchWebSearch(options.webSearch);
    }
  }, [openHome, setPendingResearchTemplateId, setResearchWebSearch]);

  const consumeHomeDraft = useCallback(() => setHomeDraft(null), []);

  const switchMode = useCallback((nextMode: WorkspaceMode) => {
    if (nextMode === mode && mainPage === 'workspace') return;
    const session = lastSessions.current[nextMode];
    if (!session) { openHome(nextMode); return; }
    setMode(nextMode);
    setHome(false);
    setMainPage('workspace');
    openArtefactSessionRef.current = null;
    setOpenArtefactId(null);
    setResumeSessionId(session);
    setContextUsage(null);
    setContextDetails(null);
  }, [mode, openHome, mainPage]);

  const enterProject = useCallback(() => {
    lastSessions.current.project = null;
    setResumeSessionId(null);
    setMode('project');
    setHome(false);
    setMainPage('workspace');
    openArtefactSessionRef.current = null;
    setOpenArtefactId(null);
    setContextUsage(null);
    setContextDetails(null);
  }, []);

  const enterSession = useCallback((id: string, modeHint?: WorkspaceMode, options?: { keepArtefact?: boolean }) => {
    const saved = readSessions();
    const sessionMode = modeHint ?? (
      saved.researchSessionIds.includes(id)
        ? 'research'
        : saved.chatSessionIds.includes(id)
          ? 'chat'
          : 'project'
    );
    // Persist a directory-derived or research classification before a subsequent URL change resolves the same session.
    if (sessionMode === 'chat' && !saved.chatSessionIds.includes(id)) {
      writeUserPreference('workspaceSessions', { ...saved, chatSessionIds: [...saved.chatSessionIds, id] });
    } else if (sessionMode === 'research' && !saved.researchSessionIds.includes(id)) {
      writeUserPreference('workspaceSessions', { ...saved, researchSessionIds: [...saved.researchSessionIds, id] });
    }
    lastSessions.current[sessionMode] = id;
    setResumeSessionId(null);
    setMode(sessionMode);
    setHome(false);
    setMainPage('workspace');
    if (!(options?.keepArtefact && openArtefactSessionRef.current === id)) {
      openArtefactSessionRef.current = null;
      setOpenArtefactId(null);
    }
    setContextUsage(null);
    setContextDetails(null);
  }, []);

  const rememberSession = useCallback((id: string) => {
    lastSessions.current[mode] = id;
    setResumeSessionId(null);
    if (mode === 'chat') {
      const saved = readSessions();
      writeUserPreference('workspaceSessions', { ...saved, chatSessionIds: [...new Set([...saved.chatSessionIds, id])] });
    } else if (mode === 'research') {
      const saved = readSessions();
      writeUserPreference('workspaceSessions', { ...saved, researchSessionIds: [...new Set([...saved.researchSessionIds, id])] });
    }
    setHome(false);
  }, [mode]);

  const openScheduledTasks = useCallback(() => {
    setMainPage('scheduled-tasks');
    openArtefactSessionRef.current = null;
    setOpenArtefactId(null);
    setContextUsage(null);
    setContextDetails(null);
  }, []);

  const openResearchLibrary = useCallback(() => {
    setMode('research');
    setMainPage('research-library');
    openArtefactSessionRef.current = null;
    setOpenArtefactId(null);
    setContextUsage(null);
    setContextDetails(null);
  }, []);

  const openPlugins = useCallback(() => {
    setMainPage('plugins');
    openArtefactSessionRef.current = null;
    setOpenArtefactId(null);
    setContextUsage(null);
    setContextDetails(null);
  }, []);

  const openArtefacts = useCallback(() => {
    setMainPage('artefacts');
    openArtefactSessionRef.current = null;
    setOpenArtefactId(null);
    setContextUsage(null);
    setContextDetails(null);
  }, []);

  // Keeps the workspace mounted so the main ChatInterface slides smoothly to
  // the right as the spreadsheet opens on the left (left sheet + right chat).
  const openArtefact = useCallback((id: string, sessionId?: string | null) => {
    openArtefactSessionRef.current = sessionId ?? null;
    if (sessionId) {
      const saved = readSessions();
      if (!saved.chatSessionIds.includes(sessionId)) {
        writeUserPreference('workspaceSessions', { ...saved, chatSessionIds: [...saved.chatSessionIds, sessionId] });
      }
      lastSessions.current.chat = sessionId;
    }
    setResumeSessionId(null);
    setMainPage('workspace');
    setHome(false);
    setMode('chat');
    setOpenArtefactId(id);
  }, []);

  const closeArtefact = useCallback(() => {
    openArtefactSessionRef.current = null;
    setOpenArtefactId(null);
  }, []);

  const toggleSessionPin = useCallback((id: string) => {
    const saved = readSessions();
    writeUserPreference('workspaceSessions', {
      ...saved,
      pinnedSessionIds: saved.pinnedSessionIds.includes(id)
        ? saved.pinnedSessionIds.filter((value) => value !== id)
        : [...saved.pinnedSessionIds, id],
    });
  }, []);

  const value = useMemo<WorkspaceExperience>(() => ({
    mode,
    home,
    scheduledTasksOpen,
    openScheduledTasks,
    researchLibraryOpen,
    openResearchLibrary,
    startResearchWithDraft,
    pendingResearchTemplateId,
    setPendingResearchTemplateId,
    consumePendingResearchTemplateId,
    researchWebSearch,
    setResearchWebSearch,
    pluginsOpen,
    openPlugins,
    artefactsOpen,
    openArtefacts,
    openArtefactId,
    openArtefact,
    closeArtefact,
    homeRequest,
    homeError,
    contextUsage,
    contextDetails,
    setContextDetails,
    transcriptActions,
    ...sessions,
    openHome,
    homeDraft,
    startChatWithDraft,
    consumeHomeDraft,
    switchMode,
    resumeSessionId,
    homeProject,
    selectHomeProject,
    enterProject,
    enterSession,
    rememberSession,
    toggleSessionPin,
    setContextUsage,
    setHomeError,
    setTranscriptActions,
  }), [
    mode, home, scheduledTasksOpen, researchLibraryOpen, openResearchLibrary, startResearchWithDraft,
    pendingResearchTemplateId, setPendingResearchTemplateId, consumePendingResearchTemplateId, researchWebSearch, setResearchWebSearch,
    pluginsOpen, artefactsOpen, openArtefactId, homeRequest, homeError, contextUsage, contextDetails, transcriptActions, sessions,
    openHome, homeDraft, startChatWithDraft, consumeHomeDraft, switchMode, resumeSessionId, homeProject, selectHomeProject, openScheduledTasks, openPlugins,
    openArtefacts, openArtefact, closeArtefact, enterProject, enterSession, rememberSession, toggleSessionPin,
  ]);

  return <Context.Provider value={value}>{children}</Context.Provider>;
}

/** Used by project-workspace, sidebar and chat to share navigation and live context usage. */
export function useWorkspaceExperience(): WorkspaceExperience {
  const value = useContext(Context);
  if (!value) throw new Error('WorkspaceExperienceProvider is required');
  return value;
}

/**
 * Used by chat's transcript, which also renders outside the integrated workspace (tests,
 * other hosts): returns null there instead of throwing.
 */
export function useOptionalWorkspaceExperience(): WorkspaceExperience | null {
  return useContext(Context);
}
