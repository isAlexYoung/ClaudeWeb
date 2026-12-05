import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { api, readApiErrorMessage } from '@/shared/api';
import { Button } from '@/shared/ui';
import { usePlugins } from '@/modules/plugins/context/PluginsContext';
import {
  chordFromEvent,
  formatChord,
  isBuiltInChord,
  isMacPlatform,
  normalizeChord,
  pluginKeybindings,
  resolveChord,
} from '@/modules/plugins/contributions/keybindings';
import { resolvePluginText, usePluginStrings } from '@/modules/plugins/contributions/pluginI18n';
import PluginClaudeSection from '@/modules/plugins/contributions/PluginClaudeSection';
import { hasClaudeContributions } from '@/modules/plugins/contributions/claudeContributions';
import { keyedViewConflict } from '@/modules/plugins/contributions/keyedViews';
import type { Plugin } from '@/shared/types';

type Update = {
  hiddenViews?: string[];
  keybindings?: Record<string, string | null>;
  systemPrompt?: boolean;
  agentScope?: 'global' | 'projects';
  agentProjects?: string[];
};

const MODIFIER_KEYS = new Set(['Control', 'Shift', 'Alt', 'Meta', 'OS']);

/** Turns a recorded key press into a stored chord, using `mod` for the platform's command key. */
function recordedChord(event: KeyboardEvent, isMac: boolean): string | null {
  const chord = chordFromEvent(event);
  if (!chord) return null;
  const parts = chord.split('+');
  const key = parts.pop()!;
  const commandKey = isMac ? 'meta' : 'ctrl';
  const modifiers = parts.map((part) => (part === commandKey ? 'mod' : part));
  return normalizeChord([...modifiers, key].join('+'));
}

/** Views, commands and shortcuts a plugin adds; the user can hide views and rebind or turn off shortcuts. */
export default function PluginContributionsTab({ plugin }: { plugin: Plugin }) {
  const { t, i18n } = useTranslation('settings');
  const { plugins, refreshPlugins } = usePlugins();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [recording, setRecording] = useState<string | null>(null);
  usePluginStrings([plugin], i18n.language);
  const isMac = isMacPlatform();
  const contributes = plugin.contributes;
  const hidden = new Set(plugin.hiddenViews ?? []);
  const text = (value: string) => resolvePluginText(plugin, i18n.language, value);

  const save = async (update: Update) => {
    setSaving(true);
    setError(null);
    try {
      const res = await api.plugins.setContributions(plugin.name, update);
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        setError(readApiErrorMessage(data) ?? t('pluginDetails.contributions.saveFailed'));
        return;
      }
      await refreshPlugins();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('pluginDetails.contributions.saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  // While recording, the next chord becomes the command's shortcut; Escape cancels.
  useEffect(() => {
    if (!recording) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (MODIFIER_KEYS.has(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape' && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
        setRecording(null);
        return;
      }
      const chord = recordedChord(event, isMac);
      const command = recording;
      setRecording(null);
      if (!chord) {
        setError(t('pluginDetails.contributions.invalidChord'));
        return;
      }
      void save({ keybindings: { [command]: chord } });
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
    // `save` is recreated each render; the listener only lives while recording.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isMac, recording]);

  const claude = hasClaudeContributions(plugin);
  if (!claude && (!contributes || (contributes.views.length === 0 && contributes.commands.length === 0 && contributes.themes.length === 0))) {
    return <p className="text-sm text-muted-foreground">{t('pluginDetails.contributions.none')}</p>;
  }
  const views = contributes?.views ?? [];
  const commands = contributes?.commands ?? [];
  const themes = contributes?.themes ?? [];

  const ownBindings = pluginKeybindings(plugin, isMac);
  // Chords other enabled plugins use, to point out clashes.
  const otherChords = new Map<string, string>();
  for (const other of plugins) {
    if (other.name === plugin.name || !other.enabled) continue;
    for (const { chord } of pluginKeybindings(other, isMac)) {
      if (chord) otherChords.set(resolveChord(chord, isMac), other.displayName || other.name);
    }
  }

  return (
    <div className="space-y-5">
      {claude && (
        <PluginClaudeSection
          plugin={plugin}
          saving={saving}
          onSystemPrompt={(enabled) => void save({ systemPrompt: enabled })}
          onScope={(update) => void save(update)}
        />
      )}

      {views.length > 0 && (
        <section className="space-y-2">
          <h4 className="text-xs font-medium text-foreground">{t('pluginDetails.contributions.views')}</h4>
          <p className="text-xs text-muted-foreground">{t('pluginDetails.contributions.viewsHint')}</p>
          <ul className="divide-y divide-border/50 rounded-lg border border-border/60">
            {views.map((view) => {
              const visible = !hidden.has(view.id);
              const conflict = keyedViewConflict(plugins, plugin, view);
              return (
                <li key={view.id} className="flex items-center gap-3 px-3 py-2">
                  <input
                    id={`plugin-view-${view.id}`}
                    type="checkbox"
                    className="accent-primary"
                    checked={visible}
                    disabled={saving}
                    onChange={(event) => {
                      const next = new Set(hidden);
                      if (event.target.checked) next.delete(view.id);
                      else next.add(view.id);
                      void save({ hiddenViews: [...next] });
                    }}
                  />
                  <label htmlFor={`plugin-view-${view.id}`} className="min-w-0 flex-1 text-xs">
                    <span className="block text-foreground">{text(view.title)}</span>
                    <code className="text-[11px] text-muted-foreground">{view.slot}{view.key ? ` · ${view.key}` : ''}</code>
                    {conflict && (
                      <span className="mt-0.5 block text-[11px] text-amber-700 dark:text-amber-300" data-testid="plugin-view-key-conflict">
                        {conflict.wins
                          ? t('pluginDetails.contributions.keyConflictWins', { plugins: [...new Set(conflict.others.map((claim) => claim.pluginLabel))].join(', ') })
                          : t('pluginDetails.contributions.keyConflictLoses', { plugin: conflict.winner.pluginLabel })}
                      </span>
                    )}
                  </label>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {commands.length > 0 && (
        <section className="space-y-2">
          <h4 className="text-xs font-medium text-foreground">{t('pluginDetails.contributions.commands')}</h4>
          <ul className="divide-y divide-border/50 rounded-lg border border-border/60">
            {commands.map((command) => {
              const effective = ownBindings.find((entry) => entry.command === command.id) ?? null;
              const overridden = Boolean(effective?.overridden);
              const chord = effective?.chord ?? null;
              const resolved = chord ? resolveChord(chord, isMac) : null;
              const builtInClash = chord ? isBuiltInChord(chord, isMac) : false;
              const pluginClash = resolved ? otherChords.get(resolved) : undefined;
              return (
                <li key={command.id} className="space-y-1 px-3 py-2">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="min-w-0 flex-1 text-foreground">
                      {command.category ? `${text(command.category)}: ` : ''}{text(command.title)}
                    </span>
                    {recording === command.id ? (
                      <span className="rounded bg-primary/10 px-2 py-0.5 text-primary">{t('pluginDetails.contributions.recording')}</span>
                    ) : chord ? (
                      <kbd className="rounded border border-border/70 bg-muted px-1.5 py-0.5 font-mono text-[11px]">{formatChord(chord, isMac)}</kbd>
                    ) : (
                      <span className="text-muted-foreground">
                        {overridden ? t('pluginDetails.contributions.disabled') : t('pluginDetails.contributions.noShortcut')}
                      </span>
                    )}
                    <Button variant="ghost" size="sm" disabled={saving} onClick={() => { setError(null); setRecording(command.id); }}>
                      {t('pluginDetails.contributions.record')}
                    </Button>
                    {chord && (
                      <Button variant="ghost" size="sm" disabled={saving} onClick={() => void save({ keybindings: { [command.id]: null } })}>
                        {t('pluginDetails.contributions.disable')}
                      </Button>
                    )}
                    {overridden && (
                      <Button variant="ghost" size="sm" disabled={saving} onClick={() => void save({ keybindings: { [command.id]: '' } })}>
                        {t('pluginDetails.contributions.reset')}
                      </Button>
                    )}
                    {saving && recording === null && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />}
                  </div>
                  {builtInClash && <p className="text-[11px] text-amber-700 dark:text-amber-300">{t('pluginDetails.contributions.conflictBuiltIn')}</p>}
                  {!builtInClash && pluginClash && (
                    <p className="text-[11px] text-amber-700 dark:text-amber-300">{t('pluginDetails.contributions.conflictPlugin', { name: pluginClash })}</p>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {themes.length > 0 && (
        <section className="space-y-1.5">
          <h4 className="text-xs font-medium text-foreground">{t('pluginDetails.contributions.themes')}</h4>
          <div className="flex flex-wrap gap-1.5">
            {themes.map((theme) => (
              <span key={theme.id} className="rounded bg-muted px-1.5 py-0.5 text-[11px]">{text(theme.label)}</span>
            ))}
          </div>
        </section>
      )}

      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    </div>
  );
}
