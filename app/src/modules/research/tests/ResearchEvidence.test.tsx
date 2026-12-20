import { fireEvent, render, waitFor } from '@testing-library/react';
import { expect, test, vi } from 'vitest';

import { CitationChecks, LiteratureSearch, ReviewMatrix } from '@/modules/research/components/ResearchEvidence';
import { BackupExport } from '@/modules/research/components/ResearchBackup';
import { api } from '@/shared/api';

const save = vi.hoisted(()=>vi.fn());
vi.mock('react-i18next',()=>({useTranslation:()=>({i18n:{language:'zh-CN'}})}));
vi.mock('@/modules/research/context/ResearchContext',()=>({useResearch:()=>({save})}));
vi.mock('@/shared/api',()=>({api:{research:{search:vi.fn(),backup:vi.fn()}}}));

const sources = [{id:'S1',version:1,name:'papers.ris',sha:'abc',bytes:30,series:[],passages:[
  {at:'RIS #1',text:'TY  - JOUR\nTI  - First study\nPY  - 2020\nDO  - 10.1234/a'},
  {at:'RIS #2',text:'TY  - JOUR\nTI  - Second study\nPY  - 2023\nDO  - 10.1234/a'},
]}];

test('Crossref requires an explicit click and selection before a record is added',async()=>{
  vi.mocked(api.research.search).mockResolvedValue(Response.json([{
    title:'Ocean circulation',authors:['A. Author'],doi:'10.1234/demo',year:2020,journal:'Journal',
    query:'ocean',retrieved:'2026-01-04T00:00:00Z',
  }]));
  const add = vi.fn();
  const view = render(<LiteratureSearch add={add}/>);
  fireEvent.click(view.getByText(/联网检索文献/));
  fireEvent.change(view.getByLabelText('检索词'),{target:{value:' ocean '}});
  expect(api.research.search).not.toHaveBeenCalled();
  fireEvent.click(view.getByText('联网检索'));
  await view.findByText('Ocean circulation');
  expect(api.research.search).toHaveBeenCalledWith('ocean');
  expect(add).not.toHaveBeenCalled();
  fireEvent.click(view.getByText('添加题录'));
  expect(add.mock.calls[0][0].name).toMatch(/\.ris$/);
});

test('saving one source refreshes its decisions but preserves other drafts and the local filter',()=>{
  const second={...sources[0],id:'S2',sha:'def'};
  const props={cite:vi.fn(),locked:false,download:vi.fn()};
  const view=render(<ReviewMatrix sources={[...sources,second]} {...props}/>);
  fireEvent.click(view.getByText(/文献矩阵 ·/));
  fireEvent.change(view.getByPlaceholderText(/在本地筛选/),{target:{value:'study'}});
  fireEvent.change(view.getByLabelText('S2.1'),{target:{value:'exclude'}});
  view.rerender(<ReviewMatrix sources={[{...sources[0],screening:[{passage:1,decision:'include',note:''}]},second]} {...props}/>);
  expect((view.getByLabelText('S1.1') as HTMLSelectElement).value).toBe('include');
  expect((view.getByLabelText('S2.1') as HTMLSelectElement).value).toBe('exclude');
  expect(view.getByDisplayValue('study')).toBeTruthy();
});

test('screening, duplicate review and citation jumps refer to specific passages',()=>{
  const cite=vi.fn();
  const view = render(<>
    <ReviewMatrix sources={sources} cite={cite} locked={false} download={vi.fn()}/>
    <CitationChecks text="10.1234/b [S1.1] [S1.5]" sources={sources} cite={cite}/>
  </>);
  fireEvent.click(view.getByText(/文献矩阵 ·/));
  expect(view.getByText(/可能重复/)).toBeTruthy();
  fireEvent.change(view.getByLabelText('S1.2'),{target:{value:'exclude'}});
  fireEvent.click(view.getByText(/保存筛选/));
  expect(save).toHaveBeenCalledWith({action:'screen',index:0,screening:[
    {passage:1,decision:'pending',note:''},{passage:2,decision:'exclude',note:''},
  ]});
  fireEvent.click(view.getByText(/引用核验/));
  expect(view.getByText(/无效标记/)).toBeTruthy();
  expect(view.getByText(/10.1234\/b/)).toBeTruthy();
  fireEvent.click(view.getByText('S1.1 · RIS #1'));
  expect(cite).toHaveBeenCalledWith('S1.1');
});

test('combined backup sends only the selected report and current session IDs',async()=>{
  vi.mocked(api.research.backup).mockResolvedValue(Response.json({error:'conflict'},{status:409}));
  const view = render(<BackupExport id="report" session="current" disabled={false}/>);
  fireEvent.click(view.getByText('导出项目备份'));
  await waitFor(()=>expect(view.getByRole('alert').textContent).toMatch(/停止运行/));
  expect(api.research.backup).toHaveBeenCalledWith('report','current');
});
