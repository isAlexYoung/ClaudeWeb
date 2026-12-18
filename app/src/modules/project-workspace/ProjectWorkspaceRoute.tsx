import { memo } from 'react';
import { useNavigate, useParams } from 'react-router-dom';

import { ResearchProvider } from '@/modules/research';
import { useLoginActivity } from '@/modules/auth';
import { PaletteOpsProvider } from '@/modules/command-palette';
import { ProjectsStateProvider } from '@/modules/project-workspace/context/ProjectsStateContext';
import {
  SessionProtectionProvider,
  useSessionProtectionActions,
} from '@/shared/context/SessionProtectionContext';
import { useWebSocket } from '@/shared/context/WebSocketContext';
import { WorkspaceExperienceProvider } from '@/shared/context/WorkspaceExperienceContext';
import { SubscriptionQuotaProvider } from '@/shared/context/SubscriptionQuotaContext';
import { useDeviceSettings } from '@/shared/hooks/useDeviceSettings';
import { useVisualViewportKeyboardOffset } from '@/modules/project-workspace/hooks/useVisualViewportKeyboardOffset';
import ProjectWorkspaceShell from '@/modules/project-workspace/ProjectWorkspaceShell';
import { WorkspaceToolsProvider } from '@/modules/project-workspace/context/WorkspaceToolsContext';

const MemoizedProjectWorkspaceRouteContent = memo(ProjectWorkspaceRouteContent);

/** This module's only public export: rendered by App for the "/" and "/session/:sessionId" routes. */
export default function ProjectWorkspaceRoute() {
  return (
    <WorkspaceExperienceProvider><SubscriptionQuotaProvider><SessionProtectionProvider>
      <PaletteOpsProvider><WorkspaceToolsProvider>
        <ResearchProvider><MemoizedProjectWorkspaceRouteContent /></ResearchProvider>
      </WorkspaceToolsProvider></PaletteOpsProvider>
    </SessionProtectionProvider></SubscriptionQuotaProvider></WorkspaceExperienceProvider>
  );
}

function ProjectWorkspaceRouteContent() {
  const navigate = useNavigate();
  const { sessionId } = useParams<{ sessionId?: string }>();
  const { isMobile } = useDeviceSettings({ trackPWA: false });
  const { ws, sendMessage, subscribe } = useWebSocket();
  const { isSessionProcessing, markSessionProcessing, markSessionIdle } = useSessionProtectionActions();

  useVisualViewportKeyboardOffset();
  useLoginActivity();

  return (
    <ProjectsStateProvider
      sessionId={sessionId}
      navigate={navigate}
      subscribe={subscribe}
      isMobile={isMobile}
      isSessionProcessing={isSessionProcessing}
      markSessionProcessing={markSessionProcessing}
      markSessionIdle={markSessionIdle}
    >
      <ProjectWorkspaceShell
        isMobile={isMobile}
        ws={ws}
        sendMessage={sendMessage}
        navigate={navigate}
      />
    </ProjectsStateProvider>
  );
}
