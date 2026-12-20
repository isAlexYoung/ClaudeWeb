import { execFile } from 'node:child_process';

// Use only the standard library shipped on supported VPS images. No extraction to disk,
// formulas, external relationships, macros, or unbounded expansion of uploaded archives.
const reader = String.raw`
import io, json, re, sys, zipfile, xml.etree.ElementTree as ET
if sys.platform == "linux":
    import resource
    resource.setrlimit(resource.RLIMIT_AS, (192*1024*1024, 192*1024*1024))
def require(ok):
    if not ok: raise ValueError()
z = zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()))
names = z.namelist()
require(len(names) < 512 and len(set(names)) == len(names))
require(all(not n.startswith('/') and '\\' not in n and ':' not in n and '..' not in n.split('/') for n in names))
require(all((i.external_attr >> 16) & 0o170000 != 0o120000 for i in z.infolist()))
require(not any(n.lower().endswith('vbaproject.bin') for n in names))
def xml(name):
    with z.open(name) as f:
        raw = f.read(4000001)
    require(len(raw) <= 4000000 and b'<!' not in raw and b'\x00' not in raw)
    return ET.fromstring(raw)
def label(node):
    return ''.join(t.text or '' for t in node.iter('{http://schemas.openxmlformats.org/spreadsheetml/2006/main}t')).strip()
if sys.argv[1] == 'docx':
    root = xml('word/document.xml')
    paragraphs = [''.join(t.text or '' for t in p.findall('.//{*}t')).strip() for p in root.findall('.//{*}p')]
    print(json.dumps([[p] for p in paragraphs if p]))
    sys.exit()
require([n for n in names if re.fullmatch(r'xl/worksheets/sheet\d+\.xml', n)] == ['xl/worksheets/sheet1.xml'])
strings = [label(item) for item in xml('xl/sharedStrings.xml')] if 'xl/sharedStrings.xml' in names else []
rows = []
size = 0
for row in xml('xl/worksheets/sheet1.xml').findall('.//{*}sheetData/{*}row'):
    r = int(row.get('r'))
    require(len(rows) < r <= 1001)
    while len(rows) < r: rows.append([])
    cells = rows[-1]
    for c in row.findall('{*}c'):
        require(c.find('{*}f') is None)
        letters = re.fullmatch(r'([A-Z]{1,2})\d+', c.get('r')).group(1)
        col = 0
        for a in letters: col = col*26 + ord(a)-64
        require(len(cells) < col <= 30)
        v = c.findtext('{*}v', '')
        kind = c.get('t', 'n')
        require(kind in ('s', 'n', 'str', 'inlineStr'))
        if kind == 's':
            require(0 <= int(v) < len(strings))
            v = strings[int(v)]
        if kind == 'inlineStr': v = label(c)
        size += len(v)
        require(size <= 80000)
        cells.extend(['']*(col-len(cells)-1))
        cells.append(v.strip())
for row in rows:
    row.extend(['']*(len(rows[0])-len(row)))
print(json.dumps(rows))
`;

/** Parse one tab of literal data in a bounded subprocess. */
export function workbookRows(bytes: Buffer, kind: 'xlsx'|'docx' = 'xlsx'): Promise<string[][]> {
  return new Promise((resolve,reject) => {
    const child = execFile(process.platform === 'win32' ? 'python' : 'python3', ['-I','-c',reader,kind],
      { timeout:10000, maxBuffer:1048576, windowsHide:true }, (error,text) => {
        try {
          if (error) throw error;
          resolve(JSON.parse(text));
        } catch { reject(new Error('invalid_'+kind)); }
      });
    child.stdin?.on('error', () => { /* The process result reports the failure. */ });
    child.stdin?.end(bytes);
  });
}
