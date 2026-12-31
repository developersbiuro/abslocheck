/**
 * AbsloCheck — Cloudflare Worker (ES module, single file)
 * =======================================================
 * Backend for https://check.abslorank.top/ (static site on GitHub Pages).
 * Holds the Tavily key, enforces FREE-ONLY quotas, optionally verifies
 * Turnstile, fetches public pages for comparison (SSRF-guarded) and
 * optionally calls Workers AI for paraphrasing.
 *
 * Endpoints (response shapes are what assets/checker.js + tools.js read)
 *   GET  /health      -> { ok, service, searchConfigured, aiConfigured,
 *                          freeOnly, quotaBackend, turnstileConfigured }
 *   POST /search      -> { phrases[<=6], scanId?, scanUnits?,
 *                          turnstileToken? (first batch) | scanToken? (later) }
 *                        { results:[{title,url,content,phrase}],
 *                          creditsUsed, cached, cachedPhrases, failedPhrases?,
 *                          scanToken? (only when Turnstile is configured) }
 *                        `content` is a <=8,000-char excerpt of the page's
 *                        raw text centred on the phrase when Tavily returns
 *                        raw content, else the search snippet (<=2,000).
 *   POST /fetch-url   -> { url }  { title, url, text } (<=20k chars)
 *   POST /paraphrase  -> { text } { paraphrase, text, model } or 501 disabled
 *   Errors            -> { error, code, resetAt?, providerStatus? }
 *
 * FREE-ONLY: there is no paid provider, no pay-as-you-go fallback and no
 * code path that spends money. When a free cap is hit the endpoint stops
 * with a clear 429 + reset time; Compare/Manual/Academic (browser-side)
 * keep working. FREE_ONLY defaults to true; setting it to "false" only
 * changes the /health label — the caps below still apply because no paid
 * path exists in this file.
 *
 * Quota storage — atomic first, KV fallback, fail closed
 * -------------------------------------------------------
 * If a Durable Object binding named QUOTA_DO is present, all counters live
 * in ONE QuotaDurableObject instance (exported below) and every reserve /
 * settle runs inside a storage transaction: check-and-increment is atomic,
 * so concurrent scans cannot overspend the Tavily free allowance.
 * If QUOTA_DO is absent, RATE_KV is used instead: counters are reserved
 * (incremented) BEFORE any provider call and refunded for failed searches.
 * KV is eventually consistent, so that path is best-effort/conservative,
 * not atomic — the monthly cap (900) keeps margin under Tavily's 1,000.
 * If neither store is bound, or a store read/write fails, paid-quota
 * endpoints fail closed with 503 quota_unverifiable and NO provider call
 * is made. Quota is never "assumed OK".
 *
 * IMPORTANT — dashboard paste-deploy and Durable Objects:
 * Pasting this file into the dashboard code editor deploys the code, and
 * the exported QuotaDurableObject class is harmless while unbound (the
 * Worker then uses RATE_KV). But the dashboard editor cannot PROVISION a
 * new Durable Object namespace: creating the class requires a Wrangler
 * config declaration (`exports` with storage:"sqlite", or the legacy
 * `migrations` new_sqlite_classes) at deploy time. The dashboard Bindings
 * UI can only bind a namespace that already exists. See README.md for the
 * exact wrangler.toml. Workers Free supports SQLite-backed DOs only.
 *
 * Bindings / vars / secrets (secrets ONLY via env, never in code)
 *   RATE_KV      KV   required unless QUOTA_DO is bound (quota fallback)
 *   QUOTA_DO     DO   optional, preferred atomic quota (class below)
 *   AI           AI   optional Workers AI binding (/paraphrase)
 *   TAVILY_API_KEY   secret, required for /search
 *   TURNSTILE_SECRET secret, optional; if set /search needs a valid token
 *                    on the first batch, then the signed scanToken it
 *                    returns (Turnstile tokens are single-use, so later
 *                    batches must NOT resend the Turnstile token)
 *   SCAN_TOKEN_SECRET secret, OPTIONAL override for signing scanTokens;
 *                    unset = key derived from TURNSTILE_SECRET (no setup)
 *   SCAN_TOKEN_TTL_SECONDS var, optional, default 1800 (clamped 60-3600)
 *   ALLOWED_ORIGIN   var, comma list, default https://check.abslorank.top
 *   SEARCH_PROVIDER  var, only "tavily" is implemented
 *   FREE_ONLY        var, default "true"
 *   DAILY_SCANS_PER_VISITOR var, default 2    (UTC day)
 *   SITE_DAILY_SCAN_CAP     var, default 10   (UTC day, whole site)
 *   MONTHLY_CREDIT_CAP      var, default 900  (UTC month, Tavily credits)
 *   PARAPHRASE_DAILY_PER_VISITOR var, default 5
 *   PARAPHRASE_SITE_DAILY_CAP    var, default 50
 *   FETCH_DAILY_PER_VISITOR      var, default 20
 *   FETCH_SITE_DAILY_CAP         var, default 200
 *   AI_MODEL     var, default @cf/meta/llama-3.1-8b-instruct-fp8-fast
 *                (@cf/meta/llama-3.1-8b-instruct was deprecated 2026-05-30;
 *                 known-deprecated values are replaced by the default)
 *
 * Privacy: IPs are SHA-256 hashed before use in any key; raw IPs and the
 * provider response body are never stored or echoed. Provider failures
 * surface only a code + HTTP status so a bad key (401/403) is diagnosable
 * without leaking account details.
 * Node 18+ importable for tests: no top-level Cloudflare-only calls, the
 * DO class does not import "cloudflare:workers", Cache API use is guarded.
 */

const SERVICE_NAME = "absloCheck-worker";
const DEFAULT_ALLOWED_ORIGIN = "https://check.abslorank.top";
const DEFAULT_AI_MODEL = "@cf/meta/llama-3.1-8b-instruct-fp8-fast";
const DEPRECATED_AI_MODELS = new Set([
  "@cf/meta/llama-3.1-8b-instruct",
  "@cf/meta/llama-3.1-8b-instruct-awq",
  "@cf/meta/llama-3.1-8b-instruct-fp8",
  "@cf/meta/llama-3.2-1b-instruct",
  "@cf/meta/llama-3.2-3b-instruct",
  "@cf/meta/llama-3-8b-instruct",
  "@cf/meta/llama-3-8b-instruct-awq",
]);
const TAVILY_SEARCH_URL = "https://api.tavily.com/search";
const TURNSTILE_VERIFY_URL =
  "https://challenges.cloudflare.com/turnstile/v0/siteverify";

const MAX_PHRASES = 6;
const MAX_PHRASE_LENGTH = 500;
const MAX_PARAPHRASE_LENGTH = 4000; // tools.js already slices to 4000
const MAX_BODY_BYTES = 64 * 1024;
const MAX_FETCH_BYTES = 1.5 * 1024 * 1024;
const MAX_FETCH_TEXT_CHARS = 20000;
const MAX_REDIRECTS = 3;
const FETCH_TIMEOUT_MS = 10000;
const SEARCH_TIMEOUT_MS = 15000;
const TURNSTILE_TIMEOUT_MS = 8000;
const AI_TIMEOUT_MS = 30000;
const CACHE_TTL_SECONDS = 7 * 24 * 60 * 60;
const MAX_SNIPPET_CHARS = 2000; // Tavily `content` chunks, as before
const MAX_RESULT_CONTENT_CHARS = 8000; // raw-text excerpt cap per result
const DEFAULT_SCAN_TOKEN_TTL_SECONDS = 1800; // 30 min, renewed per batch

// ---------------------------------------------------------------- helpers

class HttpError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    Object.assign(this, extra); // resetAt / providerStatus when relevant
  }
}

function parsePositiveInt(value, fallback, max = 1000000) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? Math.min(n, max) : fallback;
}

function freeOnly(env) {
  return String(env.FREE_ONLY ?? "true").trim().toLowerCase() !== "false";
}

/** Normalise a pasted secret: trim, drop wrapping quotes, a leading
 *  "Bearer ", and any internal whitespace/newlines from copy-paste. */
function cleanSecret(value) {
  if (typeof value !== "string") return "";
  let v = value.trim();
  for (let i = 0; i < 3; i += 1) {
    const unquoted = v.replace(/^["'](.*)["']$/s, "$1").trim();
    if (unquoted === v) break;
    v = unquoted;
  }
  v = v.replace(/^Bearer\s+/i, "");
  return v.replace(/\s+/g, "");
}

function allowedOrigins(env) {
  const raw =
    typeof env.ALLOWED_ORIGIN === "string" && env.ALLOWED_ORIGIN.trim()
      ? env.ALLOWED_ORIGIN
      : DEFAULT_ALLOWED_ORIGIN;
  return raw.split(",").map((o) => o.trim().replace(/\/+$/, "")).filter(Boolean);
}

function corsDecision(request, env) {
  const origin = request.headers.get("Origin");
  if (!origin) return { allowed: true, origin: null };
  const normalized = origin.trim().replace(/\/+$/, "");
  return allowedOrigins(env).includes(normalized)
    ? { allowed: true, origin: normalized }
    : { allowed: false, origin: null };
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

function jsonResponse(body, status, origin, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...corsHeaders(origin),
      ...extraHeaders,
    },
  });
}

function errorResponse(error, origin) {
  if (error instanceof HttpError) {
    const body = { error: error.message, code: error.code };
    if (error.resetAt) body.resetAt = error.resetAt;
    if (error.providerStatus) body.providerStatus = error.providerStatus;
    // Post-auth failures (quota, provider busy) still hand back the scan
    // token: the single-use Turnstile token is already spent, so a client
    // retry needs the scanToken to get back in.
    if (error.scanToken) body.scanToken = error.scanToken;
    const headers = error.retryAfter
      ? { "Retry-After": String(error.retryAfter) }
      : {};
    return jsonResponse(body, error.status, origin, headers);
  }
  return jsonResponse(
    { error: "Internal server error.", code: "internal_error" }, 500, origin);
}

async function readJsonBody(request) {
  const type = (request.headers.get("Content-Type") || "")
    .split(";")[0].trim().toLowerCase();
  if (type && type !== "application/json") {
    throw new HttpError(415, "unsupported_content_type",
      "Request body must be application/json.");
  }
  const declared = Number.parseInt(request.headers.get("Content-Length"), 10);
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    throw new HttpError(413, "body_too_large", "Request body is too large.");
  }
  let text;
  try { text = await request.text(); } catch {
    throw new HttpError(400, "invalid_json", "Request body could not be read.");
  }
  if (text.length > MAX_BODY_BYTES) {
    throw new HttpError(413, "body_too_large", "Request body is too large.");
  }
  let body;
  try { body = JSON.parse(text); } catch {
    throw new HttpError(400, "invalid_json", "Request body must be a JSON object.");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new HttpError(400, "invalid_json", "Request body must be a JSON object.");
  }
  return body;
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest(
    "SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Only CF-Connecting-IP is trusted (Cloudflare sets it; X-Forwarded-For is
 *  spoofable on a workers.dev URL). Absent header = one shared bucket,
 *  which fails conservative rather than letting quotas be bypassed. */
function clientIp(request) {
  const cfIp = request.headers.get("CF-Connecting-IP");
  return cfIp && cfIp.trim() ? cfIp.trim() : "unknown";
}

function utcDayKey(d) { return d.toISOString().slice(0, 10); }
function utcMonthKey(d) { return d.toISOString().slice(0, 7); }
function nextUtcDay(d) {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1));
}
function nextUtcMonth(d) {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1));
}
function ttlUntil(date, now, graceSeconds) {
  return Math.max(60, Math.ceil((date.getTime() - now.getTime()) / 1000) + graceSeconds);
}

async function fetchWithTimeout(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

// ------------------------------------------------------------- quota core
// A reserve request is a plain object so it can cross DO RPC unchanged:
// { kind:"search"|"paraphrase"|"fetch", ipHash, scanId, scanUnits,
//   creditsNeeded, limits:{perVisitor, siteDaily, monthlyCredits}, nowIso }
// Result: { ok:true, unitsToCount } | { ok:false, status, code, message,
//           resetAt } — errors are values, not throws, because a thrown
// error loses its fields when it crosses Durable Object RPC.

function quotaKeys(req, now) {
  const day = utcDayKey(now);
  if (req.kind === "search") {
    return {
      visitor: `scan:${day}:${req.ipHash}`,
      site: `site-scans:${day}`,
      monthly: `credits:${utcMonthKey(now)}`,
      // scanSeen is bound to the visitor: another visitor reusing the same
      // scanId can never ride on (or burn) this visitor's counted scan.
      scanSeen: req.scanId ? `scanid:${day}:${req.ipHash}:${req.scanId}` : null,
    };
  }
  return {
    visitor: `${req.kind}:${day}:${req.ipHash}`,
    site: `site-${req.kind}:${day}`,
    monthly: null,
    scanSeen: null,
  };
}

function quotaDenial(kind, scope, now) {
  const resetAt = (scope === "monthly" ? nextUtcMonth(now) : nextUtcDay(now))
    .toISOString();
  const when = scope === "monthly"
    ? `next month (resets ${resetAt} UTC)`
    : `tomorrow (resets ${resetAt} UTC)`;
  const free = "This is a free-only limit; no paid fallback is used.";
  if (kind === "search" && scope === "visitor") {
    return { ok: false, status: 429, code: "daily_limit_reached", resetAt,
      message: `Daily limit reached: your free web scans for today are used up (long documents count more). Try again ${when}, or use Compare, Manual or Academic mode — they are unlimited. ${free}` };
  }
  if (kind === "search" && scope === "site") {
    return { ok: false, status: 429, code: "site_daily_cap_reached", resetAt,
      message: `Today's free Web Scan allowance for the whole site is used up, so the monthly quota lasts. Try again ${when}, or use Compare, Manual or Academic mode — they are unaffected. ${free}` };
  }
  if (scope === "monthly") {
    return { ok: false, status: 429, code: "monthly_credit_cap_reached", resetAt,
      message: `This month's free web-scan allowance is used up. Try again ${when}, or use Compare, Manual or Academic mode. ${free}` };
  }
  const label = kind === "paraphrase" ? "AI paraphrase" : "URL import";
  return { ok: false, status: 429, resetAt,
    code: scope === "visitor" ? `${kind}_daily_limit_reached` : `${kind}_site_daily_cap_reached`,
    message: `${label} free allowance for ${scope === "visitor" ? "you" : "the whole site"} is used up for today. Try again ${when}. ${free}` };
}

/** Pure check shared by DO + KV paths. `values` are current counters. */
function planReserve(req, values, now) {
  const unitsToCount = req.kind === "search"
    ? (values.scanSeen ? 0 : req.scanUnits)
    : 1;
  if (unitsToCount > 0 && values.visitor + unitsToCount > req.limits.perVisitor) {
    return quotaDenial(req.kind, "visitor", now);
  }
  if (unitsToCount > 0 && values.site + unitsToCount > req.limits.siteDaily) {
    return quotaDenial(req.kind, "site", now);
  }
  if (req.kind === "search" &&
      values.monthly + req.creditsNeeded > req.limits.monthlyCredits) {
    return quotaDenial(req.kind, "monthly", now);
  }
  return { ok: true, unitsToCount };
}

function counterValue(raw) {
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * Atomic quota Durable Object. One global instance serialises every
 * reserve/settle, so check-and-increment cannot race. Plain class (no
 * "cloudflare:workers" import) so this file also imports under Node.
 * Provisioning needs Wrangler config — see header/README; binding name
 * QUOTA_DO, class name QuotaDurableObject, SQLite storage.
 */
export class QuotaDurableObject {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }

  async reserve(req) {
    const now = new Date(req.nowIso);
    const keys = quotaKeys(req, now);
    return this.ctx.storage.transaction(async (txn) => {
      const values = {
        visitor: counterValue(await txn.get(keys.visitor)),
        site: counterValue(await txn.get(keys.site)),
        monthly: keys.monthly ? counterValue(await txn.get(keys.monthly)) : 0,
        scanSeen: keys.scanSeen ? await txn.get(keys.scanSeen) : null,
      };
      const plan = planReserve(req, values, now);
      if (!plan.ok) return plan;
      if (plan.unitsToCount > 0) {
        await txn.put(keys.visitor, String(values.visitor + plan.unitsToCount));
        await txn.put(keys.site, String(values.site + plan.unitsToCount));
        if (keys.scanSeen) await txn.put(keys.scanSeen, "1");
      }
      if (keys.monthly && req.creditsNeeded > 0) {
        await txn.put(keys.monthly, String(values.monthly + req.creditsNeeded));
      }
      return plan;
    });
  }

  /** Refund reserved-but-unused Tavily credits (failed searches). */
  async settle(req) {
    if (!req.refundCredits) return { ok: true };
    const now = new Date(req.nowIso);
    const key = `credits:${utcMonthKey(now)}`;
    return this.ctx.storage.transaction(async (txn) => {
      const current = counterValue(await txn.get(key));
      await txn.put(key, String(Math.max(0, current - req.refundCredits)));
      return { ok: true };
    });
  }

  // fetch() fallback for runtimes/bindings without RPC method access.
  async fetch(request) {
    try {
      const body = await request.json();
      const result = body.op === "settle"
        ? await this.settle(body.req)
        : await this.reserve(body.req);
      return Response.json(result);
    } catch {
      return Response.json({ ok: false, status: 503,
        code: "quota_unverifiable",
        message: "Quota could not be verified." }, { status: 503 });
    }
  }
}

function quotaBackend(env) {
  if (env.QUOTA_DO && (typeof env.QUOTA_DO.getByName === "function" ||
      typeof env.QUOTA_DO.idFromName === "function")) return "durable-object";
  if (env.RATE_KV && typeof env.RATE_KV.get === "function" &&
      typeof env.RATE_KV.put === "function") return "kv";
  return "none";
}

function quotaUnverifiable() {
  return new HttpError(503, "quota_unverifiable",
    "Free-quota protection could not be verified, so this request was not run (fail closed, nothing was charged). Try again shortly, or use Compare, Manual or Academic mode.");
}

async function doStub(env) {
  const ns = env.QUOTA_DO;
  if (typeof ns.getByName === "function") return ns.getByName("absloCheck-quota-v1");
  return ns.get(ns.idFromName("absloCheck-quota-v1"));
}

async function kvReserve(env, req, now) {
  const keys = quotaKeys(req, now);
  const [visitor, site, monthly, scanSeen] = await Promise.all([
    env.RATE_KV.get(keys.visitor),
    env.RATE_KV.get(keys.site),
    keys.monthly ? env.RATE_KV.get(keys.monthly) : Promise.resolve(null),
    keys.scanSeen ? env.RATE_KV.get(keys.scanSeen) : Promise.resolve(null),
  ]);
  const values = {
    visitor: counterValue(visitor), site: counterValue(site),
    monthly: counterValue(monthly), scanSeen,
  };
  const plan = planReserve(req, values, now);
  if (!plan.ok) return plan;
  // Reserve BEFORE the provider call. KV is eventually consistent, so a
  // simultaneous burst can still overshoot slightly; caps keep margin.
  // A partial write failure leaves counters high (conservative), never low.
  const dayTtl = ttlUntil(nextUtcDay(now), now, 3600);
  const writes = [];
  if (plan.unitsToCount > 0) {
    writes.push(env.RATE_KV.put(keys.visitor,
      String(values.visitor + plan.unitsToCount), { expirationTtl: dayTtl }));
    writes.push(env.RATE_KV.put(keys.site,
      String(values.site + plan.unitsToCount), { expirationTtl: dayTtl }));
    if (keys.scanSeen) {
      writes.push(env.RATE_KV.put(keys.scanSeen, "1", { expirationTtl: dayTtl }));
    }
  }
  if (keys.monthly && req.creditsNeeded > 0) {
    writes.push(env.RATE_KV.put(keys.monthly,
      String(values.monthly + req.creditsNeeded),
      { expirationTtl: ttlUntil(nextUtcMonth(now), now, 86400) }));
  }
  await Promise.all(writes);
  return plan;
}

async function kvSettle(env, req, now) {
  if (!req.refundCredits) return;
  const key = `credits:${utcMonthKey(now)}`;
  const current = counterValue(await env.RATE_KV.get(key));
  await env.RATE_KV.put(key,
    String(Math.max(0, current - req.refundCredits)),
    { expirationTtl: ttlUntil(nextUtcMonth(now), now, 86400) });
}

/** Reserve quota or throw. Any store error = fail closed (503). */
async function reserveQuota(env, req) {
  const backend = quotaBackend(env);
  if (backend === "none") {
    throw new HttpError(503, "quota_not_configured",
      "This feature is not set up yet: bind RATE_KV (or QUOTA_DO) on the Worker so free-tier quotas can be enforced. Nothing was run or charged.");
  }
  let result;
  try {
    if (backend === "durable-object") {
      const stub = await doStub(env);
      result = typeof stub.reserve === "function"
        ? await stub.reserve(req)
        : await (await stub.fetch("https://quota.internal/reserve", {
            method: "POST", body: JSON.stringify({ op: "reserve", req }),
          })).json();
    } else {
      result = await kvReserve(env, req, new Date(req.nowIso));
    }
  } catch {
    throw quotaUnverifiable();
  }
  if (!result || typeof result.ok !== "boolean") throw quotaUnverifiable();
  if (!result.ok) {
    throw new HttpError(result.status || 429, result.code || "quota_reached",
      result.message || "Free allowance used up.", { resetAt: result.resetAt });
  }
  return result;
}

/** Refund unused credits. Failure only over-counts (conservative), so it
 *  must not turn a completed scan into an error. */
async function settleQuota(env, refundCredits, now) {
  if (!refundCredits) return;
  const req = { refundCredits, nowIso: now.toISOString() };
  try {
    if (quotaBackend(env) === "durable-object") {
      const stub = await doStub(env);
      if (typeof stub.settle === "function") await stub.settle(req);
      else await stub.fetch("https://quota.internal/settle", {
        method: "POST", body: JSON.stringify({ op: "settle", req }) });
    } else if (quotaBackend(env) === "kv") {
      await kvSettle(env, req, now);
    }
  } catch { /* over-reserved credits stay counted: safe direction */ }
}

// ---------------------------------------------------------- search (Tavily)
// Official shape: POST https://api.tavily.com/search, header
// Authorization: Bearer <key>, JSON { query, search_depth:"basic",
// max_results, include_answer:false, include_raw_content:"text" }.
// Credit maths (Tavily docs, checked 31 Dec 2026): cost is set by search
// depth only — basic = 1 credit/request, advanced = 2 — and the credits
// page lists no surcharge for include_raw_content, so raw page text rides
// on the same 1 credit. auto_parameters is pinned false because it may
// silently upgrade depth to advanced (2 credits). include_usage asks
// Tavily to report the actual credits so counting stays honest if their
// pricing ever changes. Caps are unchanged: 900/month reserved at
// 1 credit per uncached phrase, refunded for failures.
// Sources: https://docs.tavily.com/documentation/api-credits
//          https://docs.tavily.com/sdk/python/reference
// (api_key in the body also exists in Tavily docs; the Bearer header is
// the documented primary auth and keeps the key out of request bodies.)

/** Index of `phrase` in `text`, case/whitespace-insensitive; tries the
 *  whole phrase, then its first 8 / 5 words (pages often differ later). */
function findPhraseIndex(text, phrase) {
  const words = phrase.split(/\s+/).filter(Boolean);
  for (const count of [words.length, 8, 5]) {
    if (count < 1 || count > words.length) continue;
    const pattern = words.slice(0, count)
      .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join("\\s+");
    const match = new RegExp(pattern, "i").exec(text);
    if (match) return match.index;
    if (count === words.length && words.length <= 5) break;
  }
  return -1;
}

/** Cap raw page text at MAX_RESULT_CONTENT_CHARS, centred on the phrase
 *  (1/3 of the window before it) so the matched passage survives the cut.
 *  No phrase hit: keep the relevant snippet first, then the page head. */
function excerptAroundPhrase(raw, phrase, snippet) {
  const text = raw.trim();
  if (text.length <= MAX_RESULT_CONTENT_CHARS) return text;
  const at = findPhraseIndex(text, phrase);
  if (at === -1) {
    const head = snippet ? `${snippet.trim()}\n\n` : "";
    return (head + text).slice(0, MAX_RESULT_CONTENT_CHARS);
  }
  let start = Math.max(0, at - Math.floor(MAX_RESULT_CONTENT_CHARS / 3));
  let end = Math.min(text.length, start + MAX_RESULT_CONTENT_CHARS);
  start = Math.max(0, end - MAX_RESULT_CONTENT_CHARS);
  // Snap to word boundaries so no half-word is compared.
  if (start > 0) {
    const space = text.indexOf(" ", start);
    if (space !== -1 && space < at) start = space + 1;
  }
  if (end < text.length) {
    const space = text.lastIndexOf(" ", end);
    if (space > start) end = space;
  }
  return text.slice(start, end);
}

function searchProviderName(env) {
  const name = typeof env.SEARCH_PROVIDER === "string" && env.SEARCH_PROVIDER.trim()
    ? env.SEARCH_PROVIDER.trim().toLowerCase() : "tavily";
  return name;
}

function searchConfigured(env) {
  return searchProviderName(env) === "tavily" &&
    cleanSecret(env.TAVILY_API_KEY).length > 0;
}

async function searchTavily(env, phrase) {
  const key = cleanSecret(env.TAVILY_API_KEY);
  if (!key) {
    throw new HttpError(503, "search_not_configured",
      "Search is not configured: set the TAVILY_API_KEY secret on the Worker.");
  }
  let response;
  try {
    response = await fetchWithTimeout(TAVILY_SEARCH_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        query: phrase,
        search_depth: "basic",
        auto_parameters: false,
        max_results: 5,
        include_answer: false,
        include_raw_content: "text",
        include_usage: true,
      }),
    }, SEARCH_TIMEOUT_MS);
  } catch (error) {
    if (error && error.name === "AbortError") {
      throw new HttpError(504, "search_provider_timeout",
        "The search provider timed out. Try again shortly, or use Compare, Manual or Academic mode.");
    }
    throw new HttpError(502, "search_provider_unreachable",
      "Could not reach the search provider. Try again shortly, or use Compare, Manual or Academic mode.");
  }
  if (!response.ok) {
    // Status only — never echo the provider body (may hold account detail).
    const status = response.status;
    if (status === 401 || status === 403) {
      throw new HttpError(503, "search_provider_auth_failed",
        `Search provider rejected the API key (HTTP ${status}). The site owner should check the TAVILY_API_KEY secret in the Cloudflare dashboard (no quotes or spaces) and that the Tavily account is active. Compare, Manual and Academic modes are unaffected.`,
        { providerStatus: status });
    }
    if (status === 429) {
      const retryAfter = Number.parseInt(response.headers.get("Retry-After"), 10);
      throw new HttpError(429, "search_busy",
        "Web Scan is busy right now (search provider rate limit, HTTP 429). Retrying shortly; Compare, Manual and Academic modes are unaffected.",
        { providerStatus: status,
          retryAfter: Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : 60 });
    }
    if (status === 400 || status === 422) {
      throw new HttpError(502, "search_provider_bad_request",
        `Search provider rejected the request shape (HTTP ${status}). Try a shorter scan, or use Compare, Manual or Academic mode.`,
        { providerStatus: status });
    }
    throw new HttpError(502, "search_provider_error",
      `Search provider returned HTTP ${status}. Try again shortly, or use Compare, Manual or Academic mode.`,
      { providerStatus: status });
  }
  const data = await response.json().catch(() => null);
  if (!data || !Array.isArray(data.results)) {
    throw new HttpError(502, "search_provider_error",
      "Search provider returned an unexpected response shape. Try again shortly.");
  }
  const results = data.results
    .filter((item) => item && typeof item.url === "string" &&
      /^https?:\/\//i.test(item.url))
    .map((item) => {
      const snippet = typeof item.content === "string"
        ? item.content.slice(0, MAX_SNIPPET_CHARS) : "";
      const raw = typeof item.raw_content === "string" ? item.raw_content : "";
      return {
        title: typeof item.title === "string" ? item.title.slice(0, 300) : "",
        url: item.url,
        // Same `content` field the client already reads: raw excerpt when
        // Tavily returned one, snippet otherwise. No client change needed.
        content: raw.trim()
          ? excerptAroundPhrase(raw, phrase, snippet)
          : snippet,
        phrase,
      };
    });
  const reported = Number(data.usage?.credits);
  return {
    results,
    // Basic search = 1; trust Tavily's own usage report when present so a
    // future price change is counted, not silently absorbed.
    credits: Number.isFinite(reported) && reported > 0 ? reported : 1,
  };
}

async function runSearch(env, phrase) {
  if (searchProviderName(env) !== "tavily") {
    throw new HttpError(503, "unknown_search_provider",
      `Unknown SEARCH_PROVIDER "${searchProviderName(env)}". Only "tavily" is implemented (free-only; no paid fallback).`);
  }
  return searchTavily(env, phrase);
}

// Cache API (guarded: absent in Node). Repeat phrases cost 0 credits.
function cacheStore() {
  try {
    if (typeof caches !== "undefined" && caches && caches.default) {
      return caches.default;
    }
  } catch { /* ignore */ }
  return null;
}
async function cacheKeyForPhrase(phrase) {
  const hash = await sha256Hex(phrase.trim().toLowerCase());
  // v2: entries cached before raw content was requested hold snippets
  // only; a new key namespace stops them masking the richer excerpts
  // for the rest of their 7-day TTL.
  return new Request(`https://absloCheck-cache.internal/search/v2-raw/${hash}`);
}
async function readCachedResults(phrase) {
  const cache = cacheStore();
  if (!cache) return null;
  try {
    const hit = await cache.match(await cacheKeyForPhrase(phrase));
    if (!hit) return null;
    const data = await hit.json().catch(() => null);
    if (!Array.isArray(data?.results)) return null;
    // Re-cap on read: cached shape is never trusted blindly.
    return data.results
      .filter((item) => item && typeof item.url === "string" &&
        /^https?:\/\//i.test(item.url))
      .map((item) => ({
        title: typeof item.title === "string" ? item.title.slice(0, 300) : "",
        url: item.url,
        content: typeof item.content === "string"
          ? item.content.slice(0, MAX_RESULT_CONTENT_CHARS) : "",
        phrase: typeof item.phrase === "string" ? item.phrase : phrase,
      }));
  } catch { return null; }
}
async function writeCachedResults(phrase, results) {
  const cache = cacheStore();
  if (!cache) return;
  try {
    await cache.put(await cacheKeyForPhrase(phrase),
      new Response(JSON.stringify({ results }), {
        headers: { "Content-Type": "application/json",
          "Cache-Control": `public, max-age=${CACHE_TTL_SECONDS}` },
      }));
  } catch { /* best effort */ }
}

// ------------------------------------------------- Turnstile + scan token
// Turnstile tokens are single-use, but one Web Scan is several /search
// batches — resending the token fails batch 2. So: batch 1 presents the
// Turnstile token, the Worker verifies it ONCE and returns a short-lived
// HMAC-signed scanToken bound to the hashed IP + scanId; later batches
// present scanToken instead. Each successful batch returns a fresh
// scanToken (sliding renewal), and post-auth errors carry one too, so a
// busy-retry never needs the spent Turnstile token. Signing key derives
// from TURNSTILE_SECRET (domain-separated hash) — no new setup; an
// optional SCAN_TOKEN_SECRET overrides it. Turnstile not configured =
// no token issued or required, behaviour exactly as before.

function base64UrlEncode(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlDecode(text) {
  const padded = text.replace(/-/g, "+").replace(/_/g, "/") +
    "=".repeat((4 - (text.length % 4)) % 4);
  const binary = atob(padded); // throws on garbage; caller converts
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

async function scanTokenKey(env) {
  const material = cleanSecret(env.SCAN_TOKEN_SECRET) ||
    cleanSecret(env.TURNSTILE_SECRET);
  const derived = await crypto.subtle.digest("SHA-256",
    new TextEncoder().encode(`absloCheck-scan-token-v1\0${material}`));
  return crypto.subtle.importKey(
    "raw", derived, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
}

async function issueScanToken(env, ipHash, scanId, now = new Date()) {
  const ttl = parsePositiveInt(env.SCAN_TOKEN_TTL_SECONDS,
    DEFAULT_SCAN_TOKEN_TTL_SECONDS, 3600);
  const iat = Math.floor(now.getTime() / 1000);
  const payload = { v: 1, iat, exp: iat + Math.max(60, ttl), iph: ipHash, sid: scanId };
  const payloadPart = base64UrlEncode(
    new TextEncoder().encode(JSON.stringify(payload)));
  const signature = await crypto.subtle.sign("HMAC", await scanTokenKey(env),
    new TextEncoder().encode(`v1.${payloadPart}`));
  return `v1.${payloadPart}.${base64UrlEncode(new Uint8Array(signature))}`;
}

function scanTokenError(code, message) {
  return new HttpError(403, code, message);
}

async function verifyScanToken(env, token, ipHash, scanId, now = new Date()) {
  const invalid = () => scanTokenError("scan_token_invalid",
    "The scan token is not valid. Reload the page and run the scan again.");
  if (typeof token !== "string" || token.length > 2048) throw invalid();
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") throw invalid();
  let payload;
  let signature;
  try {
    payload = JSON.parse(new TextDecoder().decode(base64UrlDecode(parts[1])));
    signature = base64UrlDecode(parts[2]);
  } catch { throw invalid(); }
  const expected = new Uint8Array(await crypto.subtle.sign(
    "HMAC", await scanTokenKey(env),
    new TextEncoder().encode(`v1.${parts[1]}`)));
  // Constant-time compare (length first; HMAC-SHA256 is always 32 bytes).
  let diff = signature.length ^ expected.length;
  for (let i = 0; i < Math.min(signature.length, expected.length); i += 1) {
    diff |= signature[i] ^ expected[i];
  }
  if (diff !== 0) throw invalid();
  if (!payload || payload.v !== 1 ||
      !Number.isFinite(payload.iat) || !Number.isFinite(payload.exp) ||
      typeof payload.iph !== "string" ||
      !(payload.sid === null || typeof payload.sid === "string")) {
    throw invalid();
  }
  const nowSeconds = Math.floor(now.getTime() / 1000);
  if (payload.iat > nowSeconds + 60) throw invalid();
  if (nowSeconds > payload.exp) {
    throw scanTokenError("scan_token_expired",
      "The scan token has expired. Reload the page and run the scan again.");
  }
  if (payload.iph !== ipHash) {
    throw scanTokenError("scan_token_ip_mismatch",
      "The scan token was issued to a different connection. Reload the page and run the scan again.");
  }
  if (payload.sid !== scanId) {
    throw scanTokenError("scan_token_scan_mismatch",
      "The scan token belongs to a different scan. Reload the page and run the scan again.");
  }
}

async function verifyTurnstile(env, token, request) {
  const secret = cleanSecret(env.TURNSTILE_SECRET);
  if (!token || typeof token !== "string" || token.length > 4096) {
    throw new HttpError(403, "turnstile_required",
      "A Turnstile token is required for Web Scan.");
  }
  let response;
  try {
    response = await fetchWithTimeout(TURNSTILE_VERIFY_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        secret, response: token, remoteip: clientIp(request),
      }),
    }, TURNSTILE_TIMEOUT_MS);
  } catch {
    throw new HttpError(503, "turnstile_unavailable",
      "Could not verify the Turnstile token. Try again shortly.");
  }
  const data = await response.json().catch(() => null);
  if (!data || data.success !== true) {
    throw new HttpError(403, "turnstile_failed",
      "Turnstile verification failed. Reload the page and try again.");
  }
}

/** Returns the scanToken to hand back, or null when Turnstile is off.
 *  A presented scanToken must validate (no silent fallback to a spent
 *  Turnstile token); otherwise the Turnstile token is verified once. */
async function authorizeSearch(env, body, request, ipHash, scanId) {
  if (!cleanSecret(env.TURNSTILE_SECRET)) return null;
  if (body.scanToken !== undefined && body.scanToken !== null) {
    await verifyScanToken(env, body.scanToken, ipHash, scanId);
  } else {
    await verifyTurnstile(env, body.turnstileToken, request);
  }
  return issueScanToken(env, ipHash, scanId);
}

// ------------------------------------------------------------ POST /search
async function handleSearch(request, env, origin) {
  const body = await readJsonBody(request);
  if (!Array.isArray(body.phrases) || body.phrases.length === 0) {
    throw new HttpError(400, "invalid_phrases",
      "`phrases` must be a non-empty array of strings.");
  }
  if (body.phrases.length > MAX_PHRASES) {
    throw new HttpError(400, "too_many_phrases",
      `At most ${MAX_PHRASES} phrases per scan.`);
  }
  const phrases = [];
  for (const item of body.phrases) {
    if (typeof item !== "string" || !item.trim()) {
      throw new HttpError(400, "invalid_phrases",
        "Every phrase must be a non-empty string.");
    }
    const phrase = item.trim().replace(/\s+/g, " ");
    if (phrase.length > MAX_PHRASE_LENGTH) {
      throw new HttpError(400, "phrase_too_long",
        `Each phrase must be at most ${MAX_PHRASE_LENGTH} characters.`);
    }
    if (!phrases.some((p) => p.toLowerCase() === phrase.toLowerCase())) {
      phrases.push(phrase);
    }
  }
  let scanUnits = 1;
  if (body.scanUnits !== undefined) {
    if (!Number.isInteger(body.scanUnits) ||
        body.scanUnits < 1 || body.scanUnits > 10) {
      throw new HttpError(400, "invalid_scan_units",
        "`scanUnits` must be an integer between 1 and 10.");
    }
    scanUnits = body.scanUnits;
  }
  let scanId = null;
  if (body.scanId !== undefined && body.scanId !== null) {
    if (typeof body.scanId !== "string" ||
        !/^[A-Za-z0-9_-]{4,64}$/.test(body.scanId)) {
      throw new HttpError(400, "invalid_scan_id",
        "`scanId` must be 4-64 letters, digits, '-' or '_'.");
    }
    scanId = body.scanId;
  }
  if (!searchConfigured(env)) {
    throw new HttpError(503, "search_not_configured",
      "Web Scan is not set up yet: the search provider key is missing on the Worker. Compare, Manual and Academic modes work now.");
  }
  const ipHash = await sha256Hex(clientIp(request));
  // Batch 1: Turnstile verified once. Later batches: scanToken only.
  // Null when Turnstile is not configured (unchanged behaviour).
  const scanToken = await authorizeSearch(env, body, request, ipHash, scanId);
  try {
    return await runSearchBatch(env, origin,
      { phrases, scanId, scanUnits, ipHash, scanToken });
  } catch (error) {
    // Hand the token back on post-auth errors too (quota / busy retry):
    // the single-use Turnstile token cannot be presented again.
    if (scanToken && error instanceof HttpError && !error.scanToken) {
      error.scanToken = scanToken;
    }
    throw error;
  }
}

async function runSearchBatch(env, origin,
    { phrases, scanId, scanUnits, ipHash, scanToken }) {
  const now = new Date();
  const perPhrase = await Promise.all(phrases.map(async (phrase) => ({
    phrase, cachedResults: await readCachedResults(phrase),
  })));
  const uncached = perPhrase.filter((e) => e.cachedResults === null);
  const creditsNeeded = uncached.length; // 1 credit per basic search

  // Reserve scan units + credits atomically (DO) / conservatively (KV)
  // BEFORE any provider call. Throws 429 at a cap, 503 if unverifiable.
  await reserveQuota(env, {
    kind: "search", ipHash, scanId, scanUnits, creditsNeeded,
    nowIso: now.toISOString(),
    limits: {
      perVisitor: parsePositiveInt(env.DAILY_SCANS_PER_VISITOR, 2, 100),
      siteDaily: parsePositiveInt(env.SITE_DAILY_SCAN_CAP, 10, 10000),
      monthlyCredits: parsePositiveInt(env.MONTHLY_CREDIT_CAP, 900, 1000),
    },
  });

  let creditsUsed = 0;
  const failures = [];
  let lastFailure = null;
  for (const entry of uncached) {
    try {
      const outcome = await runSearch(env, entry.phrase);
      entry.freshResults = outcome.results;
      creditsUsed += outcome.credits; // 1 per basic search (usage-checked)
      await writeCachedResults(entry.phrase, entry.freshResults);
    } catch (error) {
      lastFailure = error;
      failures.push(entry.phrase);
      entry.freshResults = [];
      // Config/auth/busy: stop the batch so the client stops or backs off
      // instead of burning the remaining phrases against a dead key.
      if (error instanceof HttpError &&
          (error.status === 503 || error.code === "search_busy")) break;
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  // Negative refund = provider reported more credits than reserved;
  // settleQuota then adds the difference back onto the monthly counter.
  const refund = creditsNeeded - creditsUsed;
  if (failures.length === uncached.length && uncached.length > 0) {
    await settleQuota(env, refund, now);
    if (lastFailure instanceof HttpError &&
        (lastFailure.status === 503 || lastFailure.code === "search_busy")) {
      throw lastFailure; // distinct code: auth_failed / busy / not_configured
    }
    const detail = lastFailure instanceof HttpError
      ? `${lastFailure.code}${lastFailure.providerStatus ? `, provider HTTP ${lastFailure.providerStatus}` : ""}`
      : "unknown";
    throw new HttpError(502, "search_failed",
      `The search provider could not complete this scan (${detail}). No results were invented. Try again shortly, or use Compare, Manual or Academic mode.`,
      { providerStatus: lastFailure?.providerStatus });
  }
  await settleQuota(env, refund, now);
  const results = perPhrase.flatMap(
    (e) => e.cachedResults ?? e.freshResults ?? []);
  return jsonResponse({
    results,
    creditsUsed,
    cached: uncached.length === 0,
    cachedPhrases: phrases.length - uncached.length,
    ...(failures.length ? { failedPhrases: failures } : {}),
    ...(scanToken ? { scanToken } : {}),
  }, 200, origin);
}

// ------------------------------------------- SSRF guard + POST /fetch-url
// Literal private/reserved IPs (v4, v6 incl. mapped forms), metadata and
// internal hostnames, non-http(s), embedded credentials and non-standard
// ports are blocked; every redirect hop is re-validated. Residual limit:
// a public DNS name resolving to a private address cannot be detected
// inside a Worker (no resolver API); Cloudflare fetch applies its own
// protections. This endpoint never sends credentials or internal headers.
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
  if (url.port && url.port !== "80" && url.port !== "443") {
    throw new HttpError(403, "blocked_port", "Only standard web ports (80/443) can be fetched.");
  }
  const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
  if (!hostname) {
    throw new HttpError(400, "invalid_url", "The URL has no hostname.");
  }
  if (
    BLOCKED_HOSTNAMES.has(hostname) ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal") ||
    hostname.endsWith(".intranet") ||
    hostname.endsWith(".home") ||
    hostname.endsWith(".lan") ||
    hostname.endsWith(".corp") ||
    hostname.endsWith(".onion") ||
    (!hostname.includes(".") && !hostname.includes(":"))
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
  if (typeof body.url !== "string" || !body.url.trim() ||
      body.url.trim().length > 2048) {
    throw new HttpError(400, "invalid_url",
      "`url` must be a non-empty string of at most 2048 characters.");
  }
  let url;
  try { url = new URL(body.url.trim()); } catch {
    throw new HttpError(400, "invalid_url", "That does not look like a valid URL.");
  }
  validatePublicUrl(url); // reject before spending any quota

  const now = new Date();
  await reserveQuota(env, {
    kind: "fetch",
    ipHash: await sha256Hex(clientIp(request)),
    scanId: null, scanUnits: 1, creditsNeeded: 0,
    nowIso: now.toISOString(),
    limits: {
      perVisitor: parsePositiveInt(env.FETCH_DAILY_PER_VISITOR, 20, 1000),
      siteDaily: parsePositiveInt(env.FETCH_SITE_DAILY_CAP, 200, 100000),
      monthlyCredits: 0,
    },
  });

  const deadline = Date.now() + FETCH_TIMEOUT_MS;
  let response = null;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    validatePublicUrl(url); // every redirect hop re-validated
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      throw new HttpError(504, "fetch_timeout", "Fetching that page timed out.");
    }
    try {
      response = await fetchWithTimeout(url.toString(), {
        method: "GET",
        redirect: "manual",
        headers: {
          "User-Agent": "AbsloCheck/1.0 (+https://check.abslorank.top)",
          Accept: "text/html, application/xhtml+xml, text/plain;q=0.9",
        },
      }, remaining);
    } catch (error) {
      if (error && error.name === "AbortError") {
        throw new HttpError(504, "fetch_timeout", "Fetching that page timed out.");
      }
      throw new HttpError(502, "fetch_failed", "Could not fetch that page.");
    }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("Location");
      if (!location) {
        throw new HttpError(502, "fetch_failed",
          "That page redirected without a destination.");
      }
      if (hop === MAX_REDIRECTS) {
        throw new HttpError(502, "too_many_redirects",
          `That page redirected more than ${MAX_REDIRECTS} times.`);
      }
      try { url = new URL(location, url); } catch {
        throw new HttpError(502, "fetch_failed",
          "That page redirected to an invalid URL.");
      }
      continue;
    }
    break;
  }
  if (!response.ok) {
    throw new HttpError(502, "fetch_failed",
      `That page returned HTTP ${response.status}.`);
  }
  const contentType = (response.headers.get("Content-Type") || "")
    .split(";")[0].trim().toLowerCase();
  const isHtml = contentType === "text/html" ||
    contentType === "application/xhtml+xml";
  if (!isHtml && contentType !== "text/plain") {
    throw new HttpError(415, "unsupported_content_type",
      "Only HTML or plain-text pages can be fetched.");
  }
  const bytes = await readBodyWithLimit(response);
  const raw = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  const { title, text } = isHtml
    ? htmlToText(raw)
    : { title: "", text: raw.replace(/\s+/g, " ").trim() };
  if (!text) {
    throw new HttpError(502, "fetch_empty",
      "That page contained no readable text. Paste the text instead.");
  }
  return jsonResponse(
    { title, url: url.toString(), text: text.slice(0, MAX_FETCH_TEXT_CHARS) },
    200, origin);
}

// --------------------------------------------------------- POST /paraphrase
function aiModel(env) {
  const configured = typeof env.AI_MODEL === "string" ? env.AI_MODEL.trim() : "";
  if (!configured || DEPRECATED_AI_MODELS.has(configured)) {
    return DEFAULT_AI_MODEL;
  }
  return configured;
}
function aiConfigured(env) {
  return Boolean(env.AI && typeof env.AI.run === "function");
}

async function handleParaphrase(request, env, origin) {
  const body = await readJsonBody(request);
  if (typeof body.text !== "string" || !body.text.trim()) {
    throw new HttpError(400, "invalid_text", "`text` must be a non-empty string.");
  }
  const text = body.text.trim();
  if (text.length > MAX_PARAPHRASE_LENGTH) {
    throw new HttpError(400, "text_too_long",
      `Text must be at most ${MAX_PARAPHRASE_LENGTH} characters for AI paraphrase.`);
  }
  if (!aiConfigured(env)) {
    throw new HttpError(501, "ai_not_configured",
      "AI paraphrase is disabled: Workers AI is not bound on this Worker (bind AI to enable it). The summariser and manual workspace work now.");
  }
  const now = new Date();
  await reserveQuota(env, {
    kind: "paraphrase",
    ipHash: await sha256Hex(clientIp(request)),
    scanId: null, scanUnits: 1, creditsNeeded: 0,
    nowIso: now.toISOString(),
    limits: {
      perVisitor: parsePositiveInt(env.PARAPHRASE_DAILY_PER_VISITOR, 5, 1000),
      siteDaily: parsePositiveInt(env.PARAPHRASE_SITE_DAILY_CAP, 50, 100000),
      monthlyCredits: 0,
    },
  });
  const model = aiModel(env);
  let result;
  try {
    result = await Promise.race([
      env.AI.run(model, {
        messages: [
          { role: "system", content:
            "You paraphrase text. Rewrite the user's text in your own words, keeping the meaning, facts and tone. Return only the paraphrased text, with no preamble or explanation." },
          { role: "user", content: text },
        ],
        max_tokens: Math.min(1500, Math.ceil(text.length / 3) + 200),
        temperature: 0.7,
      }),
      new Promise((_, reject) => setTimeout(
        () => reject(new Error("ai_timeout")), AI_TIMEOUT_MS)),
    ]);
  } catch (error) {
    const detail = String(error?.message || "");
    if (detail.includes("ai_timeout")) {
      throw new HttpError(504, "ai_timeout",
        "The AI model timed out. Try shorter text, or use the manual workspace.");
    }
    if (/429|neuron|quota|limit|3036/i.test(detail)) {
      throw new HttpError(429, "ai_daily_allowance_used",
        `Today's free Workers AI allowance is used up. Try again tomorrow (resets ${nextUtcDay(now).toISOString()} UTC). No paid fallback is used.`,
        { resetAt: nextUtcDay(now).toISOString() });
    }
    if (/410|deprecat|5028/i.test(detail)) {
      throw new HttpError(503, "ai_model_unavailable",
        `The configured AI model (${model}) is no longer available. The site owner should set AI_MODEL to a current Workers AI model.`);
    }
    throw new HttpError(502, "ai_failed",
      "The AI model could not paraphrase that text. Try again shortly.");
  }
  const paraphrase = (
    typeof result?.response === "string" ? result.response
    : typeof result?.result?.response === "string" ? result.result.response
    : ""
  ).trim().replace(/^(here(?:'s| is)[^:\n]*:\s*)/i, "");
  if (!paraphrase || paraphrase.length > Math.max(8000, text.length * 3)) {
    throw new HttpError(502, "ai_failed",
      "The AI model returned an empty or invalid result. Nothing was invented; try again or use the manual workspace.");
  }
  // tools.js reads `text`; earlier clients read `paraphrase`. Send both.
  return jsonResponse({ paraphrase, text: paraphrase, model }, 200, origin);
}

// ------------------------------------------------------------------ router
export default {
  async fetch(request, env = {}) {
    const { allowed, origin } = corsDecision(request, env);
    if (!allowed) {
      return jsonResponse(
        { error: "Origin not allowed.", code: "origin_not_allowed" }, 403, null);
    }
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(origin) });
    }
    let pathname;
    try {
      pathname = new URL(request.url).pathname.replace(/\/+$/, "") || "/";
    } catch {
      return jsonResponse(
        { error: "Invalid request URL.", code: "invalid_url" }, 400, origin);
    }
    try {
      if (pathname === "/health") {
        if (request.method !== "GET") {
          throw new HttpError(405, "method_not_allowed", "Use GET for /health.");
        }
        return jsonResponse({
          ok: true,
          service: SERVICE_NAME,
          searchConfigured: searchConfigured(env),
          aiConfigured: aiConfigured(env),
          turnstileConfigured: cleanSecret(env.TURNSTILE_SECRET).length > 0,
          quotaBackend: quotaBackend(env),
          freeOnly: freeOnly(env),
        }, 200, origin);
      }
      const routes = {
        "/search": handleSearch,
        "/fetch-url": handleFetchUrl,
        "/paraphrase": handleParaphrase,
      };
      if (routes[pathname]) {
        if (request.method !== "POST") {
          throw new HttpError(405, "method_not_allowed",
            `Use POST for ${pathname}.`);
        }
        return await routes[pathname](request, env, origin);
      }
      throw new HttpError(404, "not_found", "Unknown endpoint.");
    } catch (error) {
      return errorResponse(error, origin);
    }
  },
};
