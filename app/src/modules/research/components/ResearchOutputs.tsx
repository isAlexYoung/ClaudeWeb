import { useMemo } from 'react';
import { FileArchive, FileCode2, FileImage, FileText, FileVideo, Music, Presentation, Table2 } from 'lucide-react';

import { usePaletteOps } from '@/modules/command-palette';
import { useResearchLanguage } from '@/modules/research/hooks/useResearchLanguage';
import { extractDeliverableFiles } from '@/modules/research/utils/sessionSteps';
import type { ChatMessage } from '@/shared/types';

const ext = (path:string) => path.split('.').pop()?.toLowerCase() ?? '';

/** Shared by the transcript and the Research workbench for recognizable file types. */
export function OutputIcon({path, size = 18}:{path:string;size?:number}) {
  const type = ext(path);
  const props = {width:size,height:size,viewBox:'0 0 32 36',fill:'none','aria-hidden':true,style:{flexShrink:0}} as const;
  const paper = 'M5 1H20L30 11V32Q30 35 27 35H5Q2 35 2 32V4Q2 1 5 1Z';
  if (type === 'pdf') return <svg {...props}>
    <path d={paper} fill="#f34b4c"/><path d="M20 1V9Q20 11 22 11H30" fill="#ffb7b7"/>
    <path d="M12 26C8 32 5 30 9 27Q14 23 22 22C29 22 25 27 20 23Q13 17 14 12C16 7 19 16 12 26Z"
      stroke="white" strokeWidth="1.65" strokeLinejoin="round"/>
  </svg>;
  if (['py','pyw','ipynb'].includes(type)) return <svg {...props}>
    <path d={paper} fill="#f1f5f9" stroke="#9ca3af"/><path d="M20 1V11H30" fill="#becbd9"/>
    <g fill="#3575a7"><path d="M10 15Q10 11 16 11T22 15V20Q22 22 19 22H13Q9 22 9 26H8Q5 26 5 21T8 16H17V15Z"/>
      <circle cx="13.5" cy="13.5" r="1" fill="white"/></g>
    <g fill="#ffc83d"><path d="M22 27Q22 31 16 31T10 27V25Q10 23 13 23H19Q23 23 23 17H24Q27 17 27 21T24 26H15V27Z"/>
      <circle cx="18.5" cy="28.5" r="1" fill="#fff"/></g>
  </svg>;
  if (['xlsx','xls','xlsm','docx','doc'].includes(type)) {
    const excel = type.startsWith('xls');
    return <svg {...props}>
      <rect x="6" y="2" width="25" height="32" rx="3" fill={excel?'#15935d':'#347bdd'}/>
      <path d="M7 12H31M7 22H31" stroke="white" strokeWidth="9" opacity=".16"/>
      <rect x="0" y="9" width="20" height="20" rx="2" fill={excel?'#086640':'#184d9b'}/>
      <text x="10" y="24" textAnchor="middle" fontFamily="Arial,sans-serif" fontWeight="bold" fontSize="14" fill="#fff">{excel?'X':'W'}</text>
    </svg>;
  }
  const [Icon,color] = /^(csv|tsv|ods)$/.test(type) ? [Table2,'#239965']
    : /^(png|jpe?g|webp|svg|gif|avif|tiff?)$/.test(type) ? [FileImage,'#9675d8']
    : /^(pptx?|odp)$/.test(type) ? [Presentation,'#e26b43']
    : /^(zip|tar|gz|rar|7z)$/.test(type) ? [FileArchive,'#c99832']
    : /^(mp4|mov|webm)$/.test(type) ? [FileVideo,'#b96795']
    : /^(mp3|wav|flac)$/.test(type) ? [Music,'#db6c92']
    : /^(r|jl|m|js|ts|jsx|tsx|cpp|c|sh|html?|json|sql|xml)$/.test(type) ? [FileCode2,'#45998c']
    : [FileText,'#608bc6'];
  return <Icon aria-hidden size={size} color={color} style={{flexShrink:0}}/>;
}

const formats = [
  ['pdf',/pdf/i], ['xlsx',/excel|xlsx?|xsxl|电子表格/i], ['docx',/word|docx?/i], ['pptx',/pptx?|powerpoint/i],
  ['csv',/csv/i], ['md',/markdown|\bmd\b/i], ['py',/python脚本|\.py\b/i], ['zip',/zip|压缩包/i],
] as const;

/** Used by chat to attach verified deliverables to the turn that produced them. */
export function ResearchOutputs({messages,files,root,request}:{
  messages:readonly ChatMessage[];files:string[];root?:string;request?:string;
}) {
  const t = useResearchLanguage();
  const { openFileInEditor } = usePaletteOps();
  const paths = useMemo(()=>{
    if (!files.length) return [];
    const candidates = extractDeliverableFiles(messages,root).filter(path=>files.includes(path));
    const requested = formats.filter(([,pattern])=>pattern.test(request ?? ''));
    const matching = candidates.filter(path=>requested.some(([type])=>ext(path)===type));
    const reports = candidates.filter(path=>/\.(pdf|docx?|xlsx?|pptx?|html?|zip)$/i.test(path));
    const selected = matching.length ? matching : reports.length ? reports : candidates;
    // Keep the report prominent even if the spreadsheet was created first.
    return selected.sort((a,b) => Number(ext(b) === 'pdf') - Number(ext(a) === 'pdf'));
  },[messages,files,root,request]);
  if (!paths.length) return null;
  return <div className="rs-turn-outputs" aria-label={t('研究产出','Research outputs')}>
    {paths.map((path,index)=>{
      const name = path.split('/').pop() || path;
      const directory = path.slice(0,-name.length).replace(/\/$/,'');
      return <button key={path} type="button" className={index ? 'rs-output-extra' : 'rs-output-main'}
        title={path} aria-label={t('打开 ','Open ')+name} onClick={()=>openFileInEditor(path,null)}>
        <OutputIcon path={path} size={index ? 26 : 46}/>
        <span className="rs-output-info"><strong>{name}</strong><small>{ext(path).toUpperCase()} · {directory || t('项目根目录','Project root')}</small></span>
        {!index && <span className="rs-output-open">{t('打开','Open')}</span>}
      </button>;
    })}
  </div>;
}
