import { useState } from 'react';

import { useClaudeSeat } from '@/modules/provider-auth';
import { QuotaRing } from '@/shared/ui';

/**
 * Used by ChatComposer: the quota ring, with the Team or Enterprise seat named
 * in its popover. The composer stays mounted, so the sign-in is only asked
 * for when the popover opens, as the account menu does.
 */
export function ChatQuotaRing({ onSeeAll }: { onSeeAll?: () => void }) {
  const [open, setOpen] = useState(false);
  const seat = useClaudeSeat({ enabled: open });
  return <QuotaRing onSeeAll={onSeeAll} seat={seat} onOpenChange={setOpen} />;
}
