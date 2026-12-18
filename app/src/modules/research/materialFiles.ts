import type { ResearchSource } from '@/shared/types';

/** File picker adapter used by the new project form and material replacements. */
export function encodeMaterial(file: File): Promise<{ name: string; data: string }> {
  return new Promise((resolve,reject) => {
    if (!file.size || file.size > 6291456) return reject(new Error('file_size'));
    const reader = new FileReader();
    reader.onload = () => resolve({name:file.name,data:String(reader.result).split(',')[1]});
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

/** All source metadata is unverified. Candidates are literal matches, never inferred DOIs. */
export function evidenceLibrary(sources: ResearchSource[]) {
  return sources.map(({id,name,version,sha,passages}) => ({
    id, name, version, sha256: sha, origin: 'uploaded', verified: false,
    doiCandidates: Array.from(new Set(passages.flatMap(p => p.text.match(/10\.\d{4,9}\/[-._;()/:a-z0-9]+/ig) ?? []))),
    passages: passages.map((p,i) => ({ anchor: `[${id}.${i+1}]`,...p })),
  }));
}

/** Re-run the same numeric summary offline. User data is read as JSON, never interpolated into the script. */
export const reproduceStatistics = `"""Run python3 statistics_replay.py measurements.json with Python 3."""
import json
import sys

with open(sys.argv[1], encoding='utf-8') as stream:
    sources = json.load(stream)
for source in sources:
    for series in source['series']:
        values = [v for v in series['values'] if v is not None]
        print(json.dumps(dict(
            source=source['id'], sha256=source['sha'], label=series['label'],
            unit=series['unit'], n=len(values), missing=len(series['values']) - len(values),
            min=min(values), max=max(values),
            mean=float(format(sum(map(float, values)) / len(values), '.8g'))
        ), ensure_ascii=False))
`;
