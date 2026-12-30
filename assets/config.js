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

  /* FREE-ONLY: there is no paid tier, no credits to buy and no
     paid unlock for a bigger Web Scan. When a check needs more
     than the free daily allowance below, the site must say so
     before starting and offer Smart / Academic / Compare /
     Manual instead — never sell or promise the bigger scan. */
  freeOnly: true,

  /* Cloudflare Turnstile site key (public). Leave empty to run
     without Turnstile; the Worker still rate-limits. */
  turnstileSiteKey: "",

  limits: {
    maxWordsPerScan: 1000,      // words per part (long docs split into parts)
    maxDocumentWords: 10000,    // whole document limit (7,000-word docs work)
    smartPhrases: 12,           // Web Smart check phrases for long documents
    maxFileMB: 10,              // upload limit per file
    maxPhrasesPerWebScan: 6,    // Tavily searches per web-scan quota unit (1 credit each)
    dailyWebScanUnits: 2,       // FREE daily Web Scan quota units per visitor.
                                // 1 unit = up to maxPhrasesPerWebScan searches, so:
                                //   normal (<=1,000 words)  up to 6 searches  = 1 unit
                                //   Smart (long document)   up to 12 searches = 2 units
                                //   Deep  (<=2,000 words)   up to 12 searches = 2 units
                                //   Deep  (>2,000 words)    needs >2 units, so it is
                                //   NOT available that day — the checker explains
                                //   this before starting and offers alternatives.
                                // The Worker must enforce this same limit server-side;
                                // the client-side check is honest UX, not security.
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
