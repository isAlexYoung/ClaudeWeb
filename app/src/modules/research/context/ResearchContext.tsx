import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';

import { api } from '@/shared/api';
import { useWorkspaceExperience } from '@/shared/context/WorkspaceExperienceContext';
import type { ResearchProject, ResearchSummary } from '@/shared/types';

type Screen = 'home' | 'new' | 'project';
type State = {
  sessionId?: string;
  importFile:(file:File)=>Promise<'report'|'plan'|false>;
  screen: Screen; project?: ResearchProject; list: ResearchSummary[]; template: ResearchProject['template'];
  busy: boolean; error: string; stale: boolean; restoring: boolean;
  link: (id: string, detach?: boolean) => Promise<boolean>;
  reload: () => void;
  home: () => void; create: (template?: ResearchProject['template']) => void; open: (id: string) => Promise<void>;
  save: (body: unknown, target?: 'create' | 'import') => Promise<boolean>;
  warn: (code: string) => void;
};
const Context = createContext<State | null>(null);
async function json<T>(res: Response): Promise<T> {
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'network');
  return data;
}

/** Used by the project workspace to keep sidebar and main view on the same revision. */
export function ResearchProvider({ children, sessionId, browsing = true }: { children: ReactNode; sessionId?: string; browsing?: boolean }) {
  const { mode } = useWorkspaceExperience();
  const researchActive = mode === 'research';
  // View and selected template survive switches back to Chat.
  const [screen,setScreen] = useState<Screen>('home');
  // Preselect the template clicked on the home page.
  const [template,setTemplate] = useState<ResearchProject['template']>('report');
  // Only the selected project contains full evidence and history.
  const [project,setProject] = useState<ResearchProject>();
  // Small sidebar records are refreshed independently of the project.
  const [list,setList] = useState<ResearchSummary[]>([]);
  // Disable duplicate submissions and invalidate overlapping reads.
  const [busy,setBusy] = useState(false);
  // Wait for the account's saved link before offering to start another report.
  const [restoring,setRestoring] = useState(!!sessionId);
  const generation = useRef(0);
  // Late uploads must not switch the tab of the next conversation.
  useEffect(() => () => { generation.current++; }, []);
  // Errors stay visible until dismissed or the operation succeeds.
  const [error,warn] = useState('');
  const stale = error === 'conflict' || list.some(row => row.id === project?.id && row.revision > project.revision);
  const active = project?.phase === 'running' || project?.phase === 'queued';

  function navigate(next: Screen) {
    generation.current++;
    setProject(undefined);
    setScreen(next);
    warn('');
  }
  async function open(id: string) {
    const ticket = ++generation.current;
    try {
      const data = await json<ResearchProject>(await api.research.read(id));
      if (ticket === generation.current) {
        setProject(data);
        setScreen('project');
        warn('');
      }
    } catch { if (ticket === generation.current) warn('missing'); }
  }
  function reload() {
    if (sessionId) {
      setRestoring(true);
      navigate('home');
    } else if (project) void open(project.id);
  }
  useEffect(() => {
    if (!researchActive || busy) return;
    let disposed = false;
    let timer: number;
    async function refresh() {
      const ticket = generation.current;
      try {
        if (sessionId) {
          const { id, revision } = await json<{ id: string | null; revision: number | null }>(await api.research.linked(sessionId));
          if (disposed || ticket !== generation.current) return;
          // An idle editor may contain unsaved work. Only running jobs can advance automatically.
          if ((project && project.id !== id) || (id && screen === 'new')) return warn('conflict');
          if (id && revision !== project?.revision) {
            if (project && !active) return warn('conflict');
            const data = await json<ResearchProject>(await api.research.read(id));
            if (disposed || ticket !== generation.current) return;
            setProject(data);
            setScreen('project');
            warn('');
          }
          setRestoring(false);
          if (id || !browsing || screen !== 'home') return;
        }
        const rows = await json<ResearchSummary[]>(await api.research.list());
        if (disposed || ticket !== generation.current) return;
        setList(rows);
        if (project && active && rows.find(r => r.id === project.id)?.revision !== project.revision) {
          const data = await json<ResearchProject>(await api.research.read(project.id));
          if (!disposed && ticket === generation.current) setProject(data);
        }
      } catch { if (!disposed && ticket === generation.current) warn('network'); }
      finally {
        if (!disposed) timer = window.setTimeout(refresh, active ? 1800 : browsing ? 9000 : 30000);
      }
    }
    void refresh();
    return () => { disposed = true; clearTimeout(timer); };
  },[researchActive,busy,active,project,sessionId,screen,browsing]);

  async function commit(request: () => Promise<Response>) {
    if (busy || restoring) return false;
    const ticket = ++generation.current;
    setBusy(true);
    try {
      const data = await json<ResearchProject | null>(await request());
      if (ticket !== generation.current) return false;
      setProject(data ?? undefined);
      setScreen(data ? 'project' : 'home');
      warn('');
      return true;
    } catch (e) {
      if (ticket === generation.current) warn(e instanceof Error ? e.message : 'network');
      return false;
    } finally { setBusy(false); }
  }

  async function link(id: string, detach = false) {
    if (!sessionId) return false;
    return commit(() => api.research.link(sessionId,id,detach));
  }

  async function save(body: unknown, target?: 'create' | 'import') {
    if (target) {
      return commit(() => sessionId
        ? api.research.startReport(sessionId,target,body)
        : api.research.save(target === 'create' ? '' : 'import',body));
    }
    if (!project) return false;
    return commit(() => api.research.save(project.id, {
      ...(body as object), revision: project.revision, ...(sessionId ? { sessionId } : {}),
    }));
  }
  async function importFile(file:File):Promise<'report'|'plan'|false> {
    if (!file.name.toLowerCase().endsWith('.cwresearch')) {
      if (file.size>8388608) throw new Error();
      return await save(JSON.parse(await file.text()),'import') ? 'report' : false;
    }
    if (file.size>216*1024*1024 || busy || restoring) { warn('capacity'); return false; }
    const ticket = ++generation.current;
    setBusy(true);
    try {
      const data = await json<ResearchProject|{imported:true}>(await api.research.restoreBackup(file,sessionId));
      if (ticket!==generation.current) return false;
      warn('');
      window.dispatchEvent(new Event('claudeweb:research-restored'));
      if ('imported' in data) return 'plan';
      setProject(data);
      setScreen('project');
      return 'report';
    } catch (e) {
      if (ticket===generation.current) warn(e instanceof Error?e.message:'invalid');
      return false;
    } finally { setBusy(false); }
  }
  return <Context.Provider value={{ sessionId,importFile,screen,template,project,list,busy,error,stale,restoring,link,reload,open,save,warn,
    home: () => navigate('home'), create: (kind = 'report') => { setTemplate(kind); navigate('new'); } }}>
    {children}
  </Context.Provider>;
}

/** Shared by the research sidebar and project pages. */
// oxlint-disable-next-line react/only-export-components
export function useResearch() {
  const state = useContext(Context);
  if (!state) throw new Error('ResearchProvider required');
  return state;
}
