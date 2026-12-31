/* AbsloCheck service worker: offline for browser-only tools. */
const CACHE = "absloCheck-v5";
const PRECACHE = ["./", "./index.html", "./tools.html", "./how-it-works.html", "./faq.html", "./about.html", "./contact.html", "./privacy.html", "./terms.html", "./disclaimer.html", "./blog/index.html", "./assets/app.css", "./assets/config.js", "./assets/core.js", "./assets/app.js", "./assets/polish.js", "./assets/theme-init.js", "./assets/checker.js", "./assets/tools.js", "./assets/match-worker.js", "./assets/favicon.svg", "./manifest.webmanifest", "./tools/text-compare.html", "./tools/multi-file-compare.html", "./tools/self-plagiarism-checker.html", "./tools/duplicate-sentence-finder.html", "./tools/duplicate-content-checker.html", "./tools/citation-generator.html", "./tools/doi-isbn-lookup.html", "./tools/bibliography-builder.html", "./tools/quote-paraphrase-guide.html", "./tools/grammar-checker.html", "./tools/word-counter.html", "./tools/readability-checker.html", "./tools/keyword-density.html", "./tools/paraphrase-summarizer.html", "./tools/writing-pattern-analyzer.html", "./tools/case-converter.html", "./tools/text-cleaner.html", "./tools/hidden-character-detector.html", "./tools/pdf-to-text.html", "./tools/docx-to-text.html", "./tools/image-to-text-ocr.html", "./tools/text-to-pdf-docx.html", "./blog/how-to-avoid-plagiarism.html", "./blog/paraphrasing-without-plagiarising.html", "./blog/apa-vs-mla-vs-chicago.html", "./blog/self-plagiarism-explained.html", "./blog/how-plagiarism-checkers-work.html", "./blog/citing-websites-correctly.html", "./blog/common-knowledge-vs-citation.html", "./blog/duplicate-content-seo-guide.html"];
self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) =>
    Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))
  ).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== self.location.origin) return;
  // Config must never be stale: network-first (site name/worker URL).
  if (url.pathname.endsWith("/assets/config.js")) {
    e.respondWith(fetch(e.request).catch(() => caches.match(e.request)));
    return;
  }
  e.respondWith(
    caches.match(e.request, { ignoreSearch: true }).then((hit) => {
      const network = fetch(e.request).then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copy));
        }
        return res;
      }).catch(() => hit);
      return hit || network;
    })
  );
});
