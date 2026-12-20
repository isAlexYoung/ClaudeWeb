import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';

import { parseString } from '@fast-csv/parse';

import { workbookRows } from '@/modules/research/services/workbook.service.js';
import type { ResearchSource } from '@/shared/types.js';

function pdfText(bytes: Buffer): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile('pdftotext', ['-enc', 'UTF-8', '-', '-'], {
      timeout: 15000, maxBuffer: 1024 * 1024, windowsHide: true,
    }, (error, text) => {
      if (!error) return resolve(text);
      reject(new Error(String(error.code) === 'ENOENT' ? 'poppler_missing' : 'pdf_error'));
    });
    child.stdin?.on('error', () => { /* Exit status is authoritative. */ });
    child.stdin?.end(bytes);
  });
}

function csvTable(text: string): Promise<string[][]> {
  return new Promise((resolve, reject) => {
    const rows: string[][] = [];
    parseString(text, { ignoreEmpty: true, trim: true, maxRows: 1002 })
      .on('data', row => rows.push(row))
      .on('error', () => reject(new Error('invalid_csv')))
      .on('end', () => resolve(rows));
  });
}

function analyze(source: ResearchSource, table: string[][]) {
  const [headers, ...rows] = table;
  if (!headers?.length || !rows.length || rows.length > 1000 || headers.length > 30
    || headers.some(h => !h || h.length > 100) || new Set(headers).size !== headers.length
    || rows.some(row => row.length !== headers.length)) throw new Error('invalid_csv');
  headers.forEach((label, i) => {
    const values = rows.map(row => row[i] === '' ? null :
      /^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?$/i.test(row[i]) ? Number(row[i]) : NaN);
    if (!values.some(v => v !== null) || values.some(v => v !== null && (!Number.isFinite(v) || Math.abs(v) > 1e100))) return;
    const unit = label.match(/[（(\[]([^（）()[\]]{1,40})[）)\]]$/)?.[1]?.trim() ?? '';
    source.series.push({ label, unit, values });
  });
  if (!source.series.length) throw new Error('no_numbers');
  for (let i = 0; i < rows.length; i += 12) {
    const slice = rows.slice(i, i + 12);
    source.passages.push({
      at: `${/\.xlsx$/i.test(source.name) ? 'XLSX' : 'CSV'} #${i + 2}–${i + 1 + slice.length}`,
      text: JSON.stringify([headers, ...slice]),
    });
  }
}

/** Read an upload without opening user-supplied paths, macros or remote URLs. */
export async function indexMaterial(file: { name: string; data: string }, n: number, version = 1) {
  const bytes = Buffer.from(file.data, 'base64');
  if (!bytes.length || bytes.length > 6 * 1024 * 1024) throw new Error('file_size');
  const source: ResearchSource = {
    id: `S${n}`, name: file.name, bytes: bytes.length, version,
    sha: createHash('sha256').update(bytes).digest('hex'), series: [], passages: [],
  };
  if (!/\.(pdf|txt|md|bib|ris|docx|csv|xlsx)$/i.test(file.name)) throw new Error('format');
  if (/\.docx$/i.test(file.name)) {
    const rows = await workbookRows(bytes,'docx');
    if (!rows.length) throw new Error('empty');
    if (rows.length > 250) throw new Error('too_long');
    source.passages = rows.map(([text],i) => ({at:'DOCX ¶'+(i+1),text}));
    return source;
  }
  if (/\.xlsx$/i.test(file.name)) {
    analyze(source, await workbookRows(bytes));
    return source;
  }
  const pdf = /\.pdf$/i.test(file.name);
  let text: string;
  try {
    text = pdf ? await pdfText(bytes) : new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch (error) {
    if (pdf) throw error;
    throw new Error('encoding');
  }
  if (!text.trim() || text.includes('\0')) throw new Error('empty');
  if (text.length > 80000) throw new Error('too_long');
  if (/\.(bib|ris)$/i.test(file.name)) {
    const ris = /\.ris$/i.test(file.name);
    const entries = text.replace(/\r/g,'').split(ris ? /(?=^TY\s*-)/m : /(?=^@\w+\s*[{(])/m)
      .map(row=>row.trim()).filter(row=>ris ? /^TY\s*-/.test(row) : /^@(?!comment|string|preamble)\w+\s*[{(]/i.test(row));
    source.passages = entries.map((text,i)=>({at:(ris?'RIS':'BibTeX')+' #'+(i+1),text}));
    if (!entries.length) throw new Error('format');
  }
  else if (/\.csv$/i.test(file.name)) analyze(source, await csvTable(text));
  else {
    text.split('\f').forEach((page, pageIndex) => {
      for (let offset = 0; offset < page.length; offset += 1800) {
        const part = page.slice(offset, offset + 1800).trim();
        if (part) source.passages.push({ at: pdf ? `p. ${pageIndex + 1} · ${offset + 1}` : `#${offset + 1}`, text: part });
      }
    });
  }
  if (!source.passages.length || source.passages.length > 250) throw new Error('too_long');
  return source;
}

/** Reproducible descriptive statistics, retaining missing observations in the chart. */
export function statistics(s: ResearchSource['series'][number]) {
  const values = s.values.filter((v): v is number => v !== null);
  return { label: s.label, unit: s.unit, n: values.length, missing: s.values.length - values.length,
    min: Math.min(...values), max: Math.max(...values),
    mean: Number((values.reduce((sum, v) => sum + v, 0) / values.length).toPrecision(8)) };
}
