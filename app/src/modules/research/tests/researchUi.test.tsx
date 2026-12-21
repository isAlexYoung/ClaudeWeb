import assert from 'node:assert/strict';

import { fireEvent, render } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

import { i18n } from '@/modules/i18n';
import {
  classifyTurnOutcome,
  extractDeliverableFiles,
  extractSessionSteps,
  mergePlanAndLiveSteps,
  ResearchComposerTopBar,
  ResearchHomeTemplates,
  ResearchLibraryPage,
  ResearchWorkbenchInspector,
  type ResearchPlanController,
} from '@/modules/research';
import { api } from '@/shared/api';
import { WorkspaceExperienceProvider, useWorkspaceExperience } from '@/shared/context/WorkspaceExperienceContext';
import { resetUserPreferences } from '@/shared/userSettings';
import type { ChatMessage, Project, ResearchPlan } from '@/shared/types';

beforeAll(async () => {
  await i18n.changeLanguage('zh-CN');
});

beforeEach(() => {
  resetUserPreferences();
  localStorage.clear();
});

describe('extractSessionSteps and turn analysis', () => {
  test('extracts the latest TodoWrite snapshot with statuses and timestamps', () => {
    const t1 = 1_700_000_000_000;
    const t2 = 1_700_000_045_000;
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
        timestamp: t1,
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
        timestamp: t2,
      },
    ];

    const steps = extractSessionSteps(messages);
    assert.deepEqual(
      steps.map(({ id, content, activeForm, status }) => ({ id, content, activeForm, status })),
      [
        { id: '1', content: '下载并审计数据', activeForm: undefined, status: 'completed' },
        { id: '2', content: '清洗特征', activeForm: undefined, status: 'completed' },
        { id: '3', content: '撰写报告', activeForm: undefined, status: 'pending' },
      ],
    );
    assert.equal(steps[1].startedAt, t1);
    assert.equal(steps[1].completedAt, t2);
  });

  test('supports incremental TaskCreate/TaskUpdate including nested subagent activity', () => {
    const messages: ChatMessage[] = [
      {
        type: 'assistant',
        isToolUse: true,
        toolName: 'TaskCreate',
        toolInput: { subject: '检索文献' },
        toolResult: { content: 'Created task #1' },
        timestamp: 1000,
      },
      {
        type: 'assistant',
        isToolUse: true,
        toolName: 'TaskCreate',
        toolInput: { subject: '生成对比表' },
        toolResult: { content: 'Created task #2' },
        timestamp: 2000,
      },
      {
        type: 'assistant',
        isSubagentContainer: true,
        subagentActivity: [
          {
            kind: 'tool',
            toolName: 'TaskUpdate',
            toolInput: { taskId: '1', status: 'completed' },
            timestamp: '2026-12-18T10:00:00.000Z',
          },
          {
            kind: 'tool',
            toolName: 'TaskUpdate',
            toolInput: { taskId: '2', status: 'in_progress' },
            timestamp: '2026-12-18T10:01:00.000Z',
          },
        ],
        timestamp: 3000,
      },
    ];

    const steps = extractSessionSteps(messages);
    assert.deepEqual(
      steps.map(({ id, content, status }) => ({ id, content, status })),
      [
        { id: '1', content: '检索文献', status: 'completed' },
        { id: '2', content: '生成对比表', status: 'in_progress' },
      ],
    );
  });

  test('extracts relative deliverable paths and classifies paused vs completed turn outcomes', () => {
    const messages: ChatMessage[] = [
      {
        type: 'assistant',
        isToolUse: true,
        toolName: 'Write',
        toolInput: { file_path: '/home/claudeweb/ROBOT/reports/summary.md' },
        timestamp: 1000,
      },
      {
        type: 'assistant',
        content: '# 赛题分析已完成\n共整理了 3 项关键约束。',
        timestamp: 2000,
      },
    ];

    assert.deepEqual(
      extractDeliverableFiles(messages, '/home/claudeweb/ROBOT'),
      ['reports/summary.md'],
    );

    const ok = classifyTurnOutcome(messages, {
      stepTitle: '赛题分析',
      wasAbortedByUser: false,
      isZh: true,
      projectRoot: '/home/claudeweb/ROBOT',
    });
    assert.equal(ok.kind, 'completed');
    if (ok.kind === 'completed') {
      assert.deepEqual(ok.outputs, ['reports/summary.md']);
      assert.ok(ok.summary.includes('赛题分析已完成'));
    }

    const rateLimited = classifyTurnOutcome(
      [{ type: 'error', content: '429 rate limit exceeded', timestamp: 3000 }],
      { stepTitle: '建模求解', wasAbortedByUser: false, isZh: true },
    );
    assert.equal(rateLimited.kind, 'paused');
    if (rateLimited.kind === 'paused') {
      assert.ok(rateLimited.reason.includes('建模求解'));
      assert.ok(rateLimited.reason.includes('额度'));
    }
  });

  test('merges persisted plan steps with active live sub-step label', () => {
    const plan: ResearchPlan = {
      sessionId: 's-1',
      templateId: 'literature-review',
      title: '文献综述',
      steps: [
        {
          id: 's1',
          title: '检索文献',
          description: '',
          prompt: '',
          status: 'completed',
          expectedOutputs: [],
          outputs: [],
          summary: '',
          blockedReason: null,
          startedAt: 1000,
          completedAt: 2000,
          runCount: 1,
        },
        {
          id: 's2',
          title: '构建对比矩阵',
          description: '',
          prompt: '',
          status: 'running',
          expectedOutputs: [],
          outputs: [],
          summary: '',
          blockedReason: null,
          startedAt: 3000,
          completedAt: null,
          runCount: 1,
        },
      ],
      activeStepId: 's2',
      runMode: 'continuous',
      pausedReason: null,
      settings: { pauseAfterEachStep: false, strictCitations: true, outputFormat: 'markdown' },
      history: [],
      createdAt: 1000,
      updatedAt: 3000,
    };

    const merged = mergePlanAndLiveSteps(plan, [
      { id: 't1', content: '提取表格指标', activeForm: '正在提取表格指标', status: 'in_progress' },
    ]);
    assert.equal(merged.length, 2);
    assert.equal(merged[1].activeForm, '构建对比矩阵 · 正在提取表格指标');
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
    const onToggleBackground = vi.fn();
    const view = render(
      <ResearchComposerTopBar
        isHome
        projectPicker={<button type="button">选择项目</button>}
        selectedProject={project}
        webSearchEnabled
        onToggleWebSearch={onToggleWebSearch}
        onToggleBackground={onToggleBackground}
        messages={[]}
        isProcessing={false}
      />,
    );

    assert.ok(view.getByRole('button', { name: '选择项目' }));
    const webToggle = view.getByRole('switch', { name: '联网搜索' });
    assert.equal(webToggle.getAttribute('aria-checked'), 'true');
    assert.equal(view.queryByRole('button', { name: /步骤/ }), null);

    const background = view.getByRole('switch', { name: '后台续跑' });
    assert.equal(webToggle.nextElementSibling, background);
    assert.equal(background.getAttribute('aria-checked'), 'false');
    fireEvent.click(background);
    assert.deepEqual(onToggleBackground.mock.calls, [[true]]);
    fireEvent.click(webToggle);
    assert.deepEqual(onToggleWebSearch.mock.calls, [[false]]);
  });

  test('shows live Steps summary, popover, and right workbench shortcut during conversation', () => {
    const onOpenStepsPanel = vi.fn();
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
        onOpenStepsPanel={onOpenStepsPanel}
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

    fireEvent.click(view.getByRole('button', { name: /右侧面板/ }));
    expect(onOpenStepsPanel).toHaveBeenCalledTimes(1);
  });
});

describe('ResearchHomeTemplates and ResearchLibraryPage', () => {
  test('all three home shortcuts start their own template and keep library navigation available', () => {
    const onSelectTemplate = vi.fn();
    const onOpenLibrary = vi.fn();
    const view = render(
      <ResearchHomeTemplates onSelectTemplate={onSelectTemplate} onOpenLibrary={onOpenLibrary} />,
    );

    fireEvent.click(view.getByRole('button', { name: /文献综述/ }));
    fireEvent.click(view.getByRole('button', { name: /数据分析与可视化/ }));
    fireEvent.click(view.getByRole('button', { name: /已有资料生成报告/ }));
    expect(onSelectTemplate.mock.calls.map(([template]) => template.id)).toEqual([
      'literature-review', 'data-analysis', 'source-report',
    ]);

    fireEvent.click(view.getByRole('button', { name: /在库中查看全部模版/ }));
    expect(onOpenLibrary).toHaveBeenCalledTimes(1);
  });

  test('library page filters templates and records pendingResearchTemplateId when selected', () => {
    function ExperienceProbe() {
      const exp = useWorkspaceExperience();
      return (
        <div
          data-testid="probe"
          data-mode={exp.mode}
          data-home={String(exp.home)}
          data-web={String(exp.researchWebSearch)}
          data-template={exp.pendingResearchTemplateId ?? ''}
        >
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
    assert.equal(probe.getAttribute('data-template'), 'data-analysis');
    assert.ok(probe.textContent?.includes('数据分析') || probe.textContent?.includes('数据文件'));
  });
});

describe('ResearchWorkbenchInspector', () => {
  const project = {
    projectId: 'p-1',
    displayName: 'ROBOT',
    fullPath: '/home/claudeweb/ROBOT',
    path: '/home/claudeweb/ROBOT',
  } as unknown as Project;

  function createMockController(overrides: Partial<ResearchPlanController> = {}): ResearchPlanController {
    const plan: ResearchPlan = {
      sessionId: 'sess-1',
      templateId: 'literature-review',
      title: '文献综述',
      steps: [
        {
          id: 'step-1',
          title: '检索与文献筛选',
          description: '确定检索词与核心文献',
          prompt: '',
          status: 'completed',
          expectedOutputs: ['corpus.md'],
          outputs: ['corpus.md'],
          summary: '整理了 14 篇核心文献',
          blockedReason: null,
          startedAt: 1_000,
          completedAt: 26_000,
          runCount: 1,
        },
        {
          id: 'step-2',
          title: '构建对比矩阵',
          description: '按方法与指标横向对比',
          prompt: '',
          status: 'paused',
          expectedOutputs: ['matrix.md'],
          outputs: [],
          summary: '',
          blockedReason: '停在「构建对比矩阵」：缺少原始基线表格，请补充后继续。',
          startedAt: 30_000,
          completedAt: null,
          runCount: 1,
        },
        {
          id: 'step-3',
          title: '撰写综述报告',
          description: '整合并核验引用',
          prompt: '',
          status: 'pending',
          expectedOutputs: ['review.md'],
          outputs: [],
          summary: '',
          blockedReason: null,
          startedAt: null,
          completedAt: null,
          runCount: 0,
        },
      ],
      activeStepId: null,
      runMode: 'idle',
      pausedReason: '停在「构建对比矩阵」：缺少原始基线表格，请补充后继续。',
      settings: { pauseAfterEachStep: false, strictCitations: true, outputFormat: 'markdown' },
      history: [
        { at: 1_000, stepId: null, stepTitle: '文献综述', action: 'created', note: '已套用 3 步计划' },
        { at: 26_000, stepId: 'step-1', stepTitle: '检索与文献筛选', action: 'completed', note: '整理了 14 篇核心文献', outputs: ['corpus.md'] },
      ],
      createdAt: 1_000,
      updatedAt: 30_000,
    };

    return {
      plan,
      loading: false,
      error: null,
      liveSteps: [],
      unifiedSteps: mergePlanAndLiveSteps(plan, []),
      deliverables: ['corpus.md'],
      nextRunnableStep: plan.steps[1],
      runningStep: null,
      isRunningPlan: false,
      scanFiles: vi.fn(async () => null),
      configure: vi.fn(async () => true),
      restoreVersion: vi.fn(async () => true),
      runAffected: vi.fn(async () => {}),
      applyTemplate: vi.fn(async () => null),
      pinLiveStepsAsPlan: vi.fn(async () => null),
      runSingleStep: vi.fn(async () => {}),
      runFromStepToEnd: vi.fn(async () => {}),
      stopRun: vi.fn(async () => {}),
      skipStep: vi.fn(async () => {}),
      rerunStep: vi.fn(async () => {}),
      addStep: vi.fn(async () => {}),
      deleteStep: vi.fn(async () => {}),
      updateSettings: vi.fn(async () => {}),
      clearPauseReason: vi.fn(async () => {}),
      deletePlan: vi.fn(async () => {}),
      ...overrides,
    };
  }

  test('new research shows the five tabs, previews a draft plan and gates reports until first send', () => {
    const controller = createMockController({ plan: null });
    const selectTemplate = vi.fn();
    const panel = (templateId: string | null) => <ResearchWorkbenchInspector
      project={project} sessionId={null} draft={{ templateId, selectTemplate }} activeTab="steps"
      onSelectTab={vi.fn()} controller={controller} webSearchEnabled onToggleWebSearch={vi.fn()}
      isProcessing={false} onFileOpen={vi.fn()} filesSlot={null} />;
    const view = render(panel(null));
    expect(view.getAllByRole('tab')).toHaveLength(5);
    expect(view.queryByRole('button', { name: '添加自定义步骤' })).toBeNull();
    fireEvent.change(view.getByRole('combobox'), { target: { value: 'data-analysis' } });
    expect(selectTemplate).toHaveBeenCalledWith('data-analysis');
    view.rerender(panel('data-analysis'));
    expect(view.getAllByRole('listitem')).toHaveLength(5);
    fireEvent.click(view.getByRole('button', { name: '材料报告' }));
    expect(view.getByRole('status').textContent).toContain('先发送第一条研究消息');
    fireEvent.click(view.getByRole('button', { name: '对话任务' }));
    fireEvent.change(view.getByRole('combobox'), { target: { value: '' } });
    expect(selectTemplate).toHaveBeenLastCalledWith(null);
    expect(controller.applyTemplate).not.toHaveBeenCalled();
  });

  test('closing an inline file keeps the output list available without reopening the last file', async () => {
    const read = vi.spyOn(api,'readFile').mockImplementation(async ()=>Response.json({content:'print(42)'}));
    try {
      const controller = createMockController({deliverables:['clean.py','report.pdf']});
      const open = vi.fn();
      const view = render(<ResearchWorkbenchInspector project={project} activeTab="preview" filesSlot={null} controller={controller}
        onSelectTab={vi.fn()} webSearchEnabled onToggleWebSearch={vi.fn()} isProcessing={false} onFileOpen={open} />);
      const python = view.getByRole('button',{name:'clean.py'});
      expect(read).not.toHaveBeenCalled();
      fireEvent.click(python);
      await view.findByText('print(42)');
      fireEvent.click(view.getByRole('button',{name:'关闭预览'}));
      expect(view.queryByText('print(42)')).toBeNull();
      expect(python.getAttribute('aria-pressed')).toBe('false');
      fireEvent.click(view.getByRole('button',{name:'report.pdf'}));
      fireEvent.click(view.getByRole('button',{name:'打开'}));
      expect(open).toHaveBeenCalledWith('report.pdf');
      expect(read).toHaveBeenCalledTimes(1);
    } finally {read.mockRestore();}
  });

  test('credits an existing answer from Steps without sending a new turn', () => {
    const acceptResult = vi.fn(async()=>true);
    const controller = createMockController({answer:'报告已写完',acceptResult});
    const view = render(<ResearchWorkbenchInspector project={project} activeTab="steps" filesSlot={null} controller={controller}
      onSelectTab={vi.fn()} webSearchEnabled onToggleWebSearch={vi.fn()} isProcessing={false} onFileOpen={vi.fn()} />);
    fireEvent.click(view.getByRole('button',{name:/撰写综述报告/}));
    fireEvent.click(view.getByText('关联已有成果'));
    fireEvent.change(view.getByLabelText('成果来源'),{target:{value:'answer'}});
    fireEvent.click(view.getByText('确认此步已完成'));
    expect(acceptResult).toHaveBeenCalledWith('step-3',{kind:'answer',label:'报告已写完'});
    expect(controller.runSingleStep).not.toHaveBeenCalled();
    expect(controller.runFromStepToEnd).not.toHaveBeenCalled();
  });

  test('renders pause callout, run-to-end CTA, expandable step actions, history and settings tabs', () => {
    const controller = createMockController();
    const onSelectTab = vi.fn();
    const onFileOpen = vi.fn();
    const onToggleWebSearch = vi.fn();

    const view = render(
      <ResearchWorkbenchInspector
        project={project}
        activeTab="steps"
        onSelectTab={onSelectTab}
        controller={controller}
        webSearchEnabled
        onToggleWebSearch={onToggleWebSearch}
        isProcessing={false}
        onFileOpen={onFileOpen}
        filesSlot={<div data-testid="files-tree-slot">Files slot</div>}
      />,
    );

    // 5 top tabs
    assert.ok(view.getByRole('tab', { name: '产出' }));
    assert.ok(view.getByRole('tab', { name: '步骤' }));
    assert.ok(view.getByRole('tab', { name: '文件' }));
    assert.ok(view.getByRole('tab', { name: '历史' }));
    assert.ok(view.getByRole('tab', { name: '项目设置' }));

    // Progress counter + pause callout + run-to-end CTA
    assert.ok(view.getByText('1/3 完成'));
    const pauseCard = view.getByTestId('research-pause-callout');
    assert.ok(pauseCard.textContent?.includes('为什么停'));
    assert.ok(pauseCard.textContent?.includes('缺少原始基线表格'));

    const runToEndBtn = view.getByRole('button', { name: '从「构建对比矩阵」跑到最后' });
    fireEvent.click(runToEndBtn);
    expect(controller.runFromStepToEnd).toHaveBeenCalledWith('step-2');

    // Expand step 1 and open its generated deliverable file
    fireEvent.click(view.getByRole('button', { name: /检索与文献筛选/ }));
    fireEvent.click(view.getByRole('button', { name: 'corpus.md' }));
    expect(onFileOpen).toHaveBeenCalledWith('corpus.md');

    // Expand step 3 and skip it
    fireEvent.click(view.getByRole('button', { name: /撰写综述报告/ }));
    fireEvent.click(view.getByRole('button', { name: '跳过' }));
    expect(controller.skipStep).toHaveBeenCalledWith('step-3');

    // Switch to History tab
    view.rerender(
      <ResearchWorkbenchInspector
        project={project}
        activeTab="history"
        onSelectTab={onSelectTab}
        controller={controller}
        webSearchEnabled
        onToggleWebSearch={onToggleWebSearch}
        isProcessing={false}
        onFileOpen={onFileOpen}
        filesSlot={<div data-testid="files-tree-slot">Files slot</div>}
      />,
    );
    assert.ok(view.getByText('整理了 14 篇核心文献'));

    // Switch to Settings tab and toggle output format + web search
    view.rerender(
      <ResearchWorkbenchInspector
        project={project}
        activeTab="settings"
        onSelectTab={onSelectTab}
        controller={controller}
        webSearchEnabled
        onToggleWebSearch={onToggleWebSearch}
        isProcessing={false}
        onFileOpen={onFileOpen}
        filesSlot={<div data-testid="files-tree-slot">Files slot</div>}
      />,
    );
    fireEvent.click(view.getByRole('radio', { name: 'PDF' }));
    expect(controller.updateSettings).toHaveBeenCalledWith({ outputFormat: 'pdf' });
  });

  test('free-form mode allows pinning live steps into a controllable plan', () => {
    const controller = createMockController({
      plan: null,
      nextRunnableStep: null,
      liveSteps: [
        { id: '1', content: '拉取数据集', status: 'completed' },
        { id: '2', content: '训练基线模型', status: 'in_progress' },
      ],
    });

    const view = render(
      <ResearchWorkbenchInspector
        project={project}
        activeTab="steps"
        onSelectTab={() => {}}
        controller={controller}
        webSearchEnabled
        onToggleWebSearch={() => {}}
        isProcessing={false}
        onFileOpen={() => {}}
        filesSlot={null}
      />,
    );

    assert.ok(view.getByText('拉取数据集'));
    fireEvent.click(view.getByRole('button', { name: '固定为可控计划' }));
    expect(controller.pinLiveStepsAsPlan).toHaveBeenCalledTimes(1);
  });
});
