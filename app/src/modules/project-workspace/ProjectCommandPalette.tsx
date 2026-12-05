import { memo, useMemo } from 'react';

import { useProjectCommandState } from '@/modules/project-workspace/context/ProjectsStateContext';
import { CommandPalette } from '@/modules/command-palette';
import type { PalettePluginCommand } from '@/modules/command-palette';
import { PluginIcon, usePluginCommands } from '@/modules/plugins';

/** Rendered by ProjectWorkspaceShell to bind this module's project state, and the plugins' commands, to the command-palette module. */
function ProjectCommandPalette() {
  const {
    selectedProject,
    handleNewSession,
    openSettings,
    setActiveTab,
  } = useProjectCommandState();

  const commands = usePluginCommands();
  const pluginCommands = useMemo<PalettePluginCommand[]>(() => commands.map((command) => ({
    key: command.key,
    label: command.category ? `${command.category}: ${command.title}` : command.title,
    keywords: `${command.pluginLabel} ${command.key}`,
    icon: command.icon
      ? <PluginIcon pluginName={command.pluginName} iconFile={command.icon} className="h-4 w-4 shrink-0 text-muted-foreground" />
      : null,
    shortcut: command.shortcut,
    run: command.run,
  })), [commands]);

  return (
    <CommandPalette
      selectedProject={selectedProject}
      onStartNewChat={handleNewSession}
      onOpenSettings={openSettings}
      onShowTab={setActiveTab}
      pluginCommands={pluginCommands}
    />
  );
}

export default memo(ProjectCommandPalette);
