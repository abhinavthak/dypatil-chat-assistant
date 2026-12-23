// Writes kb/summary.json: a small per-page view of kb/site.json for the admin panel.
// Run after scripts/build-kb.mjs. The full knowledge base is too large to load in the browser.
import { readFile, stat, writeFile } from 'node:fs/promises';

const kb = JSON.parse(await readFile(new URL('../kb/site.json', import.meta.url), 'utf8'));
const PROGRAMS = [['MBAP', /mba-plus/], ['BBAP', /bba-plus/], ['MCAP', /mca-plus/], ['BCAP', /bca-plus/], ['MBA', /online-mba/], ['BBA', /online-bba/], ['MCA', /online-mca/], ['BCA', /online-bca/]];
const pages = new Map();
for (const c of kb.chunks) {
  let p = pages.get(c.url);
  if (!p) {
    const path = new URL(c.url).pathname;
    p = { url: c.url, path, title: c.title, kind: c.kind, program: (PROGRAMS.find(([, re]) => re.test(path)) || [null])[0], passages: 0, sections: [], sample: '' };
    pages.set(c.url, p);
  }
  p.passages++;
  if (c.section && !p.sections.includes(c.section) && p.sections.length < 12) p.sections.push(c.section);
  if (!p.sample) p.sample = c.text.replace(/\s+/g, ' ').slice(0, 220);
}
const list = [...pages.values()];
const out = {
  site: kb.site,
  built: (await stat(new URL('../kb/site.json', import.meta.url))).mtime.toISOString(),
  pages: list.length,
  passages: kb.chunks.length,
  indexed: kb.chunks.filter(c => c.kind !== 'blog').length,
  list: list.sort((a, b) => (a.kind === 'blog') - (b.kind === 'blog') || b.passages - a.passages),
};
await writeFile(new URL('../kb/summary.json', import.meta.url), JSON.stringify(out));
console.log(`summary: ${out.pages} pages, ${out.passages} passages, ${out.indexed} indexed`);
