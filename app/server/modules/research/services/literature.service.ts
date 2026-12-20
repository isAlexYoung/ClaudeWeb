import { z } from 'zod';

let nextSearch = 0;
const item = z.object({
  DOI:z.string().max(300),title:z.array(z.string()).min(1),
  author:z.array(z.object({given:z.string().optional(),family:z.string().optional()})).optional(),
  issued:z.object({'date-parts':z.array(z.array(z.number().nullable()))}).optional(),
  'container-title':z.array(z.string()).optional(),
});

/** Explicit user searches only. The Research routes supply a query, never files, cookies or a destination URL. */
export async function searchLiterature(query:string) {
  if (Date.now()<nextSearch) throw new Error('search_limit');
  nextSearch = Date.now()+1500;
  const url = new URL('https://api.crossref.org/works');
  url.searchParams.set('query.bibliographic',query);
  url.searchParams.set('rows','8');
  url.searchParams.set('select','DOI,title,author,issued,container-title');
  try {
    const response = await fetch(url,{redirect:'error',signal:AbortSignal.timeout(9000),headers:{Accept:'application/json'}});
    if (response.status===429) {
      nextSearch = Date.now()+30000;
      throw new Error('search_limit');
    }
    if (!response.ok || !response.body) throw new Error();
    const chunks:Buffer[] = [];
    let size = 0;
    for await (const part of response.body) {
      size += part.length;
      if (size>1024*1024) throw new Error();
      chunks.push(Buffer.from(part));
    }
    const list = z.array(z.unknown()).max(8).parse(JSON.parse(Buffer.concat(chunks).toString()).message.items);
    const clean = (s:string) => s.replace(/[\r\n\t]+/g,' ').trim().slice(0,500);
    return list.flatMap(row=>{
      const parsed = item.safeParse(row);
      if (!parsed.success) return [];
      const v = parsed.data;
      return [{doi:clean(v.DOI), title:clean(v.title[0]), journal:clean(v['container-title']?.[0]??''),
        authors:(v.author??[]).slice(0,25).map(a=>clean([a.given,a.family].filter(Boolean).join(' '))),
        year:v.issued?.['date-parts'][0]?.[0] ?? null, query:clean(query), retrieved:new Date().toISOString()}];
    });
  } catch (e) {
    if (e instanceof Error && e.message==='search_limit') throw e;
    throw new Error('search_offline');
  }
}
