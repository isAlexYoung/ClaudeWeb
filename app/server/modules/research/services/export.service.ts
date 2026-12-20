import { Document, Packer, Paragraph, HeadingLevel } from 'docx';

import { checkCitations } from '@/modules/research/services/workflow.service.js';
import type { ResearchProject } from '@/shared/types.js';

import { citationAudit, describeSeries } from '../../../../shared/research-analysis.js';

/** Export the selected revision only. The evidence appendix is generated from its pinned passages. */
export async function exportReport(p: ResearchProject, index: number, format: string) {
  const v = p.versions[index];
  if (!v || !['md','docx'].includes(format)) throw new Error('missing');
  checkCitations(v.report,v.sources);
  const audit = citationAudit(v.report,v.sources);
  const checks = p.language === 'zh'
    ? `已定位引用 ${audit.cited.length} 个，未匹配同一行来源的 DOI ${audit.unmatched.length} 个。引用是否支持结论仍需人工核对。`
    : `${audit.cited.length} references located. ${audit.unmatched.length} DOIs lack a matching source on the same line. Review whether the evidence supports each claim.`;
  const appendix = v.sources.flatMap(s => [
    `### ${s.id} · ${s.name} · v${s.version}`, `SHA-256 ${s.sha}`,
    ...s.series.map(c => JSON.stringify(describeSeries(c))),
    ...s.passages.flatMap((item,i) => {
      const key = `[${s.id}.${i+1}]`;
      return v.report.includes(key) ? [`${key} ${item.at}\n> ${item.text.replace(/\n/g,'\n> ')}`] : [];
    }),
  ]);
  const markdown = [v.report,p.language === 'zh' ? '## 证据与出处' : '## Evidence and sources',
    checks, ...audit.unmatched.map(doi => 'DOI · '+doi), ...appendix].join('\n\n');
  if (format === 'md') return Buffer.from(markdown);
  const children = markdown.split('\n').map(line => new Paragraph({
    heading: line.startsWith('# ') ? HeadingLevel.HEADING_1 : line.startsWith('## ') ? HeadingLevel.HEADING_2 :
      line.startsWith('### ') ? HeadingLevel.HEADING_3 : undefined,
    text: line.replace(/^#{1,3} /,'').replace(/\*\*/g,''),
  }));
  return Packer.toBuffer(new Document({ sections: [{ children }] }));
}
