# Answers from the website

After the assistant has collected a learner's details, typed questions are answered by an
open source model that reads only the dypatiledu.com website.

```
chat page ──question, programme, qualification──▶ Cloudflare Worker ──▶ Llama 3.1 8B (Workers AI)
                                                      │
                                       finds the 6 best passages in kb/site.json
```

- **Knowledge base:** `scripts/build-kb.mjs` reads every page in the site's sitemap (programme,
  fees, eligibility, syllabus, admissions, policies and the blog) and writes `kb/site.json`.
  The GitHub workflow `Refresh knowledge base` reruns it every Monday and commits any change.
  You can also run it by hand from the Actions tab.
- **Search:** keyword search (BM25) over the passages, nudged towards the programme the learner
  picked and towards programme pages over blog posts.
- **Model:** `@cf/meta/llama-3.1-8b-instruct-fp8-fast` on Cloudflare Workers AI. It's told to
  answer only from the passages and to say `NO_ANSWER` otherwise. The chat then shows its usual
  "I don't want to guess" message with the talk-to-a-counsellor button.
- **No secrets in the page.** The model runs behind the Worker's AI binding, so there's no API key
  anywhere. The page sends the question, the programme and the highest qualification. It never
  sends the learner's name, phone or email.
- **If the Worker is down or not set,** the chat falls back to its built-in topics, as before.

## Deploy

1. Make a Cloudflare account. Workers AI's open models are free up to 10,000 "neurons" a day,
   which is roughly 400 questions. After that it's about $0.011 per 1,000 neurons.
2. Turn on the **Workers Paid** plan ($5 a month). Loading the 8 MB knowledge base takes about
   0.7 seconds of CPU when the Worker starts, and the free plan stops a request after 10 ms.
3. From this folder:
   ```
   npx wrangler login
   npx wrangler deploy
   ```
   Wrangler prints the Worker's address, like `https://dypatil-assistant-answers.<you>.workers.dev`.
4. Try it without changing the site: open the chat page with
   `?api=https://dypatil-assistant-answers.<you>.workers.dev` at the end of its address.
5. To make it permanent, paste the address into `ANSWER_API_URL` near the top of the script in
   `index.html`.

Before this branch is merged, `kb/site.json` only exists on the branch. To test then, deploy with:
```
npx wrangler deploy --var KB_URL:https://raw.githubusercontent.com/abhinavthak/dypatil-chat-assistant/llm-answers/kb/site.json
```

## Settings (in `wrangler.toml`)

| Setting | What it does |
|---|---|
| `MODEL` | The Workers AI model. Smaller and cheaper: `@cf/meta/llama-3.2-3b-instruct`. |
| `KB_URL` | Where the Worker reads the knowledge base. Defaults to `main`. |
| `ALLOWED_ORIGINS` | Sites allowed to call the Worker. Add your custom domain if the page moves. |
| `RATE_LIMITER` | Optional per-visitor limit, commented out. |

Llama 3.1 is open-weight under Meta's Llama licence. If you need a licence like Apache 2.0, swap
`MODEL` for another Workers AI model with that licence and test a few questions first.
