import { useTranslation } from 'react-i18next';

import { useSurfacePresence } from '@/shared/hooks/useSurfacePresence';

type FileTreeDetailedColumnsProps = {
  visible: boolean;
};

/** Rendered by FileTree in detailed view mode to label the name/size/modified columns with smooth show/hide transitions. */
export default function FileTreeDetailedColumns({ visible }: FileTreeDetailedColumnsProps) {
  const { t } = useTranslation();
  const { isPresent, presenceProps } = useSurfacePresence(visible, 320);

  if (!isPresent) {
    return null;
  }

  return (
    <div className="file-tree-columns-wrap shrink-0" {...presenceProps}>
      <div className="file-tree-columns-clip">
        <div className="flex items-center border-b border-border px-4 pb-1 pt-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground/70">
          <div className="min-w-0 flex-1">{t('fileTree.name')}</div>
          <div className="ms-2 w-[4.5rem] shrink-0">{t('fileTree.size')}</div>
          <div className="ms-2 w-[6.25rem] shrink-0">{t('fileTree.modified')}</div>
        </div>
      </div>
    </div>
  );
}

