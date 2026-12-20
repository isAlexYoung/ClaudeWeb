import { rootFor } from '@/modules/research/services/artifacts.service.js';
import { providerRuntimeService as runtime } from '@/modules/providers/index.js';
import { createPlanRunner } from '@/modules/research/services/plan-runner.service.js';
import { chatRunRegistry, runDetachedChatTurn } from '@/modules/websocket/index.js';

/** Binds the research lifecycle to the same turn registry, permissions and abort path as live chat. */
export const planDispatcher = createPlanRunner({
  busy: id => chatRunRegistry.isProcessing(id) || runtime.hasBackgroundWork(id),
  root: id => {
    try { return rootFor(id); } catch { return null; }
  },
  defer: task => setImmediate(() => {
    try { task(); } catch { console.error('Unable to claim queued research step'); }
  }),
  launch(sessionId, userId, content, options) {
    // The non-interrupting gateway reserves the run synchronously, before the first await.
    const done = runDetachedChatTurn({ sessionId, userId, content, options, announceUserMessage: true }, { runtime });
    return { turn: chatRunRegistry.getRun(sessionId), done };
  },
  async stop(id, turn) {
    const run = chatRunRegistry.getRun(id);
    if (!run || run !== turn || run.status !== 'running') return true;
    const aborted = await runtime.abort(run.provider, id);
    if (aborted) chatRunRegistry.completeRunIfCurrent(run, { exitCode: 0, aborted: true });
    return aborted;
  },
});
