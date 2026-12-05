import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { api } from '@/shared/api';
import type { Plugin, Project } from '@/shared/types';
import { sameProjectPath } from '@/modules/plugins/contributions/agentScope';

export type AgentScopeUpdate = { agentScope?: 'global' | 'projects'; agentProjects?: string[] };

type ProjectChoice = { path: string; name: string };

function baseName(value: string): string {
  const parts = value.replace(/\\/g, '/').replace(/\/+$/, '').split('/');
  return parts[parts.length - 1] || value;
}

/**
 * Where a plugin's Claude contributions apply: every project, or only the projects
 * the user ticks. The project list loads when "only the projects I pick" is on.
 */
export default function PluginAgentScope({
  plugin,
  saving,
  currentProjectPath,
  onChange,
}: {
  plugin: Plugin;
  saving: boolean;
  currentProjectPath: string | null;
  onChange: (update: AgentScopeUpdate) => void;
}) {
  const { t } = useTranslation('settings');
  const scope = plugin.agentScope ?? 'global';
  const picked = plugin.agentProjects ?? [];
  const declared = plugin.agent?.claudePlugin?.scope === 'projects';
  const [projects, setProjects] = useState<ProjectChoice[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (scope !== 'projects' || projects) return undefined;
    let cancelled = false;
    api.projects()
      .then(async (response) => {
        if (!response.ok) throw new Error(String(response.status));
        const data = (await response.json()) as Project[];
        if (cancelled) return;
        setProjects((Array.isArray(data) ? data : [])
          .map((project) => ({ path: project.fullPath || project.path || '', name: project.displayName || '' }))
          .filter((project) => project.path));
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => { cancelled = true; };
  }, [projects, scope]);

  // Known projects first, then picked paths the list no longer has (moved or archived projects).
  const rows: ProjectChoice[] = [...(projects ?? [])];
  for (const path of picked) {
    if (!rows.some((row) => sameProjectPath(row.path, path))) rows.push({ path, name: baseName(path) });
  }

  const toggle = (path: string, on: boolean) => {
    const rest = picked.filter((item) => !sameProjectPath(item, path));
    onChange({ agentProjects: on ? [...rest, path] : rest });
  };

  const name = `plugin-agent-scope-${plugin.name}`;
  return (
    <div className="space-y-2 rounded-lg border border-border/60 px-3 py-2.5" data-testid="plugin-agent-scope">
      <div className="space-y-0.5">
        <p className="text-xs font-medium text-foreground">{t('pluginDetails.claude.scope.title')}</p>
        <p className="text-xs text-muted-foreground">{t('pluginDetails.claude.scope.hint')}</p>
        {declared && <p className="text-xs text-muted-foreground">{t('pluginDetails.claude.scope.declared')}</p>}
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-foreground">
        {(['global', 'projects'] as const).map((value) => (
          <label key={value} className="flex items-center gap-1.5">
            <input
              type="radio"
              name={name}
              className="accent-primary"
              value={value}
              checked={scope === value}
              disabled={saving}
              onChange={() => onChange({ agentScope: value })}
            />
            {t(`pluginDetails.claude.scope.${value}`)}
          </label>
        ))}
      </div>
      {scope === 'projects' && (
        <div className="space-y-1">
          {picked.length === 0 && (
            <p className="text-xs text-amber-700 dark:text-amber-300">{t('pluginDetails.claude.scope.none')}</p>
          )}
          {!projects && !failed && picked.length === 0 && (
            <p className="text-xs text-muted-foreground">{t('pluginDetails.claude.scope.loading')}</p>
          )}
          {failed && <p className="text-xs text-destructive">{t('pluginDetails.claude.scope.loadFailed')}</p>}
          {rows.length > 0 && (
            <ul className="max-h-48 space-y-0.5 overflow-auto">
              {rows.map((row) => {
                const checked = picked.some((path) => sameProjectPath(path, row.path));
                const current = currentProjectPath !== null && sameProjectPath(row.path, currentProjectPath);
                return (
                  <li key={row.path}>
                    <label className="flex min-w-0 items-center gap-2 text-xs text-foreground">
                      <input
                        type="checkbox"
                        className="accent-primary"
                        checked={checked}
                        disabled={saving}
                        onChange={(event) => toggle(row.path, event.target.checked)}
                      />
                      <span className="shrink-0 font-medium">{row.name}</span>
                      {current && (
                        <span className="shrink-0 rounded bg-muted px-1 py-0.5 text-[10px] text-muted-foreground">
                          {t('pluginDetails.claude.scope.current')}
                        </span>
                      )}
                      <span className="min-w-0 truncate text-muted-foreground" dir="ltr" title={row.path}>{row.path}</span>
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
