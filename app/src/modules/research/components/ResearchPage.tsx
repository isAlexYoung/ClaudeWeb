import { useRef, useState, type ReactNode } from 'react';
import { ArrowRight, ArrowUpRight, BookOpen, ChartSpline, Check, ChevronRight, FileChartColumn, FlaskConical, Folder, FolderInput, FolderOpen, LayoutGrid, Plus, Search, SquarePen, Upload, X } from 'lucide-react';

import { useResearch } from '@/modules/research/context/ResearchContext';
import { useResearchLanguage, useResearchMessage } from '@/modules/research/hooks/useResearchLanguage';
import { encodeMaterial } from '@/modules/research/materialFiles';
import { ProjectDesk } from '@/modules/research/components/ProjectDesk';
import { LiteratureSearch } from '@/modules/research/components/ResearchEvidence';
import type { ResearchProject } from '@/shared/types';
import '@/modules/research/research.css';

function Landscape() {
  return <svg aria-hidden="true" className="rs-landscape" viewBox="0 0 340 158" fill="none">
    <circle cx="245" cy="46" r="33" fill="#e39365" opacity=".52" />
    <g stroke="currentColor" opacity=".45" strokeWidth=".65">
      {Array.from({length: 18}, (_,i) => <path key={i} d={`M0 ${100+i*2.7} Q90 ${145-i*2.8} 185 ${98+i*3.3} T340 ${112+i*1.8}`} />)}
    </g>
    {[[77,91,.54],[139,70,.78],[207,37,1],[285,79,.58]].map(([x,y,k]) =>
      <g key={x} fill="currentColor" transform={`translate(${x} ${y}) scale(${k})`}>
        <path d="M-1 0 L-2 84 H2 L1 0Z" />
        {[40,160,280].map(a => <path key={a} transform={`rotate(${a})`} d="M0 0 L-2 -14 L0 -43 L2 -12Z" />)}
        <circle r="3" />
      </g>)}
  </svg>;
}

function useTemplates() {
  const t = useResearchLanguage();
  return [
    { id:'analysis', icon:ChartSpline, name:t('数据分析与可视化','Data analysis'), desc:t('检查表格数值、单位与变化趋势','Check table values, units and trends') },
    { id:'review', icon:BookOpen, name:t('文献综述','Literature review'), desc:t('比较两份或更多文献的观点与局限','Compare findings from two or more sources') },
    { id:'report', icon:FileChartColumn, name:t('已有资料生成报告','Report from sources'), desc:t('从原始材料提炼结论，标注出处','Ground conclusions in your materials') },
  ] as const;
}

/** Used by the integrated sidebar in place of the Chat or Code navigation. */
export function ResearchSidebar({ onNavigate }: { onNavigate?: () => void }) {
  const t = useResearchLanguage();
  const { list, project, create, home, open, screen } = useResearch();
  // Search is local to the visible project list.
  const [query,setQuery] = useState<string | null>(null);
  const stage = project?.phase === 'units' ? 1 : project?.phase === 'complete' ? 5 :
    project?.phase === 'approval' ? 3 : project?.step === 'report' ? 4 : 2;
  return <div className="workspace-sidebar-body rs-side">
    <button className="workspace-new-chat" onClick={() => { create(); onNavigate?.(); }}><SquarePen size={17}/>{t('新建研究','New research')}</button>
    <button className="workspace-new-chat" onClick={() => setQuery(query === null ? '' : null)}><Search size={17}/>{t('搜索研究','Search research')}</button>
    {query !== null && <input autoFocus aria-label={t('搜索研究','Search research')} value={query} onChange={e => setQuery(e.target.value)} />}
    <button className="workspace-new-chat" aria-current={screen === 'home'} onClick={() => { home(); onNavigate?.(); }}><LayoutGrid size={17}/>{t('研究首页','Research home')}</button>
    {project && <><small>{t('研究步骤','Research steps')}</small>
      {[t('材料索引','Index materials'), t('数据核对','Check data'), t('拟定大纲','Draft outline'),t('审核大纲','Review outline'),t('撰写与核验','Write and verify'),t('交付报告','Deliver report')].map((step,i) =>
        <div key={step} className="rs-step" aria-current={stage === i}><span>{stage > i || stage === 5 ? <Check size={13}/> : i+1}</span>{step}</div>)}</>}
    <small>{t('最近研究','Recent research')}</small>
    {list.filter(p => p.goal.toLowerCase().includes((query || '').toLowerCase())).map(p =>
      <button key={p.id} className="workspace-new-chat" aria-current={p.id === project?.id} onClick={() => { void open(p.id); onNavigate?.(); }}>
        <Folder size={16}/><span className="truncate">{p.goal}</span>
      </button>)}
    <Landscape />
  </div>;
}

function Home() {
  const t = useResearchLanguage();
  const msg = useResearchMessage();
  const { list, open, create, importFile, warn } = useResearch();
  const templates = useTemplates();
  const picker = useRef<HTMLInputElement>(null);
  return <div className="rs-inner">
    <section className="rs-hero">
      <div className="rs-row rs-accent"><FlaskConical size={16}/> ClaudeWeb {t('研究','Research')}</div>
      <h1>{t('今天想研究什么？','What would you like to study?')}</h1>
      <div className="rs-row">
        <button className="rs-btn primary" onClick={() => create()}><Plus size={17}/>{t('新建研究','New research')}</button>
        <button className="rs-btn" onClick={() => picker.current?.click()}><FolderInput size={17}/>{t('导入已有项目','Import project')}</button>
        <input hidden type="file" accept=".json,.cwresearch" ref={picker} onChange={async e => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (!file) return;
          try {
            await importFile(file);
          } catch { warn('invalid'); }
        }}/>
      </div>
      <Landscape/>
    </section>
    {list.length > 0 && <><h2>{t('继续研究','Continue research')}</h2>
      {list.slice(0,3).map(p => <button key={p.id} className="rs-box rs-recent" onClick={() => void open(p.id)}>
        <FolderOpen size={22}/><span className="truncate"><b>{p.goal}</b><small>{templates.find(v => v.id === p.template)?.name} · {msg(p.phase)}</small></span><ArrowRight size={17}/>
      </button>)}</>}
    <h2>{t('从模板开始','Start with a template')}</h2>
    <div className="rs-grid">{templates.map(({id,name,desc,icon:Icon}) =>
      <button className="rs-box rs-template" key={id} onClick={() => create(id)}>
        <ArrowUpRight size={16}/><Icon size={22}/><b>{name}</b><small>{desc}</small>
      </button>)}</div>
  </div>;
}

/** Shared report setup for the session inspector and the original project page. */
export function NewProject({ onCreated }: { onCreated?: () => void }) {
  const t = useResearchLanguage();
  const templates = useTemplates();
  const { template, save, busy, warn } = useResearch();
  // The form holds local files until the user explicitly starts the research.
  const [files,setFiles] = useState<File[]>([]);
  // Template choice determines required inputs.
  const [kind,setKind] = useState<ResearchProject['template']>(template);
  // Reading files may take time before the API request starts.
  const [reading,setReading] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  function add(items: FileList | File[] | null) {
    if (!items || files.length + items.length > 8) return warn('invalid');
    if (Array.from(items).some(f => !f.size || f.size > 6291456)) return warn('file_size');
    const next = [...files,...Array.from(items)];
    if (next.reduce((sum,f) => sum+f.size,0) > 32*1024*1024) return warn('file_size');
    setFiles(next);
  }
  return <form className="rs-inner rs-form" onSubmit={async e => {
    e.preventDefault();
    const fields = Object.fromEntries(new FormData(e.currentTarget));
    setReading(true);
    try {
      const inputs = await Promise.all(files.map(encodeMaterial));
      if (await save({ ...fields, template: kind, files: inputs },'create')) onCreated?.();
    } catch { warn('invalid'); }
    finally { setReading(false); }
  }}>
    <h2>{t('研究目标','Research question')}</h2>
    <textarea name="goal" required maxLength={1500} rows={4} placeholder={t('你希望回答什么问题？','What question should the report answer?')}/>
    <h2>{t('模板','Template')}</h2>
    <div className="rs-grid">{templates.map(v => <button type="button" key={v.id} className="rs-box" aria-pressed={kind === v.id} onClick={() => setKind(v.id)}><b>{v.name}</b><small>{v.desc}</small></button>)}</div>
    <h2>{t('原始材料','Materials')} · {files.length}/8</h2>
    {kind==='review' && <LiteratureSearch add={file=>add([file])}/>}
    <button type="button" className="rs-drop" onClick={() => picker.current?.click()} onDragOver={e => { e.preventDefault(); e.stopPropagation(); }} onDrop={e => { e.preventDefault(); e.stopPropagation(); add(e.dataTransfer.files); }}>
      <Upload size={21}/>{t('拖入或选择文件','Drop or select files')}
      <small>PDF · DOCX · TXT · MD · BIB · RIS · CSV · XLSX / {t('每份 6 MB，合计 32 MB、8 万字符','6 MB each, 32 MB and 80k characters total')}</small>
    </button>
    <input hidden multiple type="file" ref={picker} accept=".pdf,.txt,.md,.bib,.ris,.docx,.csv,.xlsx" onChange={e => { add(e.target.files); e.target.value = ''; }}/>
    {files.map((f,i) => <button type="button" key={i} className="rs-row rs-file" onClick={() => setFiles(files.filter((_,j) => i !== j))}>{f.name} · {Math.ceil(f.size/1024)} KB <X size={14}/></button>)}
    <div className="rs-row">
      <select name="language" aria-label={t('报告语言','Report language')} defaultValue={t('zh','en')}><option value="zh">中文</option><option value="en">English</option></select>
      <select name="model" aria-label={t('模型','Model')}><option value="sonnet">Sonnet</option><option value="opus">Opus</option><option value="haiku">Haiku</option></select>
      <span>VPS · Markdown / Word</span>
    </div>
    <small>{t('在 VPS 提取文本和统计数据，发给 Claude 拟定大纲。你确认后才会撰写报告。每步调用一次模型，消耗账号额度。仅使用上传材料。','The VPS sends extracted text and statistics to Claude for an outline. Writing waits for approval. Each step uses one model call against your quota. Uploaded sources only.')}</small>
    <button type="submit" className="rs-btn primary" disabled={!files.length || reading || busy}>{reading || busy ? t('正在整理材料…','Indexing…') : t('开始研究','Start research')}<ArrowRight size={16}/></button>
  </form>;
}

/** Main research surface mounted by WorkspaceMain, including its mobile navigation. */
export function ResearchPage({menuButton}: {menuButton: ReactNode}) {
  const t = useResearchLanguage();
  const msg = useResearchMessage();
  const { project, screen, home, error, warn, stale, open } = useResearch();
  return <div className="rs">
    <header className="rs-head">{menuButton}<button onClick={home}>{t('研究','Research')}</button><ChevronRight size={14}/>
      <b className="truncate">{project?.goal || (screen === 'new' ? t('新建研究','New research') : t('研究首页','Research home'))}</b>
      {project && <span className="rs-status">{msg(project.phase)}</span>}
    </header>
    {error && <button className="rs-warning" role="alert" onClick={() => warn('')}>{msg(error)} ×</button>}
    {stale && project && <button className="rs-warning" onClick={() => void open(project.id)}>{t('项目已在其他窗口更新，点击载入最新版本（将替换未保存内容）','Updated elsewhere. Load latest and replace unsaved changes.')}</button>}
    {project ? <ProjectDesk key={project.id} project={project}/> :
      <div key={screen} className="rs-scroll">{screen === 'new' ? <NewProject/> : <Home/>}</div>}
  </div>;
}
