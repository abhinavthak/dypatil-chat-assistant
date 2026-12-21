# Answers from the website

After the assistant has collected a learner's details, typed questions are answered by an
open source model that reads only the dypatiledu.com website. Everything runs on Cloudflare's
free plan.

```
chat page ──question, programme, qualification──▶ Cloudflare Worker
                                                    │ 1. finds the 5 closest passages (Vectorize)
                                                    │ 2. asks Llama 3.1 8B to answer from them (Workers AI)
                                                    ▼
                                          answer + links to the pages used
```

- **Knowledge base:** `scripts/build-kb.mjs` reads every page in the site's sitemap (programme,
  fees, eligibility, syllabus, admissions, policies and the blog) and writes `kb/site.json`.
- **Search index:** `scripts/sync-vectors.mjs` turns each passage into an embedding with the open
  source bge-small model and stores it in a Cloudflare Vectorize index called `dypatil-site`.
  It creates the index the first time, and after that only sends new or changed passages.
- **Refresh:** the GitHub workflow `Refresh knowledge base` runs both scripts every Monday, and
  whenever either script changes. You can also run it from the Actions tab.
- **Model:** `@cf/meta/llama-3.1-8b-instruct-fp8-fast` on Workers AI. It's told to answer only
  from the passages and to say `NO_ANSWER` otherwise. The chat then shows its usual "I don't want
  to guess" message with the talk-to-a-counsellor button.
- **No secrets in the page.** The models run behind the Worker's AI binding. The page sends the
  question, the programme and the highest qualification. It never sends the learner's name,
  phone or email.
- **If the Worker is down or not set,** the chat falls back to its built-in topics, as before.

## Free plan limits

| What | Free allowance | This setup |
|---|---|---|
| Workers AI | 10,000 neurons a day | About 20 per question, so roughly 450 questions a day. The first full index build uses about 3,000. |
| Vectorize storage | 5 million stored dimensions | About 9,300 passages × 384 ≈ 3.6 million |
| Vectorize queries | 30 million queried dimensions a month | About 68,000 questions a month |
| Worker CPU | 10 ms per request | A few ms: the heavy work happens in Cloudflare's services |

Past the Workers AI daily allowance, questions fail until midnight UTC and the chat falls back to
its built-in topics.

## Set up (once)

1. **Cloudflare account.** Sign up at cloudflare.com (free plan). Copy your **Account ID** from
   the dashboard (Workers & Pages, right-hand side).
2. **API token for GitHub.** In Cloudflare, My Profile > API Tokens > Create Token > Custom token,
   with two account permissions: **Workers AI: Read** and **Vectorize: Edit**.
3. **GitHub secrets.** In this repo, Settings > Secrets and variables > Actions, add
   `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`.
4. **Build the index.** Merge the pull request (or run `Refresh knowledge base` from the Actions
   tab). The run creates the `dypatil-site` index and fills it, and commits `kb/vector-ids.json`.
5. **Deploy the Worker.** From this folder:
   ```
   npx wrangler login
   npx wrangler deploy
   ```
   Wrangler prints the Worker's address, like `https://dypatil-assistant-answers.<you>.workers.dev`.
6. **Try it** without changing the site: open the chat page with
   `?api=https://dypatil-assistant-answers.<you>.workers.dev` at the end of its address.
7. **Make it permanent:** paste the address into `ANSWER_API_URL` near the top of the script in
   `index.html`.

## Settings (in `wrangler.toml`)

| Setting | What it does |
|---|---|
| `MODEL` | The Workers AI model. Smaller: `@cf/meta/llama-3.2-3b-instruct`. |
| `ALLOWED_ORIGINS` | Sites allowed to call the Worker. Add your custom domain if the page moves. |
| `RATE_LIMITER` | Optional per-visitor limit, commented out. |

Llama 3.1 is open-weight under Meta's Llama licence. If you need a licence like Apache 2.0, swap
`MODEL` for another Workers AI model with that licence and test a few questions first.
