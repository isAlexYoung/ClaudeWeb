import { useEffect, useMemo, useState } from 'react';
import { presentableDiff } from '@codemirror/merge';
import { Download, GitBranch, History, RefreshCw, RotateCcw } from 'lucide-react';

import { api } from '@/shared/api';
import type { ResearchArtifact, ResearchPlanStep } from '@/shared/types';
import type { ResearchPlanController } from '@/modules/research/hooks/useResearchPlan';
import { useResearchLanguage } from '@/modules/research/hooks/useResearchLanguage';

function lines(value: string) {
  return [...new Set(value.split('\n').map(x => x.trim()).filter(Boolean))];
}

/** Inline configuration for a step in the Research inspector. */
export function FileDependencies({controller, step}: { controller: ResearchPlanController; step: ResearchPlanStep }) {
  const t = useResearchLanguage();
  const steps = controller.plan!.steps;
  const earlier = steps.slice(0,steps.indexOf(step));
  const deps = step.dependsOn ?? earlier.slice(-1).map(s => s.id);
  const observed = Object.keys(step.tracked?.inputs ?? {});
  // Preserve draft selections until the user saves or leaves this step.
  const [failed,setFailed] = useState(false);
  return <details className="rs-artifacts">
    <summary><GitBranch size={14}/>{t('文件依赖','File dependencies')} · {deps.length}</summary>
    {observed.length > 0 && <small>{t('上次使用','Last inputs')} · {observed.join(' · ')}</small>}
    <form onSubmit={async e => {
      e.preventDefault();
      const form = e.currentTarget;
      const data = new FormData(form);
      const ok = await controller.configure(step.id,data.getAll('dep').map(String),
        lines(String(data.get('inputs'))),lines(String(data.get('outputs'))));
      setFailed(!ok);
      if (ok) form.closest('details')?.removeAttribute('open');
    }}>
      <fieldset disabled={controller.isRunningPlan}>
        {earlier.length > 0 && <legend>{t('依赖的步骤','Prerequisites')}</legend>}
        {earlier.map(s => <label key={s.id}><input type="checkbox" name="dep" value={s.id} defaultChecked={deps.includes(s.id)}/>{s.title}</label>)}
        <label>{t('输入文件','Input files')}<textarea name="inputs" rows={2} placeholder="data/raw.csv" defaultValue={step.inputs?.join('\n')}/></label>
        <label>{t('预期成果','Expected outputs')}<textarea name="outputs" rows={2} placeholder="report.md" defaultValue={step.expectedOutputs.join('\n')}/></label>
        <small>{t('每行一个项目相对路径。保存后严格检查指定的成果路径。','One project-relative path per line. Saved outputs require exact paths.')}</small>
        <button className="rs-wb-action-btn">{t('保存依赖','Save dependencies')}</button>
        {failed && <small role="alert">{t('请检查路径、重复产物或计划版本。','Check paths, duplicate outputs or plan revision.')}</small>}
      </fieldset>
    </form>
  </details>;
}

/** The steps panel previews exactly which completed outputs will be regenerated. */
export function ImpactPreview({controller}: {controller: ResearchPlanController}) {
  const t = useResearchLanguage();
  const { plan, scanFiles, isRunningPlan } = controller;
  const stale = plan!.steps.filter(s => s.stale && s.status !== 'skipped');
  const tracked = plan!.steps.some(s => s.tracked);
  // Disable repeat clicks while the server validates the preview against the latest files.
  const [pending,setPending] = useState(false);
  useEffect(() => {
    if (!tracked || isRunningPlan) return;
    const refresh = () => { void scanFiles(); };
    refresh();
    window.addEventListener('focus',refresh);
    window.addEventListener('claudeweb:project-file-saved',refresh);
    return () => {
      window.removeEventListener('focus',refresh);
      window.removeEventListener('claudeweb:project-file-saved',refresh);
    };
  },[scanFiles,tracked,isRunningPlan]);
  if (isRunningPlan) return null;
  return <div className="rs-artifacts rs-impact">
    <button className="rs-wb-action-btn" disabled={pending} onClick={async () => {
      setPending(true);
      try { await scanFiles(); } finally { setPending(false); }
    }}><RefreshCw size={13}/>{t('检查文件变化','Check files')}</button>
    {stale.length > 0 && <>
      <strong>{t('需更新','Needs update')} · {stale.length}</strong>
      <ol>{stale.map(s => <li key={s.id}>{s.title}<small>{s.staleReason} → {s.expectedOutputs.join(' · ') || s.outputs.join(' · ') || s.title}</small></li>)}</ol>
      <small>{t('将调用 Claude，可能改写以上成果。原版本保留在「历史」。','Uses Claude and may rewrite these outputs. Previous versions are kept in History.')}</small>
      <button className="rs-wb-action-btn rs-wb-action-primary" disabled={pending} onClick={async () => {
        setPending(true);
        try { await controller.runAffected(); } finally { setPending(false); }
      }}>{t('仅重算受影响步骤','Recompute affected steps only')}</button>
    </>}
  </div>;
}

type Snapshot = { sha: string | null; text: string | null; size: number };

async function load(id: string, entry: ResearchArtifact): Promise<Snapshot> {
  if (entry.size > 256 * 1024) return { sha:entry.sha, size:entry.size, text:null };
  const res = await api.research.plans.version(id,entry.id);
  if (!res.ok) throw new Error();
  const text = await res.text();
  return { sha:entry.sha, size:entry.size, text:(text.includes('\0') || text.includes('\uFFFD')) ? null : text };
}

function FileDiff({a,b}: {a: string; b: string}) {
  const changes = useMemo(() => presentableDiff(a,b,{scanLimit: 1500,timeout: 80}),[a,b]);
  return <pre className="rs-version-diff">{changes.slice(0,100).map((change,i) => <span key={i}>
    <small>@@ {a.slice(0,change.fromA).split('\n').length} → {b.slice(0,change.fromB).split('\n').length} @@</small>
    {change.toA > change.fromA && <del>− {a.slice(change.fromA,change.toA)}</del>}
    {change.toB > change.fromB && <ins>+ {b.slice(change.fromB,change.toB)}</ins>}
  </span>)}{changes.length > 100 && '…'}</pre>;
}

/** Immutable project-file versions in the history tab, with an explicit compare-before-restore step. */
export function ArtifactHistory({controller}: {controller: ResearchPlanController}) {
  const t = useResearchLanguage();
  const plan = controller.plan!;
  const id = plan.sessionId;
  // Only fetch the version catalogue while History is open.
  const [items,setItems] = useState<ResearchArtifact[]>([]);
  // The two selectors are scoped to this conversation. Zero targets the working copy.
  const [pair,setPair] = useState([0,0]);
  // Keep the exact reviewed digest for optimistic restore.
  const [result,setPreview] = useState<{a:Snapshot;b:Snapshot;version:number;against:number} | null>(null);
  // Show stale comparisons or network failures without removing the version list.
  const [error,setError] = useState(false);
  const entry = items.find(v => v.id === pair[0]) ?? items[0];
  const other = items.find(v => v.path === entry?.path && v.id === pair[1]);
  const preview = result && result.version === entry?.id && result.against === (other?.id ?? 0) ? result : null;
  useEffect(() => {
    let active = true;
    void api.research.plans.versions(id).then(async r => {
      if (!r.ok) throw new Error();
      const rows: ResearchArtifact[] = await r.json();
      if (active) setItems(rows);
    }).catch(() => { if (active) setError(true); });
    return () => { active = false; };
  },[id,plan.updatedAt]);
  useEffect(() => {
    if (!entry) return;
    let active = true;
    const current = async (): Promise<Snapshot> => {
      const res = await api.research.plans.version(id,entry.id,true);
      if (!res.ok) throw new Error();
      return res.json();
    };
    void Promise.all([other ? load(id,other) : current(), load(id,entry)]).then(([a,b]) => {
      if (active) { setPreview({a,b,version:entry.id,against:other?.id ?? 0}); setError(false); }
    }).catch(() => { if (active) { setPreview(null); setError(true); } });
    return () => { active = false; };
  }, [id,entry,other,pair]);
  const problem = error && <small role="alert">{t('文件可能已更改或无法读取，请刷新后重新比较。','File changed or unavailable. Refresh the comparison.')}</small>;
  if (!entry) return problem || null;
  const same = items.filter(v => v.path === entry.path);
  const pick = (a: number,b: number) => { setPreview(null); setPair([a,b]); };
  const label = (v: ResearchArtifact) => '#' + v.id + ' · ' + (v.source === 'manual' ? t('工作副本','Working copy') : v.source === 'restore' ? t('恢复','Restore') : t('生成','Generated')) + ' · ' + new Date(v.at).toLocaleString();
  return <div className="rs-artifacts">
    <strong><History size={14}/>{t('成果版本','Artifact versions')}</strong>
    <select aria-label={t('成果文件','Artifact')} value={entry.path} onChange={e => pick(items.find(v => v.path === e.target.value)!.id,0)}>
      {[...new Set(items.map(v => v.path))].map(path => <option key={path}>{path}</option>)}
    </select>
    <label>{t('查看版本','Selected version')}<select value={entry.id} onChange={e => pick(Number(e.target.value),0)}>
      {same.map(v => <option key={v.id} value={v.id}>{label(v)}</option>)}
    </select></label>
    {Object.entries(entry.inputs).map(([name,sha]) => <small key={name}>{name} · {sha.slice(0,10)}</small>)}
    <label>{t('比较基准','Compare against')}<select value={other?.id ?? 0} onChange={e => pick(entry.id,Number(e.target.value))}>
      <option value={0}>{t('当前文件','Working file')}</option>
      {same.filter(v => v.id !== entry.id).map(v => <option key={v.id} value={v.id}>{label(v)}</option>)}
    </select></label>
    {problem}
    {preview && (preview.a.sha === preview.b.sha ? <small>{t('内容相同','Identical')}</small> : <>
      <small>{preview.a.sha ? preview.a.sha.slice(0,10) + ' · ' + preview.a.size + ' B' : t('当前文件缺失','Missing file')} → {entry.sha.slice(0,10)} · {entry.size} B</small>
      {preview.a.text !== null && preview.b.text !== null
        ? <FileDiff a={preview.a.text} b={preview.b.text}/>
        : <small>{t('缺失文件、二进制或大文件仅显示摘要和大小。','Missing, binary or large files show digest and size only.')}</small>}
    </>)}
    <div className="rs-wb-step-actions">
      <button className="rs-wb-action-btn" onClick={() => pick(entry.id,other?.id ?? 0)}><RefreshCw size={13}/>{t('刷新','Refresh')}</button>
      <button className="rs-wb-action-btn" onClick={async () => {
        try {
          const res = await api.research.plans.version(id,entry.id);
          if (!res.ok) throw new Error();
          const link = document.createElement('a');
          link.href = URL.createObjectURL(await res.blob());
          link.download = entry.path.split('/').pop()!;
          link.click();
          setTimeout(() => URL.revokeObjectURL(link.href),30000);
        } catch { setError(true); }
      }}><Download size={13}/>{t('下载','Download')}</button>
      {!other && preview && preview.a.sha !== entry.sha && <button className="rs-wb-action-btn" disabled={controller.isRunningPlan} onClick={async () => {
        if (!window.confirm(t('先备份当前文件，再将所选版本恢复到原路径？','Save the current file and restore this version in place?') + '\n' + entry.path)) return;
        setPreview(null);
        if (!await controller.restoreVersion(entry.id, preview.a.sha)) setError(true);
        else pick(0,0);
      }}><RotateCcw size={13}/>{t('恢复到原路径','Restore in place')}</button>}
    </div>
  </div>;
}
