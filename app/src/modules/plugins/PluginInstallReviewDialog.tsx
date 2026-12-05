import { useState } from 'react';
import type { ReactNode } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { ENFORCED_PLUGIN_PERMISSIONS, isEnforcedPluginPermission } from '@/modules/plugins/pluginRuntime';
import { PERMISSION_RISK_CLASS } from '@/modules/plugins/permissionStyles';
import { Button, Dialog, DialogContent, DialogTitle } from '@/shared/ui';
import type { PluginDependencyChoice, PluginInstallReview } from '@/shared/types';

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <h4 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{title}</h4>
      {children}
    </section>
  );
}

function NameList({ label, names, prefix = '' }: { label: string; names: string[]; prefix?: string }) {
  if (names.length === 0) return null;
  return (
    <li className="space-y-1">
      <span className="text-xs text-foreground">{label}</span>
      <span className="flex flex-wrap gap-1.5">
        {names.map((name) => <code key={name} className="rounded bg-muted px-1.5 py-0.5 text-[11px]">{prefix}{name}</code>)}
      </span>
    </li>
  );
}

function availablePermissions(review: PluginInstallReview): string[] {
  return review.plugin.permissions.filter((name) => (
    isEnforcedPluginPermission(name)
    && ENFORCED_PLUGIN_PERMISSIONS.find((permission) => permission.name === name)?.available !== false
  ));
}

type Decide = (granted: string[] | null, dependencies?: PluginDependencyChoice[]) => void;

function indexHost(url: string): string {
  try { return new URL(url).host; } catch { return url; }
}

/** Keyed by review id, so a new review starts with every available permission and offered dependency checked. */
function ReviewBody({ review, onDecide }: { review: PluginInstallReview; onDecide: Decide }) {
  const { t } = useTranslation('settings');
  const { plugin, build, dependencies } = review;
  const [selected, setSelected] = useState<string[]>(() => availablePermissions(review));
  const [installAlso, setInstallAlso] = useState<string[]>(() => dependencies
    .filter((dependency) => dependency.status !== 'ok' && dependency.offer)
    .map((dependency) => dependency.name));
  const enforced = plugin.permissions.filter(isEnforcedPluginPermission);
  const informational = plugin.permissions.filter((name) => !isEnforcedPluginPermission(name));
  const native = plugin.agent.claudePlugin;
  const nativePrefix = native?.name ? `/${native.name}:` : '/';
  const hasClaudeChanges = Boolean(native) || plugin.agent.hooks.length > 0 || plugin.agent.tools.length > 0 || Boolean(plugin.agent.systemPromptAppend);
  const missing = dependencies.filter((dependency) => dependency.status !== 'ok');
  const extras = [
    plugin.server && t('pluginInstallReview.server'),
    plugin.views.length > 0 && t('pluginInstallReview.views', { list: plugin.views.join(', ') }),
    plugin.slots.length > 0 && t('pluginInstallReview.slots', { list: plugin.slots.join(', ') }),
    plugin.commands > 0 && t('pluginInstallReview.commands', { count: plugin.commands }),
    plugin.themes > 0 && t('pluginInstallReview.themes', { count: plugin.themes }),
    plugin.provides.length > 0 && t('pluginInstallReview.provides', { list: plugin.provides.join(', ') }),
    plugin.configFields > 0 && t('pluginInstallReview.configFields', { count: plugin.configFields }),
  ].filter((line): line is string => typeof line === 'string');

  return (
    <div className="flex max-h-[85vh] flex-col">
      <div className="flex items-start justify-between gap-3 border-b border-border/50 px-5 py-4">
        <div className="min-w-0 space-y-0.5">
          <h3 className="text-base font-medium">{t('pluginInstallReview.title', { name: plugin.displayName || plugin.name })}</h3>
          <p className="text-xs text-muted-foreground">
            {plugin.name} · v{plugin.version}{plugin.author ? ` · ${t('pluginInstallReview.by', { author: plugin.author })}` : ''}
          </p>
          <p className="break-all text-xs text-muted-foreground">{t('pluginInstallReview.from')} <code>{review.source}</code></p>
        </div>
        <Button variant="ghost" size="sm" className="h-8 w-8 p-0" onClick={() => onDecide(null)} aria-label={t('pluginInstallReview.cancel')}><X className="h-4 w-4" /></Button>
      </div>

      <div className="min-h-0 flex-1 space-y-5 overflow-auto px-5 py-4">
        {plugin.description && <p className="text-sm text-muted-foreground">{plugin.description}</p>}

        <Section title={t('pluginInstallReview.permissionsTitle')}>
          {enforced.length === 0 ? (
            <p className="text-xs text-muted-foreground">{t('pluginDetails.permissions.none')}</p>
          ) : (
            <>
              <p className="text-xs text-muted-foreground">{t('pluginInstallReview.permissionsIntro')}</p>
              <ul className="divide-y divide-border/50 rounded-lg border border-border/60">
                {enforced.map((name) => {
                  const meta = ENFORCED_PLUGIN_PERMISSIONS.find((permission) => permission.name === name);
                  const available = meta?.available !== false;
                  const checked = selected.includes(name);
                  return (
                    <li key={name} className="flex items-start gap-3 px-3 py-2.5">
                      <input
                        id={`plugin-review-permission-${name}`}
                        type="checkbox"
                        className="mt-1 accent-primary"
                        checked={checked}
                        disabled={!available}
                        onChange={(event) => setSelected((previous) => (event.target.checked
                          ? [...new Set([...previous, name])]
                          : previous.filter((item) => item !== name)))}
                      />
                      <label htmlFor={`plugin-review-permission-${name}`} className="min-w-0 flex-1 space-y-0.5">
                        <span className="flex flex-wrap items-center gap-2">
                          <code className="text-xs font-medium text-foreground">{name}</code>
                          {meta && <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${PERMISSION_RISK_CLASS[meta.risk]}`}>{t(`pluginDetails.permissions.risk.${meta.risk}`)}</span>}
                          {!available && <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">{t('pluginDetails.permissions.notAvailable')}</span>}
                        </span>
                        <span className="block text-xs leading-5 text-muted-foreground">
                          {t(`pluginDetails.permissions.descriptions.${name.replace(':', '_')}`, { defaultValue: '' })}
                        </span>
                      </label>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
          {informational.length > 0 && (
            <p className="text-xs text-muted-foreground">
              {t('pluginDetails.permissions.informational')}: {informational.map((name) => <code key={name} className="me-1 rounded bg-muted px-1 py-0.5 text-[11px]">{name}</code>)}
            </p>
          )}
        </Section>

        {(build.installsDependencies || build.buildScript) && (
          <Section title={t('pluginInstallReview.buildTitle')}>
            <div className="space-y-2 rounded-lg border border-amber-500/40 bg-amber-500/5 p-3 text-xs leading-5" data-testid="plugin-review-build">
              {build.installsDependencies && <p>{t('pluginInstallReview.installsDependencies')}</p>}
              {build.buildScript && (
                <div className="space-y-1">
                  <p>{t('pluginInstallReview.buildScript')}</p>
                  <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded bg-muted px-2 py-1 text-[11px]"><code>{build.buildScript}</code></pre>
                </div>
              )}
              <p className="flex items-start gap-1.5 text-amber-700 dark:text-amber-300">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{t('pluginInstallReview.buildWarning')}</span>
              </p>
            </div>
          </Section>
        )}

        {hasClaudeChanges && (
          <Section title={t('pluginInstallReview.claudeTitle')}>
            <p className="text-xs text-muted-foreground">{t('pluginInstallReview.claudeIntro')}</p>
            <ul className="space-y-2.5">
              {native && (
                <>
                  <NameList label={t('pluginInstallReview.claudeCommands')} names={native.commands} prefix={nativePrefix} />
                  <NameList label={t('pluginInstallReview.claudeAgents')} names={native.agents} />
                  <NameList label={t('pluginInstallReview.claudeSkills')} names={native.skills} />
                  <NameList label={t('pluginInstallReview.claudeMcp')} names={native.mcpServers} />
                  {native.hooks && <li className="text-xs text-foreground">{t('pluginInstallReview.claudeNativeHooks')}</li>}
                </>
              )}
              <NameList label={t('pluginInstallReview.claudeHooks')} names={plugin.agent.hooks} />
              <NameList label={t('pluginInstallReview.claudeTools')} names={plugin.agent.tools} />
              {plugin.agent.systemPromptAppend && (
                <li className="space-y-1">
                  <span className="text-xs text-foreground">{t('pluginInstallReview.claudePrompt')}</span>
                  <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded bg-muted px-2 py-1.5 text-[11px] leading-5" data-testid="plugin-review-prompt">{plugin.agent.systemPromptAppend}</pre>
                </li>
              )}
            </ul>
          </Section>
        )}

        {extras.length > 0 && (
          <Section title={t('pluginInstallReview.otherTitle')}>
            <ul className="list-disc space-y-1 ps-5 text-xs text-muted-foreground">
              {extras.map((line) => <li key={line}>{line}</li>)}
            </ul>
          </Section>
        )}

        {missing.length > 0 && (
          <Section title={t('pluginInstallReview.dependenciesTitle')}>
            <ul className="space-y-1 text-xs text-amber-700 dark:text-amber-300">
              {missing.map((dependency) => (
                <li key={dependency.name} className="space-y-0.5">
                  <span>
                    <code>{dependency.name}</code> {dependency.range} — {t(`pluginDetails.inspector.dependency.${dependency.status}`, { version: dependency.installedVersion ?? '' })}
                  </span>
                  {dependency.offer && (
                    <label className="flex items-center gap-2 text-foreground">
                      <input
                        type="checkbox"
                        className="accent-primary"
                        checked={installAlso.includes(dependency.name)}
                        onChange={(event) => setInstallAlso((current) => (event.target.checked
                          ? [...current, dependency.name]
                          : current.filter((name) => name !== dependency.name)))}
                      />
                      {t('pluginInstallReview.installDependency', { version: dependency.offer.version, index: indexHost(dependency.offer.indexUrl) })}
                    </label>
                  )}
                </li>
              ))}
            </ul>
            <p className="text-xs text-muted-foreground">
              {missing.some((dependency) => dependency.offer) ? t('pluginInstallReview.dependenciesInstallHint') : t('pluginInstallReview.dependenciesHint')}
            </p>
          </Section>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border/50 px-5 py-3">
        <Button variant="ghost" size="sm" onClick={() => onDecide(null)}>{t('pluginInstallReview.cancel')}</Button>
        <Button
          size="sm"
          onClick={() => onDecide(
            selected.filter((name) => plugin.permissions.includes(name)),
            missing
              .filter((dependency) => dependency.offer && installAlso.includes(dependency.name))
              .map((dependency) => ({ name: dependency.name, indexUrl: dependency.offer!.indexUrl, status: dependency.status })),
          )}
        >
          {t('pluginInstallReview.install')}
        </Button>
      </div>
    </div>
  );
}

/**
 * Install confirmation: what a plugin asks for and does, shown after its source was
 * fetched but before anything in it runs. `onDecide(null)` declines; otherwise it
 * gets the permissions the user left checked and the missing dependencies to
 * install from an index as well.
 */
export default function PluginInstallReviewDialog({
  review,
  onDecide,
}: {
  review: PluginInstallReview | null;
  onDecide: Decide;
}) {
  const { t } = useTranslation('settings');
  return (
    <Dialog open={Boolean(review)} onOpenChange={(open) => { if (!open) onDecide(null); }}>
      <DialogContent className="max-w-2xl">
        <DialogTitle>{t('pluginInstallReview.title', { name: review?.plugin.displayName || review?.plugin.name || '' })}</DialogTitle>
        {review && <ReviewBody key={review.id} review={review} onDecide={onDecide} />}
      </DialogContent>
    </Dialog>
  );
}
