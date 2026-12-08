import { useEffect, useRef, useState } from 'react';
import { BookOpen, Check, CheckCircle2, Copy, ExternalLink, Eye, EyeOff, Loader2, PlugZap } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { MenuSelect } from '@/modules/scheduled-tasks';
import SettingsRow from '@/modules/settings/SettingsRow';
import SettingsSection from '@/modules/settings/SettingsSection';
import SettingsToggle from '@/modules/settings/SettingsToggle';
import { api, readApiErrorMessage } from '@/shared/api';
import type { VoiceConfig, VoiceConfigUpdatePayload, VoiceProtocolMode } from '@/shared/types';
import { Button, Input } from '@/shared/ui';
import { copyTextToClipboard } from '@/shared/utils';

const VOICE_DOCS_URL = 'https://github.com/isAlexYoung/ClaudeWeb/blob/main/doc/VOICE_INPUT.md';
const DEFAULT_REST_MODEL = 'whisper-1';
const DEFAULT_REALTIME_MODEL = 'gpt-4o-mini-transcribe';
const FIELD_WIDTH = 'w-full sm:w-64';
const COMPACT_SELECT_WIDTH = 'w-full sm:w-44';

const LANGUAGE_OPTIONS = [
  { value: '', labelKey: 'voiceInput.languages.auto' },
  { value: 'zh', label: '中文 (zh)' },
  { value: 'en', label: 'English (en)' },
  { value: 'ja', label: '日本語 (ja)' },
  { value: 'ko', label: '한국어 (ko)' },
  { value: 'es', label: 'Español (es)' },
  { value: 'fr', label: 'Français (fr)' },
  { value: 'de', label: 'Deutsch (de)' },
  { value: 'ru', label: 'Русский (ru)' },
  { value: 'ar', label: 'العربية (ar)' },
] as const;

const VAD_OPTIONS = [
  { value: '500', labelKey: 'voiceInput.vadOptions.fast' },
  { value: '700', labelKey: 'voiceInput.vadOptions.standard' },
  { value: '1200', labelKey: 'voiceInput.vadOptions.relaxed' },
] as const;

const EMPTY_CONFIG: VoiceConfig = {
  enabled: false,
  mode: 'openai-rest',
  baseUrl: 'https://api.openai.com/v1',
  model: DEFAULT_REST_MODEL,
  language: '',
  vadSilenceMs: 700,
  hasApiKey: false,
  apiKeyPreview: '',
  configured: false,
};

function notifyVoiceConfigUpdated(config: VoiceConfig) {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent<VoiceConfig>('claudeweb:voice-config-updated', { detail: config }));
  }
}

/**
 * Rendered inside Settings > Tasks and sessions to configure the external
 * speech-to-text provider (OpenAI-compatible REST or OpenAI Realtime WS).
 */
export default function VoiceInputSettingsSection() {
  const { t } = useTranslation('settings');
  const [savedConfig, setSavedConfig] = useState<VoiceConfig>(EMPTY_CONFIG);
  const [loaded, setLoaded] = useState(() => !api.voice?.getConfig);

  const [enabled, setEnabled] = useState(EMPTY_CONFIG.enabled);
  const [mode, setMode] = useState<VoiceProtocolMode>(EMPTY_CONFIG.mode);
  const [baseUrl, setBaseUrl] = useState(EMPTY_CONFIG.baseUrl);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [clearApiKey, setClearApiKey] = useState(false);
  const [showApiKey, setShowApiKey] = useState(false);
  const [model, setModel] = useState(EMPTY_CONFIG.model);
  const [language, setLanguage] = useState(EMPTY_CONFIG.language);
  const [vadSilenceMs, setVadSilenceMs] = useState(EMPTY_CONFIG.vadSilenceMs);

  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [docsLinkCopied, setDocsLinkCopied] = useState<'copied' | 'failed' | null>(null);
  const [statusMessage, setStatusMessage] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const userToggledEnabledRef = useRef(false);

  useEffect(() => {
    if (!docsLinkCopied) return undefined;
    const timer = setTimeout(() => setDocsLinkCopied(null), 2000);
    return () => clearTimeout(timer);
  }, [docsLinkCopied]);

  const applyServerConfig = (config: VoiceConfig) => {
    setSavedConfig(config);
    setEnabled(config.enabled);
    setMode(config.mode);
    setBaseUrl(config.baseUrl);
    setModel(config.model);
    setLanguage(config.language);
    setVadSilenceMs(config.vadSilenceMs);
    setApiKeyInput('');
    setClearApiKey(false);
    userToggledEnabledRef.current = false;
  };

  useEffect(() => {
    let disposed = false;
    const getConfig = api.voice?.getConfig;
    if (!getConfig) {
      return undefined;
    }

    void (async () => {
      try {
        const response = await getConfig();
        if (!response.ok) return;
        const payload = await response.json() as { config?: VoiceConfig };
        if (!disposed && payload.config) {
          applyServerConfig(payload.config);
        }
      } catch {
        // Keep defaults when the server config endpoint is unavailable.
      } finally {
        if (!disposed) setLoaded(true);
      }
    })();

    return () => { disposed = true; };
  }, []);

  const hasUnsavedChanges =
    enabled !== savedConfig.enabled
    || mode !== savedConfig.mode
    || baseUrl.trim() !== savedConfig.baseUrl
    || model.trim() !== savedConfig.model
    || language !== savedConfig.language
    || vadSilenceMs !== savedConfig.vadSilenceMs
    || apiKeyInput.trim() !== ''
    || clearApiKey;

  const buildPayload = (autoEnableIfFirstKey: boolean): VoiceConfigUpdatePayload => {
    const trimmedKey = apiKeyInput.trim();
    const shouldAutoEnable =
      autoEnableIfFirstKey
      && !enabled
      && !userToggledEnabledRef.current
      && !savedConfig.hasApiKey
      && Boolean(trimmedKey)
      && Boolean(baseUrl.trim())
      && Boolean(model.trim());

    return {
      enabled: shouldAutoEnable ? true : enabled,
      mode,
      baseUrl: baseUrl.trim(),
      model: model.trim(),
      language,
      vadSilenceMs,
      ...(clearApiKey ? { clearApiKey: true } : trimmedKey ? { apiKey: trimmedKey } : {}),
    };
  };

  const handleToggleEnabled = async (nextValue: boolean) => {
    userToggledEnabledRef.current = true;
    setEnabled(nextValue);
    setStatusMessage(null);

    // If only the toggle changed on an already-saved config, persist right away so toggling feels immediate.
    const otherFieldsDirty =
      mode !== savedConfig.mode
      || baseUrl.trim() !== savedConfig.baseUrl
      || model.trim() !== savedConfig.model
      || language !== savedConfig.language
      || vadSilenceMs !== savedConfig.vadSilenceMs
      || apiKeyInput.trim() !== ''
      || clearApiKey;

    if (!otherFieldsDirty && api.voice?.updateConfig) {
      try {
        const response = await api.voice.updateConfig({ enabled: nextValue });
        const payload = await response.json() as { config?: VoiceConfig };
        if (response.ok && payload.config) {
          applyServerConfig(payload.config);
          notifyVoiceConfigUpdated(payload.config);
        }
      } catch {
        // User can still press Save explicitly if the quick toggle request fails.
      }
    }
  };

  const handleModeChange = (nextMode: VoiceProtocolMode) => {
    setMode(nextMode);
    setStatusMessage(null);
    const trimmedModel = model.trim();
    if (nextMode === 'openai-realtime' && (!trimmedModel || trimmedModel === DEFAULT_REST_MODEL)) {
      setModel(DEFAULT_REALTIME_MODEL);
    } else if (nextMode === 'openai-rest' && (!trimmedModel || trimmedModel === DEFAULT_REALTIME_MODEL)) {
      setModel(DEFAULT_REST_MODEL);
    }
  };

  const handleSave = async () => {
    if (!api.voice?.updateConfig) return;
    setSaving(true);
    setStatusMessage(null);
    try {
      const response = await api.voice.updateConfig(buildPayload(true));
      const payload = await response.json() as { config?: VoiceConfig; error?: unknown; message?: unknown };
      if (!response.ok || !payload.config) {
        setStatusMessage({
          kind: 'error',
          text: readApiErrorMessage(payload) || t('voiceInput.saveFailed'),
        });
        return;
      }
      applyServerConfig(payload.config);
      notifyVoiceConfigUpdated(payload.config);
      setStatusMessage({ kind: 'success', text: t('voiceInput.saved') });
    } catch (error) {
      setStatusMessage({
        kind: 'error',
        text: error instanceof Error ? error.message : t('voiceInput.saveFailed'),
      });
    } finally {
      setSaving(false);
    }
  };

  const handleTestConnection = async () => {
    if (!api.voice?.testConnection) return;
    setTesting(true);
    setStatusMessage(null);
    try {
      const response = await api.voice.testConnection(buildPayload(false));
      const payload = await response.json() as { latencyMs?: number; error?: unknown; message?: unknown };
      if (!response.ok) {
        setStatusMessage({
          kind: 'error',
          text: readApiErrorMessage(payload) || t('voiceInput.testFailed'),
        });
        return;
      }
      setStatusMessage({
        kind: 'success',
        text: t('voiceInput.testSuccess', { ms: payload.latencyMs ?? 0 }),
      });
    } catch (error) {
      setStatusMessage({
        kind: 'error',
        text: error instanceof Error ? error.message : t('voiceInput.testFailed'),
      });
    } finally {
      setTesting(false);
    }
  };

  const effectiveHasSavedKey = savedConfig.hasApiKey && !clearApiKey;
  const copyDocsLabel = docsLinkCopied === 'copied'
    ? t('extensions.linkCopiedShort')
    : docsLinkCopied === 'failed'
      ? t('extensions.copyLinkBlocked', { url: VOICE_DOCS_URL })
      : t('extensions.copyLinkTo', { url: VOICE_DOCS_URL });

  return (
    <SettingsSection
      title={t('voiceInput.title')}
      description={t('voiceInput.description')}
      headerExtra={(
        <span className="inline-flex max-w-full items-center gap-1">
          <a
            href={VOICE_DOCS_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
          >
            <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{t('voiceInput.docsLink')}</span>
            <ExternalLink className="h-3 w-3" aria-hidden="true" />
          </a>
          <button
            type="button"
            className="inline-grid h-7 w-7 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            aria-label={copyDocsLabel}
            title={copyDocsLabel}
            onClick={async () => setDocsLinkCopied(await copyTextToClipboard(VOICE_DOCS_URL) ? 'copied' : 'failed')}
          >
            {docsLinkCopied === 'copied' ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
          </button>
        </span>
      )}
    >
      <SettingsRow
        label={t('voiceInput.enable.label')}
        description={t('voiceInput.enable.description')}
      >
        <SettingsToggle
          checked={enabled}
          disabled={!loaded}
          onChange={(value) => { void handleToggleEnabled(value); }}
          ariaLabel={t('voiceInput.enable.label')}
        />
      </SettingsRow>

      <SettingsRow
        label={t('voiceInput.mode.label')}
        description={t(mode === 'openai-realtime' ? 'voiceInput.mode.realtimeHint' : 'voiceInput.mode.restHint')}
      >
        <MenuSelect<VoiceProtocolMode>
          className={FIELD_WIDTH}
          align="end"
          disabled={!loaded}
          ariaLabel={t('voiceInput.mode.label')}
          value={mode}
          onChange={handleModeChange}
          options={[
            { value: 'openai-rest', label: t('voiceInput.mode.rest') },
            { value: 'openai-realtime', label: t('voiceInput.mode.realtime') },
          ]}
        />
      </SettingsRow>

      <SettingsRow
        label={t('voiceInput.baseUrl.label')}
        description={t('voiceInput.baseUrl.description')}
      >
        <Input
          type="url"
          className={FIELD_WIDTH}
          disabled={!loaded}
          aria-label={t('voiceInput.baseUrl.label')}
          placeholder="https://api.openai.com/v1"
          value={baseUrl}
          onChange={(event) => {
            setBaseUrl(event.target.value);
            setStatusMessage(null);
          }}
        />
      </SettingsRow>

      <SettingsRow
        label={t('voiceInput.apiKey.label')}
        description={
          effectiveHasSavedKey
            ? t('voiceInput.apiKey.savedHint', { preview: savedConfig.apiKeyPreview })
            : t('voiceInput.apiKey.description')
        }
      >
        <div className="flex w-full items-center gap-1.5 sm:w-64">
          <div className="relative min-w-0 flex-1">
            <Input
              type={showApiKey ? 'text' : 'password'}
              autoComplete="off"
              className="pe-9"
              disabled={!loaded}
              aria-label={t('voiceInput.apiKey.label')}
              placeholder={effectiveHasSavedKey ? t('voiceInput.apiKey.replacePlaceholder') : 'sk-...'}
              value={apiKeyInput}
              onChange={(event) => {
                setApiKeyInput(event.target.value);
                setClearApiKey(false);
                setStatusMessage(null);
              }}
            />
            <button
              type="button"
              onClick={() => setShowApiKey((value) => !value)}
              aria-label={showApiKey ? t('voiceInput.apiKey.hide') : t('voiceInput.apiKey.show')}
              className="absolute inset-y-0 end-0 flex items-center px-2.5 text-muted-foreground hover:text-foreground"
            >
              {showApiKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
          {effectiveHasSavedKey && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                setApiKeyInput('');
                setClearApiKey(true);
                setStatusMessage(null);
              }}
            >
              {t('voiceInput.apiKey.clear')}
            </Button>
          )}
        </div>
      </SettingsRow>

      <SettingsRow
        label={t('voiceInput.model.label')}
        description={t(mode === 'openai-realtime' ? 'voiceInput.model.realtimeHint' : 'voiceInput.model.restHint')}
      >
        <Input
          type="text"
          className={FIELD_WIDTH}
          disabled={!loaded}
          aria-label={t('voiceInput.model.label')}
          placeholder={mode === 'openai-realtime' ? DEFAULT_REALTIME_MODEL : DEFAULT_REST_MODEL}
          value={model}
          onChange={(event) => {
            setModel(event.target.value);
            setStatusMessage(null);
          }}
        />
      </SettingsRow>

      <SettingsRow
        label={t('voiceInput.language.label')}
        description={t('voiceInput.language.description')}
      >
        <MenuSelect
          className={COMPACT_SELECT_WIDTH}
          align="end"
          disabled={!loaded}
          ariaLabel={t('voiceInput.language.label')}
          value={LANGUAGE_OPTIONS.some((option) => option.value === language) ? language : ''}
          onChange={(value) => {
            setLanguage(value);
            setStatusMessage(null);
          }}
          options={LANGUAGE_OPTIONS.map((option) => ({
            value: option.value,
            label: 'labelKey' in option ? t(option.labelKey) : option.label,
          }))}
        />
      </SettingsRow>

      <SettingsRow
        label={t('voiceInput.vad.label')}
        description={t('voiceInput.vad.description')}
      >
        <MenuSelect
          className={COMPACT_SELECT_WIDTH}
          align="end"
          disabled={!loaded}
          ariaLabel={t('voiceInput.vad.label')}
          value={VAD_OPTIONS.some((option) => Number(option.value) === vadSilenceMs) ? String(vadSilenceMs) : '700'}
          onChange={(value) => {
            setVadSilenceMs(Number(value));
            setStatusMessage(null);
          }}
          options={VAD_OPTIONS.map((option) => ({
            value: option.value,
            label: t(option.labelKey),
          }))}
        />
      </SettingsRow>

      <div className="flex flex-wrap items-center justify-between gap-3 py-3">
        <div className="min-w-0 flex-1 text-xs" role={statusMessage?.kind === 'error' ? 'alert' : 'status'}>
          {statusMessage ? (
            <span className={statusMessage.kind === 'error' ? 'text-destructive' : 'inline-flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400'}>
              {statusMessage.kind === 'success' && <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />}
              {statusMessage.text}
            </span>
          ) : (
            <span className="text-muted-foreground">
              {savedConfig.configured ? t('voiceInput.statusReady') : t('voiceInput.statusNotConfigured')}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!loaded || testing || saving}
            onClick={() => { void handleTestConnection(); }}
          >
            {testing ? <Loader2 className="me-1.5 h-3.5 w-3.5 animate-spin" /> : <PlugZap className="me-1.5 h-3.5 w-3.5" />}
            {t('voiceInput.testButton')}
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={!loaded || saving || !hasUnsavedChanges}
            onClick={() => { void handleSave(); }}
          >
            {saving && <Loader2 className="me-1.5 h-3.5 w-3.5 animate-spin" />}
            {t('voiceInput.saveButton')}
          </Button>
        </div>
      </div>
    </SettingsSection>
  );
}
