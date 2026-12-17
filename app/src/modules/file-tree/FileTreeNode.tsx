import type { DragEvent, ReactNode, RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronRight, Folder, FolderOpen, Loader2, Upload } from 'lucide-react';

import { cn } from '@/shared/utils';
import type { FileTreeNode as FileTreeNodeType, FileTreeViewMode } from '@/shared/types';
import { Input } from '@/shared/ui';
import FileContextMenu from '@/modules/file-tree/FileContextMenu';

type FileTreeNodeProps = {
  item: FileTreeNodeType;
  level: number;
  viewMode: FileTreeViewMode;
  showSize?: boolean;
  mountSize?: boolean;
  showModified?: boolean;
  mountModified?: boolean;
  expandedDirs: Set<string>;
  activeFilePath?: string | null;
  onItemClick: (item: FileTreeNodeType) => void;
  renderFileIcon: (filename: string) => ReactNode;
  formatFileSize: (bytes?: number) => string;
  formatRelativeTime: (date?: string) => string;
  onRename?: (item: FileTreeNodeType) => void;
  onDelete?: (item: FileTreeNodeType) => void;
  onNewFile?: (path: string) => void;
  onNewFolder?: (path: string) => void;
  onCopyPath?: (item: FileTreeNodeType) => void;
  onDownload?: (item: FileTreeNodeType) => void;
  onUpload?: (path: string) => void;
  onRefresh?: () => void;
  // Drag-and-drop upload targeting
  dropTarget?: string | null;
  onItemDragOver?: (event: DragEvent<HTMLDivElement>, targetPath: string) => void;
  // Rename state for inline editing
  renamingItem?: FileTreeNodeType | null;
  renameValue?: string;
  setRenameValue?: (value: string) => void;
  handleConfirmRename?: () => void;
  handleCancelRename?: () => void;
  renameInputRef?: RefObject<HTMLInputElement>;
  operationLoading?: boolean;
};

type TreeItemIconProps = {
  item: FileTreeNodeType;
  isOpen: boolean;
  renderFileIcon: (filename: string) => ReactNode;
};

// A file dropped onto a file row should land next to it, in its parent folder.
function getParentDirectoryPath(itemPath: string) {
  const segments = itemPath.split(/[\\/]/);
  segments.pop();
  return segments.join('/');
}

function TreeItemIcon({ item, isOpen, renderFileIcon }: TreeItemIconProps) {
  if (item.type === 'directory') {
    // Open but not listed yet: its contents are on their way (see useLazyDirectoryChildren).
    const loadingChildren = isOpen && item.children === undefined;
    return (
      <span className="flex flex-shrink-0 items-center gap-0.5">
        {loadingChildren ? <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground/70" aria-hidden="true" /> : <ChevronRight
          className={cn(
            'w-3.5 h-3.5 text-muted-foreground/70 transition-transform duration-150',
            isOpen && 'rotate-90',
          )}
        />}
        {isOpen ? (
          <FolderOpen className="h-4 w-4 flex-shrink-0 text-blue-500" />
        ) : (
          <Folder className="h-4 w-4 flex-shrink-0 text-muted-foreground" />
        )}
      </span>
    );
  }

  return <span className="ms-[18px] flex flex-shrink-0 items-center">{renderFileIcon(item.name)}</span>;
}

/** Rendered by FileTreeList for each file or directory row, including its context menu and inline rename input. */
export default function FileTreeNode({
  item,
  level,
  viewMode,
  showSize,
  mountSize,
  showModified,
  mountModified,
  expandedDirs,
  activeFilePath,
  onItemClick,
  renderFileIcon,
  formatFileSize,
  formatRelativeTime,
  onRename,
  onDelete,
  onNewFile,
  onNewFolder,
  onCopyPath,
  onDownload,
  onUpload,
  onRefresh,
  dropTarget,
  onItemDragOver,
  renamingItem,
  renameValue,
  setRenameValue,
  handleConfirmRename,
  handleCancelRename,
  renameInputRef,
  operationLoading,
}: FileTreeNodeProps) {
  const { t } = useTranslation();
  const isDirectory = item.type === 'directory';
  const isOpen = isDirectory && expandedDirs.has(item.path);
  const isActiveFile = !isDirectory && Boolean(activeFilePath) && item.path === activeFilePath;
  const hasChildren = Boolean(isDirectory && item.children && item.children.length > 0);
  const isRenaming = renamingItem?.path === item.path;
  const dragTargetPath = isDirectory ? item.path : getParentDirectoryPath(item.path);
  const isDropTarget = isDirectory && dropTarget === item.path;

  const nameClassName = cn(
    'text-[13px] leading-tight truncate',
    isDirectory || isActiveFile ? 'font-medium text-foreground' : 'text-foreground/90',
  );

  const visibleSize = showSize ?? (viewMode === 'detailed' || viewMode === 'compact');
  const renderSize = mountSize ?? visibleSize;
  const visibleModified = showModified ?? viewMode === 'detailed';
  const renderModified = mountModified ?? visibleModified;

  // Unified flex row keeps icon/name stable while size and modified columns animate smoothly in and out.
  const rowClassName = cn(
    'group flex items-center py-[3px] pe-2 hover:bg-accent/60 cursor-pointer rounded-md transition-colors duration-100',
    isActiveFile && 'bg-accent/85',
    isDirectory && isOpen && 'border-s-2 border-primary/30',
    (isDirectory && !isOpen) || !isDirectory ? 'border-s-2 border-transparent' : '',
    'relative',
    isDropTarget && 'bg-blue-500/10 ring-1 ring-inset ring-blue-500/40',
  );

  // Render rename input if this item is being renamed
  if (isRenaming && setRenameValue && handleConfirmRename && handleCancelRename) {
    return (
      <div
        className={cn(rowClassName, 'bg-accent/30')}
        style={{ paddingLeft: `${level * 16 + 4}px` }}
        onClick={(e) => e.stopPropagation()}
      >
        <TreeItemIcon item={item} isOpen={isOpen} renderFileIcon={renderFileIcon} />
        <Input
          ref={renameInputRef}
          type="text"
          value={renameValue || ''}
          onChange={(e) => setRenameValue(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter') handleConfirmRename();
            if (e.key === 'Escape') handleCancelRename();
          }}
          onBlur={() => {
            setTimeout(() => {
              handleConfirmRename();
            }, 100);
          }}
          className="h-6 flex-1 text-sm"
          disabled={operationLoading}
        />
      </div>
    );
  }

  const uploadHoverButton = isDirectory && onUpload && (
    <button
      type="button"
      onClick={(event) => {
        event.stopPropagation();
        onUpload(item.path);
      }}
      title={t('fileTree.uploadToFolder', 'Upload files to "{{folder}}"', { folder: item.name })}
      aria-label={t('fileTree.uploadToFolder', 'Upload files to "{{folder}}"', { folder: item.name })}
      className={cn(
        'absolute end-1 top-1/2 -translate-y-1/2 rounded p-1',
        'bg-background/80 text-muted-foreground opacity-0 transition-opacity',
        'group-hover:opacity-100 focus-visible:opacity-100 hover:bg-accent hover:text-foreground',
      )}
    >
      <Upload className="h-3.5 w-3.5" />
    </button>
  );

  const rowContent = (
    <div
      className={rowClassName}
      style={{ paddingLeft: `${level * 16 + 4}px` }}
      onClick={() => onItemClick(item)}
      onDragOver={onItemDragOver ? (event) => onItemDragOver(event, dragTargetPath) : undefined}
    >
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        <TreeItemIcon item={item} isOpen={isOpen} renderFileIcon={renderFileIcon} />
        <span className={nameClassName}>{item.name}</span>
      </div>
      {(renderSize || renderModified) && (
        <div className="flex shrink-0 items-center">
          {renderSize && (
            <div
              className={cn(
                'file-tree-meta-cell text-sm tabular-nums text-muted-foreground',
                visibleModified ? 'file-tree-meta-size' : 'file-tree-meta-size-compact',
              )}
              data-motion-state={visibleSize ? 'open' : 'closed'}
              aria-hidden={!visibleSize || undefined}
            >
              {item.type === 'file' ? formatFileSize(item.size) : ''}
            </div>
          )}
          {renderModified && (
            <div
              className="file-tree-meta-cell file-tree-meta-modified text-sm text-muted-foreground"
              data-motion-state={visibleModified ? 'open' : 'closed'}
              aria-hidden={!visibleModified || undefined}
            >
              {formatRelativeTime(item.modified)}
            </div>
          )}
        </div>
      )}
      {uploadHoverButton}
    </div>
  );

  // Check if context menu callbacks are provided
  const hasContextMenu = onRename || onDelete || onNewFile || onNewFolder || onCopyPath || onDownload || onRefresh;

  return (
    <div className="select-none">
      {hasContextMenu ? (
        <FileContextMenu
          item={item}
          onRename={onRename}
          onDelete={onDelete}
          onNewFile={onNewFile}
          onNewFolder={onNewFolder}
          onUpload={onUpload}
          onCopyPath={onCopyPath}
          onDownload={onDownload}
          onRefresh={onRefresh}
        >
          {rowContent}
        </FileContextMenu>
      ) : (
        rowContent
      )}

      {isDirectory && isOpen && hasChildren && (
        <div className="relative">
          <span
            className="absolute bottom-0 top-0 border-s border-border/40"
            style={{ left: `${level * 16 + 14}px` }}
            aria-hidden="true"
          />
          {item.children?.map((child) => (
            <FileTreeNode
              key={child.path}
              item={child}
              level={level + 1}
              viewMode={viewMode}
              showSize={showSize}
              mountSize={mountSize}
              showModified={showModified}
              mountModified={mountModified}
              expandedDirs={expandedDirs}
              activeFilePath={activeFilePath}
              onItemClick={onItemClick}
              renderFileIcon={renderFileIcon}
              formatFileSize={formatFileSize}
              formatRelativeTime={formatRelativeTime}
              onRename={onRename}
              onDelete={onDelete}
              onNewFile={onNewFile}
              onNewFolder={onNewFolder}
              onCopyPath={onCopyPath}
              onDownload={onDownload}
              onUpload={onUpload}
              onRefresh={onRefresh}
              dropTarget={dropTarget}
              onItemDragOver={onItemDragOver}
              renamingItem={renamingItem}
              renameValue={renameValue}
              setRenameValue={setRenameValue}
              handleConfirmRename={handleConfirmRename}
              handleCancelRename={handleCancelRename}
              renameInputRef={renameInputRef}
              operationLoading={operationLoading}
            />
          ))}
        </div>
      )}
    </div>
  );
}
