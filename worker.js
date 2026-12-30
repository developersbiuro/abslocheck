/**
 * AbsloCheck — Cloudflare Worker (ES module)
 * ==========================================
 *
 * Purpose
 * -------
 * Small backend for the AbsloCheck plagiarism-checker site. The static site
 * itself runs on GitHub Pages; this Worker exists only for the jobs a static
 * page cannot do safely: holding the search API key, enforcing free-tier
 * quotas, verifying Turnstile, fetching a public page for comparison without
 * SSRF exposure, and (optionally) calling Workers AI for paraphrasing.
 *
 * Endpoints
 * ---------
 *   GET  /health      -> { ok, service, searchConfigured, aiConfigured }
 *   POST /search      -> { phrases: [..max 6], turnstileToken? }
 *                        returns { results: [{title,url,content,phrase}],
 *                                  creditsUsed, cached }
 *   POST /fetch-url   -> { url }  returns { title, url, text } (<= 20k chars)
 *   POST /paraphrase  -> { text } returns { paraphrase, model } or 501
 *
 * Deployment summary
 * ------------------
 *   1. Create a KV namespace and bind it as RATE_KV (required for /search —
 *      without it /search returns 503 rather than running unprotected).
 *   2. Set the Tavily secret:        wrangler secret put TAVILY_API_KEY
 *   3. (Optional) Turnstile secret:  wrangler secret put TURNSTILE_SECRET
 *   4. (Optional) Bind Workers AI as AI for /paraphrase.
 *   5. Deploy:                       wrangler deploy
 *      Route it on e.g. api.check.abslorank.top or a workers.dev subdomain,
 *      and point the site's config at that base URL.
 *
 *   Example wrangler.toml fragments:
 *     [[kv_namespaces]]
 *     binding = "RATE_KV"
 *     id = "<your-kv-namespace-id>"
 *
 *     [ai]
 *     binding = "AI"
 *
 *     [vars]
 *     ALLOWED_ORIGIN = "https://check.abslorank.top"
 *     SEARCH_PROVIDER = "tavily"
 *     DAILY_SCANS_PER_VISITOR = "2"
 *     SITE_DAILY_SCAN_CAP = "10"
 *     MONTHLY_CREDIT_CAP = "900"
 *
 * Environment variables / bindings (secrets ONLY via env, never in code)
 * ----------------------------------------------------------------------
 *   TAVILY_API_KEY         secret  Tavily API key (required for /search).
 *   TURNSTILE_SECRET       secret  Optional. If set, /search requires a valid
 *                                  turnstileToken; if unset, check is skipped.
 *   RATE_KV                KV      Required for /search quota protection.
 *   AI                     AI      Optional Workers AI binding (/paraphrase).
 *   ALLOWED_ORIGIN         var     Comma-separated CORS allow-list.
 *                                  Default "https://check.abslorank.top".
 *   SEARCH_PROVIDER        var     "tavily" (default). "serper"/"brave" are
 *                                  stubs, not implemented.
 *   DAILY_SCANS_PER_VISITOR var    Web scans per visitor per UTC day.
 *                                  Default 2.
 *   MONTHLY_CREDIT_CAP     var     Max uncached Tavily searches per UTC month
 *                                  across the whole site. Default 900.
 *   AI_MODEL               var     Optional override for the Workers AI model.
 *                                  Default "@cf/meta/llama-3.1-8b-instruct".
 *
 * Free limits this design is built around (verified 30 Dec 2026)
 * --------------------------------------------------------------
 *   - Tavily free tier: 1,000 credits/month. One basic search = 1 credit,
 *     so a 6-phrase scan can cost up to 6 credits. The 900-credit monthly
 *     cap keeps a safety margin under the free allowance, and the 7-day
 *     Cache API cache means repeat phrases cost 0 credits.
 *   - Cloudflare Workers free tier: 100,000 requests/day.
 *   - Cloudflare KV free tier: 1,000 writes/day (and 100k reads/day).
 *     Each /search performs 2 KV writes (daily counter + monthly counter),
 *     so KV writes — not Worker requests — are the practical ceiling at
 *     roughly 500 scans/day. The per-visitor daily limit keeps normal use
 *     far below that.
 *
 * Privacy / safety notes
 * ----------------------
 *   - Visitor IPs are SHA-256 hashed before use as KV keys; raw IPs are
 *     never stored.
 *   - /fetch-url is SSRF-guarded (see validatePublicUrl). Note the residual
 *     DNS-rebinding limitation: a public hostname that resolves to a private
 *     address cannot be detected from inside a Worker (no DNS resolution API
 *     is exposed, and Cloudflare's fetch layer applies its own protections).
 *     Literal private/reserved IPs and known metadata hostnames are blocked.
 *   - Testable in Node 18+: no top-level Cloudflare-only calls; every use of
 *     the Cache API is guarded so the module imports cleanly outside Workers.
 */

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const SERVICE_NAME = "absloCheck-worker";
const DEFAULT_ALLOWED_ORIGIN = "https://check.abslorank.top";
const DEFAULT_AI_MODEL = "@cf/meta/llama-3.1-8b-instruct";
const TAVILY_SEARCH_URL = "https://api.tavily.com/search";
const TURNSTILE_VERIFY_URL =
  "https://challenges.cloudflare.com/turnstile/v0/siteverify";

const MAX_PHRASES = 6;
const MAX_PHRASE_LENGTH = 500;
const MAX_PARAPHRASE_LENGTH = 10000;
const MAX_FETCH_BYTES = 1.5 * 1024 * 1024; // 1.5 MB
const MAX_FETCH_TEXT_CHARS = 20000;
const MAX_REDIRECTS = 3;
const FETCH_TIMEOUT_MS = 10000;
const CACHE_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 days

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

/** Error carrying an HTTP status and a machine-readable code. */
class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function parsePositiveInt(value, fallback) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function allowedOrigins(env) {
  const raw =
    typeof env.ALLOWED_ORIGIN === "string" && env.ALLOWED_ORIGIN.trim()
      ? env.ALLOWED_ORIGIN
      : DEFAULT_ALLOWED_ORIGIN;
  return raw
    .split(",")
    .map((origin) => origin.trim().replace(/\/+$/, ""))
    .filter(Boolean);
}

/**
 * CORS decision for a request.
 * - No Origin header (curl, health checks, same-origin): allowed, no ACAO.
 * - Origin in the allow-list: allowed, echo that exact origin.
 * - Anything else: rejected with 403 by the caller.
 */
function corsDecision(request, env) {
  const origin = request.headers.get("Origin");
  if (!origin) return { allowed: true, origin: null };
  const normalized = origin.trim().replace(/\/+$/, "");
  if (allowedOrigins(env).includes(normalized)) {
    return { allowed: true, origin: normalized };
  }
  return { allowed: false, origin: null };
}

function corsHeaders(origin) {
  if (!origin) return {};
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

function jsonResponse(body, status, origin) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...corsHeaders(origin),
    },
  });
}

function errorResponse(error, origin) {
  if (error instanceof HttpError) {
    return jsonResponse(
      { error: error.message, code: error.code },
      error.status,
      origin,
    );
  }
  return jsonResponse(
    { error: "Internal server error.", code: "internal_error" },
    500,
    origin,
  );
}

async function readJsonBody(request) {
  try {
    const body = await request.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new Error("not an object");
    }
    return body;
  } catch {
    throw new HttpError(400, "invalid_json", "Request body must be a JSON object.");
  }
}

/** SHA-256 hex digest. Used for IP hashing and cache keys. */
async function sha256Hex(text) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function clientIp(request) {
  const cfIp = request.headers.get("CF-Connecting-IP");
  if (cfIp) return cfIp.trim();
  const forwarded = request.headers.get("X-Forwarded-For");
  if (forwarded) return forwarded.split(",")[0].trim();
  const realIp = request.headers.get("X-Real-IP");
  if (realIp) return realIp.trim();
  return "unknown";
}

// ---------------------------------------------------------------------------
// Search providers (adapter structure)
// ---------------------------------------------------------------------------

/**
 * Tavily provider — implemented.
 * Key: env.TAVILY_API_KEY (secret). One basic search = 1 credit.
 */
async function searchTavily(env, phrase) {
  if (!env.TAVILY_API_KEY) {
    throw new HttpError(
      503,
      "search_not_configured",
      "Search is not configured: set the TAVILY_API_KEY secret on the Worker.",
    );
  }
  let response;
  try {
    response = await fetch(TAVILY_SEARCH_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${String(env.TAVILY_API_KEY).trim().replace(/^["']|["']$/g, "")}`,
      },
      body: JSON.stringify({
        query: phrase,
        search_depth: "basic",
        max_results: 5,
        include_answer: false,
      }),
    });
  } catch {
    throw new HttpError(502, "search_provider_unreachable", "Could not reach the search provider.");
  }
  if (response.status === 429) {
    // Tavily free tier: 100 requests/minute account-wide. Tell the client
    // to back off and retry; never fabricate results.
    throw new HttpError(
      429,
      "search_busy",
      "Web Scan is busy right now (search rate limit). Retrying shortly; Compare, Manual and Academic modes are unaffected.",
    );
  }
  if (!response.ok) {
    // Never echo the provider body back: it may contain account details.
    throw new HttpError(
      502,
      "search_provider_error",
      `Search provider returned HTTP ${response.status}.`,
    );
  }
  const data = await response.json().catch(() => null);
  const results = Array.isArray(data?.results) ? data.results : [];
  return results
    .filter((item) => item && typeof item.url === "string")
    .map((item) => ({
      title: typeof item.title === "string" ? item.title : "",
      url: item.url,
      content: typeof item.content === "string" ? item.content : "",
      phrase,
    }));
}

/**
 * Serper provider — NOT implemented.
 * If added later, its key would come from env.SERPER_API_KEY (a Worker
 * secret set with `wrangler secret put SERPER_API_KEY`), never from code,
 * and it must return the same [{title,url,content,phrase}] shape.
 */
async function searchSerper(_env, _phrase) {
  throw new HttpError(
    501,
    "search_provider_not_implemented",
    "The 'serper' search provider is not implemented. Set SEARCH_PROVIDER=tavily.",
  );
}

/**
 * Brave provider — NOT implemented.
 * If added later, its key would come from env.BRAVE_API_KEY (a Worker
 * secret set with `wrangler secret put BRAVE_API_KEY`), never from code,
 * and it must return the same [{title,url,content,phrase}] shape.
 */
async function searchBrave(_env, _phrase) {
  throw new HttpError(
    501,
    "search_provider_not_implemented",
    "The 'brave' search provider is not implemented. Set SEARCH_PROVIDER=tavily.",
  );
}

function searchProviderName(env) {
  const name =
    typeof env.SEARCH_PROVIDER === "string" && env.SEARCH_PROVIDER.trim()
      ? env.SEARCH_PROVIDER.trim().toLowerCase()
      : "tavily";
  return name;
}

function searchConfigured(env) {
  switch (searchProviderName(env)) {
    case "tavily":
      return Boolean(env.TAVILY_API_KEY);
    case "serper":
      return Boolean(env.SERPER_API_KEY);
    case "brave":
      return Boolean(env.BRAVE_API_KEY);
    default:
      return false;
  }
}

async function runSearch(env, phrase) {
  switch (searchProviderName(env)) {
    case "tavily":
      return searchTavily(env, phrase);
    case "serper":
      return searchSerper(env, phrase);
    case "brave":
      return searchBrave(env, phrase);
    default:
      throw new HttpError(
        503,
        "unknown_search_provider",
        `Unknown SEARCH_PROVIDER "${searchProviderName(env)}". Use "tavily".`,
      );
  }
}

// ---------------------------------------------------------------------------
// Cache API (guarded: absent in Node / local tests)
// ---------------------------------------------------------------------------

function cacheStore() {
  try {
    if (typeof caches !== "undefined" && caches && caches.default) {
      return caches.default;
    }
  } catch {
    // Accessing `caches` can throw in some non-Worker runtimes; ignore.
  }
  return null;
}

async function cacheKeyForPhrase(phrase) {
  const hash = await sha256Hex(phrase.trim().toLowerCase());
  // Fake, non-routable URL used purely as a Cache API key.
  return new Request(`https://absloCheck-cache.internal/search/${hash}`);
}

async function readCachedResults(phrase) {
  const cache = cacheStore();
  if (!cache) return null;
  try {
    const hit = await cache.match(await cacheKeyForPhrase(phrase));
    if (!hit) return null;
    const data = await hit.json().catch(() => null);
    return Array.isArray(data?.results) ? data.results : null;
  } catch {
    return null; // Cache trouble must never break a scan.
  }
}

async function writeCachedResults(phrase, results) {
  const cache = cacheStore();
  if (!cache) return;
  try {
    const response = new Response(JSON.stringify({ results }), {
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": `public, max-age=${CACHE_TTL_SECONDS}`,
      },
    });
    await cache.put(await cacheKeyForPhrase(phrase), response);
  } catch {
    // Best effort only.
  }
}

// ---------------------------------------------------------------------------
// Turnstile (optional)
// ---------------------------------------------------------------------------

async function verifyTurnstile(env, token) {
  if (!env.TURNSTILE_SECRET) return; // Not configured: skip verification.
  if (!token || typeof token !== "string") {
    throw new HttpError(403, "turnstile_required", "A Turnstile token is required.");
  }
  let response;
  try {
    response = await fetch(TURNSTILE_VERIFY_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        secret: env.TURNSTILE_SECRET,
        response: token,
      }),
    });
  } catch {
    throw new HttpError(503, "turnstile_unavailable", "Could not verify the Turnstile token. Try again.");
  }
  const data = await response.json().catch(() => null);
  if (!data || data.success !== true) {
    throw new HttpError(403, "turnstile_failed", "Turnstile verification failed.");
  }
}

// ---------------------------------------------------------------------------
// Rate limits (KV)
// ---------------------------------------------------------------------------

function utcDayKey(date) {
  return date.toISOString().slice(0, 10); // YYYY-MM-DD
}

function utcMonthKey(date) {
  return date.toISOString().slice(0, 7); // YYYY-MM
}

function secondsUntilNextUtcDay(now) {
  const next = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate() + 1,
  );
  // Keep the counter a little past midnight so late reads still see it.
  return Math.max(60, Math.ceil((next - now.getTime()) / 1000) + 3600);
}

function secondsUntilNextUtcMonth(now) {
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1);
  return Math.max(60, Math.ceil((next - now.getTime()) / 1000) + 86400);
}

async function readCounter(kv, key) {
  const raw = await kv.get(key);
  const value = Number.parseInt(raw, 10);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

// Record usage. KV is eventually consistent, so under heavy concurrency a
// counter can lag slightly — acceptable for free-tier protection, and the
// monthly cap keeps a margin under Tavily's 1,000-credit allowance.
// Three caps: per-visitor daily scans, site-wide daily scans (so one
// busy day cannot burn the month), and monthly search credits.
async function recordUsage(env, u) {
  const writes = [];
  if (u.unitsToCount > 0) {
    writes.push(env.RATE_KV.put(u.dailyKey, String(u.scansToday + u.unitsToCount), {
      expirationTtl: secondsUntilNextUtcDay(u.now),
    }));
    writes.push(env.RATE_KV.put(u.siteDailyKey, String(u.siteScansToday + u.unitsToCount), {
      expirationTtl: secondsUntilNextUtcDay(u.now),
    }));
    if (u.scanSeenKey) {
      writes.push(env.RATE_KV.put(u.scanSeenKey, "1", {
        expirationTtl: secondsUntilNextUtcDay(u.now),
      }));
    }
  }
  if (u.creditsUsed > 0) {
    writes.push(env.RATE_KV.put(u.monthlyKey, String(u.creditsThisMonth + u.creditsUsed), {
      expirationTtl: secondsUntilNextUtcMonth(u.now),
    }));
  }
  await Promise.all(writes);
}

// ---------------------------------------------------------------------------
// POST /search
// ---------------------------------------------------------------------------

async function handleSearch(request, env, origin) {
  const body = await readJsonBody(request);

  if (!Array.isArray(body.phrases) || body.phrases.length === 0) {
    throw new HttpError(400, "invalid_phrases", "`phrases` must be a non-empty array of strings.");
  }
  if (body.phrases.length > MAX_PHRASES) {
    throw new HttpError(400, "too_many_phrases", `At most ${MAX_PHRASES} phrases per scan.`);
  }
  const phrases = [];
  for (const item of body.phrases) {
    if (typeof item !== "string" || !item.trim()) {
      throw new HttpError(400, "invalid_phrases", "Every phrase must be a non-empty string.");
    }
    const phrase = item.trim();
    if (phrase.length > MAX_PHRASE_LENGTH) {
      throw new HttpError(400, "phrase_too_long", `Each phrase must be at most ${MAX_PHRASE_LENGTH} characters.`);
    }
    if (!phrases.includes(phrase)) phrases.push(phrase);
  }

  // Long-document scans arrive in batches of phrases sharing one scanId.
  // scanUnits = how many daily scans this document counts as (Smart long
  // doc = 2, Deep = 1 per ~1,000 words). Counted once per scanId.
  const scanUnits = Math.min(10, Math.max(1,
    Number.parseInt(body.scanUnits, 10) || 1));
  const scanId = typeof body.scanId === "string" && /^[A-Za-z0-9_-]{4,64}$/.test(body.scanId)
    ? body.scanId : null;

  // Quota protection is mandatory: refuse to run unprotected.
  if (!env.RATE_KV || typeof env.RATE_KV.get !== "function" || typeof env.RATE_KV.put !== "function") {
    throw new HttpError(
      503,
      "rate_kv_not_bound",
      "Search is not set up yet: bind a KV namespace as RATE_KV on the Worker so free-tier quotas can be enforced.",
    );
  }
  if (!searchConfigured(env)) {
    throw new HttpError(
      503,
      "search_not_configured",
      "Search is not configured: set the search provider API key secret on the Worker.",
    );
  }

  await verifyTurnstile(env, body.turnstileToken);

  const now = new Date();
  const ipHash = await sha256Hex(clientIp(request));
  const dailyLimit = parsePositiveInt(env.DAILY_SCANS_PER_VISITOR, 2);
  const siteDailyCap = parsePositiveInt(env.SITE_DAILY_SCAN_CAP, 10);
  const monthlyCap = parsePositiveInt(env.MONTHLY_CREDIT_CAP, 900);
  const dailyKey = `scan:${utcDayKey(now)}:${ipHash}`;
  const siteDailyKey = `site-scans:${utcDayKey(now)}`;
  const monthlyKey = `credits:${utcMonthKey(now)}`;
  const scanSeenKey = scanId ? `scanid:${utcDayKey(now)}:${scanId}` : null;

  // Cache lookup first: cached phrases cost 0 credits, so the monthly cap
  // is only checked against the phrases that would actually be searched.
  const perPhrase = await Promise.all(
    phrases.map(async (phrase) => ({
      phrase,
      cachedResults: await readCachedResults(phrase),
    })),
  );
  const uncached = perPhrase.filter((entry) => entry.cachedResults === null);
  const creditsNeeded = uncached.length; // 1 credit per uncached search.

  const [scansToday, siteScansToday, creditsThisMonth, scanSeen] = await Promise.all([
    readCounter(env.RATE_KV, dailyKey),
    readCounter(env.RATE_KV, siteDailyKey),
    readCounter(env.RATE_KV, monthlyKey),
    scanSeenKey ? env.RATE_KV.get(scanSeenKey) : Promise.resolve(null),
  ]);
  // First batch of a document counts its units; later batches of the
  // same scanId do not recount (credits are still charged per search).
  const unitsToCount = scanSeen ? 0 : scanUnits;

  if (unitsToCount > 0 && scansToday + unitsToCount > dailyLimit) {
    throw new HttpError(
      429,
      "daily_limit_reached",
      `Daily limit reached: ${dailyLimit} web scan(s) per visitor per day (long documents count more). Try again tomorrow, or use Compare, Manual or Academic mode — they are unlimited.`,
    );
  }
  if (unitsToCount > 0 && siteScansToday + unitsToCount > siteDailyCap) {
    throw new HttpError(
      429,
      "site_daily_cap_reached",
      "Today's free Web Scan allowance for the whole site is used up, so the monthly quota lasts. Try again tomorrow, or use Compare, Manual or Academic mode — they are unaffected.",
    );
  }
  if (creditsThisMonth + creditsNeeded > monthlyCap) {
    throw new HttpError(
      429,
      "monthly_credit_cap_reached",
      "This month's free web-scan allowance is used up. Try again next month, or use Compare/Manual mode.",
    );
  }

  // Run uncached searches. Partial failure still returns what succeeded;
  // only successful searches are charged against the monthly cap.
  let creditsUsed = 0;
  const failures = [];
  let lastFailure = "";
  // Sequential with a small stagger: Tavily free tier allows 100
  // requests/minute account-wide, so bursts must be spread out.
  for (const entry of uncached) {
    try {
      entry.freshResults = await runSearch(env, entry.phrase);
      creditsUsed += 1;
      await writeCachedResults(entry.phrase, entry.freshResults);
    } catch (error) {
      if (error instanceof HttpError &&
          (error.status === 501 || error.status === 503 || error.code === "search_busy")) {
        // Config problems and rate-limit busy fail the batch so the
        // client can back off and retry; credits already used are
        // still recorded below via the finally-style write.
        await recordUsage(env, { dailyKey, siteDailyKey, monthlyKey, scanSeenKey,
          scansToday, siteScansToday, creditsThisMonth, unitsToCount, creditsUsed, now });
        throw error;
      }
      failures.push(entry.phrase);
      lastFailure = error instanceof HttpError ? `${error.code}: ${error.message}` : "unknown";
      entry.freshResults = [];
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  if (uncached.length > 0 && failures.length === uncached.length) {
    await recordUsage(env, { dailyKey, siteDailyKey, monthlyKey, scanSeenKey,
      scansToday, siteScansToday, creditsThisMonth, unitsToCount, creditsUsed, now });
    throw new HttpError(502, "search_failed", `The search provider could not complete this scan (${lastFailure || "no detail"}). Try again shortly, or use Compare, Manual or Academic mode.`);
  }

  await recordUsage(env, { dailyKey, siteDailyKey, monthlyKey, scanSeenKey,
    scansToday, siteScansToday, creditsThisMonth, unitsToCount, creditsUsed, now });

  const results = perPhrase.flatMap(
    (entry) => entry.cachedResults ?? entry.freshResults ?? [],
  );
  return jsonResponse(
    {
      results,
      creditsUsed,
      cached: uncached.length === 0,
      cachedPhrases: phrases.length - uncached.length,
      ...(failures.length ? { failedPhrases: failures } : {}),
    },
    200,
    origin,
  );
}

// ---------------------------------------------------------------------------
// SSRF protection + POST /fetch-url
// ---------------------------------------------------------------------------

function parseIpv4(hostname) {
  const parts = hostname.split(".");
  if (parts.length !== 4) return null;
  const octets = parts.map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : NaN));
  if (octets.some((octet) => !Number.isInteger(octet) || octet > 255)) return null;
  return octets;
}

function isPrivateOrReservedIpv4([a, b, c]) {
  return (
    a === 0 || // 0.0.0.0/8 "this host"
    a === 10 || // 10/8 private
    (a === 100 && b >= 64 && b <= 127) || // 100.64/10 CGNAT shared space
    a === 127 || // 127/8 loopback
    (a === 169 && b === 254) || // 169.254/16 link-local (incl. cloud metadata)
    (a === 172 && b >= 16 && b <= 31) || // 172.16/12 private
    (a === 192 && b === 0 && c === 0) || // 192.0.0/24 IETF special
    (a === 192 && b === 0 && c === 2) || // 192.0.2/24 TEST-NET-1
    (a === 192 && b === 168) || // 192.168/16 private
    (a === 198 && (b === 18 || b === 19)) || // 198.18/15 benchmarking
    (a === 198 && b === 51 && c === 100) || // 198.51.100/24 TEST-NET-2
    (a === 203 && b === 0 && c === 113) || // 203.0.113/24 TEST-NET-3
    a >= 224 // 224/4 multicast + 240/4 reserved (incl. 255.255.255.255)
  );
}

function isPrivateOrReservedIpv6(hostname) {
  // hostname arrives without brackets, e.g. "::1" or "fe80::1".
  const host = hostname.toLowerCase().split("%")[0]; // drop zone id

  // Expand to 8 hextets so compressed and IPv4-mapped forms are checked
  // numerically. This matters because URL parsers rewrite
  // [::ffff:127.0.0.1] to [::ffff:7f00:1] — a string check would miss it.
  let groups;
  const dotted = host.match(/(\d+\.\d+\.\d+\.\d+)$/);
  let rest = host;
  let tail = [];
  if (dotted) {
    const ipv4 = parseIpv4(dotted[1]);
    if (!ipv4) return true; // Unparseable embedded IPv4: block.
    tail = [(ipv4[0] << 8) | ipv4[1], (ipv4[2] << 8) | ipv4[3]];
    rest = host.slice(0, -dotted[1].length).replace(/:$/, "");
  }
  if (rest.includes("::")) {
    const [left, right] = rest.split("::");
    const leftGroups = left ? left.split(":") : [];
    const rightGroups = right ? right.split(":") : [];
    const missing = 8 - tail.length - leftGroups.length - rightGroups.length;
    if (missing < 0) return true;
    groups = [...leftGroups, ...Array(missing).fill("0"), ...rightGroups];
  } else {
    groups = rest ? rest.split(":") : [];
  }
  groups = [...groups, ...tail.map((value) => value.toString(16))].map(
    (group) => Number.parseInt(group || "0", 16),
  );
  if (groups.length !== 8 || groups.some((g) => !Number.isFinite(g) || g > 0xffff)) {
    return true; // Malformed IPv6 literal: block rather than guess.
  }

  const [first] = groups;
  if (groups.every((g) => g === 0)) return true; // :: unspecified
  if (groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1) return true; // ::1
  if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 unique-local
  if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((first & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  if (first === 0x2001 && groups[1] === 0x0db8) return true; // documentation
  // IPv4-mapped (::ffff:a.b.c.d) and IPv4-compatible (::a.b.c.d) forms.
  const mappedPrefix =
    groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff;
  const compatiblePrefix = groups.slice(0, 6).every((g) => g === 0);
  if (mappedPrefix || compatiblePrefix) {
    const ipv4 = [groups[6] >> 8, groups[6] & 0xff, groups[7] >> 8, groups[7] & 0xff];
    if (isPrivateOrReservedIpv4(ipv4)) return true;
  }
  return false;
}

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "metadata.google.internal",
  "metadata",
  "instance-data",
]);

/** Throws HttpError unless `url` is a public http(s) URL safe to fetch. */
function validatePublicUrl(url) {
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new HttpError(400, "unsupported_protocol", "Only http:// and https:// URLs can be fetched.");
  }
  if (url.username || url.password) {
    throw new HttpError(400, "url_credentials_not_allowed", "URLs with embedded credentials are not allowed.");
  }
  const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
  if (!hostname) {
    throw new HttpError(400, "invalid_url", "The URL has no hostname.");
  }
  if (
    BLOCKED_HOSTNAMES.has(hostname) ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal")
  ) {
    throw new HttpError(403, "blocked_host", "That host cannot be fetched.");
  }
  const ipv4 = parseIpv4(hostname);
  if (ipv4) {
    if (isPrivateOrReservedIpv4(ipv4)) {
      throw new HttpError(403, "blocked_host", "Private or reserved IP addresses cannot be fetched.");
    }
    return;
  }
  if (hostname.includes(":")) {
    if (isPrivateOrReservedIpv6(hostname)) {
      throw new HttpError(403, "blocked_host", "Private or reserved IP addresses cannot be fetched.");
    }
    return;
  }
  // A bare number / hex form (e.g. http://2130706433) is normalised to a
  // dotted IPv4 by the URL parser, so anything reaching here is a DNS name.
  // DNS names that resolve to private addresses cannot be detected inside a
  // Worker (no resolver API); see the header note on DNS rebinding.
}

async function readBodyWithLimit(response) {
  const declared = Number.parseInt(response.headers.get("Content-Length"), 10);
  if (Number.isFinite(declared) && declared > MAX_FETCH_BYTES) {
    throw new HttpError(413, "response_too_large", "That page is too large to fetch (limit 1.5 MB).");
  }
  if (response.body && typeof response.body.getReader === "function") {
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_FETCH_BYTES) {
        try {
          await reader.cancel();
        } catch {
          // Ignore: we are rejecting the response either way.
        }
        throw new HttpError(413, "response_too_large", "That page is too large to fetch (limit 1.5 MB).");
      }
      chunks.push(value);
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return merged;
  }
  const buffer = new Uint8Array(await response.arrayBuffer());
  if (buffer.byteLength > MAX_FETCH_BYTES) {
    throw new HttpError(413, "response_too_large", "That page is too large to fetch (limit 1.5 MB).");
  }
  return buffer;
}

function decodeHtmlEntities(text) {
  const named = {
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    nbsp: " ",
    copy: "©",
    reg: "®",
    trade: "™",
    hellip: "…",
    mdash: "—",
    ndash: "–",
    lsquo: "‘",
    rsquo: "’",
    ldquo: "“",
    rdquo: "”",
  };
  return text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]+);/g, (whole, entity) => {
    if (entity.startsWith("#x") || entity.startsWith("#X")) {
      const code = Number.parseInt(entity.slice(2), 16);
      return Number.isFinite(code) && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : whole;
    }
    if (entity.startsWith("#")) {
      const code = Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(code) && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : whole;
    }
    return named[entity.toLowerCase()] ?? whole;
  });
}

function htmlToText(html) {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch
    ? decodeHtmlEntities(titleMatch[1].replace(/<[^>]*>/g, " "))
        .replace(/\s+/g, " ")
        .trim()
    : "";
  const withoutNoise = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|iframe|head)\b[^>]*>[\s\S]*?<\/\1>/gi, " ");
  const text = decodeHtmlEntities(withoutNoise.replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
  return { title, text };
}

async function handleFetchUrl(request, env, origin) {
  const body = await readJsonBody(request);
  if (typeof body.url !== "string" || !body.url.trim()) {
    throw new HttpError(400, "invalid_url", "`url` must be a non-empty string.");
  }
  let url;
  try {
    url = new URL(body.url.trim());
  } catch {
    throw new HttpError(400, "invalid_url", "That does not look like a valid URL.");
  }

  const deadline = Date.now() + FETCH_TIMEOUT_MS;
  let response = null;

  // Manual redirect handling so every hop is re-validated against SSRF rules.
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    validatePublicUrl(url);
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      throw new HttpError(504, "fetch_timeout", "Fetching that page timed out.");
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), remaining);
    try {
      response = await fetch(url.toString(), {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
        headers: {
          "User-Agent": "AbsloCheck/1.0 (+https://check.abslorank.top)",
          Accept: "text/html, text/plain;q=0.9",
        },
      });
    } catch (error) {
      if (error && error.name === "AbortError") {
        throw new HttpError(504, "fetch_timeout", "Fetching that page timed out.");
      }
      throw new HttpError(502, "fetch_failed", "Could not fetch that page.");
    } finally {
      clearTimeout(timer);
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("Location");
      if (!location) {
        throw new HttpError(502, "fetch_failed", "That page redirected without a destination.");
      }
      if (hop === MAX_REDIRECTS) {
        throw new HttpError(502, "too_many_redirects", `That page redirected more than ${MAX_REDIRECTS} times.`);
      }
      try {
        url = new URL(location, url);
      } catch {
        throw new HttpError(502, "fetch_failed", "That page redirected to an invalid URL.");
      }
      continue; // Loop re-validates the new URL before fetching it.
    }
    break;
  }

  if (!response.ok) {
    throw new HttpError(502, "fetch_failed", `That page returned HTTP ${response.status}.`);
  }
  const contentType = (response.headers.get("Content-Type") || "")
    .split(";")[0]
    .trim()
    .toLowerCase();
  if (contentType !== "text/html" && contentType !== "text/plain") {
    throw new HttpError(
      415,
      "unsupported_content_type",
      "Only HTML or plain-text pages can be fetched.",
    );
  }

  const bytes = await readBodyWithLimit(response);
  const raw = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  const { title, text } =
    contentType === "text/html"
      ? htmlToText(raw)
      : { title: "", text: raw.replace(/\s+/g, " ").trim() };

  return jsonResponse(
    {
      title,
      url: url.toString(),
      text: text.slice(0, MAX_FETCH_TEXT_CHARS),
    },
    200,
    origin,
  );
}

// ---------------------------------------------------------------------------
// POST /paraphrase
// ---------------------------------------------------------------------------

async function handleParaphrase(request, env, origin) {
  const body = await readJsonBody(request);
  if (typeof body.text !== "string" || !body.text.trim()) {
    throw new HttpError(400, "invalid_text", "`text` must be a non-empty string.");
  }
  const text = body.text.trim();
  if (text.length > MAX_PARAPHRASE_LENGTH) {
    throw new HttpError(400, "text_too_long", `Text must be at most ${MAX_PARAPHRASE_LENGTH} characters.`);
  }
  if (!env.AI || typeof env.AI.run !== "function") {
    throw new HttpError(
      501,
      "ai_not_configured",
      "Paraphrasing is not configured: bind Workers AI as AI on the Worker to enable it.",
    );
  }
  const model =
    typeof env.AI_MODEL === "string" && env.AI_MODEL.trim()
      ? env.AI_MODEL.trim()
      : DEFAULT_AI_MODEL;
  let result;
  try {
    result = await env.AI.run(model, {
      messages: [
        {
          role: "system",
          content:
            "You paraphrase text. Rewrite the user's text in your own words, keeping the meaning, facts and tone. Return only the paraphrased text, with no preamble or explanation.",
        },
        { role: "user", content: text },
      ],
    });
  } catch {
    throw new HttpError(502, "ai_failed", "The AI model could not paraphrase that text. Try again shortly.");
  }
  const paraphrase =
    typeof result?.response === "string"
      ? result.response.trim()
      : typeof result?.result?.response === "string"
        ? result.result.response.trim()
        : "";
  if (!paraphrase) {
    throw new HttpError(502, "ai_failed", "The AI model returned an empty result.");
  }
  return jsonResponse({ paraphrase, model }, 200, origin);
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------

export default {
  async fetch(request, env = {}) {
    const { allowed, origin } = corsDecision(request, env);
    if (!allowed) {
      return jsonResponse(
        { error: "Origin not allowed.", code: "origin_not_allowed" },
        403,
        null,
      );
    }

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(origin) });
    }

    let pathname;
    try {
      pathname = new URL(request.url).pathname.replace(/\/+$/, "") || "/";
    } catch {
      return jsonResponse({ error: "Invalid request URL.", code: "invalid_url" }, 400, origin);
    }

    try {
      if (pathname === "/health") {
        if (request.method !== "GET") {
          throw new HttpError(405, "method_not_allowed", "Use GET for /health.");
        }
        return jsonResponse(
          {
            ok: true,
            service: SERVICE_NAME,
            searchConfigured: searchConfigured(env),
            aiConfigured: Boolean(env.AI && typeof env.AI.run === "function"),
          },
          200,
          origin,
        );
      }
      if (pathname === "/search") {
        if (request.method !== "POST") {
          throw new HttpError(405, "method_not_allowed", "Use POST for /search.");
        }
        return await handleSearch(request, env, origin);
      }
      if (pathname === "/fetch-url") {
        if (request.method !== "POST") {
          throw new HttpError(405, "method_not_allowed", "Use POST for /fetch-url.");
        }
        return await handleFetchUrl(request, env, origin);
      }
      if (pathname === "/paraphrase") {
        if (request.method !== "POST") {
          throw new HttpError(405, "method_not_allowed", "Use POST for /paraphrase.");
        }
        return await handleParaphrase(request, env, origin);
      }
      throw new HttpError(404, "not_found", "Unknown endpoint.");
    } catch (error) {
      return errorResponse(error, origin);
    }
  },
};
