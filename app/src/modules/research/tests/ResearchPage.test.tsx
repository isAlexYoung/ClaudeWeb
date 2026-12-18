import assert from 'node:assert/strict';

import { fireEvent, render, waitFor } from '@testing-library/react';
import { test, vi } from 'vitest';

import { ResearchPage, ResearchProvider } from '@/modules/research';
import { api } from '@/shared/api';

vi.mock('@/shared/context/WorkspaceExperienceContext', () => ({useWorkspaceExperience: () => ({researchOpen:true})}));
vi.mock('react-i18next', () => ({useTranslation: () => ({i18n:{language:'zh-CN'}})}));
vi.mock('@/shared/api', () => ({api:{research:{list:vi.fn(),read:vi.fn(),save:vi.fn()}}}));

test('研究 opens indexed evidence and submits the edited outline with its original revision', async () => {
  const item = { id:'a',goal:'风速实验',revision:3,template:'report',phase:'approval',language:'zh',model:'sonnet' };
  vi.mocked(api.research.list).mockImplementation(async () => Response.json([item]));
  vi.mocked(api.research.read).mockResolvedValue(Response.json({ ...item,
    outline:'实验方案 [S1.1]',sources:[{ id:'S1',name:'a.txt',sha:'abc',bytes:6,series:[],
      passages:[{ at:'p. 3',text:'原始记录' }] }],versions:[],events:[],
  }));
  vi.mocked(api.research.save).mockResolvedValue(Response.json({error:'conflict'},{status:409}));
  const view = render(<ResearchProvider><ResearchPage menuButton={null}/></ResearchProvider>);
  fireEvent.click(await view.findByText(item.goal));
  fireEvent.click(await view.findByText('[S1.1]'));
  assert.ok(view.getByText('原始记录'));
  fireEvent.click(view.getByText('编辑'));
  fireEvent.change(view.getByLabelText('编辑内容'),{target:{value:'新版 [S1.1]'}});
  fireEvent.click(view.getByText('确认并撰写'));
  await waitFor(() => assert.match(view.getByRole('alert').textContent ?? '',/已保留编辑/));
  assert.deepEqual(vi.mocked(api.research.save).mock.calls[0],['a',{action:'approve',text:'新版 [S1.1]',revision:3}]);
  assert.ok(view.getByDisplayValue('新版 [S1.1]'));
});
