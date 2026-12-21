import React, { Suspense, useCallback, useEffect, useMemo, useRef, type Dispatch, type SetStateAction, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ChatInterface } from '@/modules/chat';
import { useClaudeDesktopStatus } from '@/modules/claude-desktop';
import { FileTree } from '@/modules/file-tree';
import { StandaloneShell } from '@/modules/standalone-shell';
import { GitPanel } from '@/modules/git-panel';
import { PluginsPage, PluginTabContent, useOptionalPlugins } from '@/modules/plugins';
import { usePaletteOps, usePaletteOpsRegister } from '@/modules/command-palette';
import { TaskMasterPanel, useTaskMasterProjectSync, useTasksSettings } from '@/modules/task-master';
import type { AppTab, ChatMessage, DirectoryRevealRequest, Project, ProjectSession, ResearchStepRequest, SessionEstablishedContext, SessionNavigationOptions, SettingsMainTab, TurnChanges } from '@/shared/types';
import { useUiPreferences } from '@/shared/context/UiPreferencesContext';
import { useViewMotion } from '@/shared/hooks/useViewMotion';
import { isGeneratedFilePath } from '@/shared/utils';
import { api } from '@/shared/api';
import { readTerminalLaunchMode } from '@/shared/workspacePreferences';
import { useFileOpenResolver } from '@/modules/project-workspace/hooks/useFileOpenResolver';
import { EditorSidebar, useEditorSidebar } from '@/modules/code-editor';
import IntegratedWorkspaceHeader from '@/modules/project-workspace/IntegratedWorkspaceHeader';
import WorkspaceContextInspector from '@/modules/project-workspace/WorkspaceContextInspector';
import WorkspaceInspectorDock from '@/modules/project-workspace/WorkspaceInspectorDock';
import WorkspaceProjectPicker from '@/modules/project-workspace/WorkspaceProjectPicker';
import WorkspaceFolderList from '@/modules/project-workspace/WorkspaceFolderList';
import { UsageDashboard } from '@/modules/usage-dashboard';
import {
  buildPlanStepsFromTemplate,
  getResearchTemplateById,
  localizeTemplate,
  ResearchComposerTopBar,
  ResearchHomeTemplates,
  ResearchLibraryPage,
  ResearchWorkbenchInspector,
  type ResearchWorkbenchTab,
  useResearchLanguage,
  useResearchPlan,
} from '@/modules/research';
import { useWorkspaceExperience } from '@/shared/context/WorkspaceExperienceContext';
import WorkspaceStateView from '@/modules/project-workspace/WorkspaceStateView';
import WorkspaceErrorBoundary from '@/modules/project-workspace/WorkspaceErrorBoundary';
import { ScheduledTasksPage } from '@/modules/scheduled-tasks';
import {
  ArtefactEditor,
  ArtefactSessionCard,
  ArtefactsPage,
  SheetConversationEmptyState,
  getCachedArtefact,
  isEditableKind,
  kindTextKey,
  useArtefactBySessionId,
} from '@/modules/artefacts';
import MobileMenuButton from '@/modules/project-workspace/MobileMenuButton';
import { useWorkspaceTools } from '@/modules/project-workspace/context/WorkspaceToolsContext';

function WorkspaceShellTab({
  project,
  session,
  isActive,
}: {
  project: Project | null;
  session: ProjectSession | null;
  isActive: boolean;
}) {
  // Capture the configured launch mode when the shell tab opens; changing Settings
  // takes effect only after leaving/closing and reopening the terminal.
  const [launchMode] = useState(readTerminalLaunchMode);
  const isPlainShell = launchMode === 'bash';
  return (
    <StandaloneShell
      project={project}
      session={isPlainShell ? null : session}
      isPlainShell={isPlainShell}
      showHeader={false}
      isActive={isActive}
    />
  );
}

type WorkspaceMainProps = {
  projects: Project[];
  selectedProject: Project | null;
  selectedSession: ProjectSession | null;
  activeTab: AppTab;
  setActiveTab: Dispatch<SetStateAction<AppTab>>;
  ws: WebSocket | null;
  sendMessage: (message: unknown) => void;
  isMobile: boolean;
  onMenuClick: () => void;
  isLoading: boolean;
  onNavigateToSession: (targetSessionId: string, options?: SessionNavigationOptions) => void;
  onSessionEstablished: (sessionId: string, context: SessionEstablishedContext) => void;
  onShowSettings: (tab?: SettingsMainTab) => void;
  externalMessageUpdate: number;
  newSessionTrigger: number;
  /** Switches the app to another project — used by the git panel's Worktrees view. */
  onProjectSelect: (project: Project) => void;
  /** Silently re-syncs the sidebar project list after worktree projects change. */
  onProjectsRefresh: () => void;
  /** Persists a new title for a session; resolves false when the backend refuses it. Used by the header's inline rename. */
  onRenameSession: (sessionId: string, summary: string) => Promise<boolean>;
};

const SPLIT_TRANSITION_MS = 320;
const CARD_DOCK_SCROLL_PX = 96;

function computeChatPaneWidth(stageWidth: number): number {
  return Math.round(Math.min(460, Math.max(360, stageWidth * 0.34)));
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
}

/** Rendered by ProjectMainRegion to show the selected project's active tab: chat, files, shell, git, tasks or a plugin. */
function WorkspaceMain({
  projects,
  selectedProject,
  selectedSession,
  activeTab,
  setActiveTab,
  ws,
  sendMessage,
  isMobile,
  onMenuClick,
  isLoading,
  onNavigateToSession,
  onSessionEstablished,
  onShowSettings,
  externalMessageUpdate,
  newSessionTrigger,
  onProjectSelect,
  onProjectsRefresh,
  onRenameSession,
}: WorkspaceMainProps) {
  const { t } = useTranslation(['common', 'sidebar']);
  const experience = useWorkspaceExperience();
  const sessionArtefact = useArtefactBySessionId(!experience.home ? selectedSession?.id : null);
  const isCodeHome = experience.home && experience.mode === 'project';
  const isResearchMode = experience.mode === 'research';
  const isResearchHome = experience.home && isResearchMode;
  const isResearchZh = useResearchLanguage()('zh', 'en') === 'zh';
  const tools = useWorkspaceTools();
  const paletteOps = usePaletteOps();
  const pluginsCtx = useOptionalPlugins();

  // Keep global plugins (overlay/background/settings) synchronized with the live active project, session, and route.
  const setPluginWorkspaceContext = pluginsCtx?.setWorkspaceContext;
  useEffect(() => {
    setPluginWorkspaceContext?.({
      route: experience.pluginsOpen ? 'plugins' : experience.scheduledTasksOpen ? 'scheduled-tasks' : 'workspace',
      project: selectedProject
        ? {
            name: selectedProject.projectId,
            path: selectedProject.fullPath || selectedProject.path || '',
          }
        : null,
      session: selectedSession
        ? {
            id: selectedSession.id,
            title: selectedSession.title || selectedSession.name || selectedSession.id,
          }
        : null,
    });
  }, [
    experience.scheduledTasksOpen,
    experience.pluginsOpen,
    selectedProject,
    selectedSession,
    setPluginWorkspaceContext,
  ]);
  // New Chat starts closed; opening a saved conversation keeps the desktop dock behavior.
  const [inspectorOpen, setInspectorOpen] = useState(() => !experience.home && matchMedia('(min-width: 1100px)').matches);
  // Shell and files return to the same live Context/Connectors view.
  const [inspectorView, setInspectorView] = useState<'context' | 'shell' | 'files' | 'browser' | 'changes'>('context');
  // New research opens on Steps even if the previous session was showing another tab.
  const [researchWorkbenchTab, setResearchWorkbenchTab] = useState<ResearchWorkbenchTab>('steps');
  // A change summary card opens its turn's diff in the right panel, on the file clicked.
  const [openedChanges, setOpenedChanges] = useState<{ changes: TurnChanges; path: string } | null>(null);
  const openChanges = useCallback((changes: TurnChanges, path: string) => {
    setOpenedChanges({ changes, path });
    setInspectorView('changes');
    setInspectorOpen(true);
  }, []);
  // Another conversation's changes are not this one's: leave the Changes view when the session changes.
  useEffect(() => {
    setOpenedChanges(null);
    setInspectorView((view) => (view === 'changes' ? 'context' : view));
  }, [selectedSession?.id]);
  useEffect(() => {
    // A fresh New Chat request closes the dock even when already on the landing page.
    // Manual toggles remain available until the next home request or mobile transition.
    if (isMobile || experience.home) setInspectorOpen(false);
    if (isResearchHome) {
      setInspectorView('context');
      setResearchWorkbenchTab('steps');
    }
  }, [isMobile, experience.home, experience.homeRequest, isResearchHome]);
  const activeMainPage = experience.researchLibraryOpen ? 'research-library' : experience.pluginsOpen
    ? 'plugins'
    : experience.artefactsOpen
      ? 'artefacts'
      : experience.scheduledTasksOpen
        ? 'scheduled-tasks'
        : 'workspace';
  const [prevMainPage, setPrevMainPage] = useState(activeMainPage);
  const [returningToWorkspace, setReturningToWorkspace] = useState(false);
  if (prevMainPage !== activeMainPage) {
    setReturningToWorkspace(prevMainPage !== 'workspace' && activeMainPage === 'workspace');
    setPrevMainPage(activeMainPage);
  }
  useEffect(() => {
    if (!returningToWorkspace) return;
    const timer = window.setTimeout(() => setReturningToWorkspace(false), 400);
    return () => window.clearTimeout(timer);
  }, [returningToWorkspace]);
  const viewRef = useViewMotion(
    [activeTab, selectedProject?.projectId, selectedSession?.id, newSessionTrigger, experience.mode, isLoading].join(':'),
    { mode: experience.mode, disabled: returningToWorkspace },
  );
  const preferences = useUiPreferences();
  const showClaudeDesktop = preferences.showClaudeDesktop === true;
  const desktopStatus = useClaudeDesktopStatus(showClaudeDesktop);
  const { showRawParameters, showThinking, sendByCtrlEnter, changeSummaryEnabled } = preferences;

  const { tasksEnabled, isTaskMasterInstalled } = useTasksSettings();

  useTaskMasterProjectSync(selectedProject);
  // The folder an in-chat `path/` reference asked to reveal. Held as an object
  // so that re-clicking the same folder is a new request the tree acts on.
  const [revealDirectory, setRevealDirectory] = useState<DirectoryRevealRequest | null>(null);

  const shouldShowTasksTab = Boolean(tasksEnabled && isTaskMasterInstalled);

  const {
    editingFile,
    editorWidth,
    editorExpanded,
    isResizing: isEditorResizing,
    hasManualWidth,
    resizeHandleRef,
    handleFileOpen,
    handleCloseEditor,
    handleToggleEditorExpand,
    handleResizeStart,
    handleUnsavedChangesChange,
  } = useEditorSidebar({
    selectedProject,
    isMobile,
  });

  // Resolves bare/partial file references (e.g. links inside chat messages) to
  // real project files before opening them in the in-app editor.
  const openChatReference = useCallback((path: string, diff?: any, line?: number | null) => {
    const isDeliverable = !diff && !line && isGeneratedFilePath(path);
    handleFileOpen(path, diff, line ?? null, isDeliverable ? 'preview' : 'editor');
  }, [handleFileOpen]);
  const resolvedFileOpen = useFileOpenResolver(selectedProject, openChatReference);

  useEffect(() => {
    if (!shouldShowTasksTab && activeTab === 'tasks') {
      setActiveTab('chat');
    }
  }, [shouldShowTasksTab, activeTab, setActiveTab]);

  // Stable so React.memo(ChatInterface) can bail out: an inline arrow here made
  // every WorkspaceMain render re-render the whole chat tree, including during
  // an editor-divider drag.
  const showAllTasks = useCallback(() => {
    setActiveTab('tasks');
  }, [setActiveTab]);

  const openFile = useCallback((filePath: string) => {
    if (handleFileOpen(filePath)) {
      setActiveTab('files');
    }
  }, [handleFileOpen, setActiveTab]);

  // Opens the editor side panel in place, keeping the current tab (e.g. chat).
  const openFileInEditor = useCallback((filePath: string, line?: number | null) => {
    resolvedFileOpen(filePath, undefined, line);
  }, [resolvedFileOpen]);

  // Directories cannot be read as text: reveal them in the file tree instead.
  const openDirectory = useCallback((directoryPath: string) => {
    setActiveTab('files');
    setRevealDirectory({ path: directoryPath });
  }, [setActiveTab]);

  // Stable arguments keep usePaletteOpsRegister's effect from tearing down and
  // rewriting the whole palette registry on every render.
  usePaletteOpsRegister({ openFile, openFileInEditor, openDirectory });

  // Split-view spreadsheet + real main ChatInterface state and smooth open/close transition.
  const splitStageRef = useRef<HTMLDivElement>(null);
  const sheetPaneRef = useRef<HTMLDivElement>(null);
  const splitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const splitRafRef = useRef<number | null>(null);
  const splitRaf2Ref = useRef<number | null>(null);
  const [mountedArtefactId, setMountedArtefactId] = useState<string | null>(() => experience.openArtefactId);
  const [splitVisible, setSplitVisible] = useState<boolean>(() => Boolean(experience.openArtefactId));
  const [splitChatOpen, setSplitChatOpen] = useState<boolean>(true);
  const [splitAnimating, setSplitAnimating] = useState<boolean>(false);
  const [chatToggling, setChatToggling] = useState<boolean>(false);
  const [sheetLockWidth, setSheetLockWidth] = useState<number | null>(null);
  const activeArtefactSessionRef = useRef<string | null>(null);
  const chatSubmitRef = useRef<((text: string, step?: ResearchStepRequest) => Promise<boolean>) | null>(null);
  const chatAbortRef = useRef<(() => void) | null>(null);
  const fillSheetComposerRef = useRef<((prompt: string) => void) | null>(null);
  const [chatProcessing, setChatProcessing] = useState(false);
  const [researchMessages, setResearchMessages] = useState<readonly ChatMessage[]>([]);
  const [cardScrollState, setCardScrollState] = useState<{ sessionId: string | null; progress: number }>({
    sessionId: null,
    progress: 0,
  });
  const cardScrollProgress = !splitVisible && cardScrollState.sessionId === (selectedSession?.id ?? null)
    ? cardScrollState.progress
    : 0;

  const clearSplitTimers = useCallback(() => {
    if (splitTimerRef.current) {
      clearTimeout(splitTimerRef.current);
      splitTimerRef.current = null;
    }
    if (splitRafRef.current !== null) {
      cancelAnimationFrame(splitRafRef.current);
      splitRafRef.current = null;
    }
    if (splitRaf2Ref.current !== null) {
      cancelAnimationFrame(splitRaf2Ref.current);
      splitRaf2Ref.current = null;
    }
  }, []);

  useEffect(() => () => clearSplitTimers(), [clearSplitTimers]);

  // Keep the mounted artefact and animated width in sync with experience.openArtefactId.
  const prevOpenArtefactIdRef = useRef<string | null>(experience.openArtefactId);
  useEffect(() => {
    const nextId = experience.openArtefactId;
    const prevId = prevOpenArtefactIdRef.current;
    prevOpenArtefactIdRef.current = nextId;
    if (nextId === prevId) return;

    clearSplitTimers();
    if (nextId) {
      setInspectorOpen(false);
      setActiveTab('chat');
      setChatToggling(false);
      // Already open on another artefact: swap content directly without collapsing.
      if (prevId && mountedArtefactId) {
        setMountedArtefactId(nextId);
        setSplitChatOpen(true);
        setSplitVisible(true);
        return;
      }
      if (prefersReducedMotion()) {
        setMountedArtefactId(nextId);
        setSplitChatOpen(true);
        setSplitVisible(true);
        setSplitAnimating(false);
        setSheetLockWidth(null);
        return;
      }
      const stageWidth = splitStageRef.current?.clientWidth ?? 0;
      if (stageWidth > 0) {
        setSheetLockWidth(Math.max(320, stageWidth - computeChatPaneWidth(stageWidth)));
      }
      setMountedArtefactId(nextId);
      setSplitChatOpen(true);
      setSplitVisible(false);
      setSplitAnimating(true);
      // Wait two frames so the 0-width initial state paints before transitioning open.
      splitRafRef.current = requestAnimationFrame(() => {
        splitRafRef.current = null;
        splitRaf2Ref.current = requestAnimationFrame(() => {
          splitRaf2Ref.current = null;
          setSplitVisible(true);
        });
      });
      splitTimerRef.current = setTimeout(() => {
        splitTimerRef.current = null;
        setSplitAnimating(false);
        setSheetLockWidth(null);
      }, SPLIT_TRANSITION_MS + 40);
      return;
    }

    // Closing the spreadsheet: smoothly glide Chat back left to 100%, then unmount the grid.
    activeArtefactSessionRef.current = null;
    setChatToggling(false);
    if (
      !mountedArtefactId
      || experience.artefactsOpen
      || experience.researchLibraryOpen
      || experience.pluginsOpen
      || experience.scheduledTasksOpen
      || prefersReducedMotion()
    ) {
      setSplitVisible(false);
      setMountedArtefactId(null);
      setSplitAnimating(false);
      setSheetLockWidth(null);
      return;
    }
    const currentWidth = sheetPaneRef.current?.getBoundingClientRect().width ?? 0;
    if (currentWidth > 0) setSheetLockWidth(Math.round(currentWidth));
    setSplitAnimating(true);
    setSplitVisible(false);
    splitTimerRef.current = setTimeout(() => {
      splitTimerRef.current = null;
      setMountedArtefactId(null);
      setSplitAnimating(false);
      setSheetLockWidth(null);
    }, SPLIT_TRANSITION_MS + 40);
  }, [
    clearSplitTimers,
    experience.artefactsOpen,
    experience.openArtefactId,
    experience.researchLibraryOpen,
    experience.pluginsOpen,
    experience.scheduledTasksOpen,
    mountedArtefactId,
    setActiveTab,
  ]);

  // Close any open code editor sidebar when entering spreadsheet split view.
  useEffect(() => {
    if (experience.openArtefactId && editingFile) {
      handleCloseEditor();
    }
  }, [editingFile, experience.openArtefactId, handleCloseEditor]);

  const handleOpenArtefact = useCallback((artefactId: string) => {
    const cachedSessionId = getCachedArtefact(artefactId)?.sessionId
      ?? (sessionArtefact?.id === artefactId ? sessionArtefact.sessionId : null);
    activeArtefactSessionRef.current = cachedSessionId;
    experience.openArtefact(artefactId, cachedSessionId);
    if (cachedSessionId && cachedSessionId !== selectedSession?.id) {
      onNavigateToSession(cachedSessionId);
    }
  }, [experience, onNavigateToSession, selectedSession?.id, sessionArtefact]);

  const handleArtefactSessionResolved = useCallback((resolvedSessionId: string) => {
    activeArtefactSessionRef.current = resolvedSessionId;
    if (experience.openArtefactId) {
      experience.openArtefact(experience.openArtefactId, resolvedSessionId);
    }
    if (resolvedSessionId !== selectedSession?.id) {
      onNavigateToSession(resolvedSessionId);
    }
  }, [experience, onNavigateToSession, selectedSession?.id]);

  const handleToggleSplitChat = useCallback(() => {
    clearSplitTimers();
    const nextOpen = !splitChatOpen;
    if (prefersReducedMotion()) {
      setSplitChatOpen(nextOpen);
      return;
    }
    // The editor is not held at a fixed width here: it follows the pane frame by
    // frame, so it narrows while the conversation slides in and widens while it
    // slides out, instead of snapping to its new width once the slide is over.
    // splitAnimating stays false so the editors keep resizing their canvases live.
    setSheetLockWidth(null);
    setChatToggling(true);
    setSplitChatOpen(nextOpen);
    splitTimerRef.current = setTimeout(() => {
      splitTimerRef.current = null;
      setChatToggling(false);
    }, SPLIT_TRANSITION_MS + 40);
  }, [clearSplitTimers, splitChatOpen]);

  const registerChatSubmit = useCallback((submit: ((text: string, step?: ResearchStepRequest) => Promise<boolean>) | null) => {
    chatSubmitRef.current = submit;
  }, []);

  const registerChatAbort = useCallback((abort: (() => void) | null) => {
    chatAbortRef.current = abort;
  }, []);

  const submitForResearch = useCallback(async (text: string, step?: ResearchStepRequest): Promise<boolean> => {
    const submit = chatSubmitRef.current;
    return submit ? submit(text, step) : false;
  }, []);

  const abortForResearch = useCallback(() => {
    chatAbortRef.current?.();
  }, []);

  // A new conversation has no durable settings until its first plan is created.
  const [researchDraft, setResearchDraft] = useState<{ id: string | null; background: boolean }>({ id: null, background: false });
  const draftId = isResearchHome ? null : selectedSession?.id ?? null;
  const draftBackground = researchDraft.id === draftId && researchDraft.background;
  const researchPlan = useResearchPlan({
    draftBackground,
    enabled: isResearchMode && !isResearchHome,
    sessionId: isResearchMode && !isResearchHome ? (selectedSession?.id ?? null) : null,
    selectedProject,
    messages: researchMessages,
    isProcessing: chatProcessing,
    isZh: isResearchZh,
    submitPrompt: submitForResearch,
    abortSession: abortForResearch,
  });

  const handleWorkspaceSessionEstablished = useCallback((sessionId: string, context: SessionEstablishedContext): ResearchStepRequest | void => {
    onSessionEstablished(sessionId, context);
    if (isResearchMode) {
      const template = getResearchTemplateById(experience.consumePendingResearchTemplateId());
      setResearchDraft({ id: sessionId, background: draftBackground });
      if (!isMobile && matchMedia('(min-width: 1100px)').matches) {
        setInspectorView('context');
        setResearchWorkbenchTab('steps');
        setInspectorOpen(true);
      }
      if (template) {
        const steps = buildPlanStepsFromTemplate(template, isResearchZh);
        if (steps.length) return {
          stepId: steps[0].id, revision: 0, zh: isResearchZh,
          mode: draftBackground ? 'continuous' : 'single',
          seed: { templateId: template.id, title: localizeTemplate(template, isResearchZh).title,
            steps, settings: { background: draftBackground } },
        };
      }
    }
  }, [draftBackground, experience, isMobile, isResearchMode, isResearchZh, onSessionEstablished]);

  // Auto-open the right-side Research workbench on desktop when entering a Research session.
  const activeResearchSessionId = isResearchMode && !isResearchHome ? (selectedSession?.id ?? null) : null;
  const [prevResearchSessionId, setPrevResearchSessionId] = useState<string | null>(activeResearchSessionId);
  if (prevResearchSessionId !== activeResearchSessionId) {
    setPrevResearchSessionId(activeResearchSessionId);
    if (activeResearchSessionId && !isMobile && matchMedia('(min-width: 1100px)').matches) {
      setInspectorView('context');
      setResearchWorkbenchTab('steps');
      setInspectorOpen(true);
    }
  }

  const openResearchStepsDock = useCallback(() => {
    setInspectorView('context');
    setResearchWorkbenchTab('steps');
    setInspectorOpen(true);
  }, []);

  const registerFillSheetComposer = useCallback((fill: ((prompt: string) => void) | null) => {
    fillSheetComposerRef.current = fill;
  }, []);

  const handleSendFromSheet = useCallback(async (text: string): Promise<boolean> => {
    const submit = chatSubmitRef.current;
    const expectedSessionId = activeArtefactSessionRef.current;
    if (!submit) return false;
    if (expectedSessionId && selectedSession?.id !== expectedSessionId) {
      return false;
    }
    if (!splitChatOpen) {
      handleToggleSplitChat();
    }
    return submit(text);
  }, [handleToggleSplitChat, selectedSession?.id, splitChatOpen]);

  const handleSelectSheetSuggestion = useCallback((prompt: string) => {
    fillSheetComposerRef.current?.(prompt);
  }, []);

  const handleTranscriptScrollTop = useCallback((scrollTop: number) => {
    const raw = Math.max(0, Math.min(1, scrollTop / CARD_DOCK_SCROLL_PX));
    const quantized = Math.round(raw * 50) / 50;
    const sessionKey = selectedSession?.id ?? null;
    setCardScrollState((prev) => (
      prev.sessionId === sessionKey && prev.progress === quantized
        ? prev
        : { sessionId: sessionKey, progress: quantized }
    ));
  }, [selectedSession?.id]);

  // The open artefact's kind picks the split view's editor, empty-state sketch and suggestions.
  const mountedArtefactKind = (mountedArtefactId ? getCachedArtefact(mountedArtefactId)?.kind : null)
    ?? (sessionArtefact && sessionArtefact.id === mountedArtefactId ? sessionArtefact.kind : null);
  const splitEmptyKind = mountedArtefactKind && isEditableKind(mountedArtefactKind) ? mountedArtefactKind : 'sheet';
  const sheetEmptyState = useMemo(
    () => <SheetConversationEmptyState kind={splitEmptyKind} onSelectSuggestion={handleSelectSheetSuggestion} />,
    [handleSelectSheetSuggestion, splitEmptyKind],
  );

  if (experience.researchLibraryOpen) {
    return <div className="workspace-main workspace-page-enter flex h-full min-w-0 overflow-hidden">
      <ResearchLibraryPage menuButton={isMobile ? <MobileMenuButton onMenuClick={onMenuClick} /> : null} />
    </div>;
  }

  if (experience.pluginsOpen) {
    return <div key="plugins" className="workspace-main workspace-page-enter flex h-full min-w-0 overflow-hidden">
      <PluginsPage currentProjects={projects} menuButton={isMobile ? <MobileMenuButton onMenuClick={onMenuClick} /> : null}
        browserMinimized={tools.minimized.browser}
        onOpenBrowser={(url) => {
          // The server opens the page in the running browser, or as the first page of the one starting now.
          if (url) void api.browser.open(url).catch(() => undefined);
          tools.openBrowser(); setInspectorView('browser'); setInspectorOpen(true);
        }} />
      <WorkspaceInspectorDock mobile={isMobile} open={inspectorOpen && inspectorView === 'browser'} wide>
        <WorkspaceContextInspector view="browser" project={selectedProject} session={selectedSession} onBack={() => setInspectorOpen(false)} onFileOpen={handleFileOpen} />
      </WorkspaceInspectorDock>
    </div>;
  }

  if (isLoading) {
    return <WorkspaceStateView mode="loading" isMobile={isMobile} onMenuClick={onMenuClick} />;
  }

  if (experience.artefactsOpen) {
    const menuButton = isMobile ? <MobileMenuButton onMenuClick={onMenuClick} /> : null;
    const openSession = (sessionId: string) => {
      // An artefact's conversation runs in the Chat workspace.
      experience.enterSession(sessionId, 'chat');
      onNavigateToSession(sessionId);
    };
    return (
      <div key="artefacts" className="workspace-page-enter flex h-full min-h-0 flex-1 flex-col overflow-hidden">
        <ArtefactsPage
          menuButton={menuButton}
          onOpenArtefact={handleOpenArtefact}
          onArtefactCreated={() => onProjectsRefresh()}
          onOpenSession={openSession}
          onNewChat={() => experience.openHome('chat')}
        />
      </div>
    );
  }

  if (experience.scheduledTasksOpen) {
    return (
      <div key="scheduled-tasks" className="workspace-page-enter flex h-full min-h-0 flex-1 flex-col overflow-hidden">
        <ScheduledTasksPage
          menuButton={isMobile ? <MobileMenuButton onMenuClick={onMenuClick} /> : null}
          onOpenSession={(sessionId) => {
            experience.enterSession(sessionId);
            onNavigateToSession(sessionId);
          }}
          onStartChat={experience.startChatWithDraft}
        />
      </div>
    );
  }

  const isSheetSplit = Boolean(mountedArtefactId);
  const splitOpen = Boolean(mountedArtefactId && splitVisible);
  const showRightChat = !splitOpen || splitChatOpen;

  const header = (
    <IntegratedWorkspaceHeader
      project={selectedProject}
      session={selectedSession}
      mobile={isMobile}
      inspectorOpen={inspectorOpen}
      compact={splitOpen}
      compactTitle={t('sidebar:artefacts.editor.conversation.title')}
      headerArtefact={sessionArtefact && !splitOpen ? (
        <ArtefactSessionCard
          variant="header"
          artefact={sessionArtefact}
          onOpen={handleOpenArtefact}
          scrollProgress={cardScrollProgress}
        />
      ) : null}
      onDesktop={showClaudeDesktop && desktopStatus === 'ready' ? tools.openDesktop : undefined}
      minimizedTools={tools.minimized}
      onMenu={onMenuClick}
      onInspectorToggle={() => setInspectorOpen((value) => !value)}
      onTool={(tool) => {
        // The terminal and browser open once and then keep running until the user closes them.
        if (tool === 'shell' && selectedProject) tools.openTerminal(selectedProject, selectedSession);
        if (tool === 'browser') tools.openBrowser();
        setInspectorView(tool);
        setInspectorOpen(true);
      }}
      onTasks={() => (shouldShowTasksTab ? setActiveTab('tasks') : onShowSettings('tasks'))}
      onOpenPluginTab={(pluginName) => setActiveTab(`plugin:${pluginName}`)}
      onRenameSession={selectedSession ? (summary) => onRenameSession(selectedSession.id, summary) : undefined}
    />
  );

  if (!selectedProject && !isCodeHome && !isResearchHome && !mountedArtefactId) {
    return (
      <div ref={viewRef} className={`workspace-main flex h-full flex-col ${returningToWorkspace ? 'workspace-page-return' : ''}`}>
        {header}
          {/* Standalone chat is waiting for its working directory to be registered. */}
          <div className="workspace-preparing">
            <p role="status">
              {experience.homeError
                ? t('workspace.home.chatWorkspaceUnavailable')
                : t('workspace.home.preparingChat')}
            </p>
            <button onClick={() => experience.openHome('chat')}>{t('workspace.home.retry')}</button>
          </div>
      </div>
    );
  }

  return (
    <div ref={viewRef} className={`workspace-main flex h-full flex-col overflow-hidden ${returningToWorkspace ? 'workspace-page-return' : ''}`}>
      <div
        ref={splitStageRef}
        className={`workspace-split-stage ${splitOpen ? 'is-split-open' : ''} ${splitOpen && !splitChatOpen ? 'is-chat-collapsed' : ''} ${splitAnimating ? 'is-split-animating' : ''} ${chatToggling ? 'is-chat-toggling' : ''}`}
      >
        {mountedArtefactId && (
          <div
            ref={sheetPaneRef}
            className="workspace-sheet-pane"
            data-open={splitOpen ? 'true' : 'false'}
          >
            <div
              className="workspace-sheet-pane-inner"
              style={sheetLockWidth ? { width: `${sheetLockWidth}px` } : undefined}
            >
              <Suspense fallback={<WorkspaceStateView mode="loading" isMobile={isMobile} onMenuClick={onMenuClick} />}>
                <ArtefactEditor
                  key={mountedArtefactId}
                  artefactId={mountedArtefactId}
                  kind={mountedArtefactKind}
                  menuButton={isMobile ? <MobileMenuButton onMenuClick={onMenuClick} /> : null}
                  embeddedSplit
                  chatOpen={splitChatOpen}
                  onToggleChat={handleToggleSplitChat}
                  splitAnimating={splitAnimating}
                  externalRunning={chatProcessing}
                  onSendChatMessage={handleSendFromSheet}
                  registerFillComposer={registerFillSheetComposer}
                  onSessionResolved={handleArtefactSessionResolved}
                  onClose={experience.closeArtefact}
                  onOpenSession={experience.closeArtefact}
                />
              </Suspense>
            </div>
          </div>
        )}

        <div
          className="workspace-chat-stage"
          data-split={splitOpen ? 'true' : 'false'}
          data-chat-visible={showRightChat ? 'true' : 'false'}
          aria-hidden={!showRightChat || undefined}
        >
          <div className="workspace-chat-stage-inner">
            {header}

            <div className="flex min-h-0 flex-1 overflow-hidden">
              <div className={`flex min-h-0 min-w-[200px] flex-col overflow-hidden ${editorExpanded ? 'hidden' : ''} flex-1`}>
                <div className={`h-full ${activeTab === 'chat' ? 'block' : 'hidden'}`}>
                  <WorkspaceErrorBoundary showDetails>
                    <ChatInterface
                      researchAuto={isResearchMode ? { zh: isResearchZh, background: draftBackground } : undefined}
                      homeContent={
                        isCodeHome
                          ? <UsageDashboard folders={<WorkspaceFolderList />} />
                          : isResearchHome
                            ? ({ applyDraft }) => (
                              <ResearchHomeTemplates
                                onSelectTemplate={(template) => {
                                  applyDraft(localizeTemplate(template, isResearchZh).prompt);
                                  experience.setPendingResearchTemplateId(template.id);
                                  experience.setResearchWebSearch(template.defaultWebSearch);
                                }}
                                onOpenLibrary={experience.openResearchLibrary}
                              />
                            )
                            : undefined
                      }
                      composerLeading={isCodeHome ? <WorkspaceProjectPicker /> : undefined}
                      composerTopBar={
                        isResearchMode
                          ? ({ messages, isProcessing }) => (
                            <ResearchComposerTopBar
                              isHome={isResearchHome}
                              projectPicker={<WorkspaceProjectPicker />}
                              selectedProject={selectedProject}
                              webSearchEnabled={experience.researchWebSearch}
                              onToggleWebSearch={experience.setResearchWebSearch}
                              backgroundEnabled={researchPlan.plan?.settings.background ?? (researchPlan.plan ? false : draftBackground)}
                              backgroundLoading={researchPlan.loading}
                              onToggleBackground={background => {
                                if (researchPlan.plan) void researchPlan.updateSettings({ background });
                                else setResearchDraft({ id: draftId, background });
                              }}
                              messages={messages}
                              isProcessing={isProcessing}
                              unifiedSteps={isResearchHome ? undefined : researchPlan.unifiedSteps}
                              onOpenStepsPanel={isResearchHome ? undefined : openResearchStepsDock}
                            />
                          )
                          : undefined
                      }
                      hideComposer={splitOpen}
                      compactLayout={splitOpen}
                      emptyState={splitOpen ? sheetEmptyState : undefined}
                      onRegisterSubmit={isSheetSplit || isResearchMode ? registerChatSubmit : undefined}
                      onRegisterAbort={isResearchMode ? registerChatAbort : undefined}
                      onProcessingChange={isSheetSplit || isResearchMode ? setChatProcessing : undefined}
                      onMessagesChange={isResearchMode ? setResearchMessages : undefined}
                      onTranscriptScrollTop={sessionArtefact && !splitOpen ? handleTranscriptScrollTop : undefined}
                      transcriptHeader={sessionArtefact && !splitOpen ? (
                        <ArtefactSessionCard
                          artefact={sessionArtefact}
                          onOpen={handleOpenArtefact}
                          scrollProgress={cardScrollProgress}
                        />
                      ) : undefined}
                      composerPlaceholder={sessionArtefact && isEditableKind(sessionArtefact.kind)
                        ? t(`sidebar:${kindTextKey(sessionArtefact.kind, 'composerPlaceholder')}`)
                        : undefined}
                      isActive={activeTab === 'chat'}
                      selectedProject={selectedProject}
                      selectedSession={selectedSession}
                      ws={ws}
                      sendMessage={sendMessage}
                      onFileOpen={handleFileOpen}
                      onNavigateToSession={onNavigateToSession}
                      onSessionEstablished={handleWorkspaceSessionEstablished}
                      onShowSettings={onShowSettings}
                      showRawParameters={showRawParameters}
                      showThinking={showThinking}
                      showChangeSummary={!isResearchMode && changeSummaryEnabled}
                      researchFiles={isResearchMode ? researchPlan.deliverables : undefined}
                      onOpenChanges={openChanges}
                      sendByCtrlEnter={sendByCtrlEnter}
                      externalMessageUpdate={externalMessageUpdate}
                      newSessionTrigger={newSessionTrigger}
                      onShowAllTasks={tasksEnabled ? showAllTasks : null}
                    />
                  </WorkspaceErrorBoundary>
                </div>

                {activeTab === 'files' && (
                  <div className="h-full overflow-hidden">
                    <FileTree
                      selectedProject={selectedProject}
                      onFileOpen={handleFileOpen}
                      activeFilePath={editingFile?.path ?? null}
                      revealDirectory={revealDirectory}
                    />
                  </div>
                )}

                {activeTab === 'shell' && (
                  <div className="h-full w-full overflow-hidden">
                    <WorkspaceShellTab
                      project={selectedProject}
                      session={selectedSession}
                      isActive={activeTab === 'shell'}
                    />
                  </div>
                )}

                {activeTab === 'git' && (
                  <div className="h-full overflow-hidden">
                    <GitPanel
                      selectedProject={selectedProject}
                      isMobile={isMobile}
                      onFileOpen={handleFileOpen}
                      onProjectSelect={onProjectSelect}
                      onProjectsRefresh={onProjectsRefresh}
                    />
                  </div>
                )}

                {shouldShowTasksTab && <TaskMasterPanel isVisible={activeTab === 'tasks'} onBack={() => setActiveTab('chat')} />}

                {activeTab.startsWith('plugin:') && (
                  <div className="flex h-full flex-col overflow-hidden">
                    <div className="workspace-taskmaster-bar border-b border-border/60 pb-2">
                      <button
                        type="button"
                        onClick={() => setActiveTab('chat')}
                        className="workspace-taskmaster-back"
                      >
                        ← {t('commandPalette.navChat', { defaultValue: 'Back to chat' })}
                      </button>
                    </div>
                    <div className="min-h-0 flex-1 overflow-hidden">
                      <PluginTabContent
                        pluginName={activeTab.replace('plugin:', '')}
                        selectedProject={selectedProject}
                        selectedSession={selectedSession}
                      />
                    </div>
                  </div>
                )}
              </div>

              <EditorSidebar
                onContinueEditing={(path) => {
                  setActiveTab('chat');
                  paletteOps.insertComposerText(t('workspace.files.continuePrompt', { path }));
                }}
                onOpenSource={(path) => { handleFileOpen(path); }}
                editingFile={editingFile}
                isMobile={isMobile}
                editorExpanded={editorExpanded}
                editorWidth={editorWidth}
                isResizing={isEditorResizing}
                hasManualWidth={hasManualWidth}
                resizeHandleRef={resizeHandleRef}
                onResizeStart={handleResizeStart}
                onCloseEditor={handleCloseEditor}
                onToggleEditorExpand={handleToggleEditorExpand}
                onUnsavedChangesChange={handleUnsavedChangesChange}
                projectPath={selectedProject?.path}
                fillSpace={activeTab === 'files'}
              />
              <WorkspaceInspectorDock
                open={inspectorOpen && !splitOpen && (!editingFile || (!isMobile && inspectorView === 'files'))}
                mobile={isMobile}
                wide={inspectorView === 'browser' || inspectorView === 'changes'}
                compact={!isMobile && Boolean(editingFile) && inspectorView === 'files'}
              >
                {isResearchMode && inspectorView === 'context' ? (
                  <ResearchWorkbenchInspector
                    key={activeResearchSessionId ?? `draft-${experience.homeRequest}`}
                    sessionId={activeResearchSessionId}
                    draft={activeResearchSessionId ? undefined : {
                      templateId: experience.pendingResearchTemplateId,
                      selectTemplate: experience.setPendingResearchTemplateId,
                    }}
                    project={selectedProject}
                    activeTab={researchWorkbenchTab}
                    onSelectTab={setResearchWorkbenchTab}
                    controller={researchPlan}
                    webSearchEnabled={experience.researchWebSearch}
                    onToggleWebSearch={experience.setResearchWebSearch}
                    isProcessing={chatProcessing}
                    onFileOpen={openChatReference}
                    filesSlot={
                      selectedProject ? (
                        <FileTree
                          selectedProject={selectedProject}
                          onFileOpen={handleFileOpen}
                          activeFilePath={editingFile?.path ?? null}
                        />
                      ) : (
                        <p className="workspace-inspector-note">{t('workspace.inspector.chooseProject')}</p>
                      )
                    }
                  />
                ) : (
                  <WorkspaceContextInspector view={inspectorView} project={selectedProject} session={selectedSession}
                    onBack={() => setInspectorView('context')} onFileOpen={handleFileOpen}
                    activeFilePath={editingFile?.path ?? null}
                    changes={openedChanges} onSelectChange={(path) => setOpenedChanges((current) => current && { ...current, path })} />
                )}
              </WorkspaceInspectorDock>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export default React.memo(WorkspaceMain);
