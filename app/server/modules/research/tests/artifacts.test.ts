import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { closeConnection, getConnection, initializeDatabase, researchPlansDb as db, sessionsDb } from '@/modules/database/index.js';
import { artifacts, availableOutputs, checkpointEditor } from '@/modules/research/services/artifacts.service.js';
import { createPlanRunner } from '@/modules/research/services/plan-runner.service.js';
import { researchPlansService as plans } from '@/modules/research/services/plans.service.js';
import type { NormalizedMessage } from '@/shared/types.js';
import { WORKSPACES_ROOT } from '@/shared/utils.js';

import { RESEARCH_BLUEPRINTS, buildPlanStepsFromTemplate } from '../../../../shared/research-templates.js';

const id = 'research-versions';
const plan = () => db.read(1,id)!;
const scan = () => db.atomic(() => artifacts.scan(1,id).plan.steps.filter(s => s.stale).map(s => s.id));
const events = () => [
  {kind:'text',role:'assistant',content:'Done'},
  {kind:'complete',exitCode:0},
] as NormalizedMessage[];

function setup(dir: string) {
  const path = (name: string) => join(dir,name);
  const write = (name: string,text: string) => writeFileSync(path(name),text);
  sessionsDb.createAppSession(id,'claude',dir);
  db.initialize();
  write('raw.csv','input-1');
  write('styles.txt','blue');
  plans.upsert(1,id,{steps:[
    {id:'a',title:'Analysis',dependsOn:[],inputs:['raw.csv'],expectedOutputs:['analysis.md']},
    {id:'b',title:'Independent',dependsOn:[],expectedOutputs:['notes.md']},
    {id:'c',title:'Report',dependsOn:['a'],expectedOutputs:['report.md']},
  ]});
  const queued: (() => void)[] = [];
  const runner = createPlanRunner({
    busy: () => false, stop: async () => true, root: () => dir, defer: task => queued.push(task),
    launch() {
      assert.equal(plan().activeStepId,'c');
      write('report.md','report-2');
      return {turn:{events:events()},done:Promise.resolve({started:true,error:null})};
    },
  });
  function start(stepId: string,scope?: string[],writeIntent?:string) {
    const turn = events();
    if (writeIntent) turn.unshift({kind:'tool_use',toolName:'Write',toolInput:{file_path:writeIntent}} as NormalizedMessage);
    if (stepId === 'c') turn.unshift({kind:'tool_use',toolName:'Read',toolInput:{file_path:path('styles.txt')}} as NormalizedMessage);
    return runner.admit({owner:1,sessionId:id,request:{revision:plan().updatedAt,stepId,mode:scope?'continuous':'single',scope,zh:true},
      options:{},connected:()=>true,run:{events:turn}});
  }
  for (const [step,output] of [['a','analysis.md'],['b','notes.md'],['c','report.md']]) {
    const end = start(step);
    write(output,step + '1');
    end(null);
  }
  assert.deepEqual(plan().steps.map(s => s.status),['completed','completed','completed']);
  return {path,write,start,queued};
}

async function project(work: (f: ReturnType<typeof setup>) => void | Promise<void>) {
  const dir = mkdtempSync(join(WORKSPACES_ROOT,'cw-artifacts-'));
  const previous = process.env.DATABASE_PATH;
  process.env.DATABASE_PATH = join(dir,'test.db');
  try {
    writeFileSync(process.env.DATABASE_PATH,'');
    await initializeDatabase();
    getConnection().exec("INSERT OR IGNORE INTO users (id, username, password_hash) VALUES (1,'test','x')");
    await work(setup(dir));
  } finally {
    closeConnection();
    if (previous === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previous;
    rmSync(dir,{recursive:true,force:true});
  }
}

test('only explicit, reviewed transitive scope can run and unrelated results are retained', () =>
  project(async ({write,start,queued}) => {
    assert.deepEqual(scan(),[]);
    write('raw.csv','input-2');
    assert.deepEqual(scan(),['a','c']);
    write('raw.csv','input-1');
    assert.deepEqual(scan(),[]);
    write('raw.csv','input-2');
    assert.deepEqual(scan(),['a','c']);
    const revision = plan().updatedAt;
    assert.deepEqual(scan(),['a','c']);
    assert.equal(plan().updatedAt,revision);
    assert.equal(queued.length,0);
    assert.throws(()=>start('a',['a','b','c']),/conflict/);
    assert.throws(()=>start('a',['a']),/conflict/);
    assert.throws(()=>start('c'),/conflict/);
    const end = start('a',['a','c']);
    write('analysis.md','a2');
    end(null);
    assert.equal(queued.length,1);
    queued.shift()!();
    await Promise.resolve();
    assert.deepEqual(plan().steps.map(s=>s.runCount),[2,1,2]);
    assert.deepEqual(scan(),[]);
    assert.equal(artifacts.list(1,id).length,5);
    assert.equal(artifacts.list(1,id)[0].inputs['analysis.md'],plan().steps[0].tracked!.outputs['analysis.md']);
  }));

test('recorded reads and manual output edits mark only consumers, restore checks both revision and live bytes', () =>
  project(({path,write}) => {
    const original = artifacts.list(1,id).find(v=>v.path==='analysis.md')!;
    assert.throws(()=>artifacts.get(2,id,original.id),/missing/);
    write('styles.txt','red');
    assert.deepEqual(scan(),['c']);
    write('analysis.md','manual');
    const comparison = artifacts.compare(1,id,original.id);
    assert.equal(comparison.text,'manual');
    const revision = plan().updatedAt;
    write('analysis.md','another edit');
    assert.throws(()=>artifacts.restore(1,id,original.id,comparison.sha,revision),/conflict/);
    assert.equal(readFileSync(path('analysis.md'),'utf8'),'another edit');
    const fresh = artifacts.compare(1,id,original.id);
    assert.throws(()=>artifacts.restore(1,id,original.id,fresh.sha,revision-1),/conflict/);
    artifacts.restore(1,id,original.id,fresh.sha,revision);
    assert.equal(readFileSync(path('analysis.md'),'utf8'),'a1');
    const versions = artifacts.list(1,id);
    assert.equal(versions[0].source,'restore');
    assert.equal(artifacts.get(1,id,versions[1].id).data.toString(),'another edit');
    rmSync(path('notes.md'));
    assert.deepEqual(scan(),['b','c']);
    const missing = versions.find(v=>v.path==='notes.md')!;
    artifacts.restore(1,id,missing.id,null,plan().updatedAt);
    assert.equal(readFileSync(path('notes.md'),'utf8'),'b1');
    assert.deepEqual(scan(),['c']);
    write('styles.txt','blue');
    assert.deepEqual(scan(),[]);
  }));

test('unchanged old output, in-flight input changes and editor collisions pause without losing the draft', () =>
  project(({write,start,path,queued}) => {
    write('raw.csv','input-2');
    const scope = scan();
    start('a',scope)(null);
    assert.match(plan().pausedReason!,/analysis.md/);
    assert.deepEqual(scan(),scope);
    const finish = start('a',scope);
    write('analysis.md','attempt');
    write('raw.csv','input-3');
    finish(null);
    assert.match(plan().pausedReason!,/raw.csv/);
    const retry = start('a',scope);
    checkpointEditor(path('analysis.md'),'my manual draft');
    write('analysis.md','model overwrite');
    retry(null);
    assert.match(plan().pausedReason!,/手动编辑/);
    assert.equal(queued.length,0);
    const manual=artifacts.list(1,id).find(v=>artifacts.get(1,id,v.id).data.toString()==='my manual draft')!;
    const diff=artifacts.compare(1,id,manual.id);
    assert.equal(diff.text,'model overwrite');
    artifacts.restore(1,id,manual.id,diff.sha,plan().updatedAt);
    assert.equal(readFileSync(path('analysis.md'),'utf8'),'my manual draft');
    assert.ok(artifacts.list(1,id).some(v=>artifacts.get(1,id,v.id).data.toString()==='model overwrite'));
  }));

test('R-04 missing image or an unchanged report with a write intent cannot advance a plan', () =>
  project(({write,start,queued,path})=>{
    write('raw.csv','revised');
    start('a',scan(),'analysis.md')(null);
    assert.match(plan().pausedReason!,/analysis.md/);
    assert.equal(queued.length,0);
    rmSync(path('analysis.md'));
    const stale=start('a',scan(),'analysis.md');
    write('analysis.md','a1');
    stale(null);
    assert.match(plan().pausedReason!,/analysis.md/);
    assert.equal(queued.length,0);
    plans.updateStep(1,id,'a',{expectedOutputs:['analysis.md','figure.svg']});
    write('figure.svg','old figure');
    const finish=start('a');
    write('analysis.md','updated manuscript');
    rmSync(path('figure.svg'));
    finish(null);
    assert.match(plan().pausedReason!,/figure.svg/);
    assert.equal(queued.length,0);
  }));

test('reject forward edges, unsafe paths and collisions, and let users disconnect a branch', () =>
  project(({path}) => {
    const edit = (step:string,patch:unknown) => plans.updateStep(1,id,step,patch);
    assert.throws(()=>edit('a',{dependsOn:['c']}),/invalid/);
    assert.throws(()=>edit('a',{inputs:['report.md']}),/invalid/);
    assert.throws(()=>edit('b',{expectedOutputs:['analysis.md']}),/invalid/);
    for (const file of ['.env','../notes','a/../b','/etc/passwd','C:/Windows']) assert.throws(()=>edit('a',{inputs:[file]}),/invalid/);
    edit('c',{dependsOn:[],inputs:[]});
    assert.deepEqual(plan().steps[2].tracked?.inputs,{});
    if (process.platform !== 'win32') {
      rmSync(path('notes.md'));
      symlinkSync(path('raw.csv'),path('notes.md'));
      assert.throws(()=>scan(),/invalid/);
    } else {
      // Windows directory junctions do not require developer mode.
      rmSync(path('notes.md'));
      mkdirSync(path('other'));
      symlinkSync(path('other'),path('notes.md'),'junction');
      assert.throws(()=>scan(),/invalid/);
    }
  }));

test('continuous data template follows real deliverables in a subfolder and schedules each step once', () =>
  project(async ({write,path}) => {
    const spec = RESEARCH_BLUEPRINTS.find(t=>t.id==='data-analysis')!;
    const steps = buildPlanStepsFromTemplate(spec,true);
    plans.upsert(1,id,{templateId:spec.id, steps, settings:{background:true}});
    mkdirSync(path('fan-test-analysis'));
    const outputs = [['quality.md'],['clean.py'],['stats.py','stats.md'],['plot.svg'],['final.docx']];
    const starts: string[] = [];
    const work = () => {
      const step = plan().activeStepId!;
      starts.push(step);
      const turn = events();
      const paths = outputs[steps.findIndex(s=>s.id===step)].map(file=>'fan-test-analysis/'+file);
      for (const file of paths) write(file,'current '+file);
      if (paths[0].endsWith('svg')) turn[0].content = 'Chart ready\n[OUTPUT] '+paths[0];
      else for (const file of paths) turn.unshift({kind:'tool_use',toolName:'Write',toolInput:{file_path:path(file)}} as NormalizedMessage);
      return turn;
    };
    const runner = createPlanRunner({
      busy:()=>false,root:()=>path(''),stop:async()=>true,defer:fn=>queueMicrotask(fn),
      launch:()=>({turn:{events:work()},done:Promise.resolve({started:true,error:null})}),
    });
    const run = {events:events()};
    const end = runner.admit({owner:1,sessionId:id,options:{},run,connected:()=>false,
      request:{stepId:steps[0].id,mode:'continuous',zh:true,revision:plan().updatedAt}});
    run.events = work();
    end(null);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(plan().pausedReason,null);
    assert.deepEqual(starts,steps.map(s=>s.id));
    assert.ok(plan().steps.every(s=>s.status==='completed'));
    assert.deepEqual(plan().steps[1].outputs,['fan-test-analysis/clean.py']);
    assert.equal(scan().length,0);
  }));

test('saved exact outputs and unchanged previous work are not bypassed by template fallback', () =>
  project(({write,start})=>{
    const spec = RESEARCH_BLUEPRINTS.find(t=>t.id==='data-analysis')!;
    const step = buildPlanStepsFromTemplate(spec,true)[0];
    plans.upsert(1,id,{templateId:spec.id,steps:[step]});
    plans.updateStep(1,id,step.id,{expectedOutputs:step.expectedOutputs});
    const end = start(step.id,undefined,'other.md');
    write('other.md','wrong path');
    end(null);
    assert.equal(plan().steps[0].status,'paused');
    assert.match(plan().pausedReason!,/data-audit.md/);
    assert.throws(()=>plans.updateStep(1,id,step.id,{acceptResult:{kind:'file',label:'../outside'}}));
    db.atomic(()=>plans.updateStep(1,id,step.id,{acceptResult:{kind:'file',label:'other.md'}}));
    assert.equal(plan().steps[0].credit?.kind,'file');
    assert.equal(db.versions(id)[0].path,'other.md');
    assert.equal(plan().pausedReason,null);
    assert.throws(()=>start(step.id),/conflict/);
  }));

test('a pre-existing alternate path or a new file of the wrong type cannot advance a template', () =>
  project(({write,path,start})=>{
    const spec = RESEARCH_BLUEPRINTS.find(t=>t.id==='data-analysis')!;
    const step = buildPlanStepsFromTemplate(spec,true)[0];
    plans.upsert(1,id,{templateId:spec.id,steps:[step]});
    write('older.md','not created during this run');
    utimesSync(path('older.md'),1,1);
    start(step.id,undefined,'older.md')(null);
    assert.equal(plan().steps[0].status,'paused');
    const end = start(step.id,undefined,'helper.py');
    write('helper.py','print("not a report")');
    end(null);
    assert.equal(plan().steps[0].status,'paused');
  }));

test('output cards include only distinct, nonempty project files from the request', () =>
  project(({write})=>{
    write('Analysis results.xlsx','sheet');
    write('summary.pdf','pdf');
    write('empty.pdf','');
    assert.deepEqual(availableOutputs(id,['../outside','analysis/../../raw.csv','summary.pdf','empty.pdf',
      'missing.pdf','Analysis results.xlsx','summary.pdf']),['summary.pdf','Analysis results.xlsx']);
  }));
