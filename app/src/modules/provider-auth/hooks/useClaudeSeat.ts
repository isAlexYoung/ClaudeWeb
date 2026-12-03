import { useEffect } from 'react';

import { useProviderAuthStatus } from '@/modules/provider-auth/hooks/useProviderAuthStatus';

export type ClaudeSeat = 'standard' | 'premium';

/**
 * The Team or Enterprise seat of the signed-in Claude account, or null when
 * the account has no seat (Pro, Max, an API key) or is not known yet. Checked
 * whenever `enabled` turns on (on mount by default); a re-check keeps showing
 * the last answer. Used by the usage views to name the seat next to the plan,
 * as the account menu does.
 */
export function useClaudeSeat({ enabled = true }: { enabled?: boolean } = {}): ClaudeSeat | null {
  const { providerAuthStatus, refreshProviderAuthStatuses } = useProviderAuthStatus({ initialLoading: false });
  useEffect(() => {
    if (enabled) void refreshProviderAuthStatuses();
  }, [enabled, refreshProviderAuthStatuses]);
  const { authenticated, subscription } = providerAuthStatus.claude;
  return authenticated && (subscription === 'standard' || subscription === 'premium') ? subscription : null;
}
