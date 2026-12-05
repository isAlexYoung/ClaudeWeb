import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { hasClaudeContributions } from '@/modules/plugins/contributions/claudeContributions';
import { isInsideProjects } from '@/modules/plugins/contributions/agentScope';
import PluginAgentScope, { type AgentScopeUpdate } from '@/modules/plugins/contributions/PluginAgentScope';
import { useOptionalPlugins } from '@/modules/plugins/context/PluginsContext';
import type { Plugin } from '@/shared/types';

function Status({ plugin, permission, off, elsewhere }: { plugin: Plugin; permission: string; off?: boolean; elsewhere: boolean }) {
  const { t } = useTranslation('settings');
  const granted = (plugin.grantedPermissions ?? []).includes(permission);
  const state = !plugin.enabled ? 'pluginOff'
    : !granted ? 'notGranted'
      : elsewhere ? 'otherProject'
        : off ? 'turnedOff'
          : 'active';
  const tone = state === 'active'
    ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
    : 'bg-muted text-muted-foreground';
  return (
    <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${tone}`} data-state={state}>
      {t(`pluginDetails.claude.state.${state}`, { permission })}
    </span>
  );
}

function Group({ title, status, children }: { title: string; status: ReactNode; children: ReactNode }) {
  return (
    <li className="space-y-1.5 px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="font-medium text-foreground">{title}</span>
        {status}
      </div>
      {children}
    </li>
  );
}

function Names({ label, names, prefix = '' }: { label: string; names: string[]; prefix?: string }) {
  if (names.length === 0) return null;
  return (
    <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
      <span>{label}</span>
      {names.map((name) => <code key={name} className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-foreground">{prefix}{name}</code>)}
    </p>
  );
}

/**
 * What a plugin adds to Claude itself: its native Claude Code plugin (commands,
 * subagents, skills, MCP servers), hooks, tools and system prompt text — each with
 * whether it is in effect in the open project. The system prompt text can be left
 * out on its own, and everything can be limited to the projects the user picks.
 */
export default function PluginClaudeSection({
  plugin,
  saving,
  onSystemPrompt,
  onScope,
}: {
  plugin: Plugin;
  saving: boolean;
  onSystemPrompt: (enabled: boolean) => void;
  onScope: (update: AgentScopeUpdate) => void;
}) {
  const { t } = useTranslation('settings');
  const currentProjectPath = useOptionalPlugins()?.workspaceContext.project?.path ?? null;
  const agent = plugin.agent;
  if (!agent || !hasClaudeContributions(plugin)) return null;
  const inventory = plugin.claudeInventory;
  const promptEnabled = plugin.systemPromptEnabled !== false;
  // Project-scoped and the open project (or no project) is not one of the picked ones.
  const elsewhere = plugin.agentScope === 'projects' && !isInsideProjects(currentProjectPath, plugin.agentProjects ?? []);

  return (
    <section className="space-y-2" aria-labelledby={`plugin-claude-${plugin.name}`}>
      <h4 id={`plugin-claude-${plugin.name}`} className="text-xs font-medium text-foreground">{t('pluginDetails.claude.title')}</h4>
      <p className="text-xs text-muted-foreground">{t('pluginDetails.claude.hint')}</p>
      <PluginAgentScope plugin={plugin} saving={saving} currentProjectPath={currentProjectPath} onChange={onScope} />
      <ul className="divide-y divide-border/50 rounded-lg border border-border/60">
        {agent.claudePlugin && (
          <Group title={t('pluginDetails.claude.native')} status={<Status plugin={plugin} permission="claude:plugin" elsewhere={elsewhere} />}>
            {inventory ? (
              <>
                <Names label={t('pluginInstallReview.claudeCommands')} names={inventory.commands} prefix={`/${inventory.name ?? plugin.name}:`} />
                <Names label={t('pluginInstallReview.claudeAgents')} names={inventory.agents} />
                <Names label={t('pluginInstallReview.claudeSkills')} names={inventory.skills} />
                <Names label={t('pluginInstallReview.claudeMcp')} names={inventory.mcpServers} />
                {inventory.hooks && <p className="text-xs text-muted-foreground">{t('pluginInstallReview.claudeNativeHooks')}</p>}
              </>
            ) : (
              <p className="text-xs text-amber-700 dark:text-amber-300">{t('pluginDetails.claude.nativeMissing', { path: agent.claudePlugin.path })}</p>
            )}
          </Group>
        )}
        {agent.hooks.length > 0 && (
          <Group title={t('pluginInstallReview.claudeHooks')} status={<Status plugin={plugin} permission="agent:hooks" elsewhere={elsewhere} />}>
            <p className="flex flex-wrap gap-1.5">
              {agent.hooks.map((hook, index) => (
                <code key={`${hook.event}:${hook.matcher ?? ''}:${index}`} className="rounded bg-muted px-1.5 py-0.5 text-[11px]">
                  {hook.event}{hook.matcher ? ` (${hook.matcher})` : ''}
                </code>
              ))}
            </p>
          </Group>
        )}
        {agent.tools.length > 0 && (
          <Group title={t('pluginInstallReview.claudeTools')} status={<Status plugin={plugin} permission="agent:tools" elsewhere={elsewhere} />}>
            <ul className="space-y-0.5">
              {agent.tools.map((tool) => (
                <li key={tool.name} className="text-xs text-muted-foreground"><code className="text-foreground">{tool.name}</code> — {tool.description}</li>
              ))}
            </ul>
          </Group>
        )}
        {agent.systemPromptAppend && (
          <Group title={t('pluginInstallReview.claudePrompt')} status={<Status plugin={plugin} permission="claude:plugin" off={!promptEnabled} elsewhere={elsewhere} />}>
            <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded bg-muted px-2 py-1.5 text-[11px] leading-5" data-testid="plugin-system-prompt">{agent.systemPromptAppend}</pre>
            <label className="flex items-center gap-2 text-xs text-foreground">
              <input
                type="checkbox"
                className="accent-primary"
                checked={promptEnabled}
                disabled={saving}
                onChange={(event) => onSystemPrompt(event.target.checked)}
              />
              {t('pluginDetails.claude.includePrompt')}
            </label>
          </Group>
        )}
      </ul>
    </section>
  );
}
