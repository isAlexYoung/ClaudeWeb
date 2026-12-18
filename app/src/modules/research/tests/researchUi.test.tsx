import assert from 'node:assert/strict';

import { fireEvent, render } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

import { i18n } from '@/modules/i18n';
import {
  extractSessionSteps,
  ResearchComposerTopBar,
  ResearchHomeTemplates,
  ResearchLibraryPage,
} from '@/modules/research';
import { WorkspaceExperienceProvider, useWorkspaceExperience } from '@/shared/context/WorkspaceExperienceContext';
import { resetUserPreferences } from '@/shared/userSettings';
import type { ChatMessage, Project } from '@/shared/types';

beforeAll(async () => {
  await i18n.changeLanguage('zh-CN');
});

beforeEach(() => {
  resetUserPreferences();
  localStorage.clear();
});

describe('extractSessionSteps', () => {
  test('extracts the latest TodoWrite snapshot with statuses', () => {
    const messages: ChatMessage[] = [
      {
        type: 'assistant',
        isToolUse: true,
        toolName: 'TodoWrite',
        toolInput: JSON.stringify({
          todos: [
            { id: '1', content: '下载并审计数据', status: 'completed' },
            { id: '2', content: '清洗特征', activeForm: '正在清洗特征', status: 'in_progress' },
          ],
        }),
        timestamp: new Date(),
      },
      {
        type: 'assistant',
        isToolUse: true,
        toolName: 'TodoWrite',
        toolInput: {
          todos: [
            { id: '1', content: '下载并审计数据', status: 'completed' },
            { id: '2', content: '清洗特征', status: 'completed' },
            { id: '3', content: '撰写报告', status: 'pending' },
          ],
        },
        timestamp: new Date(),
      },
    ];

    const steps = extractSessionSteps(messages);
    assert.deepEqual(steps, [
      { id: '1', content: '下载并审计数据', activeForm: undefined, status: 'completed' },
      { id: '2', content: '清洗特征', activeForm: undefined, status: 'completed' },
      { id: '3', content: '撰写报告', activeForm: undefined, status: 'pending' },
    ]);
  });

  test('supports incremental TaskCreate and TaskUpdate tool calls', () => {
    const messages: ChatMessage[] = [
      {
        type: 'assistant',
        isToolUse: true,
        toolName: 'TaskCreate',
        toolInput: { subject: '检索文献' },
        toolResult: { content: 'Created task #1' },
        timestamp: new Date(),
      },
      {
        type: 'assistant',
        isToolUse: true,
        toolName: 'TaskCreate',
        toolInput: { subject: '生成对比表' },
        toolResult: { content: 'Created task #2' },
        timestamp: new Date(),
      },
      {
        type: 'assistant',
        isToolUse: true,
        toolName: 'TaskUpdate',
        toolInput: { taskId: '1', status: 'completed' },
        timestamp: new Date(),
      },
      {
        type: 'assistant',
        isToolUse: true,
        toolName: 'TaskUpdate',
        toolInput: { taskId: '2', status: 'in_progress' },
        timestamp: new Date(),
      },
    ];

    const steps = extractSessionSteps(messages);
    assert.deepEqual(steps, [
      { id: '1', content: '检索文献', activeForm: undefined, status: 'completed' },
      { id: '2', content: '生成对比表', activeForm: undefined, status: 'in_progress' },
    ]);
  });
});

describe('ResearchComposerTopBar', () => {
  const project = {
    projectId: 'p-1',
    displayName: 'ROBOT',
    fullPath: '/home/claudeweb/ROBOT',
    path: '/home/claudeweb/ROBOT',
  } as unknown as Project;

  test('hides Steps on New research home and shows project picker + web search toggle', () => {
    const onToggleWebSearch = vi.fn();
    const view = render(
      <ResearchComposerTopBar
        isHome
        projectPicker={<button type="button">选择项目</button>}
        selectedProject={project}
        webSearchEnabled
        onToggleWebSearch={onToggleWebSearch}
        messages={[]}
        isProcessing={false}
      />,
    );

    assert.ok(view.getByRole('button', { name: '选择项目' }));
    const webToggle = view.getByRole('switch', { name: '联网搜索' });
    assert.equal(webToggle.getAttribute('aria-checked'), 'true');
    assert.equal(view.queryByRole('button', { name: /步骤/ }), null);

    fireEvent.click(webToggle);
    assert.deepEqual(onToggleWebSearch.mock.calls, [[false]]);
  });

  test('shows live Steps summary and popover during an active research conversation', () => {
    const messages: ChatMessage[] = [
      {
        type: 'assistant',
        isToolUse: true,
        toolName: 'TodoWrite',
        toolInput: {
          todos: [
            { id: '1', content: '下载并审计 UCI 数据', status: 'completed' },
            { id: '2', content: '撰写 PDF 报告', status: 'completed' },
          ],
        },
        timestamp: new Date(),
      },
    ];

    const view = render(
      <ResearchComposerTopBar
        isHome={false}
        projectPicker={<button type="button">选择项目</button>}
        selectedProject={project}
        webSearchEnabled={false}
        onToggleWebSearch={() => {}}
        messages={messages}
        isProcessing={false}
      />,
    );

    assert.equal(view.queryByRole('button', { name: '选择项目' }), null);
    assert.ok(view.getByText('ROBOT'));
    const stepsButton = view.getByRole('button', { name: /全部步骤已完成/ });
    assert.ok(stepsButton.textContent?.includes('2/2'));

    fireEvent.click(stepsButton);
    const dialog = view.getByRole('dialog', { name: '步骤' });
    assert.ok(dialog.textContent?.includes('下载并审计 UCI 数据'));
    assert.ok(dialog.textContent?.includes('撰写 PDF 报告'));
  });
});

describe('ResearchHomeTemplates and ResearchLibraryPage', () => {
  test('home bento cards trigger template selection and library navigation', () => {
    const onSelectTemplate = vi.fn();
    const onOpenLibrary = vi.fn();
    const view = render(
      <ResearchHomeTemplates onSelectTemplate={onSelectTemplate} onOpenLibrary={onOpenLibrary} />,
    );

    fireEvent.click(view.getByRole('button', { name: /文献综述/ }));
    expect(onSelectTemplate).toHaveBeenCalledTimes(1);
    expect(onSelectTemplate.mock.calls[0][0].id).toBe('literature-review');

    fireEvent.click(view.getByRole('button', { name: /在库中查看全部模版/ }));
    expect(onOpenLibrary).toHaveBeenCalledTimes(1);
  });

  test('library page filters templates and opens a new research draft when selected', () => {
    function ExperienceProbe() {
      const exp = useWorkspaceExperience();
      return (
        <div data-testid="probe" data-mode={exp.mode} data-home={String(exp.home)} data-web={String(exp.researchWebSearch)}>
          {exp.homeDraft ?? ''}
        </div>
      );
    }

    const view = render(
      <WorkspaceExperienceProvider>
        <ResearchLibraryPage menuButton={null} />
        <ExperienceProbe />
      </WorkspaceExperienceProvider>,
    );

    fireEvent.click(view.getByRole('tab', { name: '数据与实验' }));
    assert.ok(view.getByRole('button', { name: /数据分析与可视化/ }));
    assert.equal(view.queryByRole('button', { name: /文献综述/ }), null);

    fireEvent.click(view.getByRole('button', { name: /数据分析与可视化/ }));
    const probe = view.getByTestId('probe');
    assert.equal(probe.getAttribute('data-mode'), 'research');
    assert.equal(probe.getAttribute('data-home'), 'true');
    assert.equal(probe.getAttribute('data-web'), 'false');
    assert.ok(probe.textContent?.includes('数据分析') || probe.textContent?.includes('数据文件'));
  });
});
