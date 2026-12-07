import { useSyncExternalStore } from 'react';

import type { WorkspaceMode } from '@/shared/types';
import { readNewConversationDefaults, subscribeToUserPreferences } from '@/shared/userSettings';

/** Keeps settings and the new-conversation composer in sync with the stored account preference. */
export function useNewConversationDefaults(mode: WorkspaceMode) {
  return useSyncExternalStore(subscribeToUserPreferences, () => readNewConversationDefaults(mode));
}
