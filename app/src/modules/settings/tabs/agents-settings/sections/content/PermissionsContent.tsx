import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import SettingsCard from '@/modules/settings/SettingsCard';
import SettingsRow from '@/modules/settings/SettingsRow';
import SettingsSection from '@/modules/settings/SettingsSection';
import SettingsToggle from '@/modules/settings/SettingsToggle';
import { api, readApiJson } from '@/shared/api';

type PermissionsContentProps = {
  skipPermissions: boolean;
  onSkipPermissionsChange: (value: boolean) => void;
};

const PRIVACY_PREFERENCE = 'skipSensitiveAccessConfirmation';

function PrivacyConfirmationSetting() {
  const { t } = useTranslation('settings');
  // Reflect the server's confirmed value so a failed request cannot appear to change policy.
  const [skipConfirmation, setSkipConfirmation] = useState<boolean | null>(null);
  // Serializes saves and shows a load or save error next to the switch.
  const [status, setStatus] = useState<'idle' | 'saving' | 'loadError' | 'saveError'>('idle');

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const { preferences } = await readApiJson<{ preferences: Record<string, unknown> }>(await api.user.preferences());
        if (active) setSkipConfirmation(preferences[PRIVACY_PREFERENCE] === true);
      } catch {
        if (active) setStatus('loadError');
      }
    })();
    return () => { active = false; };
  }, []);

  const change = async (value: boolean) => {
    setStatus('saving');
    try {
      const response = await api.user.savePreferences({ [PRIVACY_PREFERENCE]: value });
      if (!response.ok) throw new Error('Could not save privacy confirmation preference');
      setSkipConfirmation(value);
      setStatus('idle');
    } catch {
      setStatus('saveError');
    }
  };

  const label = t('permissions.skipSensitiveAccess.label');
  return (
    <>
      <SettingsRow label={label} description={t('permissions.skipSensitiveAccess.description')}>
        <SettingsToggle
          checked={skipConfirmation === true}
          onChange={(value) => void change(value)}
          disabled={skipConfirmation === null || status === 'saving'}
          ariaLabel={label}
        />
      </SettingsRow>
      {(status === 'loadError' || status === 'saveError') && (
        <p role="alert" className="py-2 text-xs text-destructive">{t(`permissions.skipSensitiveAccess.${status}`)}</p>
      )}
    </>
  );
}

/** Used by Tasks & sessions and the legacy category panel to change the permission mode. */
export default function PermissionsContent({ skipPermissions, onSkipPermissionsChange }: PermissionsContentProps) {
  const { t } = useTranslation('settings');
  const description = `${t('permissions.skipPermissions.globalScope')} ${t('permissions.skipPermissions.claudeDescription')}`;
  return (
    <div className="space-y-6">
      <SettingsSection title={t('tabs.permissions')}>
        <SettingsCard>
          <SettingsRow label={t('permissions.skipPermissions.label')} description={description}>
            <SettingsToggle checked={skipPermissions} onChange={onSkipPermissionsChange} ariaLabel={t('permissions.skipPermissions.label')} />
          </SettingsRow>
          <PrivacyConfirmationSetting />
        </SettingsCard>
      </SettingsSection>
    </div>
  );
}
