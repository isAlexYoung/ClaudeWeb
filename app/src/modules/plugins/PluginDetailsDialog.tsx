import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Check, Copy, Download, Loader2, Trash2, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { api, readApiErrorMessage } from '@/shared/api';
import { usePlugins } from '@/modules/plugins/context/PluginsContext';
import {
  ENFORCED_PLUGIN_PERMISSIONS,
  getPluginPermissionState,
  getPluginSlots,
  isEnforcedPluginPermission,
} from '@/modules/plugins/pluginRuntime';
import type { PluginInstanceSnapshot } from '@/modules/plugins/pluginRuntime';
import PluginContributionsTab from '@/modules/plugins/contributions/PluginContributionsTab';
import PluginConfigForm from '@/modules/plugins/PluginConfigForm';
import { PERMISSION_RISK_CLASS } from '@/modules/plugins/permissionStyles';
import { hasClaudeContributions } from '@/modules/plugins/contributions/claudeContributions';
import { useMountedPluginViews } from '@/modules/plugins/contributions/mountedViews';
import { pluginDisplayName, usePluginStrings } from '@/modules/plugins/contributions/pluginI18n';
import { Button, Dialog, DialogContent, DialogTitle } from '@/shared/ui';
import type { Plugin, PluginLogEntry, PluginQueryUsage } from '@/shared/types';

export type PluginDetailsTab = 'config' | 'permissions' | 'contributions' | 'logs' | 'inspector';

const TABS: PluginDetailsTab[] = ['config', 'permissions', 'contributions', 'logs', 'inspector'];
const LOG_POLL_MS = 2000;
const MAX_VISIBLE_LOGS = 1000;

const RISK_CLASS = PERMISSION_RISK_CLASS;

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((item) => set.has(item));
}

function formatTime(timestamp: number): string {
  const date = new Date(timestamp);
  const pad = (value: number, size = 2) => String(value).padStart(size, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`;
}

/** "Since the server started: 3 calls, 1 failed, 0 over the limit · last at 12:03:04". */
function QueryUsageText({ usage }: { usage: PluginQueryUsage }) {
  const { t } = useTranslation('settings');
  return (
    <>
      {t('pluginDetails.queryUsage.summary', { calls: usage.calls, failures: usage.failures, refused: usage.refused })}
      {usage.lastAt !== null && ` · ${t('pluginDetails.queryUsage.last', { time: new Date(usage.lastAt).toLocaleString() })}`}
      {usage.running > 0 && ` · ${t('pluginDetails.queryUsage.running', { count: usage.running })}`}
    </>
  );
}

/** Remounted (via `key`) whenever the granted set changes, so a change from another tab or device resets the form. */
function PermissionsTab({ plugin, saved, onSaved }: { plugin: Plugin; saved: boolean; onSaved: (saved: boolean) => void }) {
  const { t } = useTranslation('settings');
  const { setPluginPermissions } = usePlugins();
  const state = useMemo(() => getPluginPermissionState(plugin), [plugin]);
  const [selected, setSelected] = useState<string[]>(state.granted);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const enforced = state.declared.filter(isEnforcedPluginPermission);
  const informational = state.declared.filter((name) => !isEnforcedPluginPermission(name));
  const dirty = !sameSet(selected, state.granted);

  const save = async (next: string[]) => {
    setSaving(true);
    setError(null);
    onSaved(false);
    const result = await setPluginPermissions(plugin.name, next);
    setSaving(false);
    if (!result.success) {
      setError(result.error || t('pluginDetails.permissions.saveFailed'));
      return;
    }
    onSaved(true);
  };

  if (state.declared.length === 0) {
    return <p className="text-sm text-muted-foreground">{t('pluginDetails.permissions.none')}</p>;
  }

  return (
    <div className="space-y-4">
      {enforced.length > 0 && (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">{t('pluginDetails.permissions.intro')}</p>
          {hasClaudeContributions(plugin) && <p className="text-xs text-muted-foreground">{t('pluginDetails.claude.hint')}</p>}
          <ul className="divide-y divide-border/50 rounded-lg border border-border/60">
            {enforced.map((name) => {
              const meta = ENFORCED_PLUGIN_PERMISSIONS.find((permission) => permission.name === name);
              const available = meta?.available !== false;
              const checked = selected.includes(name);
              return (
                <li key={name} className="flex items-start gap-3 px-3 py-2.5">
                  <input
                    id={`plugin-permission-${name}`}
                    type="checkbox"
                    className="mt-1 accent-primary"
                    checked={checked}
                    disabled={saving || (!available && !checked)}
                    onChange={(event) => {
                      onSaved(false);
                      setSelected((previous) => event.target.checked
                        ? [...new Set([...previous, name])]
                        : previous.filter((item) => item !== name));
                    }}
                  />
                  <label htmlFor={`plugin-permission-${name}`} className="min-w-0 flex-1 space-y-0.5">
                    <span className="flex flex-wrap items-center gap-2">
                      <code className="text-xs font-medium text-foreground">{name}</code>
                      {meta && <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${RISK_CLASS[meta.risk]}`}>{t(`pluginDetails.permissions.risk.${meta.risk}`)}</span>}
                      {!available && <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">{t('pluginDetails.permissions.notAvailable')}</span>}
                      {state.pending.includes(name) && !checked && <span className="text-[10px] text-amber-600 dark:text-amber-400">{t('pluginDetails.permissions.pending')}</span>}
                    </span>
                    <span className="block text-xs leading-5 text-muted-foreground">
                      {t(`pluginDetails.permissions.descriptions.${name.replace(':', '_')}`, { defaultValue: '' })}
                    </span>
                    {name === 'claude:query' && plugin.queryUsage && (
                      <span className="block text-[11px] text-muted-foreground" data-testid="plugin-query-usage">
                        <QueryUsageText usage={plugin.queryUsage} />
                      </span>
                    )}
                  </label>
                </li>
              );
            })}
          </ul>
          <div className="flex flex-wrap items-center justify-end gap-2">
            {saved && !dirty && <span role="status" className="inline-flex items-center gap-1 text-xs text-muted-foreground"><Check className="h-3.5 w-3.5" />{t('pluginDetails.permissions.saved')}</span>}
            {state.granted.length > 0 && (
              <Button variant="ghost" size="sm" disabled={saving} onClick={() => { setSelected([]); void save([]); }}>
                {t('pluginDetails.permissions.revokeAll')}
              </Button>
            )}
            <Button size="sm" disabled={saving || !dirty} onClick={() => void save(selected)}>
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {t('pluginDetails.permissions.save')}
            </Button>
          </div>
        </div>
      )}
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      {informational.length > 0 && (
        <div className="space-y-1.5">
          <h4 className="text-xs font-medium text-foreground">{t('pluginDetails.permissions.informational')}</h4>
          <p className="text-xs text-muted-foreground">{t('pluginDetails.permissions.informationalHint')}</p>
          <div className="flex flex-wrap gap-1.5">
            {informational.map((name) => <code key={name} className="rounded bg-muted px-1.5 py-0.5 text-[11px]">{name}</code>)}
          </div>
        </div>
      )}
    </div>
  );
}

/** Keyed by plugin name, so switching plugins starts from an empty log. */
function LogsTab({ plugin, active }: { plugin: Plugin; active: boolean }) {
  const { t } = useTranslation('settings');
  const [entries, setEntries] = useState<PluginLogEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [copied, setCopied] = useState(false);
  const lastSeqRef = useRef(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(true);

  const load = useCallback(async () => {
    try {
      const res = await api.plugins.logs(plugin.name, lastSeqRef.current || undefined);
      const data = await res.json();
      if (!res.ok) {
        setError(readApiErrorMessage(data) ?? t('pluginDetails.logs.loadFailed'));
        return;
      }
      const next = Array.isArray(data?.entries) ? data.entries as PluginLogEntry[] : [];
      setError(null);
      if (next.length > 0) {
        lastSeqRef.current = next[next.length - 1].seq;
        setEntries((previous) => [...previous, ...next].slice(-MAX_VISIBLE_LOGS));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t('pluginDetails.logs.loadFailed'));
    } finally {
      setLoaded(true);
    }
  }, [plugin.name, t]);

  useEffect(() => {
    if (!active) return undefined;
    void load();
    const timer = window.setInterval(() => { void load(); }, LOG_POLL_MS);
    return () => window.clearInterval(timer);
  }, [active, load]);

  useEffect(() => {
    const node = scrollRef.current;
    if (node && stickToBottomRef.current) node.scrollTop = node.scrollHeight;
  }, [entries]);

  const text = entries.map((entry) => `${formatTime(entry.timestamp)} [${entry.stream}] ${entry.text}`).join('\n');

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch { /* clipboard unavailable */ }
  };

  // The whole buffer with full dates, as a file the user can attach to a bug report.
  const download = () => {
    const lines = entries.map((entry) => `${new Date(entry.timestamp).toISOString()} [${entry.stream}] [${entry.level}] ${entry.text}`);
    const blob = new Blob([`${lines.join('\n')}\n`], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${plugin.name}-logs-${new Date().toISOString().replace(/[:.]/g, '-')}.log`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
  };

  const clear = async () => {
    try {
      const res = await api.plugins.clearLogs(plugin.name);
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        setError(readApiErrorMessage(data) ?? t('pluginDetails.logs.clearFailed'));
        return;
      }
      setEntries([]);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('pluginDetails.logs.clearFailed'));
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">{t('pluginDetails.logs.hint')}</p>
        <div className="flex shrink-0 gap-1">
          <Button variant="ghost" size="sm" disabled={entries.length === 0} onClick={() => void copy()} aria-label={t('pluginDetails.logs.copy')}>
            {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
            {t('pluginDetails.logs.copy')}
          </Button>
          <Button variant="ghost" size="sm" disabled={entries.length === 0} onClick={download} aria-label={t('pluginDetails.logs.download')}>
            <Download className="h-3.5 w-3.5" />
            {t('pluginDetails.logs.download')}
          </Button>
          <Button variant="ghost" size="sm" disabled={entries.length === 0} onClick={() => void clear()} aria-label={t('pluginDetails.logs.clear')}>
            <Trash2 className="h-3.5 w-3.5" />
            {t('pluginDetails.logs.clear')}
          </Button>
        </div>
      </div>
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      <div
        ref={scrollRef}
        onScroll={(event) => {
          const node = event.currentTarget;
          stickToBottomRef.current = node.scrollHeight - node.scrollTop - node.clientHeight < 24;
        }}
        data-testid="plugin-log-view"
        className="h-72 overflow-auto rounded-lg border border-border/60 bg-muted/30 p-2 font-mono text-[11px] leading-5"
      >
        {!loaded ? (
          <div className="flex h-full items-center justify-center text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /></div>
        ) : entries.length === 0 ? (
          <div className="flex h-full items-center justify-center text-muted-foreground">{t('pluginDetails.logs.empty')}</div>
        ) : entries.map((entry) => (
          <div key={entry.seq} className={`whitespace-pre-wrap break-words ${entry.level === 'error' ? 'text-red-600 dark:text-red-400' : entry.level === 'warn' ? 'text-amber-700 dark:text-amber-300' : 'text-foreground/85'}`}>
            <span className="text-muted-foreground">{formatTime(entry.timestamp)}</span>{' '}
            <span className="text-muted-foreground">[{entry.stream}]</span>{' '}
            {entry.text}
          </div>
        ))}
      </div>
    </div>
  );
}

function InspectorRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)] gap-3 py-1.5 text-xs">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words text-foreground">{children}</dd>
    </div>
  );
}

function InspectorTab({ plugin, active }: { plugin: Plugin; active: boolean }) {
  const { t } = useTranslation('settings');
  const { hostInfo, instanceManager, runtimeStates, pluginRevisions } = usePlugins();
  const [instances, setInstances] = useState<PluginInstanceSnapshot[]>([]);

  useEffect(() => {
    if (!active) return undefined;
    const read = () => setInstances(instanceManager.listInstances?.().filter((instance) => instance.pluginName === plugin.name) ?? []);
    read();
    const timer = window.setInterval(read, 1000);
    return () => window.clearInterval(timer);
  }, [active, instanceManager, plugin.name]);

  const slots = getPluginSlots(plugin);
  const mountedViews = useMountedPluginViews();
  const capabilities = new Set(hostInfo.capabilities);
  const runtime = runtimeStates[plugin.name];
  const none = t('pluginDetails.inspector.none');

  return (
    <dl className="divide-y divide-border/40">
      <InspectorRow label={t('pluginDetails.inspector.version')}>{plugin.version || '0.0.0'}{plugin.dev ? ` · ${t('pluginDetails.devBadge')}` : ''}</InspectorRow>
      <InspectorRow label={t('pluginDetails.inspector.api')}>
        {t('pluginDetails.inspector.apiValue', { host: hostInfo.apiVersion, min: plugin.minPluginApi ?? 1 })}
      </InspectorRow>
      <InspectorRow label={t('pluginDetails.inspector.slots')}>{slots.length ? slots.join(', ') : none}</InspectorRow>
      <InspectorRow label={t('pluginDetails.inspector.mounted')}>
        {instances.length === 0 ? none : instances.map((instance) => (
          <span key={instance.instanceKey} className="block">
            {instance.slots.join(', ') || none}
            {' · '}
            {instance.activated ? t('pluginDetails.inspector.activated') : t('pluginDetails.inspector.loaded')}
          </span>
        ))}
      </InspectorRow>
      <InspectorRow label={t('pluginDetails.inspector.runtime')}>
        {runtime ? `${runtime.status}${runtime.error ? ` – ${runtime.error}` : ''}` : none}
        {` · ${t('pluginDetails.inspector.revision', { revision: pluginRevisions[plugin.name] ?? 0 })}`}
      </InspectorRow>
      <InspectorRow label={t('pluginDetails.inspector.capabilities')}>
        {plugin.requiredCapabilities?.length ? (
          <span className="flex flex-wrap gap-1.5">
            {plugin.requiredCapabilities.map((capability) => (
              <span key={capability} className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 ${capabilities.has(capability) ? 'bg-muted' : 'bg-red-500/10 text-red-700 dark:text-red-300'}`}>
                {capabilities.has(capability) ? <Check className="h-3 w-3" /> : <X className="h-3 w-3" />}
                <code>{capability}</code>
              </span>
            ))}
          </span>
        ) : none}
      </InspectorRow>
      <InspectorRow label={t('pluginDetails.inspector.server')}>
        {plugin.server
          ? `${plugin.server} · ${plugin.serverRunning ? t('pluginDetails.inspector.running') : t('pluginDetails.inspector.stopped')}${plugin.serverError ? ` – ${plugin.serverError}` : ''}`
          : none}
      </InspectorRow>
      {plugin.queryUsage && (
        <InspectorRow label={t('pluginDetails.inspector.queries')}><QueryUsageText usage={plugin.queryUsage} /></InspectorRow>
      )}
      <InspectorRow label={t('pluginDetails.inspector.fonts')}>{plugin.fonts?.length ?? 0}</InspectorRow>
      <InspectorRow label={t('pluginDetails.inspector.source')}>
        {plugin.dev ? <code>{plugin.devPath}</code> : plugin.bundled ? t('pluginDetails.inspector.bundled') : plugin.sourceLabel || plugin.repoUrl || none}
        {plugin.pinned && <span className="ms-1.5 rounded bg-muted px-1.5 py-0.5 text-[10px]">{t('pluginDetails.inspector.pinned')}</span>}
      </InspectorRow>
      <InspectorRow label={t('pluginDetails.inspector.dependencies')}>
        {plugin.dependencyState?.length ? plugin.dependencyState.map((dependency) => (
          <span key={dependency.name} className={`block ${dependency.status === 'ok' ? '' : 'text-amber-700 dark:text-amber-300'}`}>
            <code>{dependency.name}</code> {dependency.range}
            {' · '}
            {t(`pluginDetails.inspector.dependency.${dependency.status}`, { version: dependency.installedVersion ?? '' })}
          </span>
        )) : none}
      </InspectorRow>
      <InspectorRow label={t('pluginDetails.inspector.provides')}>
        {plugin.provides?.length ? (
          <span className="flex flex-wrap gap-1.5">
            {plugin.provides.map((service) => (
              <code key={service.name} className="rounded bg-muted px-1.5 py-0.5" title={service.description ?? undefined}>
                {service.name}@{service.version}{service.server ? ' (server)' : ''}
              </code>
            ))}
          </span>
        ) : none}
      </InspectorRow>
      <InspectorRow label={t('pluginDetails.inspector.onPage')}>
        {mountedViews.length === 0 ? none : (
          <span className="block space-y-0.5" data-testid="plugin-inspector-on-page">
            {mountedViews.map((view) => (
              <span
                key={view.id}
                className={`block ${view.pluginName === plugin.name ? 'font-medium' : 'text-muted-foreground'} ${view.status === 'failed' ? 'text-red-600 dark:text-red-400' : ''}`}
                title={view.error ?? undefined}
              >
                <code>{view.slot}</code>
                {' · '}
                <code>{view.pluginName}:{view.viewId}</code>
                {' · '}
                {t(`pluginDetails.inspector.viewStatus.${view.status}`)}
              </span>
            ))}
          </span>
        )}
      </InspectorRow>
    </dl>
  );
}

/** Keyed by plugin and requested tab, so opening the dialog always starts on the tab that was asked for. */
function PluginDetailsBody({ plugin, initialTab, onClose }: { plugin: Plugin; initialTab: PluginDetailsTab; onClose: () => void }) {
  const { t, i18n } = useTranslation('settings');
  usePluginStrings([plugin], i18n.language);
  const tabs = plugin.configSchema ? TABS : TABS.filter((key) => key !== 'config');
  const [tab, setTab] = useState<PluginDetailsTab>(tabs.includes(initialTab) ? initialTab : 'permissions');
  const [permissionsSaved, setPermissionsSaved] = useState(false);
  const grantedKey = getPluginPermissionState(plugin).granted.join('|');

  return (
          <div className="flex max-h-[85vh] flex-col">
            <div className="flex items-start justify-between gap-3 border-b border-border/50 px-5 py-4">
              <div className="min-w-0">
                <h3 className="flex flex-wrap items-center gap-2 text-base font-medium">
                  {pluginDisplayName(plugin, i18n.language) || plugin.name}
                  {plugin.dev && <span className="rounded bg-sky-500/10 px-1.5 py-0.5 text-[10px] font-medium text-sky-700 dark:text-sky-300">{t('pluginDetails.devBadge')}</span>}
                </h3>
                <p className="text-xs text-muted-foreground">{plugin.name} · v{plugin.version || '0.0.0'}</p>
              </div>
              <Button variant="ghost" size="sm" className="h-8 w-8 p-0" onClick={onClose} aria-label={t('common:close', { defaultValue: 'Close' })}><X className="h-4 w-4" /></Button>
            </div>
            <div className="flex gap-1 border-b border-border/50 px-5 py-2" role="tablist" aria-label={t('pluginDetails.tabsLabel')}>
              {tabs.map((key) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={tab === key}
                  onClick={() => setTab(key)}
                  className={`rounded-lg px-3 py-1.5 text-xs transition-colors focus-visible:ring-2 focus-visible:ring-ring ${tab === key ? 'bg-muted font-medium text-foreground' : 'text-muted-foreground hover:text-foreground'}`}
                >
                  {t(`pluginDetails.tabs.${key}`)}
                  {key === 'permissions' && (plugin.pendingPermissions?.length ?? 0) > 0 && <span className="ms-1.5 inline-block h-1.5 w-1.5 rounded-full bg-amber-500 align-middle" />}
                </button>
              ))}
            </div>
            <div className="min-h-0 flex-1 overflow-auto px-5 py-4" role="tabpanel">
              {tab === 'config' && <PluginConfigForm key={plugin.name} plugin={plugin} />}
              {tab === 'permissions' && <PermissionsTab key={grantedKey} plugin={plugin} saved={permissionsSaved} onSaved={setPermissionsSaved} />}
              {tab === 'contributions' && <PluginContributionsTab key={plugin.name} plugin={plugin} />}
              {tab === 'logs' && <LogsTab key={plugin.name} plugin={plugin} active={tab === 'logs'} />}
              {tab === 'inspector' && <InspectorTab plugin={plugin} active={tab === 'inspector'} />}
            </div>
          </div>
  );
}

/** Per-plugin settings, permissions, logs and an inspector of slots, capabilities and the live runtime. */
export default function PluginDetailsDialog({
  plugin,
  initialTab = 'permissions',
  onClose,
}: {
  plugin: Plugin | null;
  initialTab?: PluginDetailsTab;
  onClose: () => void;
}) {
  const { t } = useTranslation('settings');
  return (
    <Dialog open={Boolean(plugin)} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-w-2xl">
        <DialogTitle>{t('pluginDetails.title', { name: plugin?.displayName || plugin?.name || '' })}</DialogTitle>
        {plugin && <PluginDetailsBody key={`${plugin.name}:${initialTab}`} plugin={plugin} initialTab={initialTab} onClose={onClose} />}
      </DialogContent>
    </Dialog>
  );
}
