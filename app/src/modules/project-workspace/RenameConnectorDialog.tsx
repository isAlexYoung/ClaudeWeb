import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { api } from '@/shared/api';
import { Button, Dialog, DialogContent, DialogTitle, Input } from '@/shared/ui';

type Props = { id: string; nickname: string; onClose: () => void; onSaved: () => void };

/** Used by WorkspaceContextInspector to rename the selected CMCP computer. */
export default function RenameConnectorDialog({ id, nickname, onClose, onSaved }: Props) {
  const { t } = useTranslation('common');
  // Keep edits local until the server has saved the nickname.
  const [name, setName] = useState(nickname);
  // The form needs a pending state and a retryable server error.
  const [status, setStatus] = useState<'editing' | 'saving' | 'failed'>('editing');
  return (
    <Dialog open onOpenChange={(open) => { if (!open && status !== 'saving') onClose(); }}>
      <DialogContent className="w-[calc(100%-2rem)] max-w-sm rounded-xl border border-border bg-card p-5 shadow-xl">
        <DialogTitle className="font-semibold">{t('workspace.inspector.renameConnector')}</DialogTitle>
        <form className="space-y-4 pt-4" onSubmit={async (event) => {
          event.preventDefault();
          if (!name.trim() || status === 'saving') return;
          setStatus('saving');
          try {
            const response = await api.auth.renameConnector(id, name.trim());
            if (!response.ok) throw new Error('Connector rename rejected');
            onSaved();
            onClose();
          } catch {
            setStatus('failed');
          }
        }}>
          <Input aria-label={t('workspace.inspector.connectorNickname')} maxLength={40}
            value={name} placeholder={t('workspace.inspector.connectorNickname')}
            onChange={(event) => setName(event.target.value)} />
          {status === 'failed' && <p role="alert" className="text-sm text-destructive">{t('workspace.inspector.renameConnectorFailed')}</p>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" disabled={status === 'saving'} onClick={onClose}>{t('workspace.inspector.renameCancel')}</Button>
            <Button type="submit" disabled={!name.trim() || status === 'saving'}>{t('workspace.inspector.renameSave')}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
