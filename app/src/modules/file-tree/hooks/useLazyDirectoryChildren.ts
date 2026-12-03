import { useEffect, useMemo, useRef, useState } from 'react';

import { api } from '@/shared/api';
import type { FileTreeBrowseResult, FileTreeNode } from '@/shared/types';

type LoadedChildren = {
  // The listing these children belong to; a refresh or a move to another directory starts over.
  base: FileTreeNode[];
  children: Record<string, FileTreeNode[]>;
};

/** Puts each loaded folder's children into the tree, keeping untouched branches as they are. */
function attachChildren(nodes: FileTreeNode[], children: Record<string, FileTreeNode[]>): FileTreeNode[] {
  let changed = false;
  const result = nodes.map((node) => {
    if (node.type !== 'directory') return node;
    const own = node.children ?? children[node.path];
    if (!own) return node;
    const nested = attachChildren(own, children);
    if (nested === node.children) return node;
    changed = true;
    return { ...node, children: nested };
  });
  return changed ? result : nodes;
}

/** Open folders, reachable through open ancestors, whose contents the server has not sent yet. */
function unloadedOpenDirectories(nodes: FileTreeNode[], expandedDirs: Set<string>, found: string[] = []): string[] {
  for (const node of nodes) {
    if (node.type !== 'directory' || !expandedDirs.has(node.path)) continue;
    if (node.children === undefined) found.push(node.path);
    else unloadedOpenDirectories(node.children, expandedDirs, found);
  }
  return found;
}

type UseLazyDirectoryChildrenOptions = {
  projectId: string | undefined;
  files: FileTreeNode[];
  expandedDirs: Set<string>;
  /** Called when a folder's contents cannot be read; the caller closes it again. */
  onLoadFailed: (path: string) => void;
};

/**
 * Used by FileTree. Outside the project the server lists one level at a time
 * (and inside it stops after ten), so folders past that arrive without
 * `children`. Opening one fetches its listing on demand and returns the tree
 * with it attached; a folder stays open and shows its spinner until then.
 */
export function useLazyDirectoryChildren({ projectId, files, expandedDirs, onLoadFailed }: UseLazyDirectoryChildrenOptions): FileTreeNode[] {
  const [loaded, setLoaded] = useState<LoadedChildren>({ base: files, children: {} });
  const children = loaded.base === files ? loaded.children : null;
  const tree = useMemo(() => (children ? attachChildren(files, children) : files), [files, children]);
  // Folders requested for the current listing, so a re-render never asks twice.
  const requested = useRef<{ base: FileTreeNode[]; paths: Set<string> }>({ base: files, paths: new Set() });
  const failed = useRef(onLoadFailed);
  useEffect(() => { failed.current = onLoadFailed; }, [onLoadFailed]);

  useEffect(() => {
    if (!projectId) return;
    if (requested.current.base !== files) requested.current = { base: files, paths: new Set() };
    const { paths } = requested.current;
    const base = files;
    for (const path of unloadedOpenDirectories(tree, expandedDirs)) {
      if (paths.has(path)) continue;
      paths.add(path);
      void (async () => {
        try {
          const response = await api.browseProjectFiles(projectId, path);
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const listing = ((await response.json()) as FileTreeBrowseResult).files;
          setLoaded((previous) => ({
            base,
            children: { ...(previous.base === base ? previous.children : {}), [path]: listing },
          }));
        } catch (error) {
          console.warn('[File tree] Could not load folder contents:', path, error);
          // Allow a later attempt once the folder is opened again.
          if (requested.current.base === base) requested.current.paths.delete(path);
          failed.current(path);
        }
      })();
    }
  }, [projectId, files, tree, expandedDirs]);

  return tree;
}
