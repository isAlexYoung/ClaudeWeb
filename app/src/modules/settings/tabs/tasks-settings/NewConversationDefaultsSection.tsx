import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { MenuSelect } from '@/modules/scheduled-tasks';
import SettingsRow from '@/modules/settings/SettingsRow';
import SettingsSection from '@/modules/settings/SettingsSection';
import { api } from '@/shared/api';
import { CLAUDE_PERMISSION_MODES, DEFAULT_EFFORT_VALUE } from '@/shared/constants';
import { useNewConversationDefaults } from '@/shared/hooks/useNewConversationDefaults';
import type { NewConversationDefaults, PermissionMode, ProviderModelsDefinition, WorkspaceMode } from '@/shared/types';
import { writeNewConversationDefaults } from '@/shared/userSettings';
import { catalogModelName } from '@/shared/utils';

const LAST_USED = '';
const SELECT_WIDTH = 'w-full sm:w-48';

function ModeDefaults({ mode, catalog, permissionModes }: {
  mode: WorkspaceMode;
  catalog: ProviderModelsDefinition | null;
  permissionModes: readonly PermissionMode[];
}) {
  const { t } = useTranslation(['settings', 'chat']);
  const saved = useNewConversationDefaults(mode);
  const availableModels = catalog?.OPTIONS.filter((option) => !option.unavailable && !/\[1m\]/i.test(option.value)) ?? [];
  const modeLabel = mode === 'chat' ? 'Chat' : mode === 'research' ? 'Research' : 'Code';
  const modelLabel = t('newConversationDefaults.model');
  const effortLabel = t('newConversationDefaults.effort');
  const permissionLabel = t('newConversationDefaults.permission');
  const lastUsed = { value: LAST_USED, label: t('newConversationDefaults.lastUsed') } as const;
  const selectedModel = availableModels.find((option) => option.value === saved.model);
  const lastUsedModel = localStorage.getItem('claude-model');
  const accountDefault = availableModels.find((option) => option.value === catalog?.DEFAULT);
  const effortLevelsFor = (model: string | null | undefined) => (
    availableModels.find((option) => option.value === model) ?? accountDefault
  )?.effort?.values ?? [];
  const effortLevels = effortLevelsFor(saved.model ?? lastUsedModel);
  const savedEffort = effortLevels.some(({ value }) => value === saved.effort)
    ? saved.effort : saved.effort ? DEFAULT_EFFORT_VALUE : LAST_USED;
  const save = (change: Partial<NewConversationDefaults>) => writeNewConversationDefaults(mode, { ...saved, ...change });

  return (
    <div>
      <h4 className="py-2 text-sm font-medium text-foreground">{modeLabel}</h4>
      <SettingsRow label={modelLabel}>
        <MenuSelect
          className={SELECT_WIDTH} align="end" ariaLabel={modeLabel + ' ' + modelLabel}
          disabled={!catalog} value={selectedModel?.value ?? LAST_USED}
          options={[lastUsed, ...availableModels.map((option) => ({
            value: option.value,
            label: catalogModelName(option) || option.label,
          }))]}
          onChange={(model) => {
            const levels = effortLevelsFor(model || lastUsedModel);
            const effort = saved.effort && saved.effort !== DEFAULT_EFFORT_VALUE
              && !levels.some(({ value }) => value === saved.effort) ? DEFAULT_EFFORT_VALUE : saved.effort;
            save({ model: model || undefined, effort });
          }}
        />
      </SettingsRow>
      <SettingsRow label={effortLabel}>
        <MenuSelect
          className={SELECT_WIDTH} align="end" ariaLabel={modeLabel + ' ' + effortLabel}
          disabled={!catalog} value={savedEffort ?? LAST_USED}
          options={[
            lastUsed,
            { value: DEFAULT_EFFORT_VALUE, label: t('workspace.modelMenu.defaultModel', { ns: 'chat' }) },
            ...effortLevels.map(({ value }) => ({ value, label: t('workspace.modelMenu.levels.' + value, { ns: 'chat', defaultValue: value }) })),
          ]}
          onChange={(effort) => save({ effort: effort || undefined })}
        />
      </SettingsRow>
      <SettingsRow label={permissionLabel}>
        <MenuSelect<PermissionMode | ''>
          className={SELECT_WIDTH} align="end" ariaLabel={modeLabel + ' ' + permissionLabel}
          value={saved.permissionMode && permissionModes.includes(saved.permissionMode) ? saved.permissionMode : LAST_USED}
          options={[lastUsed, ...permissionModes.map((value) => ({
            value,
            label: t('workspace.permissionModes.' + value, { ns: 'chat', defaultValue: value }),
          }))]}
          onChange={(value) => save({ permissionMode: value || undefined })}
        />
      </SettingsRow>
    </div>
  );
}

/** Rendered by TasksSettingsTab to configure independent defaults for Chat and Code. */
export default function NewConversationDefaultsSection() {
  const { t } = useTranslation('settings');
  // Both groups use the account's current catalog and wait for it before accepting model changes.
  const [catalog, setCatalog] = useState<ProviderModelsDefinition | null>(null);
  // Use the same permission capability response as the composer, with its initial fallback.
  const [permissionModes, setPermissionModes] = useState<readonly PermissionMode[]>(CLAUDE_PERMISSION_MODES);

  useEffect(() => {
    let disposed = false;
    void (async () => {
      try {
        const response = await api.providers.models('claude');
        const payload = await response.json();
        if (!disposed && response.ok && payload.success && payload.data?.models) setCatalog(payload.data.models);
      } catch { /* Leave the model fields disabled when the account catalog cannot be read. */ }
    })();
    void (async () => {
      try {
        const response = await api.providers.capabilities();
        const payload = await response.json();
        const values: unknown = payload.data?.providers?.find((entry: { provider: string }) => entry.provider === 'claude')?.permissionModes;
        const modes = CLAUDE_PERMISSION_MODES.filter((mode) => Array.isArray(values) && values.includes(mode));
        if (!disposed && response.ok && payload.success && modes.length) setPermissionModes(modes);
      } catch { /* The standard Claude modes are available as a fallback. */ }
    })();
    return () => { disposed = true; };
  }, []);

  return (
    <SettingsSection title={t('newConversationDefaults.title')} description={t('newConversationDefaults.description')}>
      <ModeDefaults mode="chat" catalog={catalog} permissionModes={permissionModes} />
      <ModeDefaults mode="project" catalog={catalog} permissionModes={permissionModes} />
    </SettingsSection>
  );
}
