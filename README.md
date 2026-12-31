# AbsloCheck — Free Plagiarism Checker & Writing Tools

Static site on GitHub Pages (**https://check.abslorank.top/**, live) + one
Cloudflare Worker (`worker.js`, live at
`https://abslocheck-search.abslorank.workers.dev`) for Web Scan, URL import
and optional AI paraphrase. Free for users: no paid plans, no sign-up, no
credits sold. Sister site of AbsloPix and AbsloVid; footer links
https://abslorank.top/, https://pix.abslorank.top and
https://vid.abslorank.top.

**Zero-cost rule:** every service below runs on a free tier. There is no
payment method requirement, no subscription, and **no automatic paid
fallback anywhere** — when a free allowance runs out, that feature stops
with a clear message and reset time, and the browser-only tools keep
working. Paid upgrades are listed only so the owner can recognise (and
refuse) them; nothing in this codebase enables one.

## What's inside

- `index.html` — plagiarism checker (Web / Academic / Compare / Manual),
  documents up to 10,000 words in parts, PDF/DOCX reports, local history.
- `tools/` — 22 tool pages (compare, citation, writing, utility, OCR eng+urd).
- `blog/` — 8 original guides. Plus How It Works, FAQ, About, Contact,
  Privacy, Terms, Disclaimer, custom 404.
- `assets/config.js` — **the one config file** (`siteName`, `domain`,
  `limits`, `workerUrl`, `turnstileSiteKey`, `adsEnabled` /
  `analyticsEnabled` — keep both `false` until a real AdSense ID exists).
- `assets/core.js`, `assets/checker.js`, `assets/tools.js`, `assets/app.js`,
  `assets/app.css`, `assets/match-worker.js` (matching off the main thread).
- `worker.js` — Cloudflare Worker (search proxy + URL import + optional AI).
- `sw.js` + `manifest.webmanifest` — installable PWA; browser-only tools
  work offline. `sitemap.xml`, `robots.txt` included.

Name note: an exact search on 30 Dec 2026 found no existing "AbsloCheck"
tool site. That is not a trademark guarantee — check again before relying
on the name commercially.

## Which APIs are configured vs optional

| Service | Status | Runs where | Cost |
| --- | --- | --- | --- |
| GitHub Pages (static hosting) | **Configured, live** | GitHub | Free |
| Cloudflare Worker + KV `RATE_KV` | **Configured, live** | Cloudflare | Free plan |
| Tavily Search (`TAVILY_API_KEY` secret) | **Configured** (key set; see Troubleshooting if `/search` errors) | Worker → Tavily | Free Researcher |
| Wikipedia / Crossref / OpenAlex (Academic Scan) | No key configured; called keyless | Visitor's browser | Free (budgeted, see below) |
| LanguageTool public API (grammar) | No key; called on button click only | Visitor's browser | Free public API |
| Open Library (ISBN lookup) | No key | Visitor's browser | Free |
| Cloudflare Turnstile | **Optional, not configured** | Browser + Worker verify | Free |
| Cloudflare Workers AI (`AI` binding, paraphrase) | **Optional, not configured** — endpoint returns `501 ai_not_configured` | Worker | Free allowance |
| Durable Object `QUOTA_DO` (atomic quota) | **Optional, not configured** — KV fallback is active | Cloudflare | Free plan (SQLite DO) |

## Free limits (verified against official docs, 30 Dec 2026)

Four different kinds of limit — do not confuse them:

1. **Free hosting** — GitHub Pages serves the static site; Cloudflare
   Workers Free allows 100,000 Worker requests/day (account-wide, resets
   00:00 UTC). Hitting it stops the Worker, it never bills.
2. **Free API credits** — Tavily Researcher: **1,000 credits/month, no
   card**; one basic search = **1 credit** (advanced = 2, never used
   here); credits reset on the 1st of the month. The Worker requests
   `include_raw_content:"text"` so each result's `content` is an
   ≤8,000-char excerpt of the page text centred on the searched phrase
   (snippet fallback) — Tavily's credits page prices by search depth
   only and lists no raw-content surcharge, so this still costs
   1 credit per uncached phrase; `auto_parameters` is pinned off so
   depth can never silently upgrade to advanced (2 credits), and
   `include_usage` lets the Worker count Tavily's reported credits.
   At ~6 searches per
   1,000-word scan that is roughly 150 web scans/month for the whole
   site. The Worker caps itself at 900 credits/month, 10 scans/day
   site-wide and 2 scans/day per visitor, so the free allowance lasts
   the month and **cannot** turn into pay-as-you-go ($0.008/credit —
   do not enable it in the Tavily dashboard).
   Source: https://docs.tavily.com/documentation/api-credits
3. **Rate limits** — Tavily Researcher: **100 requests/minute**
   account-wide (the Worker searches sequentially with a stagger and
   the client retries `search_busy` with backoff). LanguageTool public
   API: 20 requests/min/IP, 20 KB per request, visible followable link
   to languagetool.org required (present). OpenAlex: keyless
   ≈ $0.10/day per IP, free key $1/day; a search call ≈ $0.001 —
   Academic Scan runs from the visitor's browser so budgets are
   per-visitor, never the site's.
   Sources: https://help.openalex.org/access/example-costs/ ·
   Tavily rate-limit docs via https://docs.tavily.com
4. **Browser-side work** — Compare, Manual, all writing/utility tools
   and OCR run on the visitor's own device: unlimited, offline-capable,
   zero server cost at any traffic level.

Cloudflare free allowances the Worker is built around (all reset daily
00:00 UTC; exceeding one makes that operation fail, never bill, while on
the Workers **Free** plan):

- Workers: 100,000 requests/day.
- KV: 100,000 reads/day, **1,000 writes/day**, 1 GB stored. The Worker
  reserves quota counters before each provider call, so KV writes are
  the practical ceiling — far above the 10-scans/day site cap.
  Source: https://developers.cloudflare.com/kv/platform/pricing/
- Workers AI (optional): **10,000 neurons/day** free; beyond that the
  model errors unless the account is on Workers Paid — stay on Free and
  it simply stops. Default model
  `@cf/meta/llama-3.1-8b-instruct-fp8-fast` (4,119 neurons/M input
  tokens, 34,868/M output). The old `@cf/meta/llama-3.1-8b-instruct`
  was deprecated 2026-05-30 and now returns HTTP 410; the Worker
  auto-replaces known-deprecated `AI_MODEL` values with the default.
  Sources: https://developers.cloudflare.com/workers-ai/platform/pricing/ ·
  https://developers.cloudflare.com/changelog/post/2026-05-08-planned-model-deprecations
- Durable Objects (optional): Workers Free includes SQLite-backed DOs —
  100,000 requests/day, 13,000 GB-s/day, 5M rows read/day, 100k rows
  written/day, 5 GB stored. KV-backed DOs are Paid-only and are not used.
  Source: https://developers.cloudflare.com/durable-objects/platform/pricing
- Turnstile (optional): free, unlimited challenges on the free plan
  (widget/hostname caps apply).

**Paid upgrades that must stay OFF** unless the owner explicitly decides
otherwise: Tavily pay-as-you-go / paid plans, Cloudflare Workers Paid
($5/month — it converts every "stop" above into metered billing),
OpenAlex prepaid credit. The Worker has no paid provider, no second API
key slot and no fallback path: `FREE_ONLY` defaults to `true`, and even
`FREE_ONLY=false` only changes the `/health` label — the caps still apply.

## Capacity: 100 users at once

- Compare / Manual / browser tools / Academic: per-visitor device and IP
  budgets — 100 simultaneous users make no difference.
- Web Scan is the bottleneck by design: site cap 10 scans/day and
  900 credits/month protect the free Tavily allowance; extra users get a
  clear "today's free allowance is used up, resets … UTC" message, never
  a fake score. Failed parts are marked **Not checked**.
- Long documents: Smart = 12 phrases, counts as 2 scans. Deep ≈ 6
  searches per 1,000 words (7,000 words ≈ 42 credits), only if caps allow.
  Batches of one document share a `scanId` bound to the visitor's hashed
  IP, so units are counted once and cannot be shared between visitors.

## Redeploying `worker.js` (exact dashboard steps)

Current live setup: Worker `abslocheck-search`, KV bound as `RATE_KV`,
vars `ALLOWED_ORIGIN=https://check.abslorank.top`,
`SEARCH_PROVIDER=tavily`, `DAILY_SCANS_PER_VISITOR=2`,
`SITE_DAILY_SCAN_CAP=10`, `MONTHLY_CREDIT_CAP=900`, secret
`TAVILY_API_KEY` set. `/health` returns `searchConfigured:true`.

To redeploy this version by pasting (no Wrangler needed):

1. Cloudflare dashboard → **Workers & Pages** → `abslocheck-search` →
   **Edit code**. Select all, paste the whole `worker.js`, **Deploy**.
   (The exported `QuotaDurableObject` class is harmless while unbound;
   the Worker uses `RATE_KV` — see the DO note below.)
2. **Settings → Variables and Secrets**: confirm the vars above and add
   `FREE_ONLY=true`. Optional vars (defaults shown): 
   `PARAPHRASE_DAILY_PER_VISITOR=5`, `PARAPHRASE_SITE_DAILY_CAP=50`,
   `FETCH_DAILY_PER_VISITOR=20`, `FETCH_SITE_DAILY_CAP=200`,
   `AI_MODEL=@cf/meta/llama-3.1-8b-instruct-fp8-fast`.
3. **Settings → Bindings**: confirm KV namespace bound as exactly
   `RATE_KV`. Optional: add Workers AI binding named exactly `AI` to
   enable `/paraphrase` (free allowance; it stops, never bills, on the
   Free plan).
4. Secrets (Settings → Variables and Secrets → Add → **Secret**):
   `TAVILY_API_KEY` = the Tavily key **exactly as copied** — no quotes,
   no `Bearer ` prefix, no spaces or line breaks (the Worker now strips
   those defensively, but a clean value is best). Optional:
   `TURNSTILE_SECRET` (only together with a Turnstile site key in
   `assets/config.js`; if the secret is set without the site key, every
   Web Scan will fail verification). Turnstile tokens are single-use
   but a scan is several batches: the first batch sends
   `turnstileToken`, the Worker verifies it once and returns a signed
   `scanToken` (30 min, bound to hashed IP + `scanId`, renewed each
   batch and included on post-auth errors for busy-retries); later
   batches send `scanToken` instead. No new setup is needed — the
   signing key derives from `TURNSTILE_SECRET`. Optional overrides:
   secret `SCAN_TOKEN_SECRET`, var `SCAN_TOKEN_TTL_SECONDS`
   (default 1800, clamped 60–3600). With Turnstile off, no token is
   issued or required and `/search` behaves as before.
5. Verify: open `https://abslocheck-search.abslorank.workers.dev/health`
   → expect `{"ok":true,"searchConfigured":true,"quotaBackend":"kv",
   "freeOnly":true,...}` (`aiConfigured` only if step 3's AI binding was
   added). Then run one Web Scan on the site.

### Optional: atomic quota via Durable Object (Wrangler only)

KV counters are eventually consistent, so a simultaneous burst could
overshoot a cap slightly (the 900/1,000 margin absorbs this). For exact
atomic check-and-increment, bind the `QuotaDurableObject` class exported
from `worker.js` as `QUOTA_DO`. **This cannot be provisioned by pasting
code in the dashboard**: creating a DO class requires a Wrangler config
declaration at deploy time (`exports` with `storage = "sqlite"`, or the
legacy `migrations` `new_sqlite_classes`); the dashboard Bindings UI can
only bind a namespace that already exists. With Wrangler:

```toml
name = "abslocheck-search"
main = "worker.js"
compatibility_date = "2026-12-01"

[vars]
ALLOWED_ORIGIN = "https://check.abslorank.top"
SEARCH_PROVIDER = "tavily"
FREE_ONLY = "true"
DAILY_SCANS_PER_VISITOR = "2"
SITE_DAILY_SCAN_CAP = "10"
MONTHLY_CREDIT_CAP = "900"

[[kv_namespaces]]
binding = "RATE_KV"
id = "<existing RATE_KV namespace id>"

[[durable_objects.bindings]]
name = "QUOTA_DO"
class_name = "QuotaDurableObject"

[exports.QuotaDurableObject]
type = "durable-object"
storage = "sqlite"

# Optional AI paraphrase:
# [ai]
# binding = "AI"
```

Then `wrangler secret put TAVILY_API_KEY` and `wrangler deploy`.
`/health` should then report `"quotaBackend":"durable-object"`. If the
DO binding is ever removed, the Worker falls back to `RATE_KV`
automatically; if neither is bound, quota endpoints fail closed with
503 and no provider call is made.
Sources: https://developers.cloudflare.com/durable-objects/get-started ·
https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations

### Troubleshooting `/search`

Errors are JSON `{ error, code, providerStatus?, resetAt? }`; the
provider response body is never echoed.

- `search_provider_auth_failed` (provider HTTP 401/403): Tavily rejected
  the key. Re-copy it from the Tavily dashboard and re-save the
  `TAVILY_API_KEY` secret (step 4). Check the Tavily account is active
  and still on Researcher with credits left.
- `search_busy` (429): Tavily's 100 requests/minute limit; the client
  retries automatically.
- `daily_limit_reached` / `site_daily_cap_reached` /
  `monthly_credit_cap_reached` (429 + `resetAt`): a free cap, working as
  designed. Do not "fix" it by enabling pay-as-you-go.
- `quota_unverifiable` / `quota_not_configured` (503): `RATE_KV` (and
  `QUOTA_DO`) missing or erroring; the Worker refused to run unprotected.
- `search_failed` (502 + `providerStatus`): provider 5xx/timeout/shape
  problem; retry shortly. No results are ever invented.
- `turnstile_required` / `turnstile_failed` (403): first batch had no
  (valid) Turnstile token. `scan_token_invalid` / `scan_token_expired`
  / `scan_token_ip_mismatch` / `scan_token_scan_mismatch` (403): a
  later batch's `scanToken` was tampered with, older than its TTL,
  from another connection, or for another `scanId` — reload and rescan.
  The client must capture `scanToken` from every `/search` response
  (including errors) and send it on subsequent batches instead of
  resending the single-use Turnstile token.

## Deploying the static site from scratch (already live)

1. Push this folder to a GitHub repo (`main`, root = site root); enable
   2FA on the GitHub account first.
2. Settings → Pages → deploy from `main` / root; custom domain
   `check.abslorank.top`; at Spaceship add CNAME
   `check → developersbiuro.github.io`; enable Enforce HTTPS.
3. Submit `https://check.abslorank.top/sitemap.xml` in Search Console
   under the abslorank.top domain property.
4. Paste the Worker URL into `assets/config.js` as `workerUrl` to switch
   on Web Scan / URL import / AI paraphrase. Empty = site fully usable,
   Web Scan honestly reports it is not set up.

Security in the Worker: CORS allow-list, hashed-IP quotas reserved
before provider calls and refunded on failure, fail-closed quota checks,
SSRF protection on URL import (private/internal/metadata addresses,
credentials and non-standard ports blocked, redirects re-validated,
1.5 MB / 10 s / content-type limits), optional Turnstile verification,
server-side validation on every endpoint, no secrets or provider bodies
in responses.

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
- No paid API, subscription or auto-fallback without the owner's
  explicit decision.
