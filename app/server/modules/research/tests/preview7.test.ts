import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import { createHash } from 'node:crypto';

import JSZip from 'jszip';
import express from 'express';

import { closeConnection, getConnection, researchDb, researchPlansDb } from '@/modules/database/index.js';
import { researchRoutes } from '@/modules/research/index.js';
import { buildBackup, restoreBackup } from '@/modules/research/services/backup.service.js';
import { exportReport } from '@/modules/research/services/export.service.js';
import { indexMaterial } from '@/modules/research/services/materials.service.js';
import { researchPlansService } from '@/modules/research/services/plans.service.js';
import { createProjects } from '@/modules/research/services/projects.service.js';
import { replayPackage } from '@/modules/research/services/replay.service.js';
import { checkCitations, createWorkflow } from '@/modules/research/services/workflow.service.js';
import type { ResearchProject } from '@/shared/types.js';

import { citationAudit, describeSeries, literatureRows } from '../../../../shared/research-analysis.js';

const file = (name:string,text:string) => ({name,data:Buffer.from(text).toString('base64')});
const bib = file('review.bib','@article{a, title={Wind},year={2021},doi={10.1234/test}}\n@article{b,title={Wind},year={2021}}');
const csv = file('data.csv','X (cm),sample (s)\n1,1\n2,2\n,3\n2,4\n2,5\n99,6');

test('bibliography import distinguishes duplicates, missing DOI, incorrect DOI and invalid anchors',async()=>{
  const paper = await indexMaterial(bib,1);
  const ris = await indexMaterial(file('paper.ris','TY  - GEN\nTI  - Other\nDO  - 10.1234/TEST\nER  -'),2);
  const rows = literatureRows([paper,ris]);
  assert.equal(rows.length,3);
  assert.equal(rows[1].doi,'');
  assert.equal(rows[1].duplicate,'S1.1');
  assert.equal(rows[2].duplicate,'S1.1');
  const audit = citationAudit('10.1234/test [S1.1]\n10.1234/unknown [S2.1]\n[S5.1]',[paper,ris]);
  assert.deepEqual(audit.unmatched,['10.1234/unknown']);
  assert.deepEqual(audit.invalid,['[S5.1]']);
  assert.throws(()=>checkCitations('ok [S1.1] but [S1.0',[paper]),/citations/);
  const docx = new JSZip();
  docx.file('word/document.xml','<document><p><r><t>Original</t></r></p><p><t>Two</t></p></document>');
  const decode = async()=>indexMaterial({name:'test.docx',data:await docx.generateAsync({type:'base64'})},1);
  assert.deepEqual((await decode()).passages.map(p=>p.text),['Original','Two']);
  docx.file('word/vbaProject.bin','ignored');
  await assert.rejects(decode(),/invalid_docx/);
});

test('replay kit regenerates every figure, breaks at nulls, checks hashes and refuses to overwrite',async()=>{
  const source = await indexMaterial(csv,1);
  const stats = describeSeries(source.series[0]);
  assert.equal(stats.missing,1);
  assert.equal(stats.median,2);
  // Q1 = Q3 = 2, both 1 and 99 fall outside the zero-width IQR fence.
  assert.deepEqual(stats.outlierRows,[2,7]);
  const revision = {sources:[source],report:'Results [S1.1] 10.1234/unknown'};
  const markdown = await exportReport({language:'en',versions:[revision]} as ResearchProject,0,'md');
  assert.match(markdown.toString(),/"outlierRows":\[2,7\]/);
  assert.match(markdown.toString(),/DOI · 10.1234\/unknown/);
  const bytes = await replayPackage({sources:[source],color:'blue'} as ResearchProject,0,'S1');
  const zip = await JSZip.loadAsync(bytes);
  const dir = mkdtempSync(join(tmpdir(),'cw-replay-'));
  try {
    for (const name of ['replay.py','series.json','expected.json']) writeFileSync(join(dir,name),await zip.file(name)!.async('nodebuffer'));
    const run = () => execFileSync(process.platform==='win32'?'python':'python3',['-I','replay.py'],{cwd:dir,encoding:'utf8',stdio:'pipe'});
    assert.match(run(),/Verified 2/);
    const svg = readFileSync(join(dir,'replay-output','figure-1.svg'),'utf8');
    assert.equal(svg.match(/stroke-width="2"/g)?.length,3);
    assert.match(svg,/#5689d5/);
    assert.throws(run,/FileExistsError/);
    writeFileSync(join(dir,'series.json'),'[]');
    assert.throws(run,/checksum mismatch/);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

test('backup crosses databases with originals, screening, decisions and version bytes, never schedules imported work',async()=>{
  const dir = mkdtempSync(join(tmpdir(),'cw-migrate-'));
  const previous = process.env.DATABASE_PATH;
  let calls = 0;
  const workflow = createWorkflow(async function* (input) {
    calls++;
    if (calls>1) assert.match(input.prompt,/exclude/);
    yield '# Review [S1.1] [S1.2]';
  });
  const projects = createProjects(workflow);
  function open(name:string) {
    closeConnection();
    process.env.DATABASE_PATH=join(dir,name);
    writeFileSync(process.env.DATABASE_PATH,'');
    getConnection().exec('CREATE TABLE users(id INTEGER PRIMARY KEY); INSERT INTO users VALUES (1),(2)');
    researchDb.initialize();
    researchPlansDb.initialize();
  }
  try {
    open('first.db');
    const p = await projects.create(1,{template:'review',language:'zh',model:'sonnet',goal:'Test',files:[bib]},'first');
    const change = (action:string,patch={})=>projects.change(1,p.id,{action,...patch,revision:projects.read(1,p.id).revision});
    await tick();
    await change('screen',{index:0,screening:[{passage:2,decision:'exclude',note:'Duplicate'}]});
    assert.equal(projects.read(1,p.id).phase,'paused');
    await change('retry');
    await tick();
    await change('approve',{text:'Review [S1.1]'});
    await tick();
    await change('replace',{index:0,file:file('next.bib',Buffer.from(bib.data,'base64').toString()+'\n')});
    await tick();
    const plan = researchPlansService.upsert(1,'first',{steps:[{title:'Test',id:'a'}],settings:{background:true}});
    const data = Buffer.from('manual');
    const sha = createHash('sha256').update(data).digest('hex');
    researchPlansDb.archive('first',{sha,path:'report.md',source:'manual',stepId:'a',inputs:{}},data);
    researchPlansDb.remember('first',{secret:'NEVER-COPY'});
    assert.throws(()=>buildBackup(2,p.id,'first'),/missing/);
    const bytes = buildBackup(1,p.id,'first');
    assert.ok(!bytes.includes('NEVER-COPY'));
    const count = calls;
    open('second.db');
    const corrupt = Buffer.from(bytes);
    corrupt[corrupt.length-1] ^= 1;
    assert.throws(()=>restoreBackup(2,corrupt,projects,'second'),/mismatch/);
    assert.equal(projects.list(2).length,0);
    const restored = restoreBackup(2,bytes,projects,'second');
    assert.ok('id' in restored);
    assert.notEqual(restored.id,p.id);
    assert.equal(restored.originals?.length,2);
    assert.equal(restored.phase,'paused');
    assert.equal(restored.versions[0].sources[0].screening?.[0].decision,'exclude');
    assert.equal(researchDb.original(2,restored.id,p.sources[0].sha).toString('base64'),bib.data);
    assert.throws(()=>researchDb.original(1,restored.id,p.sources[0].sha),/missing/);
    assert.throws(()=>restoreBackup(2,bytes,projects,'second'),/need_session/);
    assert.equal(projects.list(2).length,1);
    const imported = researchPlansDb.read(2,'second')!;
    assert.equal(imported.steps[0].title,plan.steps[0].title);
    assert.equal(imported.settings.background,false);
    assert.equal(imported.settings.pauseAfterEachStep,true);
    assert.equal(imported.runMode,'idle');
    assert.throws(()=>researchPlansDb.options('second'),/missing/);
    assert.equal(imported.execution,undefined);
    assert.deepEqual(researchPlansDb.pending(),[]);
    assert.deepEqual(researchPlansDb.version('second',researchPlansDb.versions('second')[0].id).data,data);
    const legacy = projects.import(2,restored);
    assert.equal(legacy.originals?.length ?? 0,0);
    const attach = (file:typeof bib) => projects.change(2,legacy.id,{action:'attach',revision:legacy.revision,file});
    await assert.rejects(attach(csv),/mismatch/);
    await attach(bib);
    const app=express();
    app.use(express.json());
    app.use('/research',(req,_res,next)=>{Object.assign(req,{user:{id:2}});next();},researchRoutes);
    const server=app.listen(0,'127.0.0.1');
    try {
      await tick();
      const addr=server.address();
      assert.ok(addr && typeof addr!=='string');
      const base='http://127.0.0.1:'+addr.port+'/research/';
      const out = await fetch(base+'backup/export',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({id:legacy.id})});
      assert.equal(out.status,200);
      const upload = await fetch(base+'backup/import',{method:'POST',headers:{'Content-Type':'application/octet-stream'},
        body:await out.arrayBuffer()});
      assert.equal(upload.status,200);
      const copy = await upload.json() as ResearchProject;
      assert.equal(copy.phase,'paused');
      assert.notEqual(copy.id,legacy.id);
      const original = await fetch(base+copy.id+'/original/'+p.sources[0].sha);
      assert.equal(original.status,200);
      assert.equal(Buffer.from(await original.arrayBuffer()).toString('base64'),bib.data);
      assert.equal((await fetch(base+copy.id+'/replay/0/S1?revision=0')).status,409);
    } finally {server.close();}
    await tick();
    assert.equal(calls,count);
  } finally {
    closeConnection();
    if (previous===undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH=previous;
    rmSync(dir,{recursive:true,force:true});
  }
});

test('search accepts only a query and contacts the fixed Crossref endpoint with no files',async t=>{
  const app=express();
  app.use(express.json());
  app.use('/research',(req,_res,next)=>{Object.assign(req,{user:{id:1}});next();},researchRoutes);
  const server = app.listen(0,'127.0.0.1');
  const localFetch=globalThis.fetch;
  let sent='';
  t.mock.method(globalThis,'fetch',async (url:URL)=>{
    sent=String(url);
    return Response.json({message:{items:[{title:['Example'],DOI:'10.1234/example'}]}});
  });
  try {
    await tick();
    const addr=server.address();
    assert.ok(addr && typeof addr!=='string');
    const post=(body:object)=>localFetch('http://127.0.0.1:'+addr.port+'/research/literature/search',
      {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    assert.equal((await post({query:'test',file:'private'})).status,400);
    assert.equal(sent,'');
    const res = await post({query:'Ocean'});
    assert.equal(res.status,200);
    assert.equal(new URL(sent).hostname,'api.crossref.org');
    assert.equal(new URL(sent).searchParams.get('query.bibliographic'),'Ocean');
    assert.equal((await res.json() as {title:string}[])[0].title,'Example');
  } finally { server.close(); }
});
