import { setImmediate as tick } from 'node:timers/promises';

import { researchDb } from '@/modules/database/index.js';
import { createProjects } from '@/modules/research/services/projects.service.js';
import { createWorkflow } from '@/modules/research/services/workflow.service.js';

// Child-only crash points against the temporary database created by acceptance.test.ts.
const [, ,phase,path]=process.argv;
if (!path || process.env.DATABASE_PATH!==path || !['queued','running','validating','approval'].includes(phase)) {
  throw new Error('Missing restart fixture');
}
const queue=createWorkflow(async function*(){
  if (phase==='running') process.exit(0);
  yield 'Before restart [S1.1]';
});
const service=createProjects(queue);
const p=await service.create(1,{goal:phase,template:'report',language:'en',model:'sonnet',
  files:[{name:'fixture.txt',data:Buffer.from('source').toString('base64')}]});
if (phase==='queued') process.exit(0);
await tick();
const approved=service.read(1,p.id);
if (phase==='approval' && approved.phase==='approval') process.exit(0);
if (phase==='validating') {
  const save=researchDb.save;
  researchDb.save=(owner,next)=>{
    if (next.phase==='complete') process.exit(0);
    return save(owner,next);
  };
  await service.change(1,p.id,{action:'approve',revision:approved.revision,text:'Approved locally [S1.1]'});
  await tick();
}
throw new Error('Crash point not reached');
