# AbsloCheck — Free Plagiarism Checker & Writing Tools

Static site (GitHub Pages ready) + one Cloudflare Worker for Web Scan.
Free for users: no paid plans, no sign-up, no credits sold.
Sister site of AbsloPix and AbsloVid; footer links https://abslorank.top/,
https://pix.abslorank.top and https://vid.abslorank.top.

**Nothing here is deployed yet.** This folder is the complete local build.
Deployment (GitHub push, `check.abslorank.top` subdomain, Cloudflare and
Tavily accounts) is a later, separate decision.

## What's inside

- `index.html` — plagiarism checker (Web / Academic / Compare / Manual),
  documents up to 10,000 words in parts, PDF/DOCX reports, local history.
- `tools/` — 22 tool pages (compare, citation, writing, utility, OCR eng+urd).
- `blog/` — 8 original guides. Plus How It Works, FAQ, About, Contact,
  Privacy, Terms, Disclaimer, custom 404.
- `assets/config.js` — **the one config file** (see below).
- `assets/core.js` — text engine (sentences incl. Urdu ۔ ؟, shingles,
  Jaccard, longest common phrase, readability, DOCX/PDF writers).
- `assets/checker.js`, `assets/tools.js`, `assets/app.js`, `assets/app.css`.
- `assets/match-worker.js` — Web Worker so matching never freezes the page.
- `worker.js` — Cloudflare Worker (search proxy + URL import + optional AI).
- `sw.js` + `manifest.webmanifest` — installable PWA; browser-only tools
  work offline. `sitemap.xml`, `robots.txt` included.

## Change the name / domain / limits (ONE file)

Edit `assets/config.js` only:

- `siteName` — interface, titles and headings update at load.
- `domain` — canonical placeholder is `https://check.abslorank.top`.
  Note: sitemap.xml, robots.txt and canonical tags are prerendered with
  that domain; if the domain changes, rebuild (see below) or find/replace
  the domain in HTML/XML.
- `limits.maxDocumentWords` (10,000), `maxWordsPerScan` (1,000 per part),
  `maxPhrasesPerWebScan` (6), `smartPhrases` (12), `maxFileMB` (10).
- `workerUrl` — paste the deployed Worker URL here to switch on Web Scan,
  URL import and AI paraphrase. Empty = site fully usable, Web Scan
  honestly reports it is not set up.
- `turnstileSiteKey` — optional; empty = no Turnstile (Worker still
  rate-limits).
- `adsEnabled` / `analyticsEnabled` — keep `false` until a real AdSense
  publisher ID exists. When true, reserved ad slots and the cookie
  consent banner appear. No empty ad boxes are shown while off.

Name note: an exact search on 30 Dec 2026 found no existing "AbsloCheck"
tool site. That is not a trademark guarantee — check again before launch.

## API facts (verified 30 Dec 2026 — re-check before launch)

- **Tavily** free Researcher plan: 1,000 credits/month, no card; basic
  search = 1 credit; rate limit 100 requests/minute account-wide.
  At ~6 searches per 1,000-word scan that is roughly **150 web scans a
  month for the whole site**. Google Custom Search and Bing Search APIs
  are deliberately not used. Provider is swappable in `worker.js`
  (Serper/Brave adapter stubs included, Tavily implemented).
- **LanguageTool** public API: 20 requests/min/IP, 75 KB/min, 20 KB per
  request, no key, requires a visible followable link to
  languagetool.org (present on the grammar page). Called directly from
  the visitor's browser on button click only; no availability guarantee.
- **Wikipedia API**: free, CORS via `origin=*`. **Crossref**: free,
  polite pool. **OpenAlex**: metered since 2026 — keyless ≈ $0.10/day
  per IP, free key $1/day, search ≈ $0.001. Academic Scan runs direct
  from the visitor's browser so budgets are per-visitor.
- **Cloudflare Workers** free: 100k requests/day; KV 1k writes/day
  (search cache uses Cache API, KV only for counters); Workers AI
  10,000 neurons/day shared (optional paraphrase).
- **Open Library**: free ISBN lookup.

## Capacity: 100 users at once

- Compare / Manual / all browser tools: each visitor's own device does
  the work — 100 or 10,000 simultaneous users make no difference.
- Academic Scan: per-visitor IP budgets at Wikipedia/Crossref/OpenAlex.
- Web Scan is the bottleneck: 100 simultaneous scans × ~6 searches =
  ~600 requests/credits — 6× Tavily's per-minute limit and most of the
  monthly quota at once. Protections built in:
  1. Client sends phrase searches in staggered batches of 3, retries
     "busy" (429) with exponential backoff + jitter, and shows an honest
     busy state. Failed parts are marked **Not checked**, never scored
     as if complete.
  2. Worker runs searches sequentially with a stagger.
  3. Three caps in the Worker: per-visitor daily scans (default 2),
     **site-wide daily scans (default 10)** so one busy day cannot burn
     the month, and monthly credits (default 900 of 1,000).
  4. Repeated phrases are cached for 7 days at zero credit cost.
- Long documents: Smart check = 12 phrases spread across the document,
  counts as 2 scans. Deep check ≈ 6 searches per 1,000 words
  (7,000 words ≈ 42 credits) and only runs if all caps allow it.

## Deploy the static site (GitHub Pages)

1. Create a GitHub repo (e.g. `abslocheck`) and push this folder's
   contents to `main` (root = site root). Enable 2FA on the GitHub
   account first.
2. Repo → Settings → Pages → deploy from `main` / root.
3. Add the custom domain `check.abslorank.top` in Pages settings, then
   at Spaceship add a CNAME record `check → developersbiuro.github.io`
   (same pattern as pix/vid). Wait for DNS, then enable Enforce HTTPS.
4. Submit `https://check.abslorank.top/sitemap.xml` in Search Console
   under the existing abslorank.top domain property.

The site works before the Worker exists: Web Scan and URL import show a
clear "not set up yet" message; everything else works.

## Deploy the Worker (Web Scan + URL import + optional AI)

Prerequisites: free Cloudflare account, free Tavily account (API key),
Node.js for Wrangler (`npm i -g wrangler`, then `wrangler login`).

1. Create a KV namespace: `wrangler kv namespace create RATE_KV`
   (note the id it prints).
2. Create `wrangler.toml` next to `worker.js`:

   ```toml
   name = "absloCheck-search"
   main = "worker.js"
   compatibility_date = "2026-12-01"

   [vars]
   ALLOWED_ORIGIN = "https://check.abslorank.top"
   SEARCH_PROVIDER = "tavily"
   DAILY_SCANS_PER_VISITOR = "2"
   SITE_DAILY_SCAN_CAP = "10"
   MONTHLY_CREDIT_CAP = "900"

   [[kv_namespaces]]
   binding = "RATE_KV"
   id = "<id from step 1>"

   # Optional AI paraphrase (Workers AI free allowance):
   # [ai]
   # binding = "AI"
   ```

3. Set the secret (never put the key in code or git):
   `wrangler secret put TAVILY_API_KEY` and paste the Tavily key.
4. Optional Turnstile: create a Turnstile widget in the Cloudflare
   dashboard for `check.abslorank.top`; put the **site key** in
   `assets/config.js` (`turnstileSiteKey`) and the **secret** via
   `wrangler secret put TURNSTILE_SECRET`.
5. Deploy: `wrangler deploy`. Copy the `*.workers.dev` URL into
   `assets/config.js` as `workerUrl`, commit and push the site.
6. Test: open the site, run a Web Scan; check `GET <workerUrl>/health`.

Security in the Worker: CORS allow-list, hashed-IP rate limits, SSRF
protection on URL import (private/internal/metadata addresses blocked,
redirects re-validated, size/time limits), Turnstile verification when
configured, clear JSON errors, no provider responses echoed.

## Rebuilding pages

HTML is prerendered by a Python build script kept outside this folder
(`~/workspace/abslocheck-build/build.py` + `tools_data.py` + blog JSON).
Run `python3 build.py` there to regenerate pages after editing content.
Hand-written assets in `assets/` are not overwritten.

## Honesty rules (do not break)

- Never fake or simulate results, percentages or sources.
- Never claim "100% unique/accurate" or "checks the whole internet".
- Always show sources checked + coverage %.
- No AI-detection percentage.
- No AdSense code or publisher ID until a real one exists.
