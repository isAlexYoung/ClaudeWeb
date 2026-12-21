import { useState } from 'react';
import { fireEvent, render, waitFor } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';

import { ResearchReportBridge } from '@/modules/research/components/ResearchReportBridge';
import type { ResearchWorkbenchTab } from '@/modules/research/components/ResearchWorkbenchInspector';
import { api } from '@/shared/api';

const insert = vi.hoisted(() => vi.fn());
vi.mock('@/modules/command-palette', () => ({ usePaletteOps: () => ({ insertComposerText: insert }) }));
vi.mock('@/shared/context/WorkspaceExperienceContext', () => ({ useWorkspaceExperience: () => ({ mode: 'research' }) }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ i18n: { language: 'zh-CN' } }) }));
vi.mock('@/shared/api', () => ({ api: { research: {
  linked: vi.fn(), read: vi.fn(), list: vi.fn(), save: vi.fn(), link: vi.fn(), startReport: vi.fn(),
} } }));

const item = {
  id: 'one', goal: '风速实验', revision: 3, template: 'report', phase: 'approval', language: 'zh', model: 'sonnet',
  outline: '实验方案 [S1.1]', sources: [{ id: 'S1', name: 'a.txt', version: 2, bytes: 6, series: [],
    passages: [{ at: 'p. 3', text: '原始记录' }] }], versions: [], events: [],
};

function Fixture({ id, sharedSteps }: { id: string; sharedSteps?: boolean }) {
  // Model tab selection owned by WorkspaceMain.
  const [tab, setTab] = useState<ResearchWorkbenchTab>('steps');
  return <>
    <button onClick={() => setTab('preview')}>预览</button>
    <button onClick={() => setTab('settings')}>设置</button>
    <button onClick={() => setTab('steps')}>统一步骤</button>
    <ResearchReportBridge sharedSteps={sharedSteps} sessionId={id} tab={tab} selectTab={setTab} templateId="literature-review">
      <div>原对话</div>
    </ResearchReportBridge>
  </>;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.research.linked).mockImplementation(async id => Response.json(
    id === 's1' ? { id: item.id, revision: item.revision } : { id: null, revision: null },
  ));
  vi.mocked(api.research.read).mockImplementation(async () => Response.json(item));
  vi.mocked(api.research.list).mockImplementation(async () => Response.json([]));
});

test('a linked outline survives visiting evidence, quoting into chat, and a revision conflict', async () => {
  vi.mocked(api.research.save).mockResolvedValue(Response.json({ error: 'conflict' }, { status: 409 }));
  const view = render(<Fixture id="s1" />);
  fireEvent.click(await view.findByText('待确认大纲'));
  fireEvent.click(view.getByText('编辑'));
  fireEvent.change(view.getByLabelText('编辑内容'), { target: { value: '草稿 [S1.1]' } });
  fireEvent.click(view.getByText('[S1.1]'));
  fireEvent.click(view.getByText('引用到对话草稿'));
  expect(insert).toHaveBeenCalledWith(expect.stringContaining('[S1.1] a.txt · v2 · p. 3\n> 原始记录'));
  expect(api.research.save).not.toHaveBeenCalled();
  fireEvent.click(view.getByText('预览'));
  fireEvent.click(view.getByText('确认并撰写'));
  await view.findByRole('alert');
  expect(api.research.save).toHaveBeenCalledWith('one', { action: 'approve', revision: 3, text: '草稿 [S1.1]', sessionId: 's1' });
  expect(view.getByDisplayValue('草稿 [S1.1]')).toBeTruthy();
  view.rerender(<Fixture id="s2" />);
  fireEvent.click(view.getByText('材料报告'));
  await view.findByText('新建报告');
  expect(view.queryByDisplayValue('草稿 [S1.1]')).toBeNull();
  expect(view.queryByText('风速实验')).toBeNull();
});

test('R-01 preserves an unpublished report and only enables saving after correcting a column statistic', async()=>{
  vi.mocked(api.research.read).mockImplementation(async()=>Response.json({...item,phase:'failed',step:'report',
    events:[{reason:'numbers',at:1}], pendingReport:'风速均值为 28 [S1.1]',
    sources:[{...item.sources[0],series:[{label:'风速',unit:'m/s',values:[2,4]}]}]}));
  const view=render(<Fixture id="s1"/>);
  fireEvent.click(await view.findByText('需要处理'));
  expect(view.getByRole('alert').textContent).toMatch(/28.*计算结果 3/);
  const save=view.getByText('另存新版本') as HTMLButtonElement;
  expect(save.disabled).toBe(true);
  fireEvent.change(view.getByLabelText('编辑内容'),{target:{value:'风速均值为 3 [S1.1]'}});
  expect(save.disabled).toBe(false);
  expect(api.research.save).not.toHaveBeenCalled();
});

test('new reports inherit the conversation template and only start on explicit submission', async () => {
  vi.mocked(api.research.startReport).mockResolvedValue(Response.json(item));
  const view = render(<Fixture id="new" />);
  fireEvent.click(view.getByText('材料报告'));
  fireEvent.click(await view.findByText('新建报告'));
  expect(view.getByText('文献综述').closest('button')?.getAttribute('aria-pressed')).toBe('true');
  fireEvent.change(view.getByPlaceholderText('你希望回答什么问题？'), { target: { value: '研究问题' } });
  fireEvent.change(view.container.querySelector('input[type=file]')!, {
    target: { files: [new File(['paper'], 'a.md'), new File(['second'], 'b.txt')] },
  });
  expect(api.research.startReport).not.toHaveBeenCalled();
  fireEvent.click(view.getByText('开始研究'));
  await waitFor(() => expect(api.research.startReport).toHaveBeenCalledWith('new', 'create',
    expect.objectContaining({ template: 'review', goal: '研究问题', files: expect.any(Array) })));
});

test('an existing project is explicitly linked, and detaching does not delete it', async () => {
  let linked = false;
  vi.mocked(api.research.list).mockImplementation(async () => Response.json([item]));
  vi.mocked(api.research.linked).mockImplementation(async () => Response.json(linked ? item : { id: null }));
  vi.mocked(api.research.link).mockImplementation(async (_, __, detach) => {
    linked = !detach;
    return Response.json(linked ? item : null);
  });
  const view = render(<Fixture id="s3" />);
  fireEvent.click(view.getByText('材料报告'));
  fireEvent.click(await view.findByText('风速实验'));
  await view.findByText('审核报告大纲');
  fireEvent.click(view.getByText('设置'));
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
  fireEvent.click(view.getByText('解除关联'));
  await view.findByText('新建报告');
  confirm.mockRestore();
  expect(api.research.link).toHaveBeenLastCalledWith('s3', 'one', true);
  expect(api.research.save).not.toHaveBeenCalled();
});

test('linked report and conversation share the step panel without auto-approving a draft', async () => {
  const view = render(<Fixture id="s1" sharedSteps />);
  const review = await view.findByRole('button',{name:/查看与处理材料报告/});
  fireEvent.click(review);
  expect(view.getByText('确认并撰写')).toBeTruthy();
  fireEvent.click(view.getByText(/报告进度/));
  expect(view.getByText('审核大纲').getAttribute('aria-current')).toBe('step');
  fireEvent.click(view.getByText('统一步骤'));
  expect(view.getByText('原对话')).toBeTruthy();
  fireEvent.click(view.getByText('对话任务'));
  expect(view.getByText('原对话')).toBeTruthy();
  expect(api.research.save).not.toHaveBeenCalled();
});
