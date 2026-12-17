import { useState } from 'react';
import { AlertTriangle, Loader2, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import SettingsRow from '@/modules/settings/SettingsRow';
import SettingsSection from '@/modules/settings/SettingsSection';
import { useClaudeWebUpdate } from '@/modules/settings/hooks/useClaudeWebUpdate';
import { api } from '@/shared/api';
import { APP_VERSION } from '@/shared/constants';
import { Button } from '@/shared/ui';

// Codes the root updater reports that have their own explanation; anything else shows the code.
const KNOWN_ERRORS = new Set([
  'CLAUDEWEB_DISK_REQUIRED', 'CLAUDEWEB_UPDATE_TOO_SOON', 'CLAUDEWEB_UPDATE_RUNNING', 'CLAUDEWEB_START_FAILED_ROLLED_BACK',
  'CLAUDEWEB_DOWNLOAD_FAILED', 'CLAUDEWEB_CATALOGUE_UNAVAILABLE', 'CLAUDEWEB_UPDATER_UNAVAILABLE', 'NOT_MAIN_DEVICE',
  'CLAUDEWEB_PLATFORM_INCOMPATIBLE', 'CLAUDEWEB_PREVIEW_KEY_INVALID',
]);

const RELEASE_VERSION = /^\d+\.\d+\.\d+(?:-preview\.[1-9]\d{0,5})?$/;

function megabytes(bytes: number) {
  return Math.max(1, Math.round(bytes / 1024 / 1024));
}

/** True when `version` is a later release than `than` (x.y.z, compared numerically). */
function isNewer(version: string, than: string | null) {
  if (!than || !RELEASE_VERSION.test(version) || !RELEASE_VERSION.test(than)) return true;
  const rank = (value: string) => {
    const [base, sequence] = value.split('-preview.');
    return [...base.split('.').map(Number), Number(sequence ?? 1_000_000)];
  };
  const a = rank(version);
  const b = rank(than);
  for (let index = 0; index < 4; index += 1) {
    if (a[index] !== b[index]) return a[index] > b[index];
  }
  return false;
}

type ClaudeWebUpdateSectionProps = {
  /** Replaced in tests; the page reloads once the new version answers. */
  reload?: () => void;
  /** The version this page was built from (replaced in tests). */
  pageVersion?: string;
};

/**
 * Rendered by AboutTab: the installed ClaudeWeb version and, when the root updater's socket
 * is there, a check for and install of a newer stable release.
 */
export default function ClaudeWebUpdateSection({ reload, pageVersion = APP_VERSION }: ClaudeWebUpdateSectionProps) {
  const { t } = useTranslation('settings');
  const { phase, status, offer, error, check, update, reload: reloadPage } = useClaudeWebUpdate(reload);
  // Keep the confirmation bound to the exact release even when a background check completes.
  const [confirming, setConfirming] = useState('');
  // Preview releases require an explicit choice and never replace the default stable offer.
  const [previewOpen, setPreviewOpen] = useState(false);
  // Preserve the user's selection when multiple preview builds are available.
  const [selection, setSelection] = useState('');
  // Conversations running when the confirmation opened; null until known (or when it cannot be read).
  const [running, setRunning] = useState<number | null>(null);

  const startConfirming = () => {
    if (!next) return;
    setConfirming(next.version);
    setRunning(null);
    api.claudewebUpdate.activity()
      .then(async (response) => (response.ok ? (await response.json() as { runningConversations?: number }).runningConversations : undefined))
      .then((count) => setRunning(typeof count === 'number' ? count : null))
      .catch(() => setRunning(null));
  };

  if (phase === 'loading' || !status) return null;
  const installed = status.installed;
  // The server already runs another version than this page was built from (an update finished
  // while the page stayed open): only a reload shows it, so offer that instead of the old notes.
  const outdatedPage = Boolean(installed && RELEASE_VERSION.test(pageVersion) && installed !== pageVersion);
  // An offer read before the update finished must not keep advertising what is now installed.
  const newer = outdatedPage ? [] : offer?.newer.filter((item) => isNewer(item.version, installed)) ?? [];
  const stable = newer.find((item) => item.compatible) ?? null;
  const previews = offer?.previews?.filter((item) => item.compatible && isNewer(item.version, installed)) ?? [];
  const next = previewOpen ? previews.find((item) => item.version === selection) ?? previews[0] : stable;
  const onPreview = installed?.includes('-preview.');
  const chooseChannel = () => {
    setConfirming('');
    setSelection('');
    setPreviewOpen(!previewOpen);
    if (!offer) void check();
  };
  const blocked = offer && !stable && !previewOpen ? newer.find((item) => !item.compatible) ?? null : null;
  const busy = phase === 'checking' || phase === 'starting' || phase === 'updating' || phase === 'reloading';
  const progress = phase === 'reloading' ? 'reloading' : status.status.state;

  return (
    <SettingsSection title={t('about.update.title')}>
      <div className="space-y-3">
        <SettingsRow
          label={t('about.update.installed')}
          description={installed ? undefined : t('about.update.builtOnServer')}
        >
          <div className="flex items-start gap-3">
            <span className="pt-2 text-sm tabular-nums text-foreground">{installed ?? t('about.update.unknown')}
              {onPreview && <span className="ml-2 text-xs text-amber-700 dark:text-amber-400">{t('about.update.preview')}</span>}
            </span>
            {status.supported && (
              <div className="flex flex-col items-end gap-1">
                <Button variant="outline" size="sm" onClick={() => { setConfirming(''); void check(); }} disabled={busy} className="gap-2">
                  {phase === 'checking' ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
                  {t('about.update.check')}
                </Button>
                {phase === 'ready' && offer && !stable && !previewOpen && !blocked && !outdatedPage && (
                  <span role="status" className="text-xs text-muted-foreground">{t(onPreview ? 'about.update.waitStable' : 'about.update.upToDate')}</span>
                )}
              </div>
            )}
          </div>
        </SettingsRow>

        {(phase === 'updating' || phase === 'reloading' || phase === 'starting') && (
          <div className="flex items-center gap-2 py-3 text-sm text-muted-foreground" role="status">
            <Loader2 className="h-4 w-4 animate-spin" />
            {t(`about.update.progress.${phase === 'starting' ? 'queued' : progress}`, { version: status.status.version ?? '' })}
          </div>
        )}

        {phase === 'ready' && outdatedPage && (
          <div className="flex flex-wrap items-center justify-between gap-3 py-3" role="status">
            <span className="text-sm text-foreground">{t('about.update.updated', { version: installed })}</span>
            <Button size="sm" onClick={reloadPage} className="gap-2">
              <RefreshCw className="h-4 w-4" />
              {t('about.update.reload')}
            </Button>
          </div>
        )}

        {status.supported && !outdatedPage && !busy && (
          <div className="space-y-2">
            <Button size="sm" variant="outline" onClick={chooseChannel}>
              {t(previewOpen ? 'about.update.showStable' : 'about.update.showPreview')}
            </Button>
            {previewOpen && offer && (
              previews.length ? (
                <label className="flex flex-wrap items-center gap-2 text-sm">
                  {t('about.update.preview')}
                  <select className="max-w-full rounded-md border border-border bg-background px-3 py-2"
                    value={next?.version ?? ''} onChange={(event) => { setConfirming(''); setSelection(event.target.value); }}>
                    {previews.map((item) => <option key={item.version} value={item.version}>{item.version}</option>)}
                  </select>
                </label>
              ) : <p role="status" className="text-sm text-muted-foreground">{t('about.update.noPreview')}</p>
            )}
          </div>
        )}

        {phase === 'ready' && blocked && (
          <div className="py-3 text-sm text-muted-foreground">
            {t('about.update.notCompatible', { version: blocked.version })}
          </div>
        )}

        {phase === 'ready' && !outdatedPage && next && (
          <div className="space-y-3 py-3">
            <div className="text-sm font-medium text-foreground">
              {t('about.update.available', { version: next.version, size: megabytes(next.download_bytes) })}
            </div>
            {next.notes && <p className="whitespace-pre-line text-sm text-muted-foreground">{next.notes}</p>}
            {confirming === next.version ? (
              <div className="space-y-3 border-t border-border/50 py-3">
                <p className="flex items-start gap-2 text-sm text-foreground">
                  <AlertTriangle className="mt-0.5 h-4 w-4 flex-shrink-0 text-amber-600" />
                  {t('about.update.confirm')}
                </p>
                {running !== null && (
                  <p className={running > 0 ? 'text-sm font-medium text-amber-700 dark:text-amber-400' : 'text-sm text-muted-foreground'}>
                    {running > 0 ? t('about.update.running', { count: running }) : t('about.update.noneRunning')}
                  </p>
                )}
                <form className="space-y-3" onSubmit={(event) => {
                  event.preventDefault();
                  const key = previewOpen ? String(new FormData(event.currentTarget).get('previewKey') ?? '').trim() : undefined;
                  setConfirming('');
                  void update(next.version, key);
                }}>
                  {previewOpen && (
                    <label className="block space-y-2 text-sm">
                      <span>{t('about.update.keyLabel')}</span>
                      <input className="block w-full rounded-md border border-border bg-background px-3 py-2"
                        type="password" name="previewKey" inputMode="numeric" autoComplete="off" required
                        placeholder={t('about.update.keyHint')} />
                    </label>
                  )}
                  <div className="flex flex-wrap gap-2">
                    <Button type="submit" size="sm">{t('about.update.confirmButton', { version: next.version })}</Button>
                    <Button type="button" size="sm" variant="outline" onClick={() => setConfirming('')}>{t('about.update.cancel')}</Button>
                  </div>
                </form>
              </div>
            ) : (
              <Button size="sm" onClick={startConfirming}>{t(onPreview && !previewOpen ? 'about.update.returnStable' : 'about.update.install', { version: next.version })}</Button>
            )}
          </div>
        )}

        {error && phase === 'ready' && (
          <div className="flex items-start gap-2 py-3 text-sm text-red-600 dark:text-red-400" role="alert">
            <AlertTriangle className="mt-0.5 h-4 w-4 flex-shrink-0" />
            <span>{KNOWN_ERRORS.has(error) ? t(`about.update.errors.${error}`) : t('about.update.errors.other', { code: error })}</span>
          </div>
        )}
      </div>
    </SettingsSection>
  );
}
