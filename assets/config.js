/* ============================================================
   AbsloCheck — ONE config file.
   Change the site name, domain and limits HERE only.
   The interface reads these values at load time and updates
   page titles, headings and links to match.
   No API keys belong in this file (or anywhere in the site).
   Keys live only as secrets inside the Cloudflare Worker.
   ============================================================ */
window.ABSLOCHECK_CONFIG = {
  siteName: "AbsloCheck",
  tagline: "Check your writing. Cite your sources.",
  domain: "https://check.abslorank.top",

  /* Cloudflare Worker URL for Web Scan, URL import and optional
     AI paraphrase. Leave empty until the Worker is deployed:
     the site stays fully usable without it and Web Scan will
     honestly say it is not set up yet.
     Example: "https://absloCheck-search.yourname.workers.dev" */
  workerUrl: "https://abslocheck-search.abslorank.workers.dev",

  /* Cloudflare Turnstile site key (public). Leave empty to run
     without Turnstile; the Worker still rate-limits. */
  turnstileSiteKey: "",

  limits: {
    maxWordsPerScan: 1000,      // words per part (long docs split into parts)
    maxDocumentWords: 10000,    // whole document limit (7,000-word docs work)
    smartPhrases: 12,           // Web Smart check phrases for long documents
    maxFileMB: 10,              // upload limit per file
    maxPhrasesPerWebScan: 6,    // Tavily searches per web scan (1 credit each)
    minSentenceWords: 4         // shorter sentences are marked "Not checked"
  },

  /* Ads / analytics stay OFF until a real publisher ID exists.
     When true, reserved ad slots and the cookie banner appear. */
  adsEnabled: false,
  analyticsEnabled: false,

  contactEmail: "info@abslorank.top",
  mainSite: "https://abslorank.top/",
  sisterSites: [
    { name: "AbsloPix — free image & PDF tools", url: "https://pix.abslorank.top" },
    { name: "AbsloVid — free video tools", url: "https://vid.abslorank.top" }
  ]
};
