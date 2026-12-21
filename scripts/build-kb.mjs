#!/usr/bin/env node
// Builds the assistant's knowledge base from the public D Y Patil Online website.
// Reads every page in the site's sitemap, keeps the readable text, and writes
// kb/site.json: small passages with their page title, section and URL.
// No dependencies: needs Node 18 or later.
//
//   node scripts/build-kb.mjs            # whole site, blog included
//   node scripts/build-kb.mjs --no-blog  # programme and admissions pages only

import { mkdir, writeFile } from 'node:fs/promises';

const SITE = 'https://www.dypatiledu.com';
const OUT = new URL('../kb/site.json', import.meta.url);
const UA = 'Mozilla/5.0 (compatible; dypatil-chat-assistant-kb/1.0; +https://github.com/abhinavthak/dypatil-chat-assistant)';
const CONCURRENCY = 4;
const CHUNK = 1400; // characters per passage, roughly 350 tokens. Fewer, larger passages keep the search index inside Cloudflare's free 5 million dimensions.
const noBlog = process.argv.includes('--no-blog');

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function get(url, tries = 3) {
  for (let i = 1; i <= tries; i++) {
    try {
      const res = await fetch(url, { headers: { 'user-agent': UA, accept: 'text/html,application/xml' }, redirect: 'follow' });
      if (res.ok) return { text: await res.text(), url: res.url };
      if (res.status === 404) return null;
      console.warn(`  ${res.status} on ${url} (try ${i})`);
    } catch (e) { console.warn(`  ${e.message} on ${url} (try ${i})`); }
    await sleep(1500 * i);
  }
  return null;
}

/* ---------- HTML to text ---------- */
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', ndash: '–', mdash: '—', hellip: '…', rupee: '₹', bull: '•', copy: '©', reg: '®', trade: '™' };
const decode = s => s
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
  .replace(/&([a-z]+);/gi, (m, n) => ENT[n.toLowerCase()] ?? m);
const clean = s => decode(s.replace(/<[^>]+>/g, ' ')).replace(/[ \t\u00a0]+/g, ' ').trim();

// FAQ answers often sit in JSON-LD or collapsed accordions, so read the structured data too.
function faqsFromJsonLd(html) {
  const out = [];
  for (const m of html.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    let data; try { data = JSON.parse(m[1].trim()); } catch { continue; }
    const walk = n => {
      if (!n || typeof n !== 'object') return;
      if (Array.isArray(n)) return n.forEach(walk);
      if (n['@type'] === 'Question' && n.name && n.acceptedAnswer) out.push(`Q: ${clean(String(n.name))}\nA: ${clean(String(n.acceptedAnswer.text || ''))}`);
      Object.values(n).forEach(walk);
    };
    walk(data);
  }
  return out;
}

function pageText(html) {
  const title = clean((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '').replace(/\s*[|–-]\s*D\.?\s*Y\.?\s*Patil.*$/i, '');
  const description = clean((html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)/i) || [])[1] || '');
  let body = (html.match(/<body[^>]*>([\s\S]*)<\/body>/i) || [, html])[1];
  body = body
    .replace(/<(script|style|noscript|svg|template|iframe|canvas)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<h([1-4])[^>]*>([\s\S]*?)<\/h\1>/gi, (_, l, t) => `\n\n§${clean(t)}\n`)
    .replace(/<li[^>]*>/gi, '\n- ')
    .replace(/<(td|th)[^>]*>/gi, ' | ')
    .replace(/<\/(p|div|section|article|tr|ul|ol|table|header|footer|nav|main|aside|details|summary|button|a)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n');
  const lines = decode(body.replace(/<[^>]+>/g, ' '))
    .split('\n').map(l => l.replace(/[ \t\u00a0]+/g, ' ').replace(/^(\s*\|\s*)+/, '').trim())
    .filter(l => l && l !== '-' && !/^[|\s-]+$/.test(l));
  return { title, description, lines, faqs: faqsFromJsonLd(html) };
}

/* ---------- Passages ---------- */
function chunk(page, boiler) {
  const sections = []; let cur = { head: '', lines: [] };
  for (const l of page.lines) {
    if (boiler.has(l)) continue;
    if (l.startsWith('§')) { if (cur.lines.length) sections.push(cur); cur = { head: l.slice(1), lines: [] }; }
    else cur.lines.push(l);
  }
  if (cur.lines.length) sections.push(cur);
  if (page.faqs.length) sections.push({ head: 'Frequently asked questions', lines: page.faqs });
  const out = [];
  for (const s of sections) {
    let buf = '';
    const flush = () => { if (buf.trim().length > 40) out.push({ section: s.head, text: buf.trim() }); buf = ''; };
    for (const l of s.lines) {
      if (buf && buf.length + l.length > CHUNK) flush();
      buf += (buf ? '\n' : '') + (l.length > CHUNK * 2 ? l.slice(0, CHUNK * 2) : l);
    }
    flush();
  }
  return out;
}

async function main() {
  const map = await get(`${SITE}/sitemap.xml`);
  if (!map) throw new Error('Could not read the sitemap');
  let urls = [...new Set([...map.text.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map(m => decode(m[1])))]
    .filter(u => u.startsWith(SITE));
  if (noBlog) urls = urls.filter(u => !/\/blog\/./.test(u));
  console.log(`${urls.length} pages in the sitemap`);

  const pages = []; let i = 0;
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    while (i < urls.length) {
      const url = urls[i++];
      const res = await get(url);
      if (!res) { console.warn(`  skipped ${url}`); continue; }
      pages.push({ url, ...pageText(res.text) });
      await sleep(250);
    }
  }));

  // Lines that repeat on many pages are menus, footers and form labels.
  // They're kept once, on a site-wide page, instead of in every passage.
  const count = new Map();
  pages.forEach(p => new Set(p.lines).forEach(l => count.set(l, (count.get(l) || 0) + 1)));
  const boiler = new Set([...count].filter(([l, n]) => n >= Math.max(5, pages.length * 0.3) && !l.startsWith('§')).map(([l]) => l));

  // Programme and admissions pages first, so a passage that also appears in a blog post is kept on the main page.
  pages.sort((a, b) => /\/blog\/./.test(a.url) - /\/blog\/./.test(b.url) || a.url.localeCompare(b.url));
  const chunks = [], seen = new Set();
  for (const p of pages) {
    const kind = /\/blog\/./.test(p.url) ? 'blog' : 'page';
    const parts = chunk(p, boiler);
    if (p.description && parts.length) parts[0].text = p.description + '\n' + parts[0].text;
    for (const c of parts) {
      // Pages repeat whole blocks (for example a desktop and a mobile copy). Keep each passage once.
      const key = c.text.toLowerCase().replace(/[^a-z0-9₹]+/g, ' ').trim();
      if (seen.has(key)) continue;
      seen.add(key);
      chunks.push({ id: chunks.length, url: p.url, title: p.title || p.url, kind, ...c });
    }
  }
  const common = [...boiler].filter(l => l.length > 25 && !/^(home|apply|enquire|menu|close|submit|read more|know more)/i.test(l));
  if (common.length) chunks.push({ id: chunks.length, url: SITE, title: 'Site-wide details (header and footer)', kind: 'page', section: '', text: common.join('\n').slice(0, CHUNK * 3) });

  if (pages.length < urls.length * 0.8) { console.error('Fewer than 80% of pages were read. Keeping the old knowledge base.'); process.exit(1); }
  await mkdir(new URL('.', OUT), { recursive: true });
  await writeFile(OUT, JSON.stringify({ site: SITE, pages: pages.length, chunks }));
  console.log(`Wrote ${chunks.length} passages from ${pages.length} pages to kb/site.json`);
}

main().catch(e => { console.error(e); process.exit(1); });
