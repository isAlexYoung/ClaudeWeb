import { AlertTriangle, Info, Layers, Loader2, Puzzle, RefreshCw, ShieldAlert, SlidersHorizontal, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import PluginIcon from '@/modules/plugins/PluginIcon';
import type { SettingsExtensionItem } from '@/shared/types';

type ExtensionCardProps = {
  item: SettingsExtensionItem;
  busy: boolean;
  error?: string;
  canOpenPanel: boolean;
  canRemove: boolean;
  canActivateBackground: boolean;
  onOpenPanel: () => void;
  onRefresh: () => void;
  onRemove: () => void;
  onToggle: (enabled: boolean) => void;
  onActivateBackground: () => void;
  onInspect?: () => void;
  /** Plugins (and what they provide): opens settings, permissions, contributions, logs and the inspector. */
  onDetails?: (tab?: 'config' | 'permissions' | 'contributions' | 'logs' | 'inspector') => void;
  /** Name of the plugin a provided skill or MCP server comes from. */
  providerName?: string;
};

/** Used by ExtensionsSettingsPage to give plugins, MCP and skills identical cards and controls. */
export default function ExtensionCard({ item, busy, error, canOpenPanel, canRemove, canActivateBackground, onOpenPanel, onRefresh, onRemove, onToggle, onActivateBackground, onInspect, onDetails, providerName }: ExtensionCardProps) {
  const { t } = useTranslation('settings');
  const initial = Array.from(item.name.trim())[0]?.toLocaleUpperCase() || '?';
  const provided = item.kind === 'provided';
  const shownKind = item.kind === 'provided' ? item.providedKind : item.kind;
  const type = shownKind === 'plugin' ? t('extensions.types.plugin') : shownKind === 'mcp' ? 'MCP' : 'Skills';
  const pluginError = item.kind === 'plugin'
    ? item.source.incompatibilityReason || item.source.serverError
    : null;
  const incompatible = item.kind === 'plugin' && item.source.compatible === false;
  const isDev = item.kind === 'plugin' && item.source.dev === true;
  const pendingPermissions = item.kind === 'plugin' ? item.source.pendingPermissions ?? [] : [];
  const unmetDependencies = item.kind === 'plugin' ? (item.source.dependencyState ?? []).filter(dependency => dependency.status !== 'ok') : [];
  const iconButton = 'inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40';

  return (
    <article data-extension-id={item.id} data-extension-kind={item.kind} aria-label={item.name} className={`extension-card flex min-w-0 flex-col gap-3 border-b border-border/50 px-1 py-4 transition-opacity duration-200 sm:flex-row sm:items-center sm:gap-4 ${item.enabled ? '' : 'opacity-80'}`}>
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <div aria-hidden="true" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-muted/60 text-lg font-medium text-foreground/75">
          {item.kind === 'plugin' ? <PluginIcon pluginName={item.source.name} iconFile={item.source.icon} fallbackText={initial} className="flex h-6 w-6 items-center justify-center [&>svg]:h-6 [&>svg]:w-6" /> : initial}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <h4 className="break-words text-sm font-medium leading-5 text-foreground">{onInspect ? <button type="button" onClick={onInspect} disabled={busy} aria-label={`${t('extensions.edit')} ${item.name}`} className="text-start underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring">{item.name}</button> : item.name}</h4>
            <span className="text-[10px] font-medium leading-4 text-muted-foreground">{type}</span>
            {isDev && <span className="rounded bg-sky-500/10 px-1.5 text-[10px] font-medium leading-4 text-sky-700 dark:text-sky-300">{t('pluginDetails.devBadge')}</span>}
          </div>
          {item.description && <p className="mt-1 line-clamp-2 break-words text-xs leading-5 text-muted-foreground" title={item.description}>{item.description}</p>}
          {provided && onDetails && <button type="button" onClick={() => onDetails('contributions')} className="mt-1 inline-flex items-center gap-1 text-start text-xs leading-5 text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring" data-testid="extension-provided-by"><Puzzle className="h-3.5 w-3.5 shrink-0" />{t('extensions.providedBy', { name: providerName || item.source.name })}</button>}
          {pendingPermissions.length > 0 && onDetails && <button type="button" onClick={() => onDetails('permissions')} className="mt-1 inline-flex items-center gap-1 text-start text-xs leading-5 text-amber-700 underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring dark:text-amber-300"><ShieldAlert className="h-3.5 w-3.5 shrink-0" />{t('pluginDetails.pendingNotice', { count: pendingPermissions.length })}</button>}
          {unmetDependencies.length > 0 && onDetails && <button type="button" onClick={() => onDetails('inspector')} className="mt-1 inline-flex items-center gap-1 text-start text-xs leading-5 text-amber-700 underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring dark:text-amber-300"><AlertTriangle className="h-3.5 w-3.5 shrink-0" />{t('pluginDetails.unmetDependencies', { names: unmetDependencies.map(dependency => `${dependency.name} ${dependency.range}`).join(', ') })}</button>}
          {(error || pluginError) && <p role="alert" className="mt-1 break-words text-xs leading-5 text-destructive">{error || pluginError}</p>}
        </div>
      </div>
      <div className="flex shrink-0 items-center justify-end gap-1 ps-[52px] sm:ps-0">
        {canActivateBackground && <button type="button" className={iconButton} disabled={busy} onClick={onActivateBackground} aria-label={`${t('pluginSettings.useAsBackground')} ${item.name}`} title={t('pluginSettings.useAsBackground')}><Layers className="h-3.5 w-3.5" /></button>}
        {canOpenPanel && <button type="button" onClick={onOpenPanel} disabled={busy || !item.enabled || incompatible} className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40"><SlidersHorizontal className="h-3.5 w-3.5" />{t('pluginSettings.openPanel')}</button>}
        {onDetails && !provided && <button type="button" className={iconButton} onClick={() => onDetails()} aria-label={`${t('pluginDetails.open')} ${item.name}`} title={t('pluginDetails.open')}><Info className="h-3.5 w-3.5" /></button>}
        <button type="button" className={iconButton} disabled={busy} onClick={onRefresh} aria-label={`${t('extensions.refresh')} ${item.name}`} title={t('extensions.refresh')}>{busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}</button>
        {canRemove && <button type="button" className={`${iconButton} hover:text-destructive`} disabled={busy} onClick={onRemove} aria-label={`${t('extensions.remove')} ${item.name}`} title={t('extensions.remove')}><Trash2 className="h-3.5 w-3.5" /></button>}
        <button type="button" role="switch" aria-checked={item.enabled} aria-label={`${t('extensions.enable')} ${item.name}`} title={provided ? t('extensions.providedSwitch') : undefined} disabled={busy || incompatible || provided} onClick={() => onToggle(!item.enabled)} className={`relative ms-2 h-[22px] w-10 shrink-0 rounded-full transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:opacity-40 ${item.enabled ? 'bg-primary' : 'bg-muted-foreground/25'}`}>
          <span className={`absolute start-[3px] top-[3px] h-4 w-4 rounded-full bg-background shadow-sm transition-transform duration-200 motion-reduce:transition-none ${item.enabled ? 'translate-x-[18px] rtl:-translate-x-[18px]' : 'translate-x-0'}`} />
        </button>
      </div>
    </article>
  );
}
