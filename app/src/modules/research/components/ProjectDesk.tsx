import { useRef, useState, type ReactNode } from 'react';
import { ArrowUp, Check, Download, FileText, LoaderCircle, PanelRight, Plus, X } from 'lucide-react';

import { describeSeries, numericDiscrepancies } from 'shared/research-analysis';
import { usePaletteOps } from '@/modules/command-palette';
import type { ResearchWorkbenchTab } from '@/modules/research/components/ResearchWorkbenchInspector';
import { encodeMaterial, evidenceLibrary, reproduceStatistics } from '@/modules/research/materialFiles';
import { api } from '@/shared/api';
import type { ResearchProject, ResearchSource } from '@/shared/types';
import { useResearch } from '@/modules/research/context/ResearchContext';
import { CitationChecks, ReviewMatrix } from '@/modules/research/components/ResearchEvidence';
import { SourceBackup } from '@/modules/research/components/ResearchBackup';
import { useResearchLanguage, useResearchMessage } from '@/modules/research/hooks/useResearchLanguage';

function download(blob: Blob,name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url),30000);
}

function Plot({source,color,id,version,revision}: {source: ResearchSource; color: string;id:string;version:number;revision:number}) {
  const t = useResearchLanguage();
  const {warn} = useResearch();
  // Selecting a column never schedules another analysis.
  const [index,setIndex] = useState(0);
  const svg = useRef<SVGSVGElement>(null);
  const series = source.series[index] ?? source.series[0];
  const {n,missing,min,max,mean,median,sampleSD,outlierRows} = describeSeries(series);
  const stroke = color === 'sage' ? '#479978' : color === 'blue' ? '#5689d5' : '#d46b42';
  const points = series.values.map((v,i,a) => v === null ? null : {
    x: a.length === 1 ? 300 : 70+i*500/(a.length-1), y: min === max ? 96 : 164-136*(v-min)/(max-min), v,
  });
  return <section className="rs-box rs-plot">
    <div className="rs-row"><b>{source.id} · {source.name}</b>
      <select aria-label={t('数据列','Column')} value={index} onChange={e => setIndex(Number(e.target.value))}>
        {source.series.map(({label},i) => <option key={i} value={i}>{label}</option>)}
      </select>
      <button aria-label={t('下载图表','Download chart')} onClick={() => {
        if (svg.current) download(new Blob([svg.current.outerHTML],{type:'image/svg+xml'}),source.id+'-v'+source.version+'.svg');
      }}><Download size={16}/></button>
    </div>
    <svg ref={svg} viewBox="0 0 600 194" xmlns="http://www.w3.org/2000/svg" role="img" aria-label={series.label}>
      <g fill="#888" fontSize="12">
        <text x="70" y="15">{series.label} · {series.unit || '?'}</text>
        {[0,1,2,3,4].map(i => <g key={i}><path stroke="#999" opacity=".35" strokeDasharray="4 4" d={`M70 ${28+34*i}h500`}/>
          <text x="64" textAnchor="end" y={32+34*i}>{Number((max-(max-min)*i/4).toPrecision(4))}</text></g>)}
        <text x="70" y="185">{t('数据行','Observation')} 1</text><text x="570" textAnchor="end" y="185">{points.length}</text>
      </g>
      <path d={points.map((p,i) => p ? `${points[i-1]?'L':'M'}${p.x} ${p.y}` : '').join(' ')} fill="none" stroke={stroke} strokeWidth="2"/>
      {points.map((p,i) => p && <circle key={i} cx={p.x} cy={p.y} r={points.length>100 ? 1.6 : 3} fill={stroke}>
        <title>#{i+2} · {p.v} {series.unit}</title></circle>)}
    </svg>
    <small>n = {n} · {t('缺失','Missing')} {missing} · {t('均值','Mean')} {mean} · {min} – {max} {series.unit}</small>
    <small>{t('中位数','Median')} {median} · {t('样本标准差','Sample SD')} {sampleSD??'—'}</small>
    <small>{t('疑似异常行（1.5 IQR，保留）','Candidate rows (1.5 IQR, retained)')} · {outlierRows.join(', ')||'—'}</small>
    <button className="rs-link" disabled={source.series.some(s=>!s.unit)} onClick={async()=>{
      try {
        const res = await api.research.replay(id,version,source.id,revision);
        if (res.status===409) return warn('conflict');
        if (!res.ok) throw new Error();
        download(await res.blob(),source.id+'-v'+source.version+'-replay.zip');
      } catch {warn('network');}
    }}>{t('下载统计与图表复现包','Download statistics and chart replay kit')}</button>
  </section>;
}

function DocumentText({text,cite}: {text:string; cite:(anchor:string)=>void}) {
  // Render only safe text and our own citation buttons, even for imported documents.
  return <article className="rs-doc">{text.split('\n').map((line,i) => {
    const content = line.replace(/^#{1,6} /,'').split(/(\[S\d+\.\d+\]|\*\*)/g).map((item,j) =>
      /^\[S\d+\.\d+\]$/.test(item) ? <button key={j} onClick={() => cite(item.slice(1,-1))}>{item}</button>
        : item === '**' ? null : item);
    return /^#{1,6} /.test(line) ? <h2 key={i}>{content}</h2> : <p key={i}>{content}</p>;
  })}</article>;
}

function Decisions({p,cite}: {p:ResearchProject; cite:(anchor:string)=>void}) {
  const t = useResearchLanguage();
  const msg = useResearchMessage();
  const { save,busy } = useResearch();
  const approval = p.phase === 'approval';
  const correcting = p.phase==='failed' && !!p.pendingReport;
  const original = approval ? p.outline : p.pendingReport ?? p.versions[p.versions.length-1]?.report ?? '';
  // Edits remain local until approved or explicitly saved.
  const [draft,setDraft] = useState(original);
  // Keep the preview available while editing the Markdown source.
  const [editing,setEditing] = useState(correcting);
  const pending = p.sources.flatMap(s => s.series.filter(c => !c.unit).map(c => s.id+' · '+c.label));
  if (p.phase === 'units') return <form className="rs-box rs-review" onSubmit={e => {
    e.preventDefault();
    void save({action:'units',units:new FormData(e.currentTarget).getAll('unit')});
  }}>
    <b>{t('请确认这些列的单位','Confirm column units')}</b>
    <small>{t('无单位的列可填“无量纲”或“编号”。','Enter “unitless” or “ID” when applicable.')}</small>
    {pending.map((item,i) => <label key={i}>{item}<input name="unit" required maxLength={40} placeholder={t('单位','Unit')}/></label>)}
    <button className="rs-btn primary" disabled={busy}>{t('保存并继续','Save and continue')}</button>
  </form>;
  if (p.phase === 'running' || p.phase === 'queued') return <div className="rs-box rs-row" role="status">
    <LoaderCircle className="animate-spin" size={18}/>{msg(p.phase === 'running' ? p.step : p.phase)}
    <button className="rs-btn" disabled={busy} onClick={() => void save({action:'pause'})}>{t('停止','Stop')}</button>
    <small>{t('关闭页面后仍会在 VPS 上继续。','Work continues on the VPS after you close this page.')}</small>
  </div>;
  if (p.phase === 'paused' || (p.phase === 'failed' && !correcting)) return <form className="rs-box rs-review" onSubmit={e => {
    e.preventDefault();
    void save({action:'retry',model:new FormData(e.currentTarget).get('model')});
  }}>
    <b>{msg(p.events[p.events.length-1].reason)}</b>
    <div className="rs-row"><select aria-label={t('模型','Model')} name="model" defaultValue={p.model}>
      <option value="sonnet">Sonnet</option><option value="opus">Opus</option><option value="haiku">Haiku</option>
    </select><button className="rs-btn primary" disabled={busy}>{p.reviewOnResume?t('核对导入的大纲','Review imported outline'):t('重新执行此步','Retry step')}</button></div>
  </form>;
  const issues = approval ? [] : numericDiscrepancies(draft,p.sources);
  return <>
    {correcting && <b>{t('待核对草稿，尚未定稿','Unpublished draft awaiting review')}</b>}
    {issues.length>0 && <div className="rs-box" role="alert">
      <b>{msg('numbers')}</b>
      {issues.map((row,i)=><p key={i}>{t('第 '+row.line+' 行','Line '+row.line)} · {row.id} · {row.label} · {row.metric}
        {' — '}{t('文稿','Draft')} {row.actual} · {t('计算结果','Calculated')} {row.expected}</p>)}
    </div>}
    {approval && p.template !== 'report' && <div className="rs-box">
      {p.template === 'analysis'
        ? t('请核对单位、异常值和分析方法。统计按列略过空值，保留所有数值。','Check units, outliers and methods. Only missing values are skipped per column.')
        : t('请核对纳入与排除条件、文献矩阵和缺失题录。','Review eligibility criteria, literature matrix and missing metadata.')}
    </div>}
    {approval && <h2>{t('审核报告大纲','Review the outline')}</h2>}
    <DocumentText text={draft} cite={cite}/>
    <CitationChecks text={draft} sources={p.sources} cite={cite}/>
    <div className="rs-box rs-review">
      <small>{t('点击引用查看材料。系统只核对引用位置，结论仍需人工核实。','Select a citation to inspect evidence. Anchors are checked, claims still need review.')}</small>
      {editing && <textarea aria-label={t('编辑内容','Edit text')} rows={12} maxLength={approval ? 12000 : 50000} value={draft} onChange={e => setDraft(e.target.value)}/>}
      <div className="rs-row"><button className="rs-btn" onClick={() => setEditing(!editing)}>{editing ? t('收起编辑','Hide editor') : t('编辑','Edit')}</button>
        {(approval || correcting || draft !== original) && <button className="rs-btn primary" disabled={busy || !draft.trim() || issues.length>0}
          onClick={() => void save({action:approval ? 'approve' : 'edit',text:draft})}><Check size={16}/>{approval ? t('确认并撰写','Approve and write') : t('另存新版本','Save revision')}</button>}
      </div>
    </div>
    {correcting ? <button className="rs-btn" disabled={busy || draft!==original} onClick={()=>void save({action:'retry'})}>
      {t('重新生成正文（消耗额度）','Regenerate report (uses quota)')}</button> : <form className="rs-row rs-feedback" onSubmit={e => {
      e.preventDefault();
      void save({action:approval ? 'replan':'revise',text:new FormData(e.currentTarget).get('note')});
    }}><input name="note" required maxLength={2000} placeholder={approval ? t('让 Claude 调整大纲…','Ask Claude to revise this outline…') : t('提出返修要求…','Request a revision…')}/>
      <button className="rs-btn primary" disabled={busy || original !== draft} aria-label={t('发送','Send')}><ArrowUp size={17}/></button></form>}
  </>;
}

/** Shared by the Research workbench and project page, with evidence pinned to the selected version. */
export function ProjectDesk({project:p, workbench}: {
  project: ResearchProject;
  workbench?: { tab: ResearchWorkbenchTab; selectTab: (tab: ResearchWorkbenchTab) => void };
}) {
  const t = useResearchLanguage();
  const msg = useResearchMessage();
  const { save,busy,warn,link } = useResearch();
  const { insertComposerText } = usePaletteOps();
  // Mobile opens the same inspector as a sheet.
  const [panel,setPanel] = useState(false);
  // Select an evidence anchor independently from the visible report.
  const [anchor,setAnchor] = useState('');
  // Inspector tab selection survives workflow progress.
  const [sideTab,setTab] = useState<'files'|'evidence'|'log'>('files');
  const tab = workbench?.tab === 'history' ? 'log' : sideTab;
  // Historical reports are read-only until explicitly restored.
  const [history,setHistory] = useState<number | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const replace = useRef<number | undefined>(undefined);
  const historical = history === null ? undefined : p.versions[history];
  const sources = historical?.sources ?? p.sources;
  const version = history === null ? p.versions.length : history+1;
  const running = p.phase === 'running' || p.phase === 'queued';
  const locked = busy || running;
  const chart = sources.some(s => s.series.length);
  function cite(key:string) {
    setAnchor(key);
    setTab('evidence');
    if (workbench) workbench.selectTab('files');
    else setPanel(true);
  }
  async function report(format:'md'|'docx') {
    try {
      const res = await api.research.download(p.id,version,format);
      if (!res.ok) throw new Error();
      download(await res.blob(),`research-v${version}.${format}`);
    } catch { warn('network'); }
  }
  const tabs = { files:t('资料','Files'),evidence:t('证据','Evidence'),log:t('记录','History') };
  const latest = p.versions[p.versions.length-1];
  const previousLines = new Set(historical?.report.split('\n'));
  const latestLines = new Set(latest?.report.split('\n'));
  const items = sources.flatMap(s => s.passages.map((passage,i) => ({...passage, key:s.id+'.'+(i+1),name:s.name,version:s.version})));
  const show = (i: number | null) => {
    setHistory(i);
    setPanel(false);
    setAnchor('');
    setTab('files');
    workbench?.selectTab('preview');
  };
  let content: ReactNode;
  if (tab === 'files') content = <>
    <div className="rs-row"><b>{t('原始材料','Sources')}</b>
      {!historical && sources.length < 8 && <button disabled={locked} aria-label={t('添加资料','Add material')} onClick={() => { replace.current = undefined; picker.current?.click(); }}><Plus size={17}/></button>}
    </div>
    {sources.map((s,i) => <div className="rs-source" key={s.id}>
      <button className="rs-row" onClick={() => cite(s.id+'.1')}><FileText size={16}/>{s.id} · {s.name}</button>
      <small title={s.sha}>v{s.version} · {Math.ceil(s.bytes/1024)} KB · {s.passages.length} {t('段','passages')}</small>
      {!historical && <button className="rs-link" disabled={locked} onClick={() => { replace.current = i; picker.current?.click(); }}>{t('替换','Replace')}</button>}
    </div>)}
    {chart && !historical && <label>{t('图表颜色','Chart color')}
      <select disabled={locked} value={p.color} onChange={e => void save({action:'color',color:e.target.value})}>
        <option value="sage">{t('松绿','Sage')}</option><option value="clay">{t('陶橙','Clay')}</option><option value="blue">{t('靛蓝','Blue')}</option>
      </select>
    </label>}
    <button className="rs-link" onClick={() => download(new Blob([JSON.stringify(evidenceLibrary(sources),null,2)],{type:'application/json'}),'evidence.json')}>
      {t('下载证据表与参考资料','Download evidence and references')}</button>
    {chart && <>
      <button className="rs-link" onClick={() => download(new Blob([JSON.stringify(sources.map(({id,sha,series}) => ({id,sha,series})))],{type:'application/json'}),'measurements.json')}>
        {t('下载数值数据','Download measurements')}</button>
      <button className="rs-link" onClick={() => download(new Blob([reproduceStatistics],{type:'text/plain'}),'statistics_replay.py')}>
        {t('下载统计复算脚本','Download statistics script')}</button>
      <small>python3 statistics_replay.py measurements.json</small>
    </>}
    <SourceBackup project={p} locked={locked}/>
    <button className="rs-btn" onClick={() => download(new Blob([JSON.stringify(p)],{type:'application/json'}),'research.json')}>
      <Download size={15}/>{t('导出项目快照','Export snapshot')}</button>
    <small>{t('包含提取文本、数据与历史报告，不含原文件。','Includes extracted text, data and drafts. Original files excluded.')}</small>
    <button className="rs-link" onClick={() => workbench ? workbench.selectTab('history') : setTab('log')}>{t('版本历史','Version history')} · {p.versions.length}</button>
    {!workbench && <button className="rs-danger" disabled={locked} onClick={() => {
      if (window.confirm(t('永久删除项目和全部历史版本？','Permanently delete this project and its versions?'))) void save({action:'delete'});
    }}>{t('删除项目','Delete project')}</button>}
  </>;
  else if (tab === 'evidence') content = <>
    {anchor && <button className="rs-link" onClick={() => setAnchor('')}>{t('查看全部证据','Show all evidence')}</button>}
    {items.filter(x => !anchor || x.key === anchor).map(x => <div key={x.key} className="rs-excerpt">
      <b>[{x.key}] {x.name}</b><small>v{x.version} · {x.at}</small><p>{x.text}</p>
      {workbench && <button className="rs-link" onClick={() => insertComposerText(
        `\n> [${x.key}] ${x.name} · v${x.version} · ${x.at}\n> ${x.text.replace(/\n/g,'\n> ')}\n`
      )}>{t('引用到对话草稿','Quote in chat draft')}</button>}
    </div>)}
  </>;
  else content = <>
    <b>{t('版本历史','Version history')}</b>
    {p.versions.map((v,i) => <button key={i} className="rs-link" onClick={() => show(i)}>v{i+1} · {new Date(v.at).toLocaleString()}</button>).reverse()}
    <b>{t('执行记录','Activity')}</b>
    {p.events.slice().reverse().map((event,i) => <div key={i}>{msg(event.reason)}<small>{new Date(event.at).toLocaleString()}</small></div>)}
  </>;
  const progress = (
      <ol className="rs-report-progress">
        {[
          t('整理材料','Index sources'),t('拟定大纲','Prepare outline'),
          t('审核大纲','Review outline'),t('撰写并核对引用','Write and check citations'),
        ].map((label,i) => {
          const current = p.phase === 'units' ? 0 : p.phase === 'approval' ? 2 : p.phase === 'complete' ? 4 : p.step === 'report' ? 3 : 1;
          return <li key={label} aria-current={i === current ? 'step' : undefined}>
            {i < current ? <Check size={15}/> : <span>{i+1}</span>}{label}
          </li>;
        })}
      </ol>
  );
  const section = workbench?.tab;
  const currentText = historical?.report ?? (p.phase === 'complete' ? latest?.report : p.outline);
  return <div className="rs-desk" data-panel={panel}>
    {workbench && (section === 'files' || section === 'history') && (
      <div className="rs-scroll rs-report-list" key={section + tab + anchor}>
        {historical && <button className="rs-link" onClick={() => show(null)}>v{version} · {t('回到当前','Back to current')}</button>}
        {section === 'files' && <div className="rs-row">
          {(['files','evidence'] as const).map(k => <button key={k} className="rs-btn" aria-pressed={tab === k}
            onClick={() => { setTab(k); setAnchor(''); }}>{tabs[k]}</button>)}
        </div>}
        {content}
      </div>
    )}
    {section === 'settings' && <div className="rs-scroll rs-report-list">
      <b>{p.goal}</b>
      <small>Claude {p.model} · {p.language.toUpperCase()} · {p.sources.length} {t('份材料','sources')}</small>
      <small>{t('解除关联只移除此对话中的入口，资料、历史版本和正在运行的报告任务都会保留。','Unlinking keeps the sources, versions and any running report job.')}</small>
      <button className="rs-btn" disabled={busy} onClick={() => {
        if (window.confirm(t('解除本次对话的关联？未保存的编辑会丢失。','Unlink this report and discard unsaved edits?'))) void link(p.id,true);
      }}>{t('解除关联','Unlink report')}</button>
      <button className="rs-danger" disabled={locked} onClick={() => {
        if (window.confirm(t('永久删除报告、资料与全部版本？所有关联对话都将失去此报告。','Permanently delete the report, sources and all versions from every linked conversation?'))) void save({action:'delete'});
      }}>{t('永久删除报告','Delete report permanently')}</button>
    </div>}
    {section === 'steps' && <div className="rs-scroll rs-report-list">
      <b>{p.goal}</b>
      {progress}
      <button className="rs-btn primary" onClick={() => show(null)}>{msg(p.phase)} · {t('查看与处理','View and review')}</button>
      {running && <button className="rs-btn" disabled={busy} onClick={() => void save({action:'pause'})}>{t('停止','Stop')}</button>}
    </div>}
    <section className="rs-scroll" hidden={!!section && section !== 'preview'}>
      <div className="rs-paper">
        {workbench && <details className="rs-report-stages">
          <summary>{t('报告进度','Report progress')} · {msg(p.phase)}</summary>
          {progress}
        </details>}
        <div className="rs-row rs-meta">VPS · Claude {p.model} · {p.language.toUpperCase()}
          {workbench ? <button className="rs-link" onClick={() => { setTab('files'); workbench.selectTab('files'); }}>
            {t('材料','Sources')} · {sources.length}
          </button> : <button className="rs-btn" onClick={() => setPanel(!panel)}><PanelRight size={16}/>{t('资料与版本','Sources & history')}</button>}
        </div>
        <p className="rs-question">{p.goal}</p>
        {workbench && currentText && <button className="rs-link" onClick={() => insertComposerText(
          `\n${p.goal}\n${currentText}\n`
        )}>{historical || p.phase === 'complete' ? t('将报告加入对话草稿','Add report to chat draft') : t('将大纲加入对话草稿','Add outline to chat draft')}</button>}
        {historical && <div className="rs-row rs-box">
          <b>{t('历史版本','Revision')} v{version}</b>
          <button className="rs-btn" onClick={() => show(null)}>{t('回到当前','Back to current')}</button>
          <button className="rs-btn" disabled={locked} onClick={async () => { if (await save({action:'restore',index:history})) show(null); }}>{t('恢复此版本','Restore')}</button>
        </div>}
        {(historical || p.phase === 'complete') && <div className="rs-row"><b>v{version}</b>
          <button className="rs-btn" onClick={() => void report('md')}><Download size={15}/>Markdown</button>
          <button className="rs-btn" onClick={() => void report('docx')}><Download size={15}/>Word</button>
        </div>}
        {p.template==='review' && <ReviewMatrix key={p.id+'-'+history} sources={sources} cite={cite} locked={locked||!!historical} download={download}/>}
        {sources.filter(s => s.series.length).map(s => <Plot key={s.id+s.sha} source={s} color={historical?.color ?? p.color} id={p.id} revision={p.revision} version={historical?version:0}/>)}
        <div hidden={!!historical}><Decisions key={p.phase+'-'+(p.phase === 'complete' ? latest?.report : p.outline)} p={p} cite={cite}/></div>
        {historical && <>
          <DocumentText text={historical.report} cite={cite}/>
          <CitationChecks text={historical.report} sources={sources} cite={cite}/>
          {latest !== historical && <details><summary>{t('对比最新文稿','Compare with latest draft')}</summary>
            <div className="rs-diff">{Array.from(previousLines).filter(l => !latestLines.has(l)).map((l,i) => <del key={i}>{l}</del>)}
              {Array.from(latestLines).filter(l => !previousLines.has(l)).map((l,i) => <ins key={i}>{l}</ins>)}</div>
          </details>}
        </>}
      </div>
    </section>
    {panel && <button className="rs-scrim" aria-label={t('关闭','Close')} onClick={() => setPanel(false)}/>}
    {!workbench && <aside className="rs-panel"><nav>
      {(Object.keys(tabs) as (keyof typeof tabs)[]).map(k => <button key={k} aria-pressed={tab === k} onClick={() => { setTab(k); setAnchor(''); }}>{tabs[k]}</button>)}
      <button className="rs-close" aria-label={t('关闭','Close')} onClick={() => setPanel(false)}><X size={17}/></button>
    </nav>
    <div className="rs-scroll">{content}</div></aside>}
    <input type="file" hidden ref={picker} accept=".pdf,.txt,.md,.bib,.ris,.docx,.csv,.xlsx" onChange={async e => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      const index = replace.current;
      if (!window.confirm(t('更新材料将重新拟定大纲，历史报告会保留。继续吗？','Rebuild the outline with updated sources? Previous reports are retained.'))) return;
      try {
        if (await save({action:index === undefined ? 'add':'replace',index,file:await encodeMaterial(file)})) setPanel(false);
      } catch { warn('file_size'); }
    }}/>
  </div>;
}
