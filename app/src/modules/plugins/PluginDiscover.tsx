import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Loader2, Plus, Puzzle, RefreshCw, Search, ShieldCheck, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { api, readApiErrorMessage } from '@/shared/api';
import { usePlugins } from '@/modules/plugins/context/PluginsContext';
import type { InstallPluginResult } from '@/modules/plugins/context/PluginsContext';
import PluginLink from '@/modules/plugins/PluginLink';
import { indexText } from '@/modules/plugins/pluginIndexText';
import { ICONS } from '@/modules/plugins/sharedIcons';
import { Button, Input } from '@/shared/ui';
import type { PluginIndexListing, PluginIndexPlugin } from '@/shared/types';

const EMPTY: PluginIndexListing = { indexes: [], plugins: [] };

/**
 * An index entry's icon: an https image (loaded lazily, without a referrer) or
 * the name of a shared icon; a puzzle piece when it has none or the image fails.
 */
function IndexPluginIcon({ icon }: { icon: string | null }) {
  const [failed, setFailed] = useState(false);
  const box = 'flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-border/60 bg-muted/40';
  if (icon && icon.startsWith('https://') && !failed) {
    return (
      <span className={box}>
        <img
          src={icon}
          alt=""
          referrerPolicy="no-referrer"
          loading="lazy"
          decoding="async"
          className="h-7 w-7 object-contain"
          data-testid="index-plugin-icon"
          onError={() => setFailed(true)}
        />
      </span>
    );
  }
  const Named = (icon && Object.prototype.hasOwnProperty.call(ICONS, icon) ? ICONS[icon] : null) ?? Puzzle;
  return <span className={box}><Named className="h-4 w-4 text-muted-foreground" aria-hidden="true" /></span>;
}

/**
 * Settings > Extensions > Add > Discover: plugins listed by indexes the user
 * added (ClaudeWeb ships none). Installs and updates go through the server,
 * which fetches the index again and installs from the entry's source.
 */
export default function PluginDiscover({ onInstalled }: { onInstalled?: (pluginName?: string, needsPermissions?: boolean, result?: InstallPluginResult) => void }) {
  const { t, i18n } = useTranslation('settings');
  const { installPluginFromIndex } = usePlugins();
  const [listing, setListing] = useState<PluginIndexListing>(EMPTY);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [indexUrl, setIndexUrl] = useState('');
  const [adding, setAdding] = useState(false);
  const [query, setQuery] = useState('');
  const [tag, setTag] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [itemErrors, setItemErrors] = useState<Record<string, string>>({});

  const request = useCallback(async (refresh: boolean): Promise<{ listing: PluginIndexListing } | { error: string }> => {
    try {
      const res = await api.plugins.index(refresh);
      const data = await res.json().catch(() => null);
      if (!res.ok) return { error: readApiErrorMessage(data) ?? t('extensions.discover.loadFailed') };
      return { listing: data as PluginIndexListing };
    } catch (err) {
      return { error: err instanceof Error ? err.message : t('extensions.discover.loadFailed') };
    }
  }, [t]);

  const receive = useCallback((result: { listing: PluginIndexListing } | { error: string }) => {
    if ('listing' in result) {
      setError(null);
      setListing(result.listing);
    } else {
      setError(result.error);
    }
    setLoading(false);
    setRefreshing(false);
  }, []);

  const load = useCallback(async (refresh = false) => {
    setRefreshing(refresh);
    receive(await request(refresh));
  }, [receive, request]);

  useEffect(() => {
    let cancelled = false;
    void request(false).then((result) => { if (!cancelled) receive(result); });
    return () => { cancelled = true; };
  }, [receive, request]);

  const addIndex = async () => {
    if (adding || !indexUrl.trim()) return;
    setAdding(true);
    setError(null);
    try {
      const res = await api.plugins.addIndex(indexUrl.trim());
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setError(readApiErrorMessage(data) ?? t('extensions.discover.addFailed'));
        return;
      }
      setIndexUrl('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('extensions.discover.addFailed'));
    } finally {
      setAdding(false);
    }
  };

  const removeIndex = async (url: string) => {
    try {
      await api.plugins.removeIndex(url);
    } finally {
      await load();
    }
  };

  const install = async (entry: Pick<PluginIndexPlugin, 'name' | 'indexUrl'>) => {
    if (busy) return;
    setBusy(entry.name);
    setItemErrors((previous) => { const next = { ...previous }; delete next[entry.name]; return next; });
    const result = await installPluginFromIndex(entry.name, entry.indexUrl);
    setBusy(null);
    if (!result.success) {
      if (!result.cancelled) setItemErrors((previous) => ({ ...previous, [entry.name]: result.error || t('pluginSettings.installFailed') }));
      return;
    }
    await load();
    // Installing a dependency keeps the user here, so they can go on to the plugin that needed it.
    const neededByOthers = listing.plugins.some((plugin) => plugin.missingDependencies.some((dependency) => dependency.name === entry.name));
    if (!neededByOthers || result.needsPermissions || result.needsConfig) onInstalled?.(result.pluginName, result.needsPermissions, result);
  };

  const tags = useMemo(() => [...new Set(listing.plugins.flatMap((plugin) => plugin.tags))].sort(), [listing.plugins]);
  const visible = useMemo(() => {
    const text = query.trim().toLocaleLowerCase();
    return listing.plugins.filter((plugin) => (
      (!tag || plugin.tags.includes(tag))
      && (!text || `${plugin.name} ${indexText(plugin.displayName, i18n.language)} ${indexText(plugin.description, i18n.language)} ${plugin.author ?? ''}`
        .toLocaleLowerCase()
        .includes(text))
    ));
  }, [i18n.language, listing.plugins, query, tag]);

  return (
    <div className="space-y-5" data-testid="plugin-discover">
      <section className="space-y-2" aria-label={t('extensions.discover.indexes')}>
        <form className="flex gap-2" onSubmit={(event) => { event.preventDefault(); void addIndex(); }}>
          <Input
            type="url"
            aria-label={t('extensions.discover.indexUrl')}
            placeholder="https://example.com/claudeweb-plugins.json"
            value={indexUrl}
            disabled={adding}
            onChange={(event) => setIndexUrl(event.target.value)}
          />
          <Button type="submit" variant="outline" disabled={adding || !indexUrl.trim()}>
            {adding ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
            {t('extensions.discover.addIndex')}
          </Button>
        </form>
        <p className="text-xs leading-5 text-muted-foreground">{t('extensions.discover.indexHint')}</p>
        {listing.indexes.length > 0 && (
          <ul className="divide-y divide-border/40 rounded-lg border border-border/60">
            {listing.indexes.map((index) => (
              <li key={index.url} className="flex items-center gap-2 px-3 py-2 text-xs">
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium text-foreground">{index.name || index.url}</span>
                  <span className={`block truncate ${index.ok ? 'text-muted-foreground' : 'text-destructive'}`}>
                    {index.ok ? t('extensions.discover.indexCount', { n: index.count }) : index.error}
                    {index.name ? ` · ${index.url}` : ''}
                  </span>
                </span>
                <button
                  type="button"
                  className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-destructive focus-visible:ring-2 focus-visible:ring-ring"
                  aria-label={`${t('extensions.discover.removeIndex')} ${index.name || index.url}`}
                  title={t('extensions.discover.removeIndex')}
                  onClick={() => void removeIndex(index.url)}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}

      {listing.indexes.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[140px] flex-1">
            <Search aria-hidden="true" className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input aria-label={t('extensions.search')} placeholder={t('extensions.search')} value={query} onChange={(event) => setQuery(event.target.value)} className="h-9 rounded-xl border-transparent bg-muted/50 ps-9 shadow-none" />
          </div>
          <Button variant="ghost" size="sm" className="h-9 w-9 p-0" disabled={refreshing} onClick={() => void load(true)} aria-label={t('skillsPage.refresh')} title={t('skillsPage.refresh')}>
            <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} />
          </Button>
        </div>
      )}
      {tags.length > 0 && (
        <div className="flex flex-wrap gap-1.5" role="group" aria-label={t('extensions.filter')}>
          {tags.map((name) => (
            <button
              key={name}
              type="button"
              aria-pressed={tag === name}
              onClick={() => setTag(tag === name ? null : name)}
              className={`rounded-full px-2.5 py-0.5 text-[11px] transition-colors focus-visible:ring-2 focus-visible:ring-ring ${tag === name ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground hover:text-foreground'}`}
            >
              {name}
            </button>
          ))}
        </div>
      )}

      {loading ? (
        <div className="flex justify-center py-10 text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /></div>
      ) : listing.indexes.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted-foreground">{t('extensions.discover.noIndexes')}</p>
      ) : visible.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted-foreground">{t('extensions.noMatches')}</p>
      ) : (
        <ul className="divide-y divide-border/50">
          {visible.map((plugin) => {
            const name = indexText(plugin.displayName, i18n.language) || plugin.name;
            const installed = plugin.installedVersion !== null;
            const action = !installed ? 'install' : plugin.updateAvailable ? 'update' : null;
            return (
              <li key={plugin.name} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-start sm:gap-4" data-index-plugin={plugin.name}>
                <IndexPluginIcon key={plugin.icon ?? ''} icon={plugin.icon} />
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                    <h4 className="text-sm font-medium text-foreground">{name}</h4>
                    <span className="text-[11px] text-muted-foreground">v{plugin.version}{plugin.author ? ` · ${plugin.author}` : ''}</span>
                    {/* Pinned: the entry names the commit or package digest, and nothing else installs. */}
                    {plugin.pinned ? (
                      <span
                        className="inline-flex items-center gap-0.5 rounded bg-emerald-500/10 px-1.5 text-[10px] leading-4 text-emerald-700 dark:text-emerald-300"
                        title={t('extensions.discover.pinnedHint')}
                        data-testid="index-plugin-pinned"
                      >
                        <ShieldCheck className="h-3 w-3" aria-hidden="true" />{t('extensions.discover.pinned')}
                      </span>
                    ) : (
                      <span className="rounded bg-muted px-1.5 text-[10px] leading-4 text-muted-foreground" title={t('extensions.discover.notPinnedHint')}>
                        {t('extensions.discover.notPinned')}
                      </span>
                    )}
                    {installed && (
                      <span className="rounded bg-muted px-1.5 text-[10px] leading-4 text-muted-foreground">
                        {t('extensions.discover.installedVersion', { version: plugin.installedVersion })}
                      </span>
                    )}
                  </div>
                  {indexText(plugin.description, i18n.language) && (
                    <p className="line-clamp-2 text-xs leading-5 text-muted-foreground">{indexText(plugin.description, i18n.language)}</p>
                  )}
                  {plugin.permissions.length > 0 && (
                    <p className="flex flex-wrap gap-1">
                      {plugin.permissions.map((permission) => <code key={permission} className="rounded bg-muted px-1 text-[10px]">{permission}</code>)}
                    </p>
                  )}
                  {!plugin.compatible && (
                    <p className="inline-flex items-center gap-1 text-xs text-amber-700 dark:text-amber-300">
                      <AlertTriangle className="h-3.5 w-3.5" />{t('extensions.discover.incompatible', { version: plugin.minPluginApi })}
                    </p>
                  )}
                  {plugin.missingDependencies.length > 0 && (
                    <div className="space-y-1 text-xs text-amber-700 dark:text-amber-300">
                      {plugin.missingDependencies.map((dependency) => (
                        <p key={dependency.name} className="flex flex-wrap items-center gap-2">
                          <span>{t('extensions.discover.needs', { name: dependency.name, range: dependency.range })}</span>
                          {dependency.available ? (
                            <Button
                              variant="outline"
                              size="sm"
                              className="h-6 px-2 text-[11px]"
                              disabled={Boolean(busy)}
                              onClick={() => {
                                const offered = listing.plugins.find((candidate) => candidate.name === dependency.name);
                                if (offered) void install(offered);
                              }}
                            >
                              {busy === dependency.name && <Loader2 className="h-3 w-3 animate-spin" />}
                              {t('extensions.discover.installDependency', { name: dependency.name })}
                            </Button>
                          ) : <span className="text-muted-foreground">{t('extensions.discover.notListed')}</span>}
                        </p>
                      ))}
                    </div>
                  )}
                  {plugin.homepage && (
                    <PluginLink href={plugin.homepage} className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground" iconClassName="h-3 w-3">
                      {plugin.homepage.replace(/^https:\/\//, '')}
                    </PluginLink>
                  )}
                  {itemErrors[plugin.name] && <p role="alert" className="text-xs text-destructive">{itemErrors[plugin.name]}</p>}
                </div>
                <div className="flex shrink-0 justify-end">
                  {action ? (
                    <Button size="sm" variant={action === 'install' ? 'default' : 'outline'} disabled={Boolean(busy) || !plugin.compatible} onClick={() => void install(plugin)}>
                      {busy === plugin.name && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                      {action === 'install' ? t('pluginSettings.installButton') : t('extensions.discover.update', { version: plugin.version })}
                    </Button>
                  ) : (
                    <span className="px-2 py-1 text-xs text-muted-foreground">{t('extensions.discover.upToDate')}</span>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
