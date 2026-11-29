import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, ChevronDown, ChevronUp, Folder, Search } from 'lucide-react';

import { useHomeFolders } from '@/modules/project-workspace/hooks/useHomeFolders';
import { CODE_WORKSPACE_PATH } from '@/shared/constants';
import type { Project } from '@/shared/types';

/** Rows shown before "Show more". */
const VISIBLE = 3;
/** Above this many folders the expanded list gets a filter field. */
const FILTER_FROM = 8;

type Row = { key: string; name: string; path: string; project: Project | null };

/** Used by WorkspaceMain as the Code landing card's collapsed view: pick the folder the next task starts in. */
export default function WorkspaceFolderList() {
  const { t } = useTranslation('common');
  const id = useId();
  const { projects, homeProject, selectHomeProject } = useHomeFolders();
  // Only the first few folders show until asked; the list can be long.
  const [expanded, setExpanded] = useState(false);
  const [query, setQuery] = useState('');
  const rows: Row[] = [
    { key: '', name: CODE_WORKSPACE_PATH.split('/').pop() || 'Code', path: CODE_WORKSPACE_PATH, project: null },
    ...projects.map((project) => ({ key: project.projectId, name: project.displayName || project.projectId, path: project.fullPath || project.path || '', project })),
  ];
  const selectedKey = homeProject?.projectId ?? '';
  const filtering = expanded && rows.length > FILTER_FROM;
  const needle = filtering ? query.trim().toLowerCase() : '';
  let shown = needle ? rows.filter((row) => row.name.toLowerCase().includes(needle)) : rows;
  if (!expanded) {
    shown = rows.slice(0, VISIBLE);
    // The chosen folder stays visible even when it sits further down the list.
    const selected = rows.find((row) => row.key === selectedKey);
    if (selected && !shown.includes(selected)) shown = [...shown, selected];
  }
  const hidden = rows.length - shown.length;
  return <div className="workspace-home-folders">
    {filtering && <label className="workspace-home-folders-filter">
      <Search size={14} aria-hidden="true" />
      <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t('usageDashboard.filterFolders')} aria-label={t('usageDashboard.filterFolders')} />
    </label>}
    <ul id={`${id}-list`} className="workspace-home-folders-list" data-expanded={expanded || undefined} aria-label={t('usageDashboard.folders')}>
      {shown.map((row) => <li key={row.key}>
        <button type="button" aria-pressed={row.key === selectedKey} title={row.path} onClick={() => selectHomeProject(row.project)}>
          <Folder size={16} aria-hidden="true" /><span>{row.name}</span>{row.key === selectedKey && <Check size={15} aria-hidden="true" />}
        </button>
      </li>)}
      {needle && shown.length === 0 && <li className="workspace-home-folders-none">{t('usageDashboard.noFolders')}</li>}
    </ul>
    {(expanded ? rows.length > VISIBLE : hidden > 0) && <button type="button" className="workspace-home-folders-more" aria-expanded={expanded} aria-controls={`${id}-list`}
      onClick={() => { setExpanded((value) => !value); setQuery(''); }}>
      {expanded ? <><ChevronUp size={14} aria-hidden="true" />{t('usageDashboard.showFewerFolders')}</> : <><ChevronDown size={14} aria-hidden="true" />{t('usageDashboard.showMoreFolders', { count: hidden })}</>}
    </button>}
  </div>;
}
