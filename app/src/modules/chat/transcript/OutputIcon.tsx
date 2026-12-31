import { FileArchive, FileCode2, FileImage, FileText, FileVideo, Music, Presentation, Table2 } from 'lucide-react';

const ext = (path:string) => path.split('.').pop()?.toLowerCase() ?? '';

/** Shown on inline files and on the output cards after an assistant reply. */
export default function OutputIcon({path, size = 18}:{path:string;size?:number}) {
  const type = ext(path);
  const props = {width:size,height:size,viewBox:'0 0 32 36',fill:'none','aria-hidden':true,style:{flexShrink:0}} as const;
  const paper = 'M5 1H20L30 11V32Q30 35 27 35H5Q2 35 2 32V4Q2 1 5 1Z';
  if (type === 'html' || type === 'htm') return <svg {...props}>
    <path d={paper} fill="#ec602d"/><path d="M20 1V9Q20 11 22 11H30" fill="#ffc6a6"/>
    <path d="M11 16L6 21L11 26M21 16L26 21L21 26M18 14L14 28" stroke="white"
      strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round"/>
  </svg>;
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
