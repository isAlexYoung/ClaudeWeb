import { fireEvent, render, waitFor } from '@testing-library/react';
import { expect, test, vi } from 'vitest';

import { ArtifactHistory, FileDependencies, ImpactPreview } from '@/modules/research/components/ResearchArtifacts';
import type { ResearchPlanController } from '@/modules/research/hooks/useResearchPlan';
import { api } from '@/shared/api';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ i18n: { language: 'zh-CN' } }) }));
vi.mock('@/shared/api', () => ({ api: { research: { plans: { versions: vi.fn(), version: vi.fn() } } } }));

function fixture() {
  return {
    plan: {sessionId:'s',updatedAt:1,steps:[
      {id:'a',title:'实验',expectedOutputs:['analysis.md'],tracked:{inputs:{},outputs:{}}},
      {id:'b',title:'图表',expectedOutputs:['chart.svg'],stale:true,staleReason:'style.txt'},
    ]},
    configure:vi.fn(async()=>true),scanFiles:vi.fn(),runAffected:vi.fn(),restoreVersion:vi.fn(async()=>true),
  } as unknown as ResearchPlanController;
}

test('checks the working tree without starting a turn, previews affected files and supports editing dependencies',async()=>{
  const controller = fixture();
  const view = render(<>
    <ImpactPreview controller={controller}/>
    <FileDependencies controller={controller} step={controller.plan!.steps[1]}/>
  </>);
  expect(controller.scanFiles).toHaveBeenCalledTimes(1);
  expect(controller.runAffected).not.toHaveBeenCalled();
  expect(view.getByText(/style.txt → chart.svg/)).toBeTruthy();
  expect(view.queryByText(/analysis.md/)).toBeNull();
  fireEvent.click(view.getByText('仅重算受影响步骤'));
  await waitFor(()=>expect(controller.runAffected).toHaveBeenCalledTimes(1));
  fireEvent.click(view.getByText(/文件依赖/));
  fireEvent.click(view.getByLabelText('实验'));
  fireEvent.change(view.getByLabelText('输入文件'),{target:{value:'style.txt\n style.txt '}});
  fireEvent.click(view.getByText('保存依赖'));
  await waitFor(()=>expect(controller.configure).toHaveBeenCalledWith('b',[],['style.txt'],['chart.svg']));
});

test('restoration requires a reviewed working copy, explicit confirmation and the compared digest',async()=>{
  const controller = fixture();
  const v = {path:'analysis.md',id:2,inputs:{},sha:'stored',size:3,at:1000,source:'step'};
  vi.mocked(api.research.plans.versions).mockResolvedValue(Response.json([v,{...v,id:1,sha:'old'}]));
  vi.mocked(api.research.plans.version).mockImplementation(async (_s,id,current)=>current
    ? Response.json({text:'now',sha:'reviewed',size:3}) : new Response(id===1?'old':'new'));
  const confirm = vi.spyOn(window,'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
  try {
    const view = render(<ArtifactHistory controller={controller}/>);
    const restore = await view.findByText('恢复到原路径');
    expect(view.container.querySelector('del')?.textContent).toContain('now');
    expect(view.container.querySelector('ins')?.textContent).toContain('new');
    fireEvent.click(restore);
    expect(controller.restoreVersion).not.toHaveBeenCalled();
    fireEvent.change(view.getByLabelText('比较基准'),{target:{value:'1'}});
    await waitFor(()=>expect(view.container.querySelector('del')?.textContent).toContain('old'));
    expect(view.queryByText('恢复到原路径')).toBeNull();
    fireEvent.change(view.getByLabelText('比较基准'),{target:{value:'0'}});
    fireEvent.click(await view.findByText('恢复到原路径'));
    await waitFor(()=>expect(controller.restoreVersion).toHaveBeenCalledWith(2,'reviewed'));
  } finally { confirm.mockRestore(); }
});
