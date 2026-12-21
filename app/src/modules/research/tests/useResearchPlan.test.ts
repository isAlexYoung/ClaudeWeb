import { act, renderHook, waitFor } from '@testing-library/react';
import { expect, test, vi } from 'vitest';

import { useResearchPlan } from '@/modules/research';
import { api } from '@/shared/api';
import type { ResearchPlan } from '@/shared/types';

vi.mock('@/shared/api', () => ({ api: { research: { outputs: vi.fn(), plans: { read: vi.fn(), stop: vi.fn(), edit: vi.fn() } } } }));

test('tagged step starts once, reconnect reads the server attempt and stop targets only that attempt', async () => {
  const step: ResearchPlan['steps'][number] = {
    id: 'one', title: 'Review', status: 'pending', prompt: 'Review files', description: '', expectedOutputs: [], outputs: [],
    summary: '', blockedReason: null, startedAt: null, completedAt: null, runCount: 0,
  };
  let plan: ResearchPlan = {
    sessionId: 's', steps: [step], updatedAt: 7, createdAt: 1, title: 'Review', templateId: null,
    settings: { background: true, outputFormat: 'markdown', strictCitations: true, pauseAfterEachStep: false },
    activeStepId: null, runMode: 'idle', pausedReason: null, history: [],
  };
  const read = vi.mocked(api.research.plans.read).mockImplementation(async () => Response.json({ plan }));
  const submitPrompt = vi.fn(async () => true);
  const abortSession = vi.fn();
  const { result, rerender, unmount } = renderHook(({ busy }) => useResearchPlan({
    enabled: true, sessionId: 's', selectedProject: null, messages: [], isProcessing: busy,
    isZh: true, submitPrompt, abortSession,
  }), { initialProps: { busy: false } });
  await waitFor(() => expect(result.current.plan?.updatedAt).toBe(7));
  await act(() => result.current.runFromStepToEnd());
  expect(submitPrompt).toHaveBeenCalledWith(expect.stringContaining('Review files'), {
    stepId: 'one', revision: 7, mode: 'continuous', zh: true,
  });
  plan = { ...plan, updatedAt: 8, execution: { id: 'attempt', phase: 'running', zh: true },
    steps: [{ ...plan.steps[0], status: 'running' }] };
  rerender({ busy: true });
  await waitFor(() => expect(result.current.plan?.updatedAt).toBe(8));
  rerender({ busy: false });
  act(() => { window.dispatchEvent(new Event('online')); });
  await waitFor(() => expect(read).toHaveBeenCalledWith('s', 8));
  expect(result.current.isRunningPlan).toBe(true);
  expect(submitPrompt).toHaveBeenCalledTimes(1);
  const stop = vi.mocked(api.research.plans.stop).mockResolvedValue(Response.json({
    plan: { ...plan, updatedAt: 9, execution: undefined, steps: [{ ...step, status: 'paused' }] }, stopped: true,
  }));
  await act(() => result.current.stopRun());
  expect(stop).toHaveBeenCalledWith('s', 'attempt');
  expect(abortSession).not.toHaveBeenCalled();
  expect(result.current.isRunningPlan).toBe(false);
  unmount();
});

test('a changed impact preview requires another click and sends only the accepted step IDs', async () => {
  const steps = ['a','b','c'].map(id => ({
    id, title:id, status:'completed', dependsOn:[], stale:id==='a', description:'', prompt:'Use inputs', expectedOutputs:[],
  }));
  let current = { sessionId:'s', updatedAt:10, steps };
  vi.mocked(api.research.plans.read).mockImplementation(async () => Response.json({plan:current}));
  const scan = vi.fn(async () => Response.json({plan:current}));
  vi.mocked(api.research.plans.edit).mockReturnValue({
    scan, restore: vi.fn(), upsert: vi.fn(), updateStep: vi.fn(), addStep: vi.fn(), deleteStep: vi.fn(),
    skipStep: vi.fn(), rerunStep: vi.fn(), updateSettings: vi.fn(), remove: vi.fn(),
  });
  const submitPrompt = vi.fn(async () => true);
  const { result, unmount } = renderHook(() => useResearchPlan({
    enabled:true, sessionId:'s', selectedProject:null, messages:[], isProcessing:false, isZh:true, submitPrompt, abortSession:vi.fn(),
  }));
  await waitFor(() => expect(result.current.plan?.updatedAt).toBe(10));
  current = { ...current, updatedAt:11, steps:steps.map(s => ({...s,stale:s.id!=='b'})) };
  await act(() => result.current.runAffected());
  expect(submitPrompt).not.toHaveBeenCalled();
  expect(result.current.error).toMatch(/重新核对/);
  await act(() => result.current.runAffected());
  expect(submitPrompt).toHaveBeenCalledWith(expect.any(String), {
    stepId:'a',revision:11,mode:'continuous',scope:['a','c'],zh:true,
  });
  unmount();
});

test('applying a template credits only successful exact tasks and syncs linked report changes without a model turn', async () => {
  const tasks = ['数据盘点与质量审计', '数据清洗与特征整理'];
  const messages = tasks.map((content,index) => ({
    type:'assistant' as const, content:'', isToolUse:true, toolName:'TodoWrite', timestamp:new Date(),
    toolInput:{todos:[{content,status:'completed'}]}, toolResult:{content:'result',isError:index === 1},
  }));
  const report = { id:'r1', phase:'running', revision:3 };
  const read = vi.mocked(api.research.plans.read).mockImplementation(async()=>Response.json({plan:null,report}));
  const upsert = vi.fn(async()=>Response.json({plan:null}));
  vi.mocked(api.research.plans.edit).mockReturnValue({
    scan:vi.fn(), restore:vi.fn(), upsert, updateStep:vi.fn(), addStep:vi.fn(), deleteStep:vi.fn(),
    skipStep:vi.fn(), rerunStep:vi.fn(), updateSettings:vi.fn(), remove:vi.fn(),
  });
  const submitPrompt = vi.fn(async()=>true);
  const {result,unmount} = renderHook(()=>useResearchPlan({
    enabled:true,sessionId:'s',selectedProject:null,messages,isProcessing:true,isZh:true,submitPrompt,abortSession:vi.fn(),
  }));
  await waitFor(()=>expect(result.current.unifiedSteps.at(-1)).toMatchObject({source:'report',status:'running'}));
  await act(()=>result.current.applyTemplate('data-analysis'));
  expect(upsert).toHaveBeenCalledWith(expect.objectContaining({completedTasks:[tasks[0]]}));
  report.phase='complete';
  report.revision++;
  act(()=>{ window.dispatchEvent(new Event('online')); });
  await waitFor(()=>expect(result.current.unifiedSteps.at(-1)).toMatchObject({source:'report',status:'completed'}));
  expect(read).toHaveBeenCalledWith('s',undefined,'r1:3');
  expect(submitPrompt).not.toHaveBeenCalled();
  unmount();
});

test('outputs are verified after streaming and never reused in a different session', async () => {
  vi.mocked(api.research.plans.read).mockImplementation(async () => Response.json({ plan: null }));
  const outputs = vi.mocked(api.research.outputs).mockImplementation(async id =>
    Response.json({ paths: id === 'first' ? ['report.pdf'] : [] }));
  const messages = [{ type: 'assistant' as const, timestamp: 1, content: '[PDF](report.pdf) [Excel](missing.xlsx)' }];
  const { result, rerender, unmount } = renderHook(({ sessionId, isProcessing }) => useResearchPlan({
    enabled: true, sessionId, selectedProject: null, messages, isProcessing, isZh: true,
    submitPrompt: vi.fn(), abortSession: vi.fn(),
  }), { initialProps: { sessionId: 'first', isProcessing: true } });
  expect(outputs).not.toHaveBeenCalled();
  rerender({ sessionId: 'first', isProcessing: false });
  await waitFor(() => expect(result.current.deliverables).toEqual(['report.pdf']));
  expect(outputs).toHaveBeenCalledWith('first', ['report.pdf', 'missing.xlsx'], expect.anything());
  rerender({ sessionId: 'second', isProcessing: false });
  expect(result.current.deliverables).toEqual([]);
  unmount();
});
