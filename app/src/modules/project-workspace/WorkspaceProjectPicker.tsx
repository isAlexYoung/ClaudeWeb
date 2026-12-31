import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Check, ChevronUp, Folder, Plus } from 'lucide-react';

import { ProjectCreationWizard } from '@/modules/project-creation-wizard';
import { useHomeFolders } from '@/modules/project-workspace/hooks/useHomeFolders';
import { useSurfacePresence } from '@/shared/hooks/useSurfacePresence';
import { CODE_WORKSPACE_PATH } from '@/shared/constants';
import type { Project } from '@/shared/types';

/** Used by WorkspaceMain in the Code landing composer's leading slot to choose or create a working folder. */
export default function WorkspaceProjectPicker() {
  const { t } = useTranslation('common');
  const { sidebar, projects, homeProject, selectHomeProject } = useHomeFolders();
  // The folder list opens toward available space, without navigating away from the unsent task.
  const [open, setOpen] = useState(false);
  // Folder creation reuses the existing directory/clone wizard and returns to this draft.
  const [creating, setCreating] = useState(false);
  const { isPresent, presenceProps } = useSurfacePresence(open);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const anchor = root.current;
    const panel = menu.current;
    if (!open || !anchor || !panel) return;
    const home = anchor.closest('.workspace-code-home');
    const viewport = window.visualViewport;
    const fit = () => {
      const rect = anchor.getBoundingClientRect();
      const bounds = home?.getBoundingClientRect();
      const top = viewport?.offsetTop ?? 0;
      const bottom = top + (viewport?.height ?? window.innerHeight);
      const above = rect.top - Math.max(top, bounds?.top ?? top) - 16;
      const below = Math.min(bottom, bounds?.bottom ?? bottom) - rect.bottom - 16;
      const down = above < 360 && below > above;
      panel.dataset.side = down ? 'bottom' : 'top';
      panel.style.maxHeight = Math.max(0, Math.min(360, down ? below : above)) + 'px';
      const rtl = getComputedStyle(anchor).direction === 'rtl';
      const left = viewport?.offsetLeft ?? 0;
      const right = left + (viewport?.width ?? window.innerWidth);
      const available = rtl ? rect.right - Math.max(left, bounds?.left ?? left)
        : Math.min(right, bounds?.right ?? right) - rect.left;
      panel.style.maxWidth = Math.max(0, available - 12) + 'px';
    };
    fit();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fit);
    for (const element of [home, anchor, anchor.closest('.chat-composer-shell')]) {
      if (element) observer?.observe(element);
    }
    window.addEventListener('resize', fit);
    viewport?.addEventListener('resize', fit);
    viewport?.addEventListener('scroll', fit);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', fit);
      viewport?.removeEventListener('resize', fit);
      viewport?.removeEventListener('scroll', fit);
    };
  }, [open, isPresent]);
  const close = () => { setOpen(false); trigger.current?.focus(); };
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => menu.current?.querySelector<HTMLButtonElement>('[aria-checked="true"], [role="menuitem"]')?.focus());
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setOpen(false); trigger.current?.focus(); } };
    document.addEventListener('pointerdown', outside);
    window.addEventListener('keydown', escape, true);
    return () => { cancelAnimationFrame(frame); document.removeEventListener('pointerdown', outside); window.removeEventListener('keydown', escape, true); };
  }, [open]);
  const choose = (project: Project | null) => { selectHomeProject(project); close(); };
  return <div className="workspace-folder-picker" ref={root}>
    <button type="button" ref={trigger} className="workspace-folder-trigger" aria-haspopup="menu" aria-expanded={open}
      title={homeProject?.fullPath || CODE_WORKSPACE_PATH} onClick={() => setOpen((value) => !value)}>
      <Folder size={16} /><span>{homeProject?.displayName || t('workspace.codeHome.chooseFolder')}</span><ChevronUp size={13} className={open ? '' : 'rotate-180'} />
    </button>
    {isPresent && <div {...presenceProps} className="workspace-folder-menu motion-surface" role="menu" aria-label={t('workspace.codeHome.chooseFolder')} ref={menu}
      onKeyDown={(event) => {
        if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const items = [...(menu.current?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"], [role="menuitem"]') ?? [])];
        const index = items.indexOf(document.activeElement as HTMLButtonElement);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length;
        items[next]?.focus();
      }}>
      <button type="button" role="menuitemradio" aria-checked={!homeProject} onClick={() => choose(null)}><Folder size={16} /><span>{t('workspace.codeHome.defaultFolder')}<small>{CODE_WORKSPACE_PATH}</small></span>{!homeProject && <Check size={14} />}</button>
      <div className="workspace-folder-projects">{projects.map((project) => <button key={project.projectId} type="button" role="menuitemradio" aria-checked={homeProject?.projectId === project.projectId} onClick={() => choose(project)}>
        <Folder size={16} /><span>{project.displayName}<small>{project.fullPath || project.path}</small></span>{homeProject?.projectId === project.projectId && <Check size={14} />}
      </button>)}</div>
      <button type="button" role="menuitem" className="workspace-folder-create" onClick={() => { setOpen(false); setCreating(true); }}><Plus size={16} />{t('workspace.home.createProject')}</button>
    </div>}
    {creating && createPortal(<ProjectCreationWizard onClose={() => { setCreating(false); trigger.current?.focus(); }} onProjectCreated={(project) => {
      void sidebar.onRefresh();
      if (project && typeof project.projectId === 'string') selectHomeProject(project as Project);
      setCreating(false);
      trigger.current?.focus();
    }} />, document.body)}
  </div>;
}
