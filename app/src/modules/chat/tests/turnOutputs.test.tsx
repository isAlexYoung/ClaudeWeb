import { fireEvent, render } from '@testing-library/react';
import { expect, test, vi } from 'vitest';

import { MarkdownWorkspaceContext } from '@/modules/chat/context/MarkdownWorkspaceContext';
import TurnOutputs from '@/modules/chat/transcript/TurnOutputs';
import type { ChatMessage } from '@/shared/types';

vi.mock('@/modules/interactive-preview', () => ({
  WorkspaceVisualPreview: ({ path }: { path: string }) => <div data-testid="visual">{path}</div>,
}));

const open = vi.hoisted(()=>vi.fn());
vi.mock('@/modules/command-palette',()=>({usePaletteOps:()=>({openFileInEditor:open})}));
vi.mock('react-i18next',()=>({useTranslation:()=>({t: (_key: string, {name}: {name: string}) => '打开 ' + name})}));

test('requested PDF and XLSX appear once each after the answer, without scripts or other turns',()=>{
  const messages: ChatMessage[] = [
    {timestamp:0,type:'assistant',isToolUse:true,toolName:'Write',toolInput:{file_path:'/project/clean.py'},toolResult:{content:'ok',isError:false}},
    {timestamp:1,type:'assistant',content:'[分析结果](results/report.pdf) [表格](results/data%20summary.xlsx)\n[OUTPUT] results/report.pdf\n[不在项目](../other.pdf)\n[外部](https://example.com/docs.pdf)'},
  ];
  const files = ['clean.py','results/report.pdf','results/data summary.xlsx'];
  const view = render(<TurnOutputs messages={messages} root="/project" request="请输出 PDF 和 Excel" files={new Set([...files,'last.pdf'])}/>);
  expect(view.getAllByRole('button')).toHaveLength(2);
  fireEvent.click(view.getByRole('button',{name:'打开 report.pdf'}));
  expect(open).toHaveBeenCalledWith('results/report.pdf',null);
  fireEvent.click(view.getByRole('button',{name:'打开 data summary.xlsx'}));
  expect(open).toHaveBeenCalledWith('results/data summary.xlsx',null);
});

test('script-created files resolve from the answer directory, excluding unsuccessful writes and missing files',()=>{
  const messages: ChatMessage[] = [
    {timestamp:2,type:'assistant',isToolUse:true,toolName:'Write',toolInput:{file_path:'failed.py'},toolResult:{isError:true,content:'failed'}},
    {timestamp:3,type:'assistant',content:'`failed.py`\n文件都在 `/project/run/`\n- `output/clean.csv`\n- `missing.xlsx`'},
  ];
  const view = render(<TurnOutputs messages={messages} files={new Set(['run/output/clean.csv','failed.py'])} root="/project"/>);
  expect(view.getByRole('button',{name:'打开 clean.csv'})).toBeTruthy();
  expect(view.queryByText('missing.xlsx')).toBeNull();
  expect(view.queryByText('failed.py')).toBeNull();
});

test('source data is excluded and the report precedes the generated workbook', () => {
  const messages: ChatMessage[] = [{ timestamp: 1, type: 'assistant',
    content: '输入数据：[原表](source.xlsx)\n[结果](results.xlsx) [报告](report.pdf)' }];
  const files = new Set(['source.xlsx','results.xlsx','report.pdf']);
  const view = render(<TurnOutputs messages={messages} files={files} request="输出 PDF 和 XLSX"/>);
  expect(view.queryByText('source.xlsx')).toBeNull();
  expect(view.getAllByRole('button')[0].textContent).toContain('report.pdf');
});

test('deduplicates script writes and gives Python a recognizable icon', () => {
  const write: ChatMessage = {timestamp: 1, type:'assistant', isToolUse:true, toolName:'Write',
    toolInput: JSON.stringify({file_path:'/p/a.py'}), toolResult: {content:'saved', isError:false}};
  const view = render(<TurnOutputs messages={[write, write]} files={new Set(['a.py'])} root="/p" />);
  const button = view.getByRole('button', {name:'打开 a.py'});
  expect(button.querySelector('g[fill="#3575a7"]')).toBeTruthy();
  expect(button.querySelector('g[fill="#ffc83d"]')).toBeTruthy();
});

test('reading and discussing a project file alone does not make it an output', () => {
  const messages: ChatMessage[] = [
    { timestamp: 1, type: 'assistant', isToolUse: true, toolName: 'Read', toolInput: { file_path: '/p/input.pdf' } },
    { timestamp: 2, type: 'assistant', content: '[Original](input.pdf)' },
  ];
  const view = render(<TurnOutputs messages={messages} files={new Set(['input.pdf'])} root="/p" />);
  expect(view.queryByRole('button')).toBeNull();
});

test('one HTML output with its own icon and a single preview below the file cards', () => {
  const messages: ChatMessage[] = [{ type: 'assistant', timestamp: 1, content: '[Example](index.html) [Again](index.html)' }];
  const view = render(<MarkdownWorkspaceContext.Provider value={{ projectId: 'p', manageOutputCards: true }}>
    <TurnOutputs messages={messages} files={new Set(['index.html'])} />
  </MarkdownWorkspaceContext.Provider>);
  const button = view.getByRole('button', { name: '打开 index.html' });
  expect(button.querySelector('path[fill="#ec602d"]')).toBeTruthy();
  const preview = view.getByTestId('visual');
  expect(preview.textContent).toBe('index.html');
  expect(button.compareDocumentPosition(preview) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});
