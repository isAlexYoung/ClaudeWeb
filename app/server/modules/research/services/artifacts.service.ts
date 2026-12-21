import { createHash, randomUUID } from 'node:crypto';
import { constants, closeSync, fstatSync, lstatSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';

import { researchPlansDb as db, sessionsDb } from '@/modules/database/index.js';
import { dependencies, invalidate, validResearchPath } from '@/modules/research/services/dependencies.service.js';
import type { NormalizedMessage, ResearchPlan, ResearchPlanStep } from '@/shared/types.js';
import { WORKSPACES_ROOT } from '@/shared/utils.js';

import { RESEARCH_BLUEPRINTS } from '../../../../shared/research-templates.js';

const limit = 8 * 1024 * 1024;
const hash = (data: Buffer) => createHash('sha256').update(data).digest('hex');

/** Resolve the same confined project root for execution and history operations. */
export function rootFor(id: string) {
  const root = sessionsDb.getSessionById(id)?.project_path;
  if (!root) throw new Error('missing');
  const canonical = realpathSync(root);
  const rel = relative(realpathSync(WORKSPACES_ROOT), canonical);
  if (isAbsolute(rel) || rel.startsWith('..') || rel.split(sep).some(s => s.startsWith('.'))) throw new Error('invalid');
  return canonical;
}

function locate(root: string, path: string) {
  if (!validResearchPath(path)) throw new Error('invalid');
  let file = root;
  for (const part of path.split('/')) {
    file = join(file, part);
    if (lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('invalid');
  }
  return file;
}

// Verify only paths mentioned in the conversation. Never crawl a workspace or load binary report contents.
export function availableOutputs(sessionId: string, candidates: string[]) {
  const root = rootFor(sessionId);
  return [...new Set(candidates)].filter(path => {
    try {
      const file = locate(root, path);
      const stat = lstatSync(file, {throwIfNoEntry:false});
      return stat?.isFile() && stat.nlink === 1 && stat.size > 0 && realpathSync(file) === file;
    } catch { return false; }
  });
}

function read(root: string, path: string) {
  const file = locate(root, path);
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile() || stat.nlink !== 1 || realpathSync(file) !== file) throw new Error('invalid');
  if (stat.size > limit) throw new Error('file_size');
  const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const actual = fstatSync(fd);
    if (actual.ino !== stat.ino || actual.dev !== stat.dev || actual.size > limit) throw new Error('conflict');
    const data = readFileSync(fd);
    return { sha: hash(data), data, modified:actual.mtimeMs, mode: actual.mode & 0o777 };
  } finally { closeSync(fd); }
}

function expand(root: string, step: ResearchPlanStep) {
  const paths = new Set<string>();
  for (const name of step.expectedOutputs) {
    if (!name.endsWith('/')) { paths.add(name); continue; }
    const folder = locate(root, name.slice(0,-1));
    if (!lstatSync(folder,{throwIfNoEntry:false})?.isDirectory()) continue;
    for (const item of readdirSync(folder,{withFileTypes:true})) {
      if (item.isFile() && validResearchPath(name + item.name)) paths.add(name + item.name);
      if (paths.size > 40) throw new Error('capacity');
    }
  }
  return paths;
}

function save(plan: ResearchPlan, step: ResearchPlanStep, path: string, file: NonNullable<ReturnType<typeof read>>, source: 'manual'|'step') {
  db.archive(plan.sessionId, { path, sha: file.sha, source, stepId: step.id,
    inputs: source === 'step' ? step.tracked!.inputs : {} },file.data);
}

function knownInputs(plan: ResearchPlan, step: ResearchPlanStep) {
  const inputs = new Set([...step.inputs ?? [], ...Object.keys(step.tracked?.inputs ?? {})]);
  for (const id of dependencies(plan.steps,plan.steps.indexOf(step))) {
    const upstream = plan.steps.find(s => s.id === id)!;
    if (upstream.status === 'skipped') continue;
    for (const path of Object.keys(upstream.tracked?.outputs ?? {})) inputs.add(path);
  }
  return inputs;
}

/** Record only the user-selected project file, using the same path and version limits as a run. */
export function linkExistingFile(plan: ResearchPlan, step: ResearchPlanStep, path: string) {
  const root = rootFor(plan.sessionId);
  const file = read(root,path);
  if (!file?.data.length) throw new Error('missing');
  const inputs: Record<string,string> = {};
  for (const name of knownInputs(plan,step)) {
    const input = read(root,name);
    if (!input) throw new Error('missing');
    inputs[name] = input.sha;
  }
  step.tracked = { inputs,outputs:{[path]:file.sha} };
  step.outputs = [path];
  save(plan,step,path,file,'step');
}

/** Called inside the runner's claim transaction. Freeze the input identities and retain pre-existing drafts. */
export function freezeInputs(plan: ResearchPlan, step: ResearchPlanStep, root: string | null) {
  const inputs: Record<string,string> = {};
  const outputs: Record<string,string> = {};
  if (!root) throw new Error('missing');
  for (const path of knownInputs(plan,step)) {
    const file = read(root,path);
    if (!file) throw new Error('missing');
    inputs[path] = file.sha;
  }
  for (const path of new Set([...expand(root,step), ...Object.keys(step.tracked?.outputs ?? {})])) {
    const file = read(root,path);
    if (!file) continue;
    outputs[path] = file.sha;
    save(plan,step,path,file,'manual');
  }
  plan.execution!.baseline = {inputs,outputs};
}

// Legacy templates also stored example filenames as required outputs. Only relax
// untouched built-in defaults, and require fresh evidence for each deliverable.
function suggestedOutputs(plan: ResearchPlan, step: ResearchPlanStep) {
  const spec = RESEARCH_BLUEPRINTS.find(t => t.id === plan.templateId)?.steps.find(s => s.id === step.id);
  return !step.strictOutputs && !!spec && JSON.stringify(spec.expectedOutputs) === JSON.stringify(step.expectedOutputs);
}

function compatible(expected: string, actual: string) {
  if (expected === 'figures/') return /\.(svg|png|pdf|jpe?g|webp)$/i.test(actual);
  if (expected === 'src/') return /\.(py|r|jl|m|ts|js|cpp|ipynb)$/i.test(actual);
  if (expected.endsWith('.md')) return /\.(md|docx|pdf|html|tex)$/i.test(actual);
  if (expected.endsWith('.py')) return /\.(py|r|jl|m|ipynb)$/i.test(actual);
  return actual.endsWith(expected.slice(expected.lastIndexOf('.')));
}

/** Capture only ordinary project files. A missing or untouched old deliverable cannot satisfy this run. */
export function acceptOutputs(plan: ResearchPlan, step: ResearchPlanStep, root: string | null,
  events: NormalizedMessage[], writes: Set<string>) {
  const before = plan.execution?.baseline;
  if (!before || !root) throw new Error('missing');
  const inputs = { ...before.inputs };
  const outputs: Record<string,string> = {};
  const expected = expand(root,step);
  const flexible = suggestedOutputs(plan,step);
  const declared = new Set<string>();
  if (flexible) {
    const answer = [...events].reverse().find(e => e.kind === 'text' && e.role === 'assistant')?.content ?? '';
    for (const match of answer.matchAll(/^\[OUTPUT\][ \t]+([^\r\n]{1,260})$/gm)) {
      const path = match[1].trim().replace(/^\.\//,'');
      if (validResearchPath(path) && step.expectedOutputs.some(name=>compatible(name,path))) declared.add(path);
      if (declared.size >= 40) break;
    }
  }
  const files = new Map<string,NonNullable<ReturnType<typeof read>>>();
  for (const path of new Set([...expected,...writes,...declared])) {
    if (!validResearchPath(path) && !expected.has(path)) continue;
    const file = read(root,path);
    if (!file || !file.data.length) continue;
    if (flexible && !expected.has(path) && (!step.startedAt || file.modified < step.startedAt - 1 || Object.hasOwn(inputs,path))) continue;
    // A tool call is only an intent. Never accept a pre-existing, unchanged deliverable.
    if (file.sha === before.outputs[path]) continue;
    // Reintroducing a deleted deliverable must not reuse the result of a different input set.
    if (step.tracked?.outputs[path] === file.sha
      && Object.keys({...step.tracked.inputs,...inputs}).some(key=>step.tracked!.inputs[key]!==inputs[key])) continue;
    outputs[path] = file.sha;
    files.set(path,file);
    if (files.size > 40) throw new Error('capacity');
  }
  const available = new Set(files.keys());
  for (const path of step.expectedOutputs) {
    const exact = path.endsWith('/') ? [...available].find(p => p.startsWith(path)) : available.has(path) && path;
    const actual = exact || (flexible && [...available].find(p => compatible(path,p)));
    if (!actual) return path;
    available.delete(actual);
  }
  for (const [path,sha] of Object.entries(inputs)) {
    if (!files.has(path) && read(root,path)?.sha !== sha) return path;
  }
  for (const e of events) {
    if (e.kind !== 'tool_use' || e.toolName !== 'Read') continue;
    let input = e.toolInput;
    if (typeof input === 'string') {
      try { input = JSON.parse(input); } catch { continue; }
    }
    const raw = (input as {file_path?:unknown})?.file_path;
    if (typeof raw !== 'string') continue;
    const path = (isAbsolute(raw) ? relative(root,raw) : raw).split(sep).join('/');
    if (!validResearchPath(path) || files.has(path) || Object.hasOwn(inputs,path)) continue;
    try {
      const file = read(root,path);
      if (file) inputs[path] = file.sha;
    } catch { /* Unmanaged or oversized reads cannot enter the version store. */ }
    if (Object.keys(inputs).length >= 80) break;
  }
  step.tracked = { inputs, outputs };
  step.outputs = [...files.keys()];
  for (const [path,file] of files) save(plan,step,path,file,'step');
  return null;
}

/** Compare against accepted input hashes. A manually edited result becomes the new input for consumers. */
export function scanPlan(plan: ResearchPlan, root: string) {
  for (const step of plan.steps) {
    if (!step.staleFromScan) continue;
    step.stale = false;
    step.staleReason = undefined;
    step.staleFromScan = undefined;
  }
  const latest = new Map<string,ResearchPlanStep>();
  for (const step of plan.steps) for (const path of Object.keys(step.tracked?.outputs ?? {})) latest.set(path,step);
  const hashes = new Map<string,string>();
  function inspect(path: string) {
    if (hashes.has(path)) return hashes.get(path);
    const file = read(root,path);
    hashes.set(path,file?.sha ?? '');
    const producer = latest.get(path);
    if (producer && file && file.sha !== producer.tracked!.outputs[path]) save(plan,producer,path,file,'manual');
    return file?.sha;
  }
  for (const [path,step] of latest) if (!inspect(path)) invalidate(plan.steps,step.id,path,true);
  for (const step of plan.steps) {
    for (const [path,sha] of Object.entries(step.tracked?.inputs ?? {})) {
      if (!Object.hasOwn(step.tracked!.outputs,path) && inspect(path) !== sha) {
        invalidate(plan.steps,step.id,path,true);
        break;
      }
    }
  }
}

/** Store the incoming editor text even if the model rewrites the file before finishing. */
export function checkpointEditor(filePath: string, text: string) {
  for (const {owner,sessionId} of db.pending()) {
    let root: string;
    try { root = rootFor(sessionId); } catch { continue; }
    const path = relative(root,filePath).split(sep).join('/');
    if (!validResearchPath(path)) continue;
    db.atomic(() => {
      const plan = db.read(owner,sessionId);
      const step = plan?.steps.find(s => s.id === plan.activeStepId);
      if (!plan?.execution || !step) return;
      const baseline = plan.execution.baseline;
      if (!step.expectedOutputs.some(p => p === path || (p.endsWith('/') && path.startsWith(p)))
        && !Object.hasOwn(baseline?.inputs ?? {},path) && !Object.hasOwn(baseline?.outputs ?? {},path)) return;
      const data = Buffer.from(text);
      if (data.length > limit) throw new Error('file_size');
      const previous = read(root,path);
      if (previous?.data.equals(data)) return;
      if (previous) save(plan,step,path,previous,'manual');
      db.archive(sessionId,{path,stepId:step.id,sha:hash(data),inputs:{},source:'manual'},data);
      plan.execution.editorConflict = path;
      db.save(owner,plan);
    });
  }
}

function owned(owner: number, id: string) {
  const plan = db.read(owner,id);
  if (!plan) throw new Error('missing');
  return plan;
}

/** HTTP workbench operations. The browser supplies a version id, never an absolute filesystem path. */
export const artifacts = {
  scan(owner: number,id: string) {
    const plan = owned(owner,id);
    if (plan.execution) throw new Error('conflict');
    const before = JSON.stringify(plan.steps);
    scanPlan(plan,rootFor(id));
    if (before !== JSON.stringify(plan.steps)) db.save(owner,plan);
    return { plan };
  },
  list(owner: number,id: string) {
    owned(owner,id);
    return db.versions(id);
  },
  get(owner: number,id: string,version: number) {
    owned(owner,id);
    return db.version(id,version);
  },
  compare(owner: number,id: string,version: number) {
    const row = artifacts.get(owner,id,version);
    const current = read(rootFor(id),row.path);
    return { sha: current?.sha ?? null, size: current?.data.length ?? 0,
      text: current && current.data.length <= 256 * 1024 && !current.data.includes(0) ? current.data.toString('utf8') : null };
  },
  restore(owner: number,id: string,version: number,expected: unknown,revision: unknown) {
    const plan = owned(owner,id);
    if (plan.execution || String(plan.updatedAt) !== String(revision)) throw new Error('conflict');
    const row = db.version(id,version);
    const root = rootFor(id);
    const target = locate(root,row.path);
    const current = read(root,row.path);
    if ((current?.sha ?? null) !== expected || hash(row.data) !== row.sha) throw new Error('conflict');
    // A failed rename or database commit must never discard the original content.
    if (current) db.atomic(() => db.archive(id,{path:row.path,stepId:row.stepId,source:'manual',sha:current.sha,inputs:{}},current.data));
    return db.atomic(() => {
      if (owned(owner,id).updatedAt !== plan.updatedAt) throw new Error('conflict');
      const temp = join(dirname(target),'.cw-' + randomUUID());
      const fd=openSync(temp,'wx',current?.mode ?? 0o600);
      try {
        try { writeFileSync(fd,row.data); } finally { closeSync(fd); }
        if ((read(root,row.path)?.sha ?? null) !== expected) throw new Error('conflict');
        db.archive(id,{path:row.path,stepId:row.stepId,source:'restore',sha:row.sha,inputs:JSON.parse(row.inputs)},row.data);
        for (const step of plan.steps) {
          if (step.tracked?.inputs[row.path] && step.tracked.inputs[row.path] !== row.sha && !step.tracked.outputs[row.path]) invalidate(plan.steps,step.id,row.path,true);
        }
        plan.history.push({ at:Date.now(), action:'edited',stepId:row.stepId, stepTitle:row.path, note:'↶ ' + row.path + ' · #' + version });
        plan.history = plan.history.slice(-80);
        db.save(owner,plan);
        if ((read(root,row.path)?.sha ?? null) !== expected) throw new Error('conflict');
        renameSync(temp,target);
        return { plan };
      } finally { try { unlinkSync(temp); } catch { /* already renamed */ } }
    });
  },
};
