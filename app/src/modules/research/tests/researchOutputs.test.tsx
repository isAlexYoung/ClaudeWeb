import { fireEvent, render } from '@testing-library/react';
import { expect, test, vi } from 'vitest';

import { ResearchOutputs } from '@/modules/research/components/ResearchOutputs';
import { extractDeliverableFiles } from '@/modules/research/utils/sessionSteps';
import type { ChatMessage } from '@/shared/types';

const open = vi.hoisted(()=>vi.fn());
vi.mock('@/modules/command-palette',()=>({usePaletteOps:()=>({openFileInEditor:open})}));
vi.mock('react-i18next',()=>({useTranslation:()=>({i18n:{language:'zh'}})}));

test('requested PDF and XLSX appear once each after the answer, without scripts or other turns',()=>{
  const messages: ChatMessage[] = [
    {timestamp:0,type:'assistant',isToolUse:true,toolName:'Write',toolInput:{file_path:'/project/clean.py'}},
    {timestamp:1,type:'assistant',content:'[分析结果](results/report.pdf) [表格](results/data%20summary.xlsx)\n[OUTPUT] results/report.pdf\n[不在项目](../other.pdf)\n[外部](https://example.com/docs.pdf)'},
  ];
  const files = extractDeliverableFiles(messages,'/project');
  expect(files).toEqual(['clean.py','results/report.pdf','results/data summary.xlsx']);
  const view = render(<ResearchOutputs messages={messages} root="/project" request="请输出 PDF 和 Excel" files={[...files,'last.pdf']}/>);
  expect(view.getAllByRole('button')).toHaveLength(2);
  fireEvent.click(view.getByRole('button',{name:'打开 report.pdf'}));
  expect(open).toHaveBeenCalledWith('results/report.pdf',null);
  fireEvent.click(view.getByRole('button',{name:'打开 data summary.xlsx'}));
  expect(open).toHaveBeenCalledWith('results/data summary.xlsx',null);
});

test('script-created files resolve from the answer directory, excluding unsuccessful writes and missing files',()=>{
  const messages: ChatMessage[] = [
    {timestamp:2,type:'assistant',isToolUse:true,toolName:'Write',toolInput:{file_path:'failed.py'},toolResult:{isError:true,content:'failed'}},
    {timestamp:3,type:'assistant',content:'文件都在 `/project/run/`\n- `output/clean.csv`\n- `missing.xlsx`'},
  ];
  expect(extractDeliverableFiles(messages,'/project')).not.toContain('failed.py');
  const view = render(<ResearchOutputs messages={messages} files={['run/output/clean.csv']} root="/project"/>);
  expect(view.getByRole('button',{name:'打开 clean.csv'})).toBeTruthy();
  expect(view.queryByText('missing.xlsx')).toBeNull();
});

test('source data is excluded and the report precedes the generated workbook', () => {
  const messages: ChatMessage[] = [{ timestamp: 1, type: 'assistant',
    content: '输入数据：[原表](source.xlsx)\n[结果](results.xlsx) [报告](report.pdf)' }];
  const files = extractDeliverableFiles(messages);
  expect(files).toEqual(['results.xlsx', 'report.pdf']);
  const view = render(<ResearchOutputs messages={messages} files={files} request="输出 PDF 和 XLSX"/>);
  expect(view.getAllByRole('button')[0].textContent).toContain('report.pdf');
});
