import { createHash } from 'node:crypto';

import JSZip from 'jszip';

import type { ResearchProject } from '@/shared/types.js';

import { describeSeries } from '../../../../shared/research-analysis.js';

// No uploaded text is interpolated into executable code. Reproduce the workbench's
// observation-index X axis, broken lines at missing values and per-column Y range.
const replay = `"""Python 3.9+, standard library only. Run in a new empty output directory."""
import json, math, hashlib
from pathlib import Path
from xml.sax.saxutils import escape
root = Path(__file__).resolve().parent
raw = (root / 'series.json').read_bytes()
expected = json.loads((root / 'expected.json').read_text(encoding='utf-8'))
if hashlib.sha256(raw).hexdigest() != expected['sha256']:
    raise ValueError('series.json checksum mismatch')
data = json.loads(raw)
color = {'sage':'#479978','blue':'#5689d5','clay':'#d46b42'}[data['color']]
out = Path('replay-output')
out.mkdir(exist_ok=False)
results = []
for i, series in enumerate(data['series']):
    a = series['values']
    b = sorted(v for v in a if v is not None)
    n = len(b)
    low, high = b[0], b[-1]
    mean = sum(map(float,b))/n
    def q(f):
        k = f*(n-1)
        return b[int(k)] + (k%1)*(b[math.ceil(k)]-b[int(k)])
    pad = (q(.75)-q(.25))*1.5
    stats = dict(label=series['label'], unit=series['unit'], n=n, missing=len(a)-n,
        min=low, max=high, mean=mean, median=q(.5), q1=q(.25), q3=q(.75),
        sampleSD=math.sqrt(sum((v-mean)**2 for v in b)/(n-1)) if n>1 else None,
        outlierRows=[j+2 for j,v in enumerate(a) if v is not None and not q(.25)-pad <= v <= q(.75)+pad])
    for key, target in expected['columns'][i].items():
        actual = stats[key]
        if isinstance(target, (float,int)):
            if not math.isclose(actual,target,rel_tol=1e-7,abs_tol=1e-12): raise ValueError(key)
        elif target != actual: raise ValueError(key)
    results.append(stats)
    title = escape(series['label']+' · '+series['unit'])
    svg = ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 194" font-size="12">',
           f'<text x="70" y="15">{title}</text>',f'<text x="70" y="185">Observation 1</text><text x="570" y="185">{len(a)}</text>']
    for k in range(5):
        y = 28+34*k
        svg.append(f'<path stroke="#999" opacity=".35" stroke-dasharray="4 4" d="M70 {y}h500"/><text x="64" text-anchor="end" y="{y+4}">{high-(high-low)*k/4:.4g}</text>')
    prev = None
    for j,v in enumerate(a):
        if v is None:
            prev = None
            continue
        x = 300 if len(a)==1 else 70+j*500/(len(a)-1)
        y = 96 if high==low else 164-136*(v-low)/(high-low)
        if prev is not None:
            svg.append(f'<path stroke="{color}" stroke-width="2" d="M{prev[0]} {prev[1]} L{x} {y}"/>')
        svg.append(f'<circle cx="{x}" cy="{y}" r="{1.6 if len(a)>100 else 3}" fill="{color}"/>')
        prev = (x,y)
    (out / f'figure-{i+1}.svg').write_text(''.join(svg)+'</svg>',encoding='utf-8')
(out / 'statistics.json').write_text(json.dumps(results,ensure_ascii=False,indent=2),encoding='utf-8')
print('Verified',len(results),'columns')
`;

/** Generate a standalone, data-pinned reproduction kit for the selected report or current working sources. */
export async function replayPackage(p:ResearchProject, version:number, source:string) {
  const revision = version===0 ? p : p.versions[version-1];
  const s = revision?.sources.find(item=>item.id===source);
  if (!s?.series.length || s.series.some(c=>!c.unit)) throw new Error('invalid');
  const zip = new JSZip();
  const raw = JSON.stringify({id:s.id,name:s.name,sha:s.sha,version:s.version,color:revision.color,series:s.series});
  zip.file('series.json',raw);
  zip.file('expected.json',JSON.stringify({sha256:createHash('sha256').update(raw).digest('hex'),
    columns:s.series.map(describeSeries)},null,2));
  zip.file('replay.py',replay);
  zip.file('README.txt',[
    'ClaudeWeb Research · '+s.id+' v'+s.version+' · SHA-256 '+s.sha,
    'Python 3.9+ · No packages or network required. Run python3 replay.py in a fresh directory.',
    'Input: extracted numeric columns. X = observation, Y = value in stated unit. Missing points break lines.',
    'Linear quartiles, 1.5 IQR outliers (retained), sample SD (n-1). Relative tolerance 1e-7, absolute 1e-12.',
    '使用 Python 3.9 或更高版本，解压后运行 python3 replay.py。输出见 replay-output，已有目录不会覆盖。',
  ].join('\n'));
  return zip.generateAsync({type:'nodebuffer'});
}
