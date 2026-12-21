import { useRef, useState, type ReactNode } from 'react';
import { ChevronLeft, FileInput, FileText, Link2, ListChecks, Plus } from 'lucide-react';

import { ProjectDesk } from '@/modules/research/components/ProjectDesk';
import { NewProject } from '@/modules/research/components/ResearchPage';
import type { ResearchWorkbenchTab } from '@/modules/research/components/ResearchWorkbenchInspector';
import { ResearchProvider, useResearch } from '@/modules/research/context/ResearchContext';
import { useResearchLanguage, useResearchMessage } from '@/modules/research/hooks/useResearchLanguage';

type ReportProps = {
  tab: ResearchWorkbenchTab;
  selectTab: (tab: ResearchWorkbenchTab) => void;
  templateId?: string | null;
  sharedSteps?: boolean;
  navigation?: ReactNode;
  children: ReactNode;
};

/** The Research workbench binds reports only after the conversation has a durable id. */
export function ResearchReportBridge({ sessionId, ...props }: ReportProps & { sessionId?: string | null }) {
  const t = useResearchLanguage();
  // In a new conversation the report switch explains when linking becomes available.
  const [showHint, setShowHint] = useState(false);
  if (sessionId) return <SessionReports key={sessionId} sessionId={sessionId} {...props} />;
  return <>
    <div className="rs-report-switch">
      <button type="button" aria-pressed={!showHint} onClick={() => setShowHint(false)}>
        <ListChecks size={15} />{t('对话任务', 'Conversation')}
      </button>
      <button type="button" aria-pressed={showHint} onClick={() => setShowHint(true)}>
        <FileText size={15} />{t('材料报告', 'Source report')}
      </button>
    </div>
    {showHint ? <p className="rs-wb-empty" role="status">{t(
      '先发送第一条研究消息，再到这里新建、关联或导入材料报告。',
      'Send your first research message to create, link or import a source report here.',
    )}</p> : <>{props.navigation}{props.children}</>}
  </>;
}

function SessionReports({ sessionId, ...props }: ReportProps & { sessionId: string }) {
  // Switching back to the conversation keeps pending report inputs and edits mounted.
  const [showReport, setShowReport] = useState(false);
  return (
    <ResearchProvider sessionId={sessionId} browsing={showReport}>
      <ReportPanel {...props} visible={showReport} setVisible={setShowReport} />
    </ResearchProvider>
  );
}

function ReportPanel({ sharedSteps, tab, selectTab, templateId, children, navigation, visible, setVisible }: ReportProps & {
  visible: boolean;
  setVisible: (value: boolean) => void;
}) {
  const t = useResearchLanguage();
  const msg = useResearchMessage();
  const { list, project, screen, busy, restoring, error, stale, link, reload, create, home, importFile, warn } = useResearch();
  const picker = useRef<HTMLInputElement>(null);
  const kind = templateId === 'literature-review' ? 'review' : templateId === 'data-analysis' ? 'analysis' : 'report';
  const unified = sharedSteps && tab === 'steps' && !!project;
  const status = project ? msg(project.phase === 'running' ? project.step : project.phase) : '';
  const showProject = () => selectTab('preview');
  return (
    <>
      <div className="rs-report-switch">
        <button type="button" aria-pressed={!visible} onClick={() => setVisible(false)}>
          <ListChecks size={15} />{t('对话任务', 'Conversation')}
        </button>
        <button type="button" aria-pressed={visible} title={project?.goal}
          onClick={() => { setVisible(true); if (!visible) showProject(); }}>
          <FileText size={15} />{t('材料报告', 'Source report')}
          {project && <span role="status">{status}</span>}
          {!project && !restoring && <Plus size={13} />}
        </button>
      </div>
      {(!visible || project) && navigation}
      {unified && <button className="rs-wb-action-btn rs-review-link" onClick={()=>{setVisible(true);showProject();}}>
        <FileText size={14}/>{status} · {t('查看与处理材料报告','Review source report')}
      </button>}
      {(!visible || unified) && children}
      <section className="rs rs-report-panel" hidden={!visible || unified} role="tabpanel" aria-label={t('材料报告', 'Source report')}
        data-own-file-drop={visible && screen === 'new' && !project}>
        {error && <button className="rs-warning" role="alert" onClick={() => warn('')}>{msg(error)} ×</button>}
        {(stale || (restoring && error)) && (
          <button className="rs-warning" onClick={reload}>
            {t('重新加载会话关联和最新版本（将替换未保存内容）', 'Reload linked report and replace unsaved changes')}
          </button>
        )}
        {restoring ? <p className="rs-wb-empty">{t('正在读取关联…', 'Loading linked report…')}</p>
          : project ? (
            <ProjectDesk key={project.id} project={project} workbench={{ tab, selectTab }} />
          ) : screen === 'new' ? (
            <div className="rs-scroll">
              <button className="rs-link rs-report-back" disabled={busy} onClick={home}><ChevronLeft size={14} />{t('返回', 'Back')}</button>
              <NewProject onCreated={showProject} />
            </div>
          ) : (
            <div className="rs-wb-body rs-report-library">
              <h3>{t('从材料生成报告', 'Build a report from sources')}</h3>
              <small>{t('为本次对话关联一份报告。单独选择材料，审核大纲后再生成正文。不会自动读取聊天附件。', 'Link a report to this conversation. Select sources separately and approve the outline before drafting. Chat attachments are not included automatically.')}</small>
              <div className="rs-row">
                <button className="rs-btn primary" disabled={busy} onClick={() => create(kind)}>
                  <Plus size={15} />{t('新建报告', 'New report')}
                </button>
                <button className="rs-btn" disabled={busy} onClick={() => picker.current?.click()}>
                  <FileInput size={15} />{t('导入备份或快照', 'Import backup or snapshot')}
                </button>
                <input ref={picker} type="file" accept=".json,.cwresearch" hidden onChange={async e => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (!file) return;
                  try {
                    const result = await importFile(file);
                    if (result==='report') showProject();
                    if (result==='plan') { setVisible(false); selectTab('history'); }
                  } catch { warn('invalid'); }
                }} />
              </div>
              {list.length > 0 && <h3>{t('关联已有报告', 'Link an existing report')}</h3>}
              {list.map(item => (
                <button className="rs-report-item" key={item.id} disabled={busy} onClick={async () => {
                  if (await link(item.id)) showProject();
                }}>
                  <span>{item.goal}<small>{msg(item.phase)} · {new Date(item.updated).toLocaleString()}</small></span>
                  <Link2 size={16} />
                </button>
              ))}
            </div>
          )}
      </section>
    </>
  );
}
