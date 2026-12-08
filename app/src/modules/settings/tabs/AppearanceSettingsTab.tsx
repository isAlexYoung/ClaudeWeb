import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { useUiPreferences, useSetUiPreference } from '@/shared/context/UiPreferencesContext';
import { useTranscriptAppearance } from '@/shared/hooks/useTranscriptAppearance';
import { writeTranscriptAppearance } from '@/shared/utils';
import type { TranscriptAppearance, CodeEditorSettingsState, ProjectSortOrder } from '@/shared/types';
import ThemeCards from '@/modules/settings/ThemeCards';
import BuiltinBrowserSetting from '@/modules/settings/BuiltinBrowserSetting';
import { useClaudeDesktopStatus } from '@/modules/claude-desktop';
import { LanguageSelector } from '@/modules/i18n';
import { useAvailablePluginFonts } from '@/modules/plugins';
import { MenuSelect } from '@/modules/scheduled-tasks';
import SettingsCard from '@/modules/settings/SettingsCard';
import SettingsRow from '@/modules/settings/SettingsRow';
import SettingsSection from '@/modules/settings/SettingsSection';
import SettingsToggle from '@/modules/settings/SettingsToggle';
import {
  CHAT_FONTS,
  DEFAULT_CHAT_FONT,
  DEFAULT_UI_FONT,
  TERMINAL_LAUNCH_MODES,
  UI_FONTS,
  useTerminalLaunchMode,
  useWorkspaceFonts,
  writeTerminalLaunchMode,
  writeWorkspaceFonts,
} from '@/shared/workspacePreferences';
import type { BuiltinChatFont, BuiltinUiFont, ChatFont, TerminalLaunchMode, UiFont } from '@/shared/workspacePreferences';

// Like Claude Code's default transcript view, mapped onto the two transcript preferences.
const TRANSCRIPT_VIEWS = ['normal', 'thinking', 'verbose'] as const;
type TranscriptView = (typeof TRANSCRIPT_VIEWS)[number];

const FONT_SELECT_CLASS = 'w-full sm:w-48';
const CODE_FONT_SIZES = ['10', '11', '12', '13', '14', '15', '16', '18', '20'] as const;

// Clawd's switches, in the order they are shown; their text is under appearanceSettings.clawd.<key>.
const CLAWD_TOGGLES = [
  { key: 'onHome', preference: 'clawdOnHome' },
  { key: 'aboveComposer', preference: 'clawdAboveComposer' },
  { key: 'doubleClick', preference: 'clawdDoubleClick' },
  { key: 'festivals', preference: 'clawdFestivals' },
  { key: 'still', preference: 'clawdStill' },
] as const;

type AppearanceSettingsTabProps = {
  projectSortOrder: ProjectSortOrder;
  onProjectSortOrderChange: (value: ProjectSortOrder) => void;
  codeEditorSettings: CodeEditorSettingsState;
  onCodeEditorWordWrapChange: (value: boolean) => void;
  onCodeEditorShowMinimapChange: (value: boolean) => void;
  onCodeEditorLineNumbersChange: (value: boolean) => void;
  onCodeEditorFontSizeChange: (value: string) => void;
};

/** Rendered by Settings for the "appearance" tab, covering theme, language, fonts, project sorting and code editor preferences. */
export default function AppearanceSettingsTab({
  projectSortOrder,
  onProjectSortOrderChange,
  codeEditorSettings,
  onCodeEditorWordWrapChange,
  onCodeEditorShowMinimapChange,
  onCodeEditorLineNumbersChange,
  onCodeEditorFontSizeChange,
}: AppearanceSettingsTabProps) {
  const { t } = useTranslation('settings');
  const preferences = useUiPreferences();
  const setPreference = useSetUiPreference();
  const desktopStatus = useClaudeDesktopStatus();
  const terminalLaunchMode = useTerminalLaunchMode();
  const fonts = useWorkspaceFonts();
  const availablePluginFonts = useAvailablePluginFonts();
  const uiPluginFonts = useMemo(
    () => availablePluginFonts.filter((font) => font.targets.includes('ui')),
    [availablePluginFonts],
  );
  const chatPluginFonts = useMemo(
    () => availablePluginFonts.filter((font) => font.targets.includes('chat')),
    [availablePluginFonts],
  );
  const uiDuplicateLabels = useMemo(() => {
    const counts = new Map<string, number>();
    for (const font of uiPluginFonts) counts.set(font.label, (counts.get(font.label) ?? 0) + 1);
    return new Set([...counts.entries()].filter(([, count]) => count > 1).map(([label]) => label));
  }, [uiPluginFonts]);
  const chatDuplicateLabels = useMemo(() => {
    const counts = new Map<string, number>();
    for (const font of chatPluginFonts) counts.set(font.label, (counts.get(font.label) ?? 0) + 1);
    return new Set([...counts.entries()].filter(([, count]) => count > 1).map(([label]) => label));
  }, [chatPluginFonts]);
  const selectedUiFont: UiFont = (
    (UI_FONTS as readonly string[]).includes(fonts.uiFont)
    || uiPluginFonts.some((font) => font.id === fonts.uiFont)
  ) ? fonts.uiFont : DEFAULT_UI_FONT as BuiltinUiFont;
  const selectedChatFont: ChatFont = (
    (CHAT_FONTS as readonly string[]).includes(fonts.chatFont)
    || chatPluginFonts.some((font) => font.id === fonts.chatFont)
  ) ? fonts.chatFont : DEFAULT_CHAT_FONT as BuiltinChatFont;
  const reading = useTranscriptAppearance();
  const transcriptView: TranscriptView = !preferences.showThinking ? 'normal' : preferences.showRawParameters ? 'verbose' : 'thinking';
  const setTranscriptView = (view: TranscriptView) => {
    setPreference('showThinking', view !== 'normal');
    setPreference('showRawParameters', view === 'verbose');
  };
  const pluginGroup = t('appearanceSettings.fonts.pluginGroup', { defaultValue: 'Plugin fonts' });
  const uiFontOptions = [
    ...UI_FONTS.map((font) => ({ value: font as UiFont, label: t(`appearanceSettings.fonts.ui.${font}`) })),
    ...uiPluginFonts.map((font) => ({
      value: font.id as UiFont,
      label: uiDuplicateLabels.has(font.label) ? `${font.label} (${font.pluginDisplayName})` : font.label,
      group: pluginGroup,
    })),
  ];
  const chatFontOptions = [
    ...CHAT_FONTS.map((font) => ({ value: font as ChatFont, label: t(`appearanceSettings.fonts.chat.${font}`) })),
    ...chatPluginFonts.map((font) => ({
      value: font.id as ChatFont,
      label: chatDuplicateLabels.has(font.label) ? `${font.label} (${font.pluginDisplayName})` : font.label,
      group: pluginGroup,
    })),
  ];

  return (
    <div className="space-y-6">
      <SettingsSection title={t('appearanceSettings.theme.label')}>
        <ThemeCards />
      </SettingsSection>

      <SettingsSection title={t('mainTabs.appearance')}>
        <SettingsCard>
          <LanguageSelector />
          <BuiltinBrowserSetting />
          <SettingsRow
            label={t('appearanceSettings.claudeDesktop.label')}
            description={t(`appearanceSettings.claudeDesktop.${desktopStatus}`)}
          >
            <SettingsToggle
              ariaLabel={t('appearanceSettings.claudeDesktop.label')}
              checked={desktopStatus === 'ready' && preferences.showClaudeDesktop}
              disabled={desktopStatus !== 'ready'}
              onChange={visible => setPreference('showClaudeDesktop', visible)}
            />
          </SettingsRow>
          <SettingsRow
            label={t('appearanceSettings.terminalLaunchMode.label')}
            description={t('appearanceSettings.terminalLaunchMode.description')}
          >
            <MenuSelect<TerminalLaunchMode>
              value={terminalLaunchMode}
              options={TERMINAL_LAUNCH_MODES.map((mode) => ({
                value: mode,
                label: t(`appearanceSettings.terminalLaunchMode.options.${mode}`),
              }))}
              onChange={(value) => writeTerminalLaunchMode(value)}
              className={FONT_SELECT_CLASS}
              align="end"
              ariaLabel={t('appearanceSettings.terminalLaunchMode.label')}
            />
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t('appearanceSettings.fonts.title')}>
        <SettingsCard>
          <SettingsRow
            label={t('appearanceSettings.fonts.ui.label')}
            description={t('appearanceSettings.fonts.ui.description')}
          >
            <MenuSelect
              value={selectedUiFont}
              options={uiFontOptions}
              onChange={(value) => writeWorkspaceFonts({ uiFont: value })}
              className={FONT_SELECT_CLASS}
              align="end"
              ariaLabel={t('appearanceSettings.fonts.ui.label')}
            />
          </SettingsRow>

          <SettingsRow
            label={t('appearanceSettings.fonts.chat.label')}
            description={t('appearanceSettings.fonts.chat.description')}
          >
            <MenuSelect
              value={selectedChatFont}
              options={chatFontOptions}
              onChange={(value) => writeWorkspaceFonts({ chatFont: value })}
              className={FONT_SELECT_CLASS}
              align="end"
              ariaLabel={t('appearanceSettings.fonts.chat.label')}
            />
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t('appearanceSettings.reading.title')}>
        <SettingsCard>
          {([
            ['textSize', ['small', 'medium', 'large']],
            ['sideChatTextSize', ['auto', 'small', 'medium', 'large']],
            ['lineSpacing', ['compact', 'standard', 'relaxed']],
            ['width', ['narrow', 'standard', 'wide']],
          ] as const).map(([key, options]) => (
            <SettingsRow key={key} label={t('appearanceSettings.reading.' + key)}>
              <MenuSelect className={FONT_SELECT_CLASS} align="end" ariaLabel={t('appearanceSettings.reading.' + key)}
                value={reading[key] as string}
                onChange={value => writeTranscriptAppearance({ [key]: value } as Partial<TranscriptAppearance>)}
                options={options.map(value => ({ value, label: t('appearanceSettings.reading.options.' + value) }))} />
            </SettingsRow>
          ))}
          <SettingsRow label={t('appearanceSettings.transcriptView.label')} description={t(`appearanceSettings.transcriptView.${transcriptView}Description`)}>
            <MenuSelect className={FONT_SELECT_CLASS} align="end" ariaLabel={t('appearanceSettings.transcriptView.label')}
              value={transcriptView} onChange={setTranscriptView}
              options={TRANSCRIPT_VIEWS.map(view => ({ value: view, label: t(`appearanceSettings.transcriptView.${view}`) }))} />
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t('appearanceSettings.clawd.title')}>
        <SettingsCard>
          {CLAWD_TOGGLES.map(({ key, preference }) => (
            <SettingsRow key={key} label={t(`appearanceSettings.clawd.${key}.label`)} description={t(`appearanceSettings.clawd.${key}.description`)}>
              <SettingsToggle checked={preferences[preference] ?? preference !== 'clawdStill'} onChange={value => setPreference(preference, value)} ariaLabel={t(`appearanceSettings.clawd.${key}.label`)} />
            </SettingsRow>
          ))}
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t('appearanceSettings.projectSorting.label')}>
        <SettingsCard>
          <SettingsRow
            label={t('appearanceSettings.projectSorting.label')}
            description={t('appearanceSettings.projectSorting.description')}
          >
            <MenuSelect<ProjectSortOrder>
              value={projectSortOrder}
              onChange={onProjectSortOrderChange}
              className="w-full sm:w-36"
              align="end"
              ariaLabel={t('appearanceSettings.projectSorting.label')}
              options={[
                { value: 'name', label: t('appearanceSettings.projectSorting.alphabetical') },
                { value: 'date', label: t('appearanceSettings.projectSorting.recentActivity') },
              ]}
            />
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t('appearanceSettings.codeEditor.title')}>
        <SettingsCard>
          <SettingsRow
            label={t('appearanceSettings.codeEditor.wordWrap.label')}
            description={t('appearanceSettings.codeEditor.wordWrap.description')}
          >
            <SettingsToggle
              checked={codeEditorSettings.wordWrap}
              onChange={onCodeEditorWordWrapChange}
              ariaLabel={t('appearanceSettings.codeEditor.wordWrap.label')}
            />
          </SettingsRow>

          <SettingsRow
            label={t('appearanceSettings.codeEditor.showMinimap.label')}
            description={t('appearanceSettings.codeEditor.showMinimap.description')}
          >
            <SettingsToggle
              checked={codeEditorSettings.showMinimap}
              onChange={onCodeEditorShowMinimapChange}
              ariaLabel={t('appearanceSettings.codeEditor.showMinimap.label')}
            />
          </SettingsRow>

          <SettingsRow
            label={t('appearanceSettings.codeEditor.lineNumbers.label')}
            description={t('appearanceSettings.codeEditor.lineNumbers.description')}
          >
            <SettingsToggle
              checked={codeEditorSettings.lineNumbers}
              onChange={onCodeEditorLineNumbersChange}
              ariaLabel={t('appearanceSettings.codeEditor.lineNumbers.label')}
            />
          </SettingsRow>

          <SettingsRow
            label={t('appearanceSettings.codeEditor.fontSize.label')}
            description={t('appearanceSettings.codeEditor.fontSize.description')}
          >
            <MenuSelect
              value={codeEditorSettings.fontSize}
              onChange={onCodeEditorFontSizeChange}
              className="w-full sm:w-28"
              align="end"
              ariaLabel={t('appearanceSettings.codeEditor.fontSize.label')}
              options={CODE_FONT_SIZES.map((size) => ({ value: size, label: `${size}px` }))}
            />
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>
    </div>
  );
}
