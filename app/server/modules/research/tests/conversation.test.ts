import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { closeConnection, getConnection, researchDb, researchPlansDb as db } from '@/modules/database/index.js';
import { observeResearchConversation, recoverConversations } from '@/modules/research/services/conversation.service.js';
import { researchPlansService as plans } from '@/modules/research/services/plans.service.js';
import type { NormalizedMessage, ResearchProject } from '@/shared/types.js';

import { buildPlanStepsFromTemplate, RESEARCH_BLUEPRINTS } from '../../../../shared/research-templates.js';

function fixture(work:()=>void) {
  const previous = process.env.DATABASE_PATH;
  const dir = mkdtempSync(join(tmpdir(),'cw-observer-'));
  process.env.DATABASE_PATH = join(dir,'db');
  try {
    writeFileSync(process.env.DATABASE_PATH,'');
    getConnection().exec('CREATE TABLE users(id INTEGER PRIMARY KEY); INSERT INTO users VALUES (1),(2)');
    db.initialize();
    researchDb.initialize();
    work();
  } finally {
    closeConnection();
    if (previous === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previous;
    rmSync(dir,{recursive:true,force:true});
  }
}

const spec = RESEARCH_BLUEPRINTS.find(t=>t.id==='data-analysis')!;
const rows = buildPlanStepsFromTemplate(spec,true);
const read = () => db.read(1,'session')!;
const start = () => {
  const {observe} = observeResearchConversation(1,'session',true,false);
  let seq = 0;
  return (toolName:string,toolInput:unknown,content='ok',isError=false)=>{
    const toolId = String(++seq);
    observe({kind:'tool_use',toolId,toolName,toolInput} as NormalizedMessage);
    observe({kind:'tool_result',toolId,content,isError} as NormalizedMessage);
  };
};

test('template added mid-turn follows the original task ids and keeps only verified matches',()=>fixture(()=>{
  const emit = start();
  emit('TaskCreate',{subject:'Other task'},'Task #22 created');
  emit('TaskCreate',{subject:rows[0].title},'Task #29 created');
  emit('TaskUpdate',{taskId:'29',status:'completed'});
  emit('TaskCreate',{subject:rows[1].title},'Task #31 created');
  emit('TaskUpdate',{taskId:'31',status:'in_progress'});
  const template = {templateId:spec.id,steps:rows,completedTasks:[rows[3].title,rows[3].title]};
  plans.upsert(1,'session',template);
  assert.deepEqual(read().steps.map(s=>s.status),['completed','running','pending','pending','pending']);
  emit('TaskUpdate',{taskId:'31',status:'completed'},'failed',true);
  assert.equal(read().steps[1].status,'running');
  emit('TaskUpdate',{taskId:'31',status:'completed'});
  assert.equal(read().steps[1].status,'completed');
  assert.equal(read().activeStepId,null);
  const revision = read().updatedAt;
  emit('TaskUpdate',{taskId:'31',status:'completed'});
  assert.equal(read().updatedAt,revision);
  assert.equal(db.pending().length,0);
}));

test('old sessions accept exact historical matches, interruptions pause and manual credits stay intact',()=>fixture(()=>{
  plans.upsert(1,'session',{templateId:spec.id,steps:rows,completedTasks:[rows[0].title,'similar text']});
  assert.equal(read().steps[0].status,'completed');
  const emit = start();
  emit('TodoWrite',{todos:[{content:rows[1].title,status:'in_progress'}]});
  recoverConversations();
  assert.equal(read().steps[1].status,'paused');
  const revision = read().updatedAt;
  const change = () => plans.updateStep(1,'session',rows[1].id,{acceptResult:{kind:'answer',label:'Existing analysis'}});
  plans.edit(1,'session',revision,false,change);
  assert.throws(()=>plans.edit(1,'session',revision,false,change),/conflict/);
  emit('TodoWrite',{todos:[{content:rows[1].title,status:'in_progress'}]});
  assert.equal(read().steps[1].credit?.kind,'answer');
  assert.equal(read().steps[1].status,'completed');
  assert.equal(db.pending().length,0);
}));

test('only the currently linked, completed report revision may be confirmed',()=>fixture(()=>{
  plans.upsert(1,'session',{steps:rows});
  const p = {id:'paper',revision:1,phase:'approval',updated:1,goal:'Review',versions:[]} as unknown as ResearchProject;
  researchDb.save(1,p);
  researchDb.link(1,'session','paper');
  const link = (revision:number) => plans.updateStep(1,'session',rows[4].id,
    {acceptResult:{kind:'report',reportId:'paper',revision}});
  assert.throws(()=>link(1),/conflict/);
  assert.equal(researchDb.linkedProgress(2,'session'),undefined);
  researchDb.save(1,{...p,revision:2,phase:'complete',versions:[{at:2,report:'Done',outline:'Outline',color:'blue',sources:[]}]});
  assert.throws(()=>link(1),/conflict/);
  link(2);
  assert.equal(read().steps[4].credit?.revision,2);
  assert.equal(read().steps[0].status,'pending');
}));

test('a later matching checklist can finish an interrupted task but cannot overrule skipped or strict outputs',()=>fixture(()=>{
  const first = start();
  first('TaskCreate',{subject:rows[0].title},'Task #48 created');
  first('TaskUpdate',{taskId:'48',status:'in_progress'});
  recoverConversations();
  assert.equal(read().steps[0].status,'paused');
  plans.skipStep(1,'session',rows[1].id);
  plans.updateStep(1,'session',rows[2].id,{expectedOutputs:['chosen.py']});
  const resume = start();
  resume('TaskUpdate',{taskId:'48',status:'completed'});
  assert.equal(read().steps[0].status,'completed');
  resume('TodoWrite',{todos:rows.slice(1,3).map(step=>({content:step.title,status:'completed'}))});
  assert.deepEqual(read().steps.slice(0,3).map(s=>s.status),['completed','skipped','pending']);
  assert.equal(read().steps[0].blockedReason,null);
  assert.equal(db.pending().length,0);
}));
