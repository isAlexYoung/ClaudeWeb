import { Document, Packer, Paragraph, HeadingLevel } from 'docx';

import { checkCitations } from '@/modules/research/services/workflow.service.js';
import { statistics } from '@/modules/research/services/materials.service.js';
import type { ResearchProject } from '@/shared/types.js';

/** Export the selected revision only. The evidence appendix is generated from its pinned passages. */
export async function exportReport(p: ResearchProject, index: number, format: string) {
  const v = p.versions[index];
  if (!v || !['md','docx'].includes(format)) throw new Error('missing');
  checkCitations(v.report,v.sources);
  const appendix = v.sources.flatMap(s => [
    `### ${s.id} · ${s.name} · v${s.version}`, `SHA-256 ${s.sha}`,
    ...s.series.map(c => JSON.stringify(statistics(c))),
    ...s.passages.flatMap((item,i) => {
      const key = `[${s.id}.${i+1}]`;
      return v.report.includes(key) ? [`${key} ${item.at}\n> ${item.text.replace(/\n/g,'\n> ')}`] : [];
    }),
  ]);
  const markdown = [v.report,p.language === 'zh' ? '## 证据与出处' : '## Evidence and sources', ...appendix].join('\n\n');
  if (format === 'md') return Buffer.from(markdown);
  const children = markdown.split('\n').map(line => new Paragraph({
    heading: line.startsWith('# ') ? HeadingLevel.HEADING_1 : line.startsWith('## ') ? HeadingLevel.HEADING_2 :
      line.startsWith('### ') ? HeadingLevel.HEADING_3 : undefined,
    text: line.replace(/^#{1,3} /,'').replace(/\*\*/g,''),
  }));
  return Packer.toBuffer(new Document({ sections: [{ children }] }));
}
