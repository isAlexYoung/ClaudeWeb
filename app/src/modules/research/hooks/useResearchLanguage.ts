import { useTranslation } from 'react-i18next';

/** Localized labels for the research workspace and its compact sidebar entry. */
export function useResearchLanguage() {
  const { i18n } = useTranslation();
  const zh = (i18n?.resolvedLanguage || i18n?.language || 'en').startsWith('zh');
  return (chinese: string, english: string) => zh ? chinese : english;
}

const messages: Record<string, [string,string]> = {
  screened:['筛选已保存，请手动重新拟定大纲','Screening saved. Rebuild the outline when ready.'],
  attached:['已补回原件','Original attached'],mismatch:['文件摘要或备份校验不匹配','File digest or backup checksum mismatch'],
  need_session:['请在未绑定报告且没有步骤计划的新研究对话里导入','Import in a new research conversation without a plan or report'],
  invalid_docx:['无法读取 DOCX，请检查文件格式或另存为文本','Invalid DOCX. Check the file or save as text.'],
  search_limit:['检索过于频繁，请稍后再试','Search rate limited. Try again later.'],
  search_offline:['Crossref 暂不可用，可继续使用本地文献','Crossref is unavailable. Local sources still work.'],
  units: ['待补充单位','Units needed'], queued: ['排队中','Queued'], running: ['执行中','Running'],
  approval: ['待确认大纲','Review outline'], paused: ['已暂停','Paused'], failed: ['需要处理','Action required'],
  complete: ['已完成','Complete'], indexed: ['已建立材料索引','Materials indexed'], units_saved: ['已记录单位','Units recorded'],
  outline: ['正在拟定大纲','Drafting outline'], outlined: ['大纲已生成','Outline ready'], approved: ['大纲已批准','Outline approved'],
  report: ['正在撰写报告','Writing report'], verified: ['报告已生成，引用位置已核对','Report ready, citation anchors checked'],
  imported: ['已导入材料快照，请核对后继续','Snapshot imported. Review before resuming.'],
  interrupted: ['服务中断，上次调用结果未知，请核实后重试','Interrupted. Verify the previous call before retrying.'],
  stopped: ['已请求停止','Stop requested'], retry: ['已重新排队','Requeued'], add: ['已添加资料','Source added'],
  replace: ['已替换材料，保留其余索引与历史报告','Source replaced. Other indexes and previous reports retained.'],
  revise: ['已提交返修','Revision requested'], replan: ['已提交大纲修改意见','Outline changes requested'],
  restored: ['已恢复为新版本','Restored as a new version'], edited: ['已保存修改','Edits saved'], color: ['已更改图表颜色','Chart recolored'],
  invalid_xlsx: ['请使用单工作表、无公式的 XLSX，或导出为 CSV','Use a single-sheet XLSX with literal values or export to CSV'],
  invalid_csv: ['请检查 CSV 表头和列数，最多 30 列、1000 行数据','Check CSV headers and columns. Limit 30 columns and 1,000 data rows.'],
  no_numbers: ['CSV 需要至少一列数值','CSV needs a numeric column'], need_csv: ['数据分析需要一份 CSV 或 XLSX','Analysis requires CSV or XLSX'],
  more_sources: ['综述请添加至少两份材料','Add at least two sources for a review'], duplicate: ['材料内容重复','Duplicate material'],
  empty: ['没有提取到文字，扫描件请先做 OCR','No text extracted. Run OCR first for scans.'],
  pdf_error: ['PDF 无法读取，请检查加密、大小或损坏情况','Check PDF encryption, size or corruption.'],
  poppler_missing: ['服务器缺少 poppler-utils，可先上传文本','Install poppler-utils on the server or upload text.'],
  too_long: ['材料过长，请拆分或节选后再上传','Materials too long. Split or excerpt before uploading.'],
  encoding: ['文本请使用 UTF-8 编码','Use UTF-8 text'], format: ['不支持的文件类型','Unsupported file type'],
  file_size: ['每份材料应为非空文件，最大 6 MB，合计不超过 32 MB','Each file must be nonempty and at most 6 MB, 32 MB total'],
  conflict: ['另一窗口已更新项目。已保留编辑内容，请核对最新版本。','Changed elsewhere. Compare the latest version with your edits.'],
  missing: ['项目或版本不存在','Project or revision not found'], storage: ['存储失败，请检查服务器空间','Storage failed. Check server space.'],
  capacity: ['项目、版本或存储空间已达上限，请导出归档','Project, version or storage limit reached. Export an archive.'],
  citations: ['引用校验未通过。每份材料需至少一个有效标记，如 [S1.1]。','Use at least one valid marker per source, e.g. [S1.1].'],
  numbers: ['统计值与数据不符，请核对后再保存','Check conflicting statistics before saving'],
  quota: ['模型额度不足或请求受限','Model quota or rate limit reached'], login: ['请检查 Claude 登录授权','Check Claude sign-in'],
  model_error: ['模型调用失败，请检查账号、模型和网络','Check model, account and connectivity.'],
  timeout: ['调用超时','Call timed out'], output_limit: ['输出过长，请缩小范围','Output too long. Narrow the scope.'],
  invalid: ['请检查输入、材料数量或项目格式','Check input, file count or archive format'],
  network: ['请求失败，请检查网络后重试','Request failed. Check the connection.'],
};

/** Localize server event and error codes without displaying raw provider errors. */
export function useResearchMessage() {
  const t = useResearchLanguage();
  return (code: string) => t(...(messages[code] ?? messages.network));
}
