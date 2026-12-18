import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';

import { api } from '@/shared/api';
import { useWorkspaceExperience } from '@/shared/context/WorkspaceExperienceContext';
import type { ResearchProject, ResearchSummary } from '@/shared/types';

type Screen = 'home' | 'new' | 'project';
type State = {
  screen: Screen; project?: ResearchProject; list: ResearchSummary[]; template: ResearchProject['template'];
  busy: boolean; error: string; stale: boolean;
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
export function ResearchProvider({ children }: { children: ReactNode }) {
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
  const generation = useRef(0);
  // Errors stay visible until dismissed or the operation succeeds.
  const [error,warn] = useState('');
  const stale = !!project && (error === 'conflict' || list.some(row => row.id === project.id && row.revision > project.revision));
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
  useEffect(() => {
    if (!researchActive || busy) return;
    let disposed = false;
    let timer: number;
    async function refresh() {
      const ticket = generation.current;
      try {
        const rows = await json<ResearchSummary[]>(await api.research.list());
        if (disposed || ticket !== generation.current) return;
        setList(rows);
        if (project && active && rows.find(r => r.id === project.id)?.revision !== project.revision) {
          const data = await json<ResearchProject>(await api.research.read(project.id));
          if (!disposed && ticket === generation.current) setProject(data);
        }
      } catch { if (!disposed) warn('network'); }
      finally {
        if (!disposed) timer = window.setTimeout(refresh, active ? 1800 : 9000);
      }
    }
    void refresh();
    return () => { disposed = true; clearTimeout(timer); };
  },[researchActive,busy,active,project]);

  async function save(body: unknown, target?: 'create' | 'import') {
    if (busy) return false;
    const ticket = ++generation.current;
    setBusy(true);
    try {
      const id = target === 'create' ? '' : target === 'import' ? 'import' : project!.id;
      const input = target ? body : { ...(body as object), revision: project!.revision };
      const data = await json<ResearchProject | null>(await api.research.save(id,input));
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
  return <Context.Provider value={{ screen,template,project,list,busy,error,stale,open,save,warn,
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
