import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { closeConnection, getConnection, researchPlansDb } from '@/modules/database/index.js';
import {
  buildResearchPlanTurnPrompt,
  researchPlansService,
  resolveResearchPlanTurnContext,
} from '@/modules/research/services/plans.service.js';

test('research plans persist per user, support step lifecycle, rerun stale marking and turn context', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cw-research-plans-'));
  const previous = process.env.DATABASE_PATH;
  process.env.DATABASE_PATH = join(dir, 'test.db');
  try {
    await writeFile(process.env.DATABASE_PATH, '');
    getConnection().exec('CREATE TABLE users(id INTEGER PRIMARY KEY); INSERT INTO users VALUES (1),(2)');
    researchPlansDb.initialize();

    const created = researchPlansService.upsert(1, 'sess-alpha', {
      templateId: 'literature-review',
      title: 'Literature review',
      steps: [
        { id: 's1', title: 'Scope & search', description: 'Find primary studies', expectedOutputs: ['notes/search.md'] },
        { id: 's2', title: 'Compare methods', description: 'Build comparison table', expectedOutputs: ['matrix.md'] },
        { id: 's3', title: 'Draft synthesis', description: 'Write final review', expectedOutputs: ['report.md'] },
      ],
    });

    assert.equal(created.sessionId, 'sess-alpha');
    assert.equal(created.steps.length, 3);
    assert.equal(created.history.length, 1);
    assert.equal(created.history[0].action, 'created');
    // Scoped to user 1 only.
    assert.equal(researchPlansService.read(2, 'sess-alpha'), null);

    // Run & complete step 1, then complete step 2.
    const started = researchPlansService.updateStep(1, 'sess-alpha', 's1', {
      status: 'running',
      activeStepId: 's1',
      runMode: 'continuous',
      startedAt: 1000,
      runCount: 1,
    });
    assert.equal(started.activeStepId, 's1');
    assert.equal(started.steps[0].status, 'running');

    const promptContext = resolveResearchPlanTurnContext('sess-alpha');
    assert.ok(promptContext?.systemPromptAppend?.includes('Focus on step "Scope & search"'));
    assert.ok(promptContext?.systemPromptAppend?.includes('Strict source attribution'));

    const completed1 = researchPlansService.updateStep(1, 'sess-alpha', 's1', {
      status: 'completed',
      completedAt: 2500,
      outputs: ['notes/search.md'],
      summary: 'Catalogued 18 peer-reviewed papers.',
    });
    assert.deepEqual(completed1.steps[0].outputs, ['notes/search.md']);

    researchPlansService.updateStep(1, 'sess-alpha', 's2', {
      status: 'completed',
      completedAt: 4000,
      outputs: ['matrix.md'],
    });

    // Rerun step 1 -> step 1 becomes pending and downstream completed step 2 becomes stale.
    const rerun = researchPlansService.rerunStep(1, 'sess-alpha', 's1', { markDownstreamStale: true });
    assert.equal(rerun.steps[0].status, 'pending');
    assert.equal(rerun.steps[1].stale, true);
    assert.equal(rerun.steps[2].stale, false);

    // Skip step 3.
    const skipped = researchPlansService.skipStep(1, 'sess-alpha', 's3');
    assert.equal(skipped.steps[2].status, 'skipped');

    // Add and delete a custom step.
    const added = researchPlansService.addStep(1, 'sess-alpha', {
      title: 'Appendix check',
      description: 'Verify equations and units',
      insertAfterStepId: 's2',
    });
    assert.equal(added.steps.length, 4);
    assert.equal(added.steps[2].title, 'Appendix check');
    const customStepId = added.steps[2].id;
    const afterDelete = researchPlansService.deleteStep(1, 'sess-alpha', customStepId);
    assert.equal(afterDelete.steps.length, 3);

    // Settings update reflects in turn prompt.
    const updatedSettings = researchPlansService.updateSettings(1, 'sess-alpha', {
      pauseAfterEachStep: true,
      strictCitations: false,
      outputFormat: 'pdf',
    });
    assert.equal(updatedSettings.settings.pauseAfterEachStep, true);
    assert.equal(updatedSettings.settings.outputFormat, 'pdf');
    const updatedPrompt = buildResearchPlanTurnPrompt(updatedSettings);
    assert.ok(updatedPrompt.includes('PDF (.pdf'));
    assert.ok(!updatedPrompt.includes('Strict source attribution'));

    // Remove plan.
    assert.deepEqual(researchPlansService.remove(1, 'sess-alpha'), { deleted: true });
    assert.equal(researchPlansService.read(1, 'sess-alpha'), null);
    assert.equal(resolveResearchPlanTurnContext('sess-alpha'), null);
  } finally {
    closeConnection();
    if (previous === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previous;
    await rm(dir, { recursive: true, force: true });
  }
});
