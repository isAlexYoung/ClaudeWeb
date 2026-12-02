import { createContext } from 'react';

import type { ClaudeWebUpdateCheck } from '@/shared/types';

// The About panel and its navigation indicators reflect the same catalogue response.
export const ClaudeWebUpdateAvailabilityContext = createContext<{
  offer: ClaudeWebUpdateCheck | null;
  checkOffer: () => Promise<ClaudeWebUpdateCheck>;
  clearOffer: () => void;
} | null>(null);
