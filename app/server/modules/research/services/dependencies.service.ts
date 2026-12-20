import type { ResearchPlanStep } from '@/shared/types.js';

/** Only project-relative ordinary paths can be versioned or selected in a plan. */
export function validResearchPath(file: string) {
  return file.length > 0 && file.length <= 260 && !/[\\:\x00-\x1f]/.test(file)
    && file.split('/').every(part => part && !part.startsWith('.') && part !== 'node_modules' && part !== '__proto__');
}

/** Execution order is also topological order. Old plans inherit the previous step. */
export function dependencies(steps: ResearchPlanStep[], index: number) {
  const step = steps[index];
  const upstream = new Set(step.dependsOn ?? (index ? [steps[index - 1].id] : []));
  const reads = new Set([...step.inputs ?? [], ...Object.keys(step.tracked?.inputs ?? {})]);
  const earlier = steps.slice(0,index);
  for (const id of upstream) if (!earlier.some(s => s.id === id)) throw new Error('invalid');
  for (const file of reads) {
    const source = [...earlier].reverse().find(s => [...s.expectedOutputs, ...Object.keys(s.tracked?.outputs ?? {})].includes(file));
    if (source) upstream.add(source.id);
  }
  return upstream;
}

/** Validate the editable dependency graph before it can be saved or used for a run. */
export function validateGraph(steps: ResearchPlanStep[]) {
  const outputs = new Map<string,string>();
  for (const [index, step] of steps.entries()) {
    const deps = dependencies(steps,index);
    for (const input of step.inputs ?? []) if (!validResearchPath(input)) throw new Error('invalid');
    for (const file of step.expectedOutputs) {
      if (!validResearchPath(file.replace(/\/$/,''))) throw new Error('invalid');
      const previous = outputs.get(file);
      // A review step can intentionally revise its predecessor's manuscript in place.
      if (previous && !deps.has(previous)) throw new Error('invalid');
      outputs.set(file, step.id);
    }
  }
  for (const [i, step] of steps.entries()) {
    for (const input of step.inputs ?? []) {
      if (outputs.has(input) && !steps.slice(0,i).some(s => s.expectedOutputs.includes(input))) throw new Error('invalid');
    }
  }
}

/** Follow direct and transitive dependencies without invalidating unrelated branches. */
export function invalidate(steps: ResearchPlanStep[], from: string, reason?: string, fromScan = false) {
  const affected = new Set([from]);
  for (const [i, step] of steps.entries()) {
    const parent = [...dependencies(steps,i)].find(id => affected.has(id));
    if (step.id === from ? !reason : !parent) continue;
    if (step.status === 'skipped') continue;
    affected.add(step.id);
    if (step.status !== 'completed' && !step.tracked) continue;
    if (fromScan && step.stale && !step.staleFromScan) continue;
    step.staleFromScan = fromScan || undefined;
    step.stale = true;
    step.staleReason = step.id === from ? reason : steps.find(s => s.id === parent)?.title;
  }
}
