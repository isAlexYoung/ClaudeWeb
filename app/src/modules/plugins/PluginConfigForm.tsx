import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { Check, KeyRound, Loader2, RotateCcw } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { api, readApiErrorMessage } from '@/shared/api';
import { onPluginConfigChange } from '@/modules/plugins/pluginRuntime';
import { translatePlugin } from '@/modules/plugins/contributions/pluginI18n';
import { Button } from '@/shared/ui';
import type { Plugin, PluginConfigField, PluginPublicConfig } from '@/shared/types';

const INPUT_CLASS = 'w-full rounded-lg border border-border/60 bg-background px-2.5 py-1.5 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60';

type Draft = Record<string, unknown>;

const isNumeric = (field: Pick<PluginConfigField, 'type'>) => field.type === 'number' || field.type === 'integer';

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/** Number inputs keep the text being typed; it becomes a number (or a reset, when empty) on save. */
function toStored(field: PluginConfigField, value: unknown): unknown {
  if (isNumeric(field) && typeof value === 'string') {
    if (value.trim() === '') return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : value;
  }
  if (field.type === 'object' && value && typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const child of field.properties ?? []) {
      const stored = toStored(child, (value as Record<string, unknown>)[child.key]);
      if (stored !== null && stored !== undefined && stored !== '') result[child.key] = stored;
    }
    return result;
  }
  return value;
}

function useFieldText(plugin: Plugin) {
  const { i18n } = useTranslation();
  return useCallback((field: PluginConfigField, part: 'title' | 'description'): string | null => {
    if (field.i18n) {
      const key = `${field.i18n}.${part}`;
      const text = translatePlugin(plugin, i18n.language, key);
      if (text !== key) return text;
    }
    return part === 'title' ? field.title ?? field.key : field.description;
  }, [i18n.language, plugin]);
}

type FieldProps = {
  plugin: Plugin;
  field: PluginConfigField;
  value: unknown;
  disabled: boolean;
  onChange: (value: unknown) => void;
  idPrefix: string;
};

function FieldInput({ plugin, field, value, disabled, onChange, idPrefix }: FieldProps) {
  const fieldText = useFieldText(plugin);
  const id = `${idPrefix}-${field.key}`;

  if (field.type === 'boolean') {
    return (
      <input id={id} type="checkbox" className="h-4 w-4 accent-primary" checked={value === true} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />
    );
  }

  if (field.enum && field.type !== 'array') {
    return (
      <select
        id={id}
        className={INPUT_CLASS}
        value={value === undefined || value === null ? '' : String(value)}
        disabled={disabled}
        onChange={(event) => {
          const picked = field.enum!.find((option) => String(option) === event.target.value);
          onChange(picked ?? null);
        }}
      >
        {!field.required && <option value="">—</option>}
        {field.enum.map((option) => <option key={String(option)} value={String(option)}>{String(option)}</option>)}
      </select>
    );
  }

  if (field.type === 'array') {
    const selected = Array.isArray(value) ? value : [];
    return (
      <div id={id} className="flex flex-wrap gap-x-4 gap-y-1.5">
        {(field.items?.enum ?? []).map((option) => (
          <label key={String(option)} className="inline-flex items-center gap-1.5 text-sm">
            <input
              type="checkbox"
              className="accent-primary"
              disabled={disabled}
              checked={selected.includes(option)}
              onChange={(event) => onChange(event.target.checked
                ? [...selected, option]
                : selected.filter((item) => item !== option))}
            />
            {String(option)}
          </label>
        ))}
      </div>
    );
  }

  if (field.type === 'object') {
    const objectValue = value && typeof value === 'object' ? value as Record<string, unknown> : {};
    return (
      <div className="space-y-3 rounded-lg border border-border/50 p-3">
        {(field.properties ?? []).map((child) => (
          <FieldRow key={child.key} plugin={plugin} field={child} idPrefix={id}>
            <FieldInput
              plugin={plugin}
              field={child}
              idPrefix={id}
              value={objectValue[child.key]}
              disabled={disabled}
              onChange={(next) => onChange({ ...objectValue, [child.key]: next })}
            />
          </FieldRow>
        ))}
      </div>
    );
  }

  if (isNumeric(field)) {
    const text = value === undefined || value === null ? '' : String(value);
    if (field.widget === 'slider' && field.minimum !== undefined && field.maximum !== undefined) {
      return (
        <div className="flex items-center gap-3">
          <input
            id={id}
            type="range"
            className="flex-1 accent-primary"
            min={field.minimum}
            max={field.maximum}
            step={field.multipleOf ?? (field.type === 'integer' ? 1 : 'any')}
            value={text === '' ? field.minimum : text}
            disabled={disabled}
            onChange={(event) => onChange(event.target.value)}
          />
          <span className="w-14 text-end text-xs tabular-nums text-muted-foreground">{text}</span>
        </div>
      );
    }
    return (
      <input
        id={id}
        type="number"
        className={INPUT_CLASS}
        min={field.minimum}
        max={field.maximum}
        step={field.multipleOf ?? (field.type === 'integer' ? 1 : 'any')}
        value={text}
        disabled={disabled}
        placeholder={field.default !== undefined ? String(field.default) : undefined}
        onChange={(event) => onChange(event.target.value)}
      />
    );
  }

  const text = typeof value === 'string' ? value : '';
  if (field.widget === 'textarea') {
    return <textarea id={id} rows={4} className={INPUT_CLASS} value={text} maxLength={field.maxLength} disabled={disabled} onChange={(event) => onChange(event.target.value)} />;
  }
  if (field.widget === 'color' || field.format === 'color') {
    return (
      <div className="flex items-center gap-2">
        <input type="color" aria-label={fieldText(field, 'title') ?? field.key} className="h-8 w-10 cursor-pointer rounded border border-border/60 bg-transparent" value={/^#[0-9a-f]{6}$/i.test(text) ? text : '#000000'} disabled={disabled} onChange={(event) => onChange(event.target.value)} />
        <input id={id} className={INPUT_CLASS} value={text} disabled={disabled} onChange={(event) => onChange(event.target.value)} />
      </div>
    );
  }
  const inputType = field.widget === 'password' ? 'password'
    : field.format === 'email' ? 'email'
      : field.format === 'uri' ? 'url'
        : field.format === 'date' ? 'date'
          : 'text';
  return (
    <input
      id={id}
      type={inputType}
      className={INPUT_CLASS}
      value={text}
      maxLength={field.maxLength}
      disabled={disabled}
      placeholder={typeof field.default === 'string' ? field.default : undefined}
      autoComplete={field.widget === 'password' ? 'new-password' : 'off'}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

function FieldRow({ plugin, field, idPrefix, children }: { plugin: Plugin; field: PluginConfigField; idPrefix: string; children: ReactNode }) {
  const { t } = useTranslation('settings');
  const fieldText = useFieldText(plugin);
  const description = fieldText(field, 'description');
  const inline = field.type === 'boolean';
  const label = (
    <label htmlFor={`${idPrefix}-${field.key}`} className="text-sm font-medium text-foreground">
      {fieldText(field, 'title')}
      {field.required && <span className="ms-1 text-[10px] font-normal text-muted-foreground">{t('pluginDetails.config.required')}</span>}
    </label>
  );
  return (
    <div className="space-y-1.5" data-config-field={field.key}>
      {inline ? <div className="flex items-center gap-2">{children}{label}</div> : <>{label}{children}</>}
      {description && <p className="text-xs leading-5 text-muted-foreground">{description}</p>}
    </div>
  );
}

function SecretInput({ field, isSet, draft, cleared, disabled, onDraft, onClear, idPrefix }: {
  field: PluginConfigField;
  isSet: boolean;
  draft: string;
  cleared: boolean;
  disabled: boolean;
  onDraft: (value: string) => void;
  onClear: () => void;
  idPrefix: string;
}) {
  const { t } = useTranslation('settings');
  const showSet = isSet && !cleared;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2">
        <input
          id={`${idPrefix}-${field.key}`}
          type="password"
          className={INPUT_CLASS}
          value={draft}
          disabled={disabled}
          autoComplete="new-password"
          placeholder={showSet ? t('pluginDetails.config.secretReplace') : ''}
          onChange={(event) => onDraft(event.target.value)}
        />
        {showSet && (
          <Button variant="ghost" size="sm" disabled={disabled} onClick={onClear}>{t('pluginDetails.config.secretClear')}</Button>
        )}
      </div>
      <p className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
        <KeyRound className="h-3 w-3" />
        {showSet ? t('pluginDetails.config.secretSet') : t('pluginDetails.config.secretUnset')}
        {' · '}
        {t('pluginDetails.config.secretHint')}
      </p>
    </div>
  );
}

/**
 * The form ClaudeWeb draws from a plugin's `configSchema` (Extension details >
 * Settings). Secret settings are write-only here: the server says whether each
 * is set, and a new value replaces it.
 */
export default function PluginConfigForm({ plugin }: { plugin: Plugin }) {
  const { t } = useTranslation('settings');
  const [config, setConfig] = useState<PluginPublicConfig | null>(null);
  const [draft, setDraft] = useState<Draft>({});
  const [secretDrafts, setSecretDrafts] = useState<Record<string, string>>({});
  const [secretClears, setSecretClears] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const idPrefix = `plugin-config-${plugin.name}`;

  const apply = useCallback((next: PluginPublicConfig) => {
    setConfig(next);
    setDraft(next.values);
    setSecretDrafts({});
    setSecretClears(new Set());
  }, []);

  const request = useCallback(async (): Promise<{ config: PluginPublicConfig } | { error: string }> => {
    try {
      const res = await api.plugins.getConfig(plugin.name);
      const data = await res.json().catch(() => null);
      if (!res.ok) return { error: readApiErrorMessage(data) ?? t('pluginDetails.config.loadFailed') };
      return { config: data as PluginPublicConfig };
    } catch (err) {
      return { error: err instanceof Error ? err.message : t('pluginDetails.config.loadFailed') };
    }
  }, [plugin.name, t]);

  const receive = useCallback((result: { config: PluginPublicConfig } | { error: string }) => {
    if ('config' in result) {
      setError(null);
      apply(result.config);
    } else {
      setError(result.error);
    }
    setLoading(false);
  }, [apply]);

  const load = useCallback(() => request().then(receive), [receive, request]);

  useEffect(() => {
    let cancelled = false;
    void request().then((result) => { if (!cancelled) receive(result); });
    return () => { cancelled = true; };
  }, [receive, request]);

  const fields = useMemo(() => config?.schema.fields ?? [], [config]);
  const patch = useMemo(() => {
    const result: Record<string, unknown> = {};
    if (!config) return result;
    for (const field of fields) {
      if (field.secret) {
        if (secretDrafts[field.key]) result[field.key] = secretDrafts[field.key];
        else if (secretClears.has(field.key)) result[field.key] = null;
        continue;
      }
      const next = toStored(field, draft[field.key]);
      if (!sameValue(next, config.values[field.key])) {
        result[field.key] = next === undefined || next === '' ? null : next;
      }
    }
    return result;
  }, [config, draft, fields, secretClears, secretDrafts]);
  const dirty = Object.keys(patch).length > 0;

  // Another tab, or the plugin itself, changed the settings: reload unless the user is editing.
  useEffect(() => onPluginConfigChange(plugin.name, () => {
    if (!dirty && !saving) void load();
  }), [dirty, load, plugin.name, saving]);

  const save = async (values: Record<string, unknown>) => {
    setSaving(true);
    setSaved(false);
    setError(null);
    try {
      const res = await api.plugins.setConfig(plugin.name, values);
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setError(readApiErrorMessage(data) ?? t('pluginDetails.config.saveFailed'));
        return;
      }
      apply(data as PluginPublicConfig);
      setSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('pluginDetails.config.saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return <div className="flex h-32 items-center justify-center text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /></div>;
  }
  if (!config) {
    return <p role="alert" className="text-xs text-destructive">{error ?? t('pluginDetails.config.loadFailed')}</p>;
  }

  const fieldTitle = (key: string) => fields.find((field) => field.key === key)?.title ?? key;
  const resettable = fields.filter((field) => !field.secret).map((field) => field.key);

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (dirty) void save(patch);
      }}
    >
      {(config.schema.description || config.schema.title) && (
        <p className="text-xs text-muted-foreground">{config.schema.description ?? config.schema.title}</p>
      )}
      {config.missingRequired.length > 0 && (
        <p role="status" className="rounded-lg bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
          {t('pluginDetails.config.missingRequired', { keys: config.missingRequired.map(fieldTitle).join(', ') })}
        </p>
      )}
      {fields.map((field) => (
        <FieldRow key={field.key} plugin={plugin} field={field} idPrefix={idPrefix}>
          {field.secret ? (
            <SecretInput
              field={field}
              idPrefix={idPrefix}
              isSet={config.secrets[field.key] === true}
              draft={secretDrafts[field.key] ?? ''}
              cleared={secretClears.has(field.key)}
              disabled={saving}
              onDraft={(value) => {
                setSaved(false);
                setSecretDrafts((previous) => ({ ...previous, [field.key]: value }));
              }}
              onClear={() => {
                setSaved(false);
                setSecretClears((previous) => new Set([...previous, field.key]));
              }}
            />
          ) : (
            <FieldInput
              plugin={plugin}
              field={field}
              idPrefix={idPrefix}
              value={draft[field.key]}
              disabled={saving}
              onChange={(value) => {
                setSaved(false);
                setDraft((previous) => ({ ...previous, [field.key]: value }));
              }}
            />
          )}
        </FieldRow>
      ))}
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border/40 pt-3">
        {saved && !dirty && <span role="status" className="inline-flex items-center gap-1 text-xs text-muted-foreground"><Check className="h-3.5 w-3.5" />{t('pluginDetails.config.saved')}</span>}
        {resettable.length > 0 && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={saving}
            onClick={() => void save(Object.fromEntries(resettable.map((key) => [key, null])))}
          >
            <RotateCcw className="h-3.5 w-3.5" />
            {t('pluginDetails.config.reset')}
          </Button>
        )}
        <Button type="submit" size="sm" disabled={saving || !dirty}>
          {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          {t('pluginDetails.config.save')}
        </Button>
      </div>
    </form>
  );
}
