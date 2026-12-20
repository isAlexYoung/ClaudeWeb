import { useState } from 'react';
import { BookOpen, ClipboardCheck, Search } from 'lucide-react';

import { citationAudit, literatureRows } from 'shared/research-analysis';
import { useResearch } from '@/modules/research/context/ResearchContext';
import { useResearchLanguage, useResearchMessage } from '@/modules/research/hooks/useResearchLanguage';
import { api } from '@/shared/api';
import type { ResearchSource } from '@/shared/types';

type Hit = { title:string; authors:string[]; doi:string; journal:string; year:number|null; query:string; retrieved:string };

/** Report creation offers opt-in bibliographic searches. Selected entries become ordinary local RIS files. */
export function LiteratureSearch({add}: {add:(file:File)=>void}) {
  const t = useResearchLanguage();
  const msg = useResearchMessage();
  // Keep the private search field independent of the research question.
  const [query,setQuery] = useState('');
  // Only an explicit request may populate or refresh Crossref results.
  const [results,setResults] = useState<Hit[]>();
  // Preserve earlier results on network failures.
  const [status,setStatus] = useState('');
  async function search() {
    if (status==='busy' || query.trim().length<2) return;
    setStatus('busy');
    try {
      const res = await api.research.search(query.trim());
      const body = await res.json();
      if (!res.ok) return setStatus(body.error || 'search_offline');
      setResults(body);
      setStatus('');
    } catch { setStatus('search_offline'); }
  }
  return <details className="rs-evidence">
    <summary><Search size={15}/>{t('联网检索文献','Literature search')} · Crossref</summary>
    <small>{t('点击检索只发送下方检索词。返回题录，不获取全文。','Only the query below is sent on search. Metadata only, no full text.')}</small>
    <div className="rs-row">
      <input aria-label={t('检索词','Query')} placeholder={t('输入标题、作者或 DOI','Title, author or DOI')} value={query} maxLength={200}
        onChange={e=>setQuery(e.target.value)} onKeyDown={e=>{ if (e.key==='Enter') e.preventDefault(); }}/>
      <button className="rs-btn" type="button" disabled={status==='busy'||query.trim().length<2} onClick={()=>void search()}>
        {status==='busy'?'…':t('联网检索','Search online')}</button>
    </div>
    {status && status!=='busy' && <small role="alert">{msg(status)}</small>}
    {results?.length===0 && <small>{t('未找到题录','No records found')}</small>}
    {results?.map((r,i)=><div className="rs-evidence-row" key={r.doi+i}>
      <b>{r.title}</b><small>{r.authors.join(', ')} · {r.year} · {r.journal}</small>
      <small>{r.doi} · {r.retrieved.slice(0,10)}</small>
      <button type="button" className="rs-link" onClick={()=>{
        const ris = ['TY  - GEN','TI  - '+r.title,...r.authors.map(a=>'AU  - '+a),'PY  - '+(r.year??''),'JO  - '+r.journal,
          'DO  - '+r.doi,'DB  - Crossref','Y2  - '+r.retrieved,'N1  - Query: '+r.query,'ER  -'].join('\n');
        add(new File([ris], 'Crossref-'+r.doi.replace(/[^a-z0-9.-]/gi,'_').slice(0,150)+'.ris',{type:'text/plain'}));
      }}>{t('添加题录','Add record')}</button>
    </div>)}
  </details>;
}

/** ProjectDesk checks citations against the selected revision and links findings to their evidence. */
export function CitationChecks({text,sources,cite}:{text:string;sources:ResearchSource[];cite:(anchor:string)=>void}) {
  const t = useResearchLanguage();
  const audit = citationAudit(text,sources);
  const issues = [...audit.invalid,...audit.missing,...audit.unmatched];
  return <details className="rs-evidence">
    <summary><ClipboardCheck size={15}/>{t('引用核验','Citation checks')} · {audit.cited.length} {t('处可定位','located')}
      {issues.length>0 && <b>{t('待核对','Review')} {issues.length}</b>}</summary>
    <small>{t('仅核对标记和同段 DOI，论点是否得到支持需对照原文。','Checks locations and same-paragraph DOIs. Review claims against the source.')}</small>
    <div className="rs-row">{audit.cited.map(a=>{
      const anchor=a.slice(1,-1);
      const [id,ordinal]=anchor.split('.');
      const source=sources.find(s=>s.id===id)!;
      return <button key={a} className="rs-link" onClick={()=>cite(anchor)}>{anchor} · {source.passages[Number(ordinal)-1].at}</button>;
    })}</div>
    {!!audit.invalid.length && <p>{t('无效标记','Invalid markers')} · {audit.invalid.join(' ')}</p>}
    {!!audit.missing.length && <p>{t('未引用的材料','Uncited materials')} · {audit.missing.join(' ')}</p>}
    {!!audit.unmatched.length && <p>{t('引用片段未找到对应 DOI','DOI missing from cited passages')} · {audit.unmatched.join(', ')}</p>}
    {!!audit.unanchored.length && <details><summary>{t('未标注引用的长行','Long lines without citations')} · {audit.unanchored.length}</summary>
      {audit.unanchored.map((line,i)=><p key={i}>{line}</p>)}</details>}
  </details>;
}

/** The review matrix groups editable screening notes by source, keeping historical records read-only. */
export function ReviewMatrix({sources,cite,locked,download}:{
  sources:ResearchSource[];cite:(anchor:string)=>void;locked:boolean;download:(blob:Blob,name:string)=>void;
}) {
  const t = useResearchLanguage();
  const { save } = useResearch();
  const rows = literatureRows(sources);
  // Local filter does not submit the query to a service.
  const [filter,setFilter] = useState('');
  return <details className="rs-evidence">
    <summary><BookOpen size={15}/>{t('文献矩阵','Literature matrix')} · {rows.length}</summary>
    <small>{t('题录和首段字段为候选值。筛选后需手动重新拟定大纲。','Metadata and first-passage fields are candidates. Rebuild the outline after screening.')}</small>
    <input placeholder={t('在本地筛选标题、作者或 DOI','Filter locally by title, author or DOI')} value={filter} onChange={e=>setFilter(e.target.value)}/>
    {sources.map((s,index)=>{
      const group = rows.filter(r=>r.source===s.id);
      const visible = group.filter(r=>[r.name,r.title,r.author,r.doi,r.year].join(' ').toLowerCase().includes(filter.toLowerCase()));
      // Refresh only the saved source. Keep drafts in other sources across a project revision.
      return <form key={s.id+s.sha+JSON.stringify(s.screening)} hidden={!visible.length} onSubmit={e=>{
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        const screening = group.map(r=>({passage:r.passage,decision:form.get('decision'+r.key),note:form.get('note'+r.key)}));
        void save({action:'screen',index,screening});
      }}>
        {group.map(r=><div key={r.key} hidden={!visible.includes(r)} className="rs-evidence-row">
          <button type="button" className="rs-link" onClick={()=>cite(r.key)}>[{r.key}] {r.title||r.name}</button>
          <small>{r.author||'—'} · {r.year||'—'} · {r.doi||t('无 DOI','No DOI')}</small>
          <small>{r.metadataOnly?t('仅题录','Metadata only'):t('已提取文本','Extracted text')} · v{r.version}</small>
          {r.duplicate && <strong>{t('可能重复','Possible duplicate')} · [{r.duplicate}]</strong>}
          <select name={'decision'+r.key} aria-label={r.key} defaultValue={r.decision} disabled={locked}>
            <option value="pending">{t('待筛选','Pending')}</option><option value="include">{t('纳入','Include')}</option><option value="exclude">{t('排除','Exclude')}</option>
          </select>
          <textarea name={'note'+r.key} defaultValue={r.note} disabled={locked} maxLength={400} rows={2} placeholder={t('研究方法、发现、局限或筛选理由','Methods, findings, limits or rationale')}/>
        </div>)}
        {!locked && <button className="rs-btn">{t('保存筛选','Save screening')} · {s.id}</button>}
      </form>;
    })}
    <button className="rs-link" onClick={()=>download(new Blob([JSON.stringify(rows,null,2)],{type:'application/json'}),'literature.json')}>{t('下载已保存的文献矩阵','Download saved matrix')}</button>
  </details>;
}
