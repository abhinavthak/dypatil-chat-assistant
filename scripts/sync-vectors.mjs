#!/usr/bin/env node
// Sends the knowledge base passages to Cloudflare's search index (Vectorize) so the answer
// worker can find them. Each passage is turned into a 384-number embedding with the open source
// bge-small model on Workers AI. Only new or changed passages are sent; removed ones are deleted.
// kb/vector-ids.json records what's already in the index, so a run that stops halfway
// (for example at the free daily limit) carries on from there next time.
//
// Needs two environment variables (GitHub secrets in the workflow):
//   CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN (permissions: Workers AI Read, Vectorize Edit)
//
//   node scripts/sync-vectors.mjs          # send what changed
//   node scripts/sync-vectors.mjs --full   # send everything again

import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const ACCOUNT = process.env.CLOUDFLARE_ACCOUNT_ID;
const TOKEN = process.env.CLOUDFLARE_API_TOKEN;
const INDEX = process.env.VECTORIZE_INDEX || 'dypatil-site';
const MODEL = '@cf/baai/bge-small-en-v1.5';
const DIMS = 384;
const EMBED_BATCH = 50, UPSERT_BATCH = 500, DELETE_BATCH = 100;
const KB = new URL('../kb/site.json', import.meta.url);
const IDS = new URL('../kb/vector-ids.json', import.meta.url);
const API = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}`;

if (!ACCOUNT || !TOKEN) { console.error('Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN.'); process.exit(1); }

async function cf(path, init = {}) {
  const res = await fetch(API + path, { ...init, headers: { authorization: `Bearer ${TOKEN}`, ...(init.headers || {}) } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.success === false) {
    const msg = (body.errors || []).map(e => `${e.code}: ${e.message}`).join('; ') || res.statusText;
    const err = new Error(`${init.method || 'GET'} ${path} failed (${res.status}): ${msg}`); err.status = res.status; throw err;
  }
  return body.result;
}

async function ensureIndex() {
  try { await cf(`/vectorize/v2/indexes/${INDEX}`); return; }
  catch (e) { if (e.status !== 404 && e.status !== 410) throw e; }
  console.log(`Creating search index ${INDEX}`);
  await cf('/vectorize/v2/indexes', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: INDEX, description: 'dypatiledu.com passages for the admissions assistant', config: { dimensions: DIMS, metric: 'cosine' } }) });
}

const idOf = c => createHash('sha1').update(c.url + '\n' + c.section + '\n' + c.text).digest('hex').slice(0, 32);

async function main() {
  // Blog posts are left out: they describe universities in general and crowd out the programme pages.
  const chunks = JSON.parse(await readFile(KB, 'utf8')).chunks.filter(c => c.kind !== 'blog');
  const full = process.argv.includes('--full');
  let done = new Set();
  if (!full) { try { done = new Set(JSON.parse(await readFile(IDS, 'utf8'))); } catch {} }

  const wanted = new Map(chunks.map(c => [idOf(c), c]));
  const toAdd = [...wanted].filter(([id]) => !done.has(id));
  const toDelete = [...done].filter(id => !wanted.has(id));
  console.log(`${wanted.size} passages: ${toAdd.length} to send, ${toDelete.length} to remove`);
  const save = () => writeFile(IDS, JSON.stringify([...done].sort()));

  await ensureIndex();

  for (let i = 0; i < toDelete.length; i += DELETE_BATCH) {
    const ids = toDelete.slice(i, i + DELETE_BATCH);
    await cf(`/vectorize/v2/indexes/${INDEX}/delete_by_ids`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids }) });
    ids.forEach(id => done.delete(id)); await save();
  }

  for (let i = 0; i < toAdd.length; i += UPSERT_BATCH) {
    const batch = toAdd.slice(i, i + UPSERT_BATCH), lines = [];
    for (let j = 0; j < batch.length; j += EMBED_BATCH) {
      const part = batch.slice(j, j + EMBED_BATCH);
      const out = await cf(`/ai/run/${MODEL}`, { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: part.map(([, c]) => `${c.title}. ${c.section}. ${c.text}`.slice(0, 2000)) }) });
      part.forEach(([id, c], k) => lines.push(JSON.stringify({ id, values: out.data[k],
        metadata: { url: c.url, title: c.title.slice(0, 200), section: (c.section || '').slice(0, 200), kind: c.kind, text: c.text.slice(0, 2400) } })));
    }
    const form = new FormData();
    form.append('vectors', new Blob([lines.join('\n')], { type: 'application/x-ndjson' }), 'vectors.ndjson');
    await cf(`/vectorize/v2/indexes/${INDEX}/upsert`, { method: 'POST', body: form });
    batch.forEach(([id]) => done.add(id)); await save();
    console.log(`  sent ${Math.min(i + UPSERT_BATCH, toAdd.length)} of ${toAdd.length}`);
  }
  await save();
  console.log(`Search index ${INDEX} is up to date: ${done.size} passages.`);
}

main().catch(e => {
  console.error(e.message);
  console.error('Progress so far is saved in kb/vector-ids.json. The next run carries on from there.');
  process.exit(1);
});
