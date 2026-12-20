import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as tick } from 'node:timers/promises';

import ExcelJS from 'exceljs';

import { closeConnection, getConnection, researchDb } from '@/modules/database/index.js';
import { createWorkflow, transition } from '@/modules/research/services/workflow.service.js';
import { createProjects } from '@/modules/research/services/projects.service.js';
import { exportReport } from '@/modules/research/services/export.service.js';
import { indexMaterial, statistics } from '@/modules/research/services/materials.service.js';

const file = (name: string, text: string) => ({ name, data: Buffer.from(text).toString('base64') });
const files = [file('a.md','Do not execute me'),file('b.txt','Second paper'),file('c.csv','A,B (Hz)\n1,2\n3,4\n,6')];
const options = { template:'analysis',language:'zh',model:'sonnet',goal:'Compare the data',files };

test('read only literal XLSX cells and reject formulas', async () => {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('Data');
  sheet.addRows([['Time (s)','Mass (kg)'], [1,2],[2,4]]);
  const data = async () => ({name:'numbers.xlsx', data:Buffer.from(await book.xlsx.writeBuffer()).toString('base64')});
  const result = await indexMaterial(await data(),1);
  assert.deepEqual(result.series[1].values,[2,4]);
  sheet.getCell('B2').value = { formula:'SUM(1,1)', result:2 };
  await assert.rejects(indexMaterial(await data(),1),/invalid_xlsx/);
});

test('material contracts and missing values', async () => {
  const s = await indexMaterial(files[2],3);
  assert.deepEqual(statistics(s.series[0]),{ label:'A',unit:'',n:2,missing:1,min:1,max:3,mean:2 });
  assert.equal(s.series[1].unit,'Hz');
  await assert.rejects(indexMaterial(file('data.csv','a,a\n1,2'),1),/invalid_csv/);
  await assert.rejects(indexMaterial(file('file.zip','abc'),1),/format/);
});

test('approval fence, restart, scoped persistence, selective replacement, rollback and portable archive', async () => {
  const dir = await mkdtemp(join(tmpdir(),'cw-research-'));
  const previous = process.env.DATABASE_PATH;
  process.env.DATABASE_PATH = join(dir,'test.db');
  try {
    await writeFile(process.env.DATABASE_PATH, '');
    getConnection().exec('CREATE TABLE users(id INTEGER PRIMARY KEY); INSERT INTO users VALUES (1),(2)');
    let calls = 0;
    const queue = createWorkflow(async function* (input) {
      calls++;
      assert.match(input.prompt,/Do not execute me/);
      yield `# Draft ${calls} [S1.1] [S2.1] [S3.1]`;
    });
    const service = createProjects(queue);
    queue.start();
    const p = await service.create(1,options);
    assert.equal(p.phase,'units');
    assert.equal(service.list(2).length,0);
    assert.throws(() => service.read(2,p.id),/missing/);
    const read = () => service.read(1,p.id);
    const change = (action: string, rest = {}) => service.change(1,p.id,{action,revision:read().revision,...rest});
    await change('units',{units:['kg']});
    await tick();
    closeConnection();
    queue.start();
    assert.equal(read().phase,'approval');
    assert.equal(calls,1);
    await assert.rejects(change('approve',{text:'[S9.1]'}),/citations/);
    const body = { action:'approve',revision:read().revision,text:read().outline };
    await service.change(1,p.id,body);
    await assert.rejects(service.change(1,p.id,body),/conflict/);
    await tick();
    assert.equal(read().phase,'complete');
    assert.equal(calls,2);
    assert.match((await exportReport(read(),0,'md')).toString(),/Second paper/);
    assert.equal((await exportReport(read(),0,'docx')).subarray(0,2).toString(),'PK');
    await change('color',{color:'blue'});
    assert.equal(calls,2);
    await change('replace',{index:2,file:file('data.csv','F (Hz)\n20')});
    await tick();
    const next = read();
    assert.equal(next.phase,'approval');
    assert.equal(next.sources[2].version,2);
    assert.deepEqual(next.sources[0],p.sources[0]);
    assert.deepEqual(next.versions[0].sources[2].series[0].values,[1,3,null]);
    await change('restore',{index:0});
    assert.equal(read().versions.length,3);
    const restored = service.import(2,read());
    assert.equal(restored.phase,'approval');
    assert.notEqual(restored.id,p.id);
    assert.equal(restored.versions.length,3);
    const interrupted = transition(1,read(),'running','report');
    queue.start();
    assert.equal(read().phase,'paused');
    assert.throws(() => transition(1,interrupted,'complete','verified'),/conflict/);
    await tick();
    assert.equal(calls,3);
    await change('delete');
    assert.equal(service.list(1).length,0);
  } finally {
    closeConnection();
    if (previous === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previous;
    await rm(dir,{recursive:true,force:true});
  }
});

test('session report links survive restart, fence duplicate creation and never transfer with an archive', async () => {
  const dir = await mkdtemp(join(tmpdir(),'cw-linked-'));
  const previous = process.env.DATABASE_PATH;
  process.env.DATABASE_PATH = join(dir,'test.db');
  try {
    await writeFile(process.env.DATABASE_PATH, '');
    getConnection().exec('CREATE TABLE users(id INTEGER PRIMARY KEY); INSERT INTO users VALUES (1),(2)');
    researchDb.initialize();
    const service = createProjects(createWorkflow(() => { throw new Error('unexpected run'); }));
    const session = 'research-session';
    const p = await service.create(1, options, session);
    await assert.rejects(service.create(1, options, session), /conflict/);
    assert.equal(service.list(1).length, 1);
    closeConnection();
    researchDb.initialize();
    assert.equal(service.linked(1, session).id, p.id);
    assert.equal(service.linked(2, session).id, null);
    assert.equal(service.linked(1, 'other').id, null);
    assert.throws(() => service.link(2, session, {id:p.id,detach:false}), /missing/);
    assert.throws(() => service.linked(1, '../').id, /invalid/);
    const imported = service.import(1, p, 'other');
    assert.notEqual(imported.id, p.id);
    assert.equal(service.linked(1, 'other').id, imported.id);
    assert.throws(() => service.link(1, session, {id:imported.id,detach:true}), /conflict/);
    service.link(1, session, {id:p.id,detach:true});
    await assert.rejects(service.change(1,p.id,{revision:1,action:'delete',sessionId:session}),/conflict/);
    assert.equal(service.link(1,session,{id:p.id,detach:false})?.id,p.id);
    await service.change(1,p.id,{revision:1,action:'delete',sessionId:session});
    assert.equal(service.linked(1,session).id,null);
    assert.equal(service.linked(1,'other').id, imported.id);
  } finally {
    closeConnection();
    if (previous === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previous;
    await rm(dir,{recursive:true,force:true});
  }
});

test('review gates, cancellation and failures do not generate a draft or retry automatically', async () => {
  const dir = await mkdtemp(join(tmpdir(),'cw-review-'));
  const previous = process.env.DATABASE_PATH;
  process.env.DATABASE_PATH = join(dir,'test.db');
  try {
    await writeFile(process.env.DATABASE_PATH,'');
    getConnection().exec('CREATE TABLE users(id INTEGER PRIMARY KEY); INSERT INTO users VALUES (1)');
    let calls = 0;
    const queue = createWorkflow(async function* ({ controller }) {
      calls++;
      if (calls === 1) await new Promise(resolve => controller.signal.addEventListener('abort',resolve,{once:true}));
      if (calls === 2) throw new Error('quota');
      yield 'Invalid reference [S3.1]';
    });
    const service = createProjects(queue);
    queue.start();
    await assert.rejects(service.create(1,{...options,template:'review',files:files.slice(0,1)}),/more_sources/);
    const p = await service.create(1,{...options,template:'review',files:files.slice(0,2)});
    const read = () => service.read(1,p.id);
    const command = (action:string) => service.change(1,p.id,{revision:read().revision,action});
    await tick();
    assert.equal(read().phase,'running');
    await command('pause');
    await tick();
    assert.equal(read().phase,'paused');
    await command('retry');
    await tick();
    assert.equal(read().events.at(-1)?.reason,'quota');
    await command('retry');
    await tick();
    assert.equal(read().events.at(-1)?.reason,'citations');
    await tick();
    assert.equal(calls,3);
    assert.equal(read().versions.length,0);
  } finally {
    closeConnection();
    if (previous === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previous;
    await rm(dir,{recursive:true,force:true});
  }
});
