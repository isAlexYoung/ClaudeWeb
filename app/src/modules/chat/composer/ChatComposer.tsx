import { useTranslation } from 'react-i18next';
import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  ChangeEvent,
  ClipboardEvent,
  FormEvent,
  KeyboardEvent,
  MouseEvent,
  ReactNode,
  RefObject,
  TouchEvent,
} from 'react';
import { ArrowUpIcon, CornerDownLeft, Loader2Icon, Mic, PencilIcon } from 'lucide-react';

import { MCP_ELICITATION_TOOL_NAME } from '@/shared/constants';
import type { AttachmentUploadProgress, ComposerTaskMenu, PluginComposerApi, QueuedDraft, ScheduledMessage, SlashCommand,PendingPermissionRequest,PermissionMode,ProviderModelOption } from '@/shared/types';
import { PluginIcon, PluginViewHost, usePluginActions, usePluginViews } from '@/modules/plugins';
import {
  PromptInput,
  PromptInputHeader,
  PromptInputBody,
  PromptInputTextarea,
  PromptInputSubmit,
} from '@/modules/chat/composer/PromptInput';
import CommandMenu from '@/modules/chat/composer/CommandMenu';
import ComposerAttachment from '@/modules/chat/composer/ComposerAttachment';
import AttachmentUploadProgressRow from '@/modules/chat/composer/AttachmentUploadProgressRow';
import PermissionRequestsBanner from '@/modules/chat/composer/PermissionRequestsBanner';
import { ChatQuotaRing } from '@/modules/chat/composer/ChatQuotaRing';
import QueuedMessageCard from '@/modules/chat/composer/QueuedMessageCard';
import ComposerAddMenu from '@/modules/chat/composer/ComposerAddMenu';
import { ScheduledMessageList } from '@/modules/chat/composer/ScheduledMessageList';
import ComposerModelMenu from '@/modules/chat/composer/ComposerModelMenu';
import ComposerPermissionMenu from '@/modules/chat/composer/ComposerPermissionMenu';
import {
  ComposerMicSelector,
  ComposerVoiceActiveControls,
  ComposerVoiceNoticePopover,
  VoiceWaveformIcon,
} from '@/modules/chat/composer/ComposerVoiceControls';
import { useComposerAuthentication } from '@/modules/chat/hooks/useComposerAuthentication';
import { useMicrophoneDevices } from '@/modules/chat/voice/useMicrophoneDevices';
import { useVoiceInput } from '@/modules/chat/voice/useVoiceInput';

const MAX_PLUGIN_DOCKS = 2;

type MentionableFile = {
  name: string;
  path: string;
};

type ChatComposerProps = {
  /** Native next-turn suggestion shown as a placeholder, never as the textarea value. */
  suggestion?: string;
  onAcceptSuggestion?: () => void;
  /** Chat's landing input has a full-width text area and a separate bottom row for Add and Send. */
  isChatHome?: boolean;
  /** Visual layout variant: multi-row Chat card, single-row Code capsule, or two-layer Research card. */
  composerVariant?: 'chat' | 'code' | 'research';
  /** Optional upper options bar wrapped into a two-layer composer shell (used by Research mode). */
  topBar?: ReactNode;
  /** Working-directory control on the Code landing page; all chat controls keep the same composer. */
  leadingOptions?: ReactNode;
  fastMode?: boolean;
  onToggleFastMode?: () => void;
  pendingPermissionRequests: PendingPermissionRequest[];
  handlePermissionDecision: (
    requestIds: string | string[],
    decision: { allow?: boolean; message?: string; rememberEntry?: string | null; updatedInput?: unknown },
  ) => void;
  handleGrantToolPermission: (suggestion: { entry: string; toolName: string }) => { success: boolean };
  isLoading: boolean;
  /** Local acknowledgement while the backend run is still being stopped. */
  isStopping?: boolean;
  stopError?: string | null;
  onAbortSession: () => void;
  permissionMode: PermissionMode;
  availablePermissionModes: PermissionMode[];
  onSelectPermissionMode: (mode: PermissionMode) => void;
  providerLabel: string;
  effort: string;
  availableEffortOptions: NonNullable<ProviderModelOption['effort']>['values'];
  onSelectEffort: (effort: string) => void;
  model: string;
  availableModelOptions: ProviderModelOption[];
  onSelectModel: (model: string) => void;
  modelsLoading: boolean;
  tokenBudget: Record<string, unknown> | null;
  onShowTokenUsage: () => void;
  allSlashCommands?: SlashCommand[];
  slashCommandsCount: number;
  onToggleCommandMenu: () => void;
  hasInput: boolean;
  onClearInput: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement> | MouseEvent<HTMLButtonElement> | TouchEvent<HTMLButtonElement>) => void;
  queuedDraft: QueuedDraft | null;
  /** Opens Settings on its Usage tab; the quota popover's "See all". */
  onOpenUsageSettings?: () => void;
  /** Opens Settings on Tasks and sessions so the user can configure voice-to-text. */
  onOpenTasksSettings?: () => void;
  /** Writes live voice dictation text directly into the composer state and submit ref. */
  onVoiceTextChange?: (nextText: string) => void;
  /** Submits finalized text automatically when hands-free voice finishes an utterance. */
  onVoiceAutoSend?: (finalText: string) => void;
  /** Set while the composer is replacing an already-sent message. */
  isEditingSentMessage: boolean;
  onCancelEditMessage: () => void;
  /** Messages waiting to be sent to this session later. */
  scheduledMessages: ScheduledMessage[];
  onScheduleMessage: (scheduledFor: Date) => void;
  onCancelScheduledMessage: (id: string) => void;
  onEditQueuedDraft: () => void;
  onDeleteQueuedDraft: () => void;
  onSendQueuedDraftNow?: () => void;
  onSaveQueuedDraft?: (content: string | null) => Promise<void>;
  isSendingQueuedDraft?: boolean;
  queuedSendError?: string | null;
  attachedFiles: File[];
  onRemoveAttachment: (index: number) => void;
  fileErrors: Map<string, string>;
  /** Bytes sent of the files a send is uploading, or null when nothing is uploading. */
  attachmentUpload?: AttachmentUploadProgress | null;
  onCancelAttachmentUpload?: () => void;
  showFileDropdown: boolean;
  filteredFiles: MentionableFile[];
  selectedFileIndex: number;
  onSelectFile: (file: MentionableFile) => void;
  filteredCommands: SlashCommand[];
  selectedCommandIndex: number;
  onCommandSelect: (command: SlashCommand, index: number, isHover: boolean) => void;
  onCloseCommandMenu: () => void;
  isCommandMenuOpen: boolean;
  frequentCommands: SlashCommand[];
  getInputProps: (...args: unknown[]) => Record<string, unknown>;
  openAttachmentPicker: () => void;
  inputHighlightRef: RefObject<HTMLDivElement>;
  renderInputWithMentions: (text: string) => ReactNode;
  textareaRef: RefObject<HTMLTextAreaElement>;
  input: string;
  onInputChange: (event: ChangeEvent<HTMLTextAreaElement>) => void;
  onTextareaClick: (event: MouseEvent<HTMLTextAreaElement>) => void;
  onTextareaKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  onTextareaPaste: (event: ClipboardEvent<HTMLTextAreaElement>) => void;
  onTextareaScrollSync: (target: HTMLTextAreaElement) => void;
  onTextareaInput: (event: FormEvent<HTMLTextAreaElement>) => void;
  onInputFocusChange?: (focused: boolean) => void;
  placeholder: string;
  /** Explicit placeholder override (e.g. for spreadsheet conversations). */
  customPlaceholder?: string;
  /** Whether to show the subscription quota ring beside permission controls. */
  showQuotaRing?: boolean;
  isTextareaExpanded: boolean;
  sendByCtrlEnter?: boolean;
  /** TaskMaster actions for the add menu, or null when tasks are unavailable. */
  taskMenu?: ComposerTaskMenu | null;
  /** What plugin add-menu entries and docks above the input receive. */
  pluginComposer?: { sessionId: string | null; api: PluginComposerApi };
};

/**
 * Rendered by chat's ChatInterface as the whole input area: textarea, pending
 * attachments, queued message, permission banner and the
 * model/permission popovers that drive the next turn.
 */
export default function ChatComposer({
  suggestion = '',
  onAcceptSuggestion,
  isChatHome = false,
  composerVariant = 'code',
  topBar,
  leadingOptions,
  pendingPermissionRequests,
  handlePermissionDecision,
  handleGrantToolPermission,
  isLoading,
  isStopping = false,
  stopError = null,
  onAbortSession,
  permissionMode,
  availablePermissionModes,
  onSelectPermissionMode,
  providerLabel,
  effort,
  availableEffortOptions,
  onSelectEffort,
  model,
  availableModelOptions,
  onSelectModel,
  modelsLoading,
  fastMode,
  onToggleFastMode,
  hasInput,
  onClearInput,
  onSubmit,
  queuedDraft,
  onOpenUsageSettings,
  onOpenTasksSettings,
  onVoiceTextChange,
  onVoiceAutoSend,
  isEditingSentMessage,
  onCancelEditMessage,
  scheduledMessages,
  onScheduleMessage,
  onCancelScheduledMessage,
  onEditQueuedDraft,
  onDeleteQueuedDraft,
  onSendQueuedDraftNow,
  onSaveQueuedDraft,
  isSendingQueuedDraft,
  queuedSendError,
  attachedFiles,
  onRemoveAttachment,
  fileErrors,
  attachmentUpload = null,
  onCancelAttachmentUpload,
  showFileDropdown,
  filteredFiles,
  selectedFileIndex,
  onSelectFile,
  filteredCommands,
  selectedCommandIndex,
  onCommandSelect,
  onCloseCommandMenu,
  isCommandMenuOpen,
  frequentCommands,
  allSlashCommands,
  getInputProps,
  openAttachmentPicker,
  inputHighlightRef,
  renderInputWithMentions,
  textareaRef,
  input,
  onInputChange,
  onTextareaClick,
  onTextareaKeyDown,
  onTextareaPaste,
  onTextareaScrollSync,
  onTextareaInput,
  onInputFocusChange,
  customPlaceholder,
  showQuotaRing = true,
  isTextareaExpanded,
  taskMenu = null,
  pluginComposer,
}: ChatComposerProps) {
  const { t } = useTranslation('chat');
  const pluginComposerActions = usePluginActions('composer.action');
  // At most two docks above the input, so plugins cannot push the composer off small screens.
  const pluginDockViews = usePluginViews('composer.dock').slice(0, MAX_PLUGIN_DOCKS);
  const pluginSessionId = pluginComposer?.sessionId ?? null;
  const pluginComposerApi = pluginComposer?.api;
  const pluginDockProps = useMemo(() => (pluginComposerApi
    ? { sessionId: pluginSessionId, isRunning: isLoading, composer: pluginComposerApi }
    : null), [isLoading, pluginComposerApi, pluginSessionId]);
  const pluginMenuItems = useMemo(() => (pluginComposerApi
    ? pluginComposerActions.map((action) => ({
        key: `${action.plugin.name}:${action.id}`,
        label: action.label,
        icon: action.icon
          ? <PluginIcon pluginName={action.plugin.name} iconFile={action.icon} className="h-[18px] w-[18px]" />
          : null,
        onSelect: () => action.run({ sessionId: pluginSessionId, composer: pluginComposerApi }),
      }))
    : []), [pluginComposerActions, pluginComposerApi, pluginSessionId]);
  const cliAuthenticated = useComposerAuthentication();
  const fileDropdownRef = useRef<HTMLDivElement | null>(null);
  const selectedFileRef = useRef<HTMLDivElement | null>(null);
  const micButtonRef = useRef<HTMLButtonElement | null>(null);
  const waveformButtonRef = useRef<HTMLButtonElement | null>(null);
  const [noticeAnchorEl, setNoticeAnchorEl] = useState<HTMLElement | null>(null);
  const [isMicMenuOpen, setIsMicMenuOpen] = useState(false);

  const micDevices = useMicrophoneDevices(isMicMenuOpen);
  const voice = useVoiceInput({
    currentInput: input,
    onTextChange: (nextText) => onVoiceTextChange?.(nextText),
    onAutoSend: (finalText) => onVoiceAutoSend?.(finalText),
    selectedDeviceId: micDevices.selectedDeviceId,
  });

  const handleStartDictation = () => {
    setIsMicMenuOpen(false);
    setNoticeAnchorEl(micButtonRef.current);
    voice.startDictation();
  };

  const handleStartHandsfree = () => {
    setIsMicMenuOpen(false);
    setNoticeAnchorEl(waveformButtonRef.current ?? micButtonRef.current);
    voice.startHandsfree();
  };

  const handleComposerSubmit = (
    event: FormEvent<HTMLFormElement> | MouseEvent<HTMLButtonElement> | TouchEvent<HTMLButtonElement>,
  ) => {
    if (voice.isActive) {
      void voice.stopVoice();
    }
    onSubmit(event);
  };

  useEffect(() => {
    if (!voice.isActive) return undefined;
    const onEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        voice.cancelVoice();
      }
    };
    window.addEventListener('keydown', onEscape, { capture: true });
    return () => window.removeEventListener('keydown', onEscape, { capture: true });
  }, [voice]);
  const commandMenuPosition = useMemo(() => {
    if (!isCommandMenuOpen) {
      return { top: 0, left: 16, bottom: 90 };
    }
    const textareaRect = textareaRef.current?.getBoundingClientRect();
    return {
      top: textareaRect ? Math.max(16, textareaRect.top - 316) : 0,
      left: textareaRect ? textareaRect.left : 16,
      bottom: textareaRect ? window.innerHeight - textareaRect.top + 8 : 90,
    };
  }, [isCommandMenuOpen, textareaRef]);

  useEffect(() => {
    const dropdown = fileDropdownRef.current;
    const selectedFile = selectedFileRef.current;
    if (!showFileDropdown || !dropdown || !selectedFile) {
      return;
    }

    const itemTop = selectedFile.offsetTop;
    const itemBottom = itemTop + selectedFile.offsetHeight;
    const visibleTop = dropdown.scrollTop;
    const visibleBottom = visibleTop + dropdown.clientHeight;

    if (itemTop < visibleTop) {
      dropdown.scrollTop = itemTop;
    } else if (itemBottom > visibleBottom) {
      dropdown.scrollTop = itemBottom - dropdown.clientHeight;
    }
  }, [selectedFileIndex, showFileDropdown]);

  // Detect if an interactive panel that takes the person's answer is active:
  // a question from the agent, or an MCP server's request for input.
  const hasQuestionPanel = pendingPermissionRequests.some(
    (r) => r.toolName === 'AskUserQuestion' || r.toolName === MCP_ELICITATION_TOOL_NAME
  );

  const hasPendingPermissions = pendingPermissionRequests.length > 0;

  const hasQueuedDraft = Boolean(queuedDraft);
  const hasDraftContent = Boolean(input.trim() || attachedFiles.length > 0);
  const canQueueDraft = isLoading && hasDraftContent;
  const isMultiRowVariant = composerVariant === 'chat' || composerVariant === 'research';
  const showStopButton = isLoading && !canQueueDraft;
  const submitAriaLabel = canQueueDraft
    ? hasQueuedDraft
      ? t('input.queue.append', { defaultValue: 'Add to queued message' })
      : t('input.queue.sendNext', { defaultValue: 'Queue next message' })
    : isLoading
      ? t(isStopping ? 'input.stopping' : 'input.stop')
      : t('input.send');
  const resolvedPlaceholder = voice.status === 'connecting'
    ? t('voice.connecting')
    : suggestion || customPlaceholder || t(
      composerVariant === 'research'
        ? 'workspace.composer.researchPlaceholder'
        : isChatHome
          ? 'workspace.composer.homePlaceholder'
          : isMultiRowVariant
            ? 'workspace.composer.placeholder'
            : 'workspace.composer.codePlaceholder',
    );

  return (
    <div className="chat-composer-shell relative flex-shrink-0 px-2 pb-2 pt-0 sm:px-4 sm:pb-4 md:px-4 md:pb-6">
      {isStopping && <p role="status" className="workspace-stop-status mx-auto mb-2 w-full max-w-[54.25rem] text-end text-xs text-muted-foreground">{t('input.stopping')}</p>}
      {stopError && <p role="alert" className="mx-auto mb-2 max-w-[54.25rem] text-xs text-destructive">{t(`input.stopErrors.${stopError}`)}</p>}
      {hasPendingPermissions && (
        <div className="mx-auto mb-3 max-w-[54.25rem]">
          <PermissionRequestsBanner
            pendingPermissionRequests={pendingPermissionRequests}
            providerLabel={providerLabel}
            handlePermissionDecision={handlePermissionDecision}
            handleGrantToolPermission={handleGrantToolPermission}
          />
        </div>
      )}

      <ScheduledMessageList
        scheduledMessages={scheduledMessages}
        onCancel={onCancelScheduledMessage}
      />

      {isEditingSentMessage && (
        <div className="mx-auto mb-2 flex max-w-[54.25rem] items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-foreground">
          <PencilIcon className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
          <span className="min-w-0 flex-1">
            {t('composer.editing.title')}
            {' — '}
            <span className="text-muted-foreground">{t('composer.editing.filesNotReverted')}</span>
          </span>
          <button
            type="button"
            onClick={onCancelEditMessage}
            className="shrink-0 rounded-md px-2 py-1 font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            {t('composer.editing.cancel')}
          </button>
        </div>
      )}

      {queuedDraft && (
        <QueuedMessageCard
          content={queuedDraft.content}
          attachmentCount={
            queuedDraft.uploadedAttachments?.length ?? queuedDraft.attachments.length
          }
          onEdit={onEditQueuedDraft}
          onDelete={onDeleteQueuedDraft}
          onSendNow={onSendQueuedDraftNow}
          onSave={onSaveQueuedDraft}
          sending={isSendingQueuedDraft}
          error={queuedSendError}
        />
      )}

      {pluginDockProps && pluginDockViews.length > 0 && (
        <div className="mx-auto mb-2 flex max-w-[54.25rem] flex-col gap-2" data-cw-plugin-slot="composer.dock">
          {pluginDockViews.map((view) => (
            <PluginViewHost key={`${view.plugin.name}:${view.id}`} slot="composer.dock" view={view} props={pluginDockProps} />
          ))}
        </div>
      )}

      {!hasQuestionPanel && <div className="relative mx-auto max-w-[54.25rem]">
        {showFileDropdown && filteredFiles.length > 0 && (
          <div
            ref={fileDropdownRef}
            className="absolute bottom-full end-0 start-0 z-50 mb-2 max-h-48 overflow-y-auto rounded-xl border border-border/50 bg-card/95 shadow-lg backdrop-blur-md"
          >
            {filteredFiles.map((file, index) => (
              <div
                key={file.path}
                ref={index === selectedFileIndex ? selectedFileRef : undefined}
                className={`cursor-pointer touch-manipulation border-b border-border/30 px-4 py-3 last:border-b-0 ${
                  index === selectedFileIndex
                    ? 'bg-primary/8 text-primary'
                    : 'text-foreground hover:bg-accent/50'
                }`}
                onMouseDown={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                }}
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  onSelectFile(file);
                }}
              >
                <div className="text-sm font-medium">{file.name}</div>
                <div className="font-mono text-xs text-muted-foreground">{file.path}</div>
              </div>
            ))}
          </div>
        )}

        <CommandMenu
          commands={filteredCommands}
          selectedIndex={selectedCommandIndex}
          onSelect={onCommandSelect}
          onClose={onCloseCommandMenu}
          position={commandMenuPosition}
          isOpen={isCommandMenuOpen}
          frequentCommands={frequentCommands}
        />

        <div className={topBar ? 'workspace-composer-layered' : undefined} data-layered={topBar ? 'true' : undefined}>
        {topBar && <div className="workspace-composer-top-bar">{topBar}</div>}
        <PromptInput
          onSubmit={handleComposerSubmit as (event: FormEvent<HTMLFormElement>) => void}
          status={isLoading ? 'streaming' : 'ready'}
          data-composer-variant={composerVariant}
          data-has-attachments={attachedFiles.length > 0 || Boolean(attachmentUpload) ? 'true' : undefined}
          data-voice-status={voice.status}
          className={isTextareaExpanded ? 'chat-input-expanded' : ''}
        >
          {attachmentUpload && (
            <PromptInputHeader>
              <AttachmentUploadProgressRow progress={attachmentUpload} onCancel={onCancelAttachmentUpload} />
            </PromptInputHeader>
          )}

          {attachedFiles.length > 0 && (
            <PromptInputHeader>
              <div className="rounded-xl bg-muted/40 p-2">
                <div className="flex flex-wrap gap-2">
                  {attachedFiles.map((file, index) => (
                    <ComposerAttachment
                      key={`${file.name}-${file.lastModified}-${index}`}
                      file={file}
                      onRemove={() => attachmentUpload && onCancelAttachmentUpload ? onCancelAttachmentUpload() : onRemoveAttachment(index)}
                      uploadPercent={attachmentUpload ? (
                        index < (attachmentUpload.fileIndex ?? 0) ? 100
                          : index > (attachmentUpload.fileIndex ?? 0) ? 0
                            : Math.floor(100 * (attachmentUpload.fileLoaded ?? 0) / Math.max(1, attachmentUpload.fileTotal ?? file.size))
                      ) : undefined}
                      uploading={Boolean(attachmentUpload) && index >= (attachmentUpload?.fileIndex ?? 0)}
                      error={fileErrors.get(file.name)}
                    />
                  ))}
                </div>
              </div>
            </PromptInputHeader>
          )}

          <input {...getInputProps()} />

          <PromptInputBody className="workspace-input-row">
            <ComposerAddMenu commands={allSlashCommands || []} onSelectCommand={onCommandSelect} onAttach={openAttachmentPicker}
              onSchedule={onScheduleMessage} canSchedule={Boolean(input.trim())} onClear={hasInput ? onClearInput : undefined} tasks={taskMenu} pluginItems={pluginMenuItems} />
            <div ref={inputHighlightRef} aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden rounded-xl">
              <div className="chat-input-placeholder block w-full whitespace-pre-wrap break-words px-4 py-2 text-sm leading-6 text-transparent">
                {renderInputWithMentions(input)}
              </div>
            </div>

            <PromptInputTextarea
              ref={textareaRef}
              rows={isChatHome || composerVariant === 'research' ? 2 : 1}
              dir="auto"
              value={input}
              onChange={onInputChange}
              onClick={onTextareaClick}
              onKeyDown={onTextareaKeyDown}
              onPaste={onTextareaPaste}
              onScroll={(event) => onTextareaScrollSync(event.target as HTMLTextAreaElement)}
              onFocus={() => onInputFocusChange?.(true)}
              onBlur={() => onInputFocusChange?.(false)}
              onInput={onTextareaInput}
              placeholder={resolvedPlaceholder}
              data-has-suggestion={suggestion && voice.status !== 'connecting' ? 'true' : undefined}
              title={suggestion ? t('workspace.composer.acceptSuggestion') : undefined}
            />

            <div className="workspace-composer-actions">
              {voice.isActive ? (
                <ComposerVoiceActiveControls
                  status={voice.status}
                  intent={voice.intent}
                  audioLevel={voice.audioLevel}
                  onStop={() => { void voice.stopVoice(); }}
                  onCancel={voice.cancelVoice}
                />
              ) : isMultiRowVariant ? (
                <>
                  <button
                    ref={micButtonRef}
                    type="button"
                    className="workspace-voice-icon-btn"
                    aria-label={t('voice.dictate')}
                    title={t('voice.dictate')}
                    onClick={handleStartDictation}
                  >
                    <Mic className="h-[18px] w-[18px]" strokeWidth={1.75} aria-hidden="true" />
                  </button>
                  <ComposerMicSelector
                    isOpen={isMicMenuOpen}
                    onToggle={() => {
                      voice.dismissNotice();
                      setIsMicMenuOpen((open) => !open);
                    }}
                    onClose={() => setIsMicMenuOpen(false)}
                    devices={micDevices.devices}
                    selectedDeviceId={micDevices.selectedDeviceId}
                    onSelectDevice={micDevices.selectDevice}
                    audioLevel={micDevices.audioLevel}
                    loading={micDevices.loading}
                  />
                  {showStopButton ? (
                    <PromptInputSubmit
                      onClick={onAbortSession}
                      disabled={isStopping}
                      aria-busy={isStopping}
                      aria-label={submitAriaLabel}
                      title={submitAriaLabel}
                      className="workspace-send workspace-send-stop"
                    >
                      {isStopping ? <Loader2Icon className="h-4 w-4 animate-spin motion-reduce:animate-none" /> : undefined}
                    </PromptInputSubmit>
                  ) : hasDraftContent ? (
                    <PromptInputSubmit
                      onClick={
                        canQueueDraft
                          ? (e: MouseEvent<HTMLButtonElement>) => {
                              e.preventDefault();
                              handleComposerSubmit(e);
                            }
                          : undefined
                      }
                      aria-label={submitAriaLabel}
                      title={submitAriaLabel}
                      className="workspace-send workspace-send-chat"
                    >
                      <ArrowUpIcon className="h-[18px] w-[18px]" strokeWidth={2.2} />
                    </PromptInputSubmit>
                  ) : (
                    <button
                      ref={waveformButtonRef}
                      type="button"
                      className="workspace-voice-icon-btn workspace-voice-waveform-btn"
                      aria-label={t('voice.voiceMode')}
                      title={t('voice.voiceMode')}
                      onClick={handleStartHandsfree}
                    >
                      <VoiceWaveformIcon className="h-[19px] w-[19px]" />
                    </button>
                  )}
                </>
              ) : (
                <>
                  {showStopButton ? (
                    <PromptInputSubmit
                      onClick={onAbortSession}
                      disabled={isStopping}
                      aria-busy={isStopping}
                      aria-label={submitAriaLabel}
                      title={submitAriaLabel}
                      className="workspace-send workspace-send-stop"
                    >
                      {isStopping ? <Loader2Icon className="h-4 w-4 animate-spin motion-reduce:animate-none" /> : undefined}
                    </PromptInputSubmit>
                  ) : hasDraftContent ? (
                    <PromptInputSubmit
                      onClick={
                        canQueueDraft
                          ? (e: MouseEvent<HTMLButtonElement>) => {
                              e.preventDefault();
                              handleComposerSubmit(e);
                            }
                          : undefined
                      }
                      aria-label={submitAriaLabel}
                      title={submitAriaLabel}
                      className="workspace-send workspace-send-code"
                    >
                      <CornerDownLeft className="h-[18px] w-[18px]" strokeWidth={1.8} />
                    </PromptInputSubmit>
                  ) : null}
                  <button
                    ref={micButtonRef}
                    type="button"
                    className="workspace-voice-icon-btn"
                    aria-label={t('voice.dictate')}
                    title={t('voice.dictate')}
                    onClick={handleStartDictation}
                  >
                    <Mic className="h-[18px] w-[18px]" strokeWidth={1.75} aria-hidden="true" />
                  </button>
                </>
              )}
            </div>

            <ComposerVoiceNoticePopover
              notice={voice.notice}
              anchorEl={noticeAnchorEl}
              onDismiss={voice.dismissNotice}
              onOpenSettings={onOpenTasksSettings}
            />
        </PromptInputBody>


      </PromptInput>
        </div>
      {/* Model, permission mode and quota sit under the input, as in the approved layout. */}
      <div className="workspace-composer-options">
        {suggestion && <button type="button" className="workspace-suggestion-accept" onClick={onAcceptSuggestion}>
          <kbd>Tab</kbd> {t('workspace.composer.acceptSuggestion')}
        </button>}
        {leadingOptions && <div className="workspace-composer-leading">{leadingOptions}</div>}
        <ComposerModelMenu
          effort={effort}
          effortOptions={availableEffortOptions}
          onSelectEffort={onSelectEffort}
          model={model}
          modelOptions={availableModelOptions}
          onSelectModel={onSelectModel}
          modelsLoading={modelsLoading}
          disabled={!cliAuthenticated}
          fastMode={fastMode}
          onToggleFastMode={onToggleFastMode}
        />
        <ComposerPermissionMenu
          permissionMode={permissionMode}
          permissionModes={availablePermissionModes}
          onSelectPermissionMode={onSelectPermissionMode}
          providerLabel={providerLabel}
        />
        {showQuotaRing && <ChatQuotaRing onSeeAll={onOpenUsageSettings} />}
      </div>
      </div>}
    </div>
  );
}
