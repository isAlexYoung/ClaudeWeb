import { useState } from 'react';
import { Archive, Download } from 'lucide-react';

import { useResearch } from '@/modules/research/context/ResearchContext';
import { useResearchLanguage, useResearchMessage } from '@/modules/research/hooks/useResearchLanguage';
import { encodeMaterial } from '@/modules/research/materialFiles';
import { api } from '@/shared/api';
import type { ResearchProject } from '@/shared/types';

async function receive(response:Response, name:string) {
  if (!response.ok) throw new Error((await response.json()).error);
  const link = document.createElement('a');
  link.download = name.replace(/[\\/]/g,'_');
  link.href = URL.createObjectURL(await response.blob());
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),30000);
}

/** Used in the plan history and report files panels. No directory traversal or implicit uploads. */
export function BackupExport({id,session,disabled}:{id?:string;session?:string;disabled:boolean}) {
  const t = useResearchLanguage();
  const msg = useResearchMessage();
  // Suppress duplicate downloads and explain a busy source plan.
  const [status,setStatus] = useState('');
  return <>
    <button className="rs-wb-action-btn" disabled={disabled||status==='busy'} onClick={async()=>{
      setStatus('busy');
      try {
        await receive(await api.research.backup(id,session),'research-'+Date.now()+'.cwresearch');
        setStatus('');
      } catch(e) { setStatus(e instanceof Error?e.message:'network'); }
    }}><Archive size={14}/>{status==='busy'?'…':id?t('导出项目备份','Export project backup'):t('备份步骤与成果','Back up plan and artifacts')}</button>
    {status && status!=='busy' && <small role="alert">{status==='conflict'?t('请等待报告和计划停止运行。','Wait until the plan and report stop running.'):msg(status)}</small>}
  </>;
}

/** Original bytes are linked by digest, even for material versions predating an approved draft. */
export function SourceBackup({project:p,locked}:{project:ResearchProject;locked:boolean}) {
  const t = useResearchLanguage();
  const {sessionId,warn,save} = useResearch();
  const originals = p.originals??[];
  const missing = [...new Map([...p.sources,...p.versions.flatMap(v=>v.sources)]
    .filter(s=>!originals.some(o=>o.sha===s.sha)).map(s=>[s.sha,s])).values()];
  return <details className="rs-evidence">
    <summary><Download size={14}/>{t('原件与项目备份','Originals and backup')} · {originals.length}</summary>
    <small>{sessionId?t('包含报告、原件、本对话的步骤和已记录成果版本。','Includes reports, originals, this plan and recorded artifacts.'):t('包含报告和原件。若要包含步骤，请在关联对话内导出。','For steps and artifacts, export from the linked conversation.')}</small>
    <small>{t('备份未加密。导入不会自动执行任务或覆盖项目文件。','Backups are unencrypted. Import never runs tasks or overwrites workspace files.')}</small>
    <BackupExport id={p.id} session={sessionId} disabled={locked}/>
    {missing.length>0 && <>
      <small>{t('以下原件缺失，备份仅保留已提取内容','Missing originals, extracted content only')} · {missing.map(s=>s.name).join(', ')}</small>
      <label>{t('补回匹配的原件','Attach matching original')}
        <input type="file" disabled={locked} onChange={async e=>{
          const file=e.target.files?.[0];
          e.target.value='';
          if (!file) return;
          try { await save({action:'attach',file:await encodeMaterial(file)}); } catch { warn('file_size'); }
        }}/>
      </label>
    </>}
    {originals.map((o,i)=><button type="button" className="rs-link" key={i} title={o.sha} onClick={async()=>{
      try { await receive(await api.research.original(p.id,o.sha),o.name); } catch { warn('missing'); }
    }}>{o.id} · v{o.version} · {o.name}</button>)}
  </details>;
}
