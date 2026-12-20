import type { ResearchSource } from './research.js';

/** Deterministic report metrics shared by model prompts, exports and the workbench. */
export function describeSeries(series: ResearchSource['series'][number]) {
  const values = series.values.filter((v): v is number => v !== null).sort((a,b) => a-b);
  const n = values.length;
  if (!n) throw new Error('no_numbers');
  const mean = values.reduce((total,v) => total+v,0)/n;
  const quantile = (fraction:number) => {
    const i = fraction*(n-1);
    return values[Math.floor(i)] + (i%1)*(values[Math.ceil(i)]-values[Math.floor(i)]);
  };
  const q1 = quantile(.25);
  const q3 = quantile(.75);
  const pad = 1.5*(q3-q1);
  const round = (v:number) => Number(v.toPrecision(8));
  return {
    label:series.label, unit:series.unit, n, missing:series.values.length-n,
    min:values[0], max:values[n-1], mean:round(mean), median:round(quantile(.5)),
    sampleSD:n > 1 ? round(Math.sqrt(values.reduce((a,v) => a+(v-mean)**2,0)/(n-1))) : null,
    q1:round(q1), q3:round(q3),
    outlierRows:series.values.flatMap((v,i) => v !== null && (v < q1-pad || v > q3+pad) ? [i+2] : []),
  };
}

/** Check explicitly labelled column statistics only. Ambiguous prose is left for human review. */
export function numericDiscrepancies(text:string,sources:ResearchSource[]) {
  const columns = sources.flatMap(s=>s.series.map(series=>({
    id:s.id, label:series.label,
    key:series.label.replace(/\s*[（(\[][^（）()[\]]+[）)\]]$/,'').trim().toLowerCase(),
    stats:describeSeries(series),
  })));
  const issues:{line:number;id:string;label:string;metric:string;actual:number;expected:number}[]=[];
  if (!columns.length) return issues;
  const metrics = new Map<string,'mean'|'median'|'min'|'max'|'sampleSD'|'n'|'missing'>([
    ['mean','mean'],['平均值','mean'],['均值','mean'],['median','median'],['中位数','median'],
    ['min','min'],['minimum','min'],['最小值','min'],['max','max'],['maximum','max'],['最大值','max'],
    ['样本标准差','sampleSD'],['sample sd','sampleSD'],['sample standard deviation','sampleSD'],
    ['有效样本数','n'],['有效观测数','n'],['缺失数','missing'],['missing count','missing'],
  ]);
  const pattern = /(平均值|均值|中位数|最小值|最大值|样本标准差|有效样本数|有效观测数|缺失数|\b(?:mean|median|min(?:imum)?|max(?:imum)?|sample sd|sample standard deviation|missing count)\b)\s*(?:[:：=为是]|is\b|was\b)?\s*([-+]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[-+]?\d+)?)(?![\d%％]|,\d|\.\d)/gi;
  let header:string[]=[];
  for (const [i,line] of text.split('\n').entries()) {
    let cleaned = line.replace(/[*\x60]/g,'').toLowerCase();
    const refs = new Set([...cleaned.matchAll(/\[(s\d+)\.\d+\]/g)].map(m=>m[1].toUpperCase()));
    // Normalize Markdown rows with explicit metric headers. Do not infer columns by position alone.
    if (cleaned.includes('|')) {
      const cells=cleaned.trim().replace(/^\||\|$/g,'').split('|').map(s=>s.trim());
      if (cells.every(s=>/^:?-+:?$/.test(s))) continue;
      if (cells.some(s=>metrics.has(s))) { header=cells; continue; }
      const labels=cells.filter(s=>s && columns.some(c=>c.key===s || c.label.toLowerCase()===s));
      if (labels.length===1 && cells.length===header.length) {
        cleaned=cells.map((s,j)=>metrics.has(header[j]) ? labels[0]+' '+header[j]+' = '+s : s).join(' | ');
      }
    } else header=[];
    for (const match of cleaned.matchAll(pattern)) {
      const [,metric,number]=match;
      const prefix = cleaned.slice(Math.max(0,match.index-160),match.index).trimEnd().replace(/(?:的|[:：])\s*$/,'').trimEnd();
      const hits = columns.filter(c=>{
        if (refs.size && !refs.has(c.id)) return false;
        return [c.key,c.label.toLowerCase()].some(name=>name && prefix.endsWith(name)
          && !/[a-z0-9_]/i.test(prefix.charAt(prefix.length-name.length-1)));
      });
      if (hits.length!==1) continue;
      const {id,label,stats}=hits[0];
      const key=metrics.get(metric);
      if (!key) continue;
      const expected=stats[key];
      const actual=Number(number);
      if (expected===null || !Number.isFinite(actual)) continue;
      const [mantissa,exponent]=number.split('e');
      const decimals=mantissa.split('.')[1]?.length ?? 0;
      const rounding=decimals ? .5*10**(-decimals+Number(exponent??0)) : 0;
      const tolerance=key==='n'||key==='missing' ? 0 : Math.max(Math.abs(expected)*1e-7,rounding);
      if (Math.abs(expected-actual)>tolerance) issues.push({line:i+1,id,label,metric,actual,expected});
      if (issues.length>=30) return issues;
    }
  }
  return issues;
}

function dois(text:string) {
  return Array.from(new Set((text.match(/10\.\d{4,9}\/[-._;()/:a-z0-9]+/ig) ?? [])
    .map(s => s.toLowerCase().replace(/[.;:]+$/,''))
    .map(s => s.endsWith(')') && !s.includes('(') ? s.slice(0,-1) : s)));
}

/** One row per bibliography record or uploaded document. Never imply that metadata proves a claim. */
export function literatureRows(sources: ResearchSource[]) {
  const seen = new Map<string,string>();
  return sources.flatMap(s => {
    const records = /\.(bib|ris)$/i.test(s.name);
    return (records ? s.passages : s.passages.slice(0,1)).map(({text},i) => {
      const field = (bib:string,ris:string) => {
        const value = text.match(new RegExp('\\b'+bib+'\\s*=\\s*[{"]?([^}"\\n]+)','i'))?.[1]
          ?? text.match(new RegExp('^(?:'+ris+')\\s*-\\s*(.+)$','im'))?.[1];
        return (value ?? '').replace(/[{},]+$/,'').trim();
      };
      const title = records ? field('title','TI|T1') : text.split('\n')[0].replace(/^#+\s*/,'').trim().slice(0,200);
      const year = (field('year','PY|Y1') || text).match(/\b(?:19|20)\d{2}\b/)?.[0] ?? '';
      const doi = dois(field('doi','DO') || text)[0] ?? '';
      const author = [...text.matchAll(/^AU\s*-\s*(.+)$/gmi)].map(m=>m[1]).join('; ') || field('author','A1');
      const key = s.id+'.'+(i+1);
      const fingerprint = title.toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
      const keys = [doi && 'doi:'+doi, fingerprint && year && 'title:'+fingerprint+year].filter(Boolean);
      const duplicate = keys.map(k=>seen.get(k)).find(Boolean);
      keys.forEach(k=>{ if (!seen.has(k)) seen.set(k,key); });
      const decision = s.screening?.find(d=>d.passage===i+1);
      return {key,source:s.id,version:s.version,passage:i+1,name:s.name,sha:s.sha,title,year,author,doi,
        duplicate, metadataOnly:records, decision:decision?.decision ?? 'pending',note:decision?.note ?? ''};
    });
  });
}

/** Inspect references using only the exact version's passages. Semantic support remains a human decision. */
export function citationAudit(text:string,sources:ResearchSource[]) {
  const valid = new Map(sources.flatMap(s => s.passages.map((p,i) => ['['+s.id+'.'+(i+1)+']',p] as const)));
  const refs = Array.from(new Set(text.match(/\[S\d[^\]\n]*(?:\]|$)/gm) ?? []));
  const invalid = refs.filter(m=>!valid.has(m));
  const cited = refs.filter(m=>valid.has(m));
  const missing = sources.filter(s=>!cited.some(m=>m.startsWith('['+s.id+'.'))).map(s=>s.id);
  const unmatched = new Set<string>();
  const unanchored:string[] = [];
  for (const line of text.split('\n')) {
    const anchors = line.match(/\[S\d+\.\d+\]/g) ?? [];
    if (!anchors.length && !/^\s*(?:#|$)/.test(line) && line.trim().length>=18) unanchored.push(line.trim().slice(0,160));
    const known = new Set(anchors.flatMap(a=>dois(valid.get(a)?.text ?? '')));
    for (const id of dois(line)) if (!known.has(id)) unmatched.add(id);
  }
  return {cited,invalid,missing,unanchored,unmatched:[...unmatched]};
}
