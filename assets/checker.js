/* AbsloCheck plagiarism checker (home page). */
(function () {
  "use strict";
  var CFG = window.AC_CFG || {};
  var LIMITS = CFG.limits || {};
  var MAX_WORDS = LIMITS.maxWordsPerScan || 1000;
  var MAX_DOC = LIMITS.maxDocumentWords || 10000;
  var $ = function (id) { return document.getElementById(id); };
  var editor = $("editor");
  if (!editor) return;

  var SAMPLE = "Photosynthesis is a system of biological processes by which photopigment-bearing autotrophic organisms, such as most plants, algae and cyanobacteria, convert light energy into the chemical energy necessary to fuel their metabolism. In my own words, plants catch sunlight and turn it into food they can use later. This is why a plant left in a dark room slowly becomes weak. For a school project, I measured two bean plants for ten days and the one near the window grew taller.";

  var mode = "web";
  var aborter = null, matchWorker = null, scanSeq = 0;
  var compareSources = [];   /* {id,title,url,text} from files */
  var resumeCtx = null;      /* Academic Scan cancel/resume state */
  var last = null;           /* last scan state */

  /* ---------- editor basics ---------- */
  function updateCounts() {
    var t = editor.value;
    var words = AC.wordCount(t), sents = AC.sentences(t).length;
    $("countWords").textContent = words;
    $("countChars").textContent = t.length;
    $("countSents").textContent = sents;
    var over = $("countOver");
    var parts = Math.max(1, Math.ceil(words / MAX_WORDS));
    if (words > MAX_DOC) {
      over.textContent = "Document limit is " + MAX_DOC.toLocaleString() + " words — only the first " +
        MAX_DOC.toLocaleString() + " will be checked. Split longer work into two documents.";
      over.className = "over";
    } else if (words > MAX_WORDS) {
      over.textContent = "Long document: it will be handled in " + parts + " part(s) of about " +
        MAX_WORDS.toLocaleString() + " words. Compare and Manual cover the whole document; " +
        "Academic scans part by part; Web Scan offers Smart or Deep check below.";
      over.className = "";
    } else {
      over.textContent = "Up to " + MAX_DOC.toLocaleString() + " words per document.";
      over.className = "";
    }
    var plan = $("webPlan");
    if (plan) {
      var deepSearches = parts * (LIMITS.maxPhrasesPerWebScan || 6);
      plan.textContent = words > MAX_WORDS
        ? "Smart check: up to 12 distinctive phrases spread across all " + parts +
          " parts (counts as 2 web scans). Deep check: about " + deepSearches +
          " searches for this document — it only runs if the free quota allows, and counts proportionally."
        : "This document needs about " + (LIMITS.maxPhrasesPerWebScan || 6) +
          " searches. Smart and Deep are the same at this length.";
    }
    editor.dir = AC.isUrdu(t) ? "rtl" : "ltr";
  }
  editor.addEventListener("input", updateCounts);

  $("btnSample").addEventListener("click", function () { editor.value = SAMPLE; updateCounts(); editor.focus(); });
  $("btnClear").addEventListener("click", function () { editor.value = ""; updateCounts(); editor.focus(); });
  $("btnPaste").addEventListener("click", function () {
    if (navigator.clipboard && navigator.clipboard.readText) {
      navigator.clipboard.readText().then(function (t) {
        editor.value = t; updateCounts();
      }, function () { ACUI.toast("Browser blocked paste access — press Ctrl+V in the box."); editor.focus(); });
    } else { ACUI.toast("Press Ctrl+V (or long-press) to paste."); editor.focus(); }
  });

  /* handoff from tools */
  try {
    var hand = sessionStorage.getItem("ac-handoff");
    if (hand) { editor.value = hand; sessionStorage.removeItem("ac-handoff"); }
  } catch (e) {}
  updateCounts();

  /* ---------- file upload ---------- */
  function handleFiles(files, intoCompare) {
    var list = Array.prototype.slice.call(files || []);
    if (!list.length) return;
    setStatus("Reading " + list.length + " file(s) in your browser…");
    var chain = Promise.resolve(), added = 0, errors = [];
    list.forEach(function (f) {
      chain = chain.then(function () {
        return ACUI.readFileText(f).then(function (r) {
          added++;
          if (intoCompare) {
            compareSources.push({ id: "cmp" + Date.now() + added, title: r.name, url: "", text: r.text });
          } else {
            editor.value = (editor.value ? editor.value + "\n\n" : "") + r.text;
          }
        }).catch(function (e) { errors.push(e.message); });
      });
    });
    chain.then(function () {
      updateCounts(); renderCompareList();
      if (errors.length) showError(errors.join(" "));
      else setStatus(added + " file(s) loaded. Nothing was uploaded to a server.");
    });
  }
  $("fileInput").addEventListener("change", function (e) { handleFiles(e.target.files, false); e.target.value = ""; });
  $("compareFiles").addEventListener("change", function (e) { handleFiles(e.target.files, true); e.target.value = ""; });
  var dz = $("dropzone");
  ["dragover", "dragenter"].forEach(function (ev) {
    dz.addEventListener(ev, function (e) { e.preventDefault(); dz.classList.add("drag"); });
  });
  ["dragleave", "drop"].forEach(function (ev) {
    dz.addEventListener(ev, function (e) { e.preventDefault(); dz.classList.remove("drag"); });
  });
  dz.addEventListener("drop", function (e) { handleFiles(e.dataTransfer.files, false); });
  dz.addEventListener("click", function () { $("fileInput").click(); });
  dz.addEventListener("keydown", function (e) {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); $("fileInput").click(); }
  });

  function renderCompareList() {
    var box = $("compareList");
    box.textContent = "";
    compareSources.forEach(function (s, i) {
      var row = ACUI.el("div", "sourceItem");
      var h = ACUI.el("h3", null, s.title);
      var meta = ACUI.el("div", "meta", AC.wordCount(s.text) + " words");
      var rm = ACUI.el("button", "btn small ghost", "Remove");
      rm.type = "button";
      rm.addEventListener("click", function () { compareSources.splice(i, 1); renderCompareList(); });
      row.append(h, meta, rm);
      box.appendChild(row);
    });
  }

  /* ---------- URL import (through Worker) ---------- */
  $("btnUrl").addEventListener("click", function () {
    var url = $("urlInput").value.trim();
    if (!url) { showError("Paste a public web page URL first."); return; }
    if (!CFG.workerUrl) {
      showError("URL import needs the site's Cloudflare Worker, which is not set up yet. " +
        "You can open the page yourself, copy its text, and paste it here — that works now.");
      return;
    }
    setStatus("Fetching that page through the Worker…");
    fetch(CFG.workerUrl.replace(/\/$/, "") + "/fetch-url", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: url })
    }).then(readJson).then(function (r) {
      editor.value = r.text; updateCounts();
      setStatus("Imported “" + (r.title || url) + "” (" + AC.wordCount(r.text) + " words).");
    }).catch(function (e) { showError(e.message); });
  });

  /* ---------- modes ---------- */
  document.querySelectorAll(".modeTabs button").forEach(function (btn) {
    btn.addEventListener("click", function () {
      mode = btn.getAttribute("data-mode");
      document.querySelectorAll(".modeTabs button").forEach(function (b) {
        b.setAttribute("aria-selected", b === btn ? "true" : "false");
      });
      ["web", "academic", "compare", "manual"].forEach(function (m) {
        $("panel-" + m).hidden = m !== mode;
      });
      $("btnScan").textContent = mode === "manual" ? "Build manual search links" : "Check for plagiarism";
    });
  });
  if (!CFG.workerUrl) {
    $("webStatus").textContent =
      "Web Scan is not switched on yet on this site (the search Worker has not been deployed). " +
      "Academic Scan, Compare Scan and Manual Check below work right now, free and unlimited.";
  }

  /* ---------- status / progress ---------- */
  function setStatus(msg) { $("scanStatus").textContent = msg || ""; }
  function showError(msg) {
    var box = $("scanError");
    box.textContent = msg; box.hidden = !msg;
    setStatus("");
  }
  function progress(pct, label) {
    $("progressWrap").hidden = false;
    $("progressFill").style.width = Math.max(0, Math.min(100, pct)) + "%";
    $("progressLabel").textContent = label;
  }
  function hideProgress() { $("progressWrap").hidden = true; }

  function readJson(res) {
    return res.json().catch(function () { return {}; }).then(function (data) {
      if (!res.ok) {
        var err = new Error(data.error || ("Request failed (" + res.status + ")."));
        err.code = data.code; err.status = res.status;
        throw err;
      }
      return data;
    });
  }

  /* ---------- prepare sentences with options ---------- */
  function prepare() {
    var text = editor.value;
    var sents = AC.sentences(text);
    var opts = {
      excludeQuotes: $("optQuotes").checked,
      excludeBiblio: $("optBiblio").checked,
      minMatch: Math.max(3, parseInt($("optMinWords").value, 10) || 5),
      excludeDomains: $("optExcludeDomains").value.split(/[\s,]+/)
        .map(function (s) { return s.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, ""); })
        .filter(Boolean)
    };
    var biblioStart = -1;
    if (opts.excludeBiblio) {
      for (var i = 0; i < sents.length; i++) {
        if (/^(references|bibliography|works cited|sources|حوالہ جات)\b/i.test(sents[i].trim())) { biblioStart = i; break; }
      }
    }
    var wordBudget = MAX_DOC, meta = [];
    sents.forEach(function (s, i) {
      var wc = AC.wordCount(s);
      var reason = null;
      if (wc < (LIMITS.minSentenceWords || 4)) reason = "too short";
      else if (wordBudget <= 0) reason = "over " + MAX_DOC.toLocaleString() + "-word document limit";
      else if (biblioStart !== -1 && i >= biblioStart) reason = "bibliography";
      else if (opts.excludeQuotes && /^["“'‘]/.test(s.trim()) && /["”'’][.!?۔؟]?$/.test(s.trim()))
        reason = "quoted text";
      if (!reason) wordBudget -= wc;
      meta.push({ sentence: s, wordCount: wc, skipReason: reason });
    });
    return { meta: meta, opts: opts };
  }
  function domainExcluded(url, list) {
    if (!url || !list.length) return false;
    try {
      var host = new URL(url).hostname.toLowerCase();
      return list.some(function (d) { return host === d || host.endsWith("." + d); });
    } catch (e) { return false; }
  }

  /* ---------- source gathering per mode ---------- */

  /* Which ~1,000-word part each checked sentence belongs to. */
  function partMap(meta, checkIdx) {
    var map = {}, words = 0;
    checkIdx.forEach(function (docIdx) {
      map[docIdx] = Math.floor(words / MAX_WORDS);
      words += meta[docIdx].wordCount;
    });
    return { map: map, parts: Math.max(1, Math.ceil(words / MAX_WORDS)), words: words };
  }
  /* Distinctive phrases spread across the whole document (Smart sampling
     and per-part Academic/Deep selection share this). */
  function selectPhrases(sentences, total, partOf) {
    if (total >= sentences.length)
      return AC.pickPhrases(sentences, total).map(function (p) {
        p.part = partOf(p.sentenceIndex); return p;
      });
    var picked = [], seg = sentences.length / total;
    for (var k = 0; k < total; k++) {
      var from = Math.floor(k * seg), to = Math.max(from + 1, Math.floor((k + 1) * seg));
      var slice = sentences.slice(from, to);
      var best = AC.pickPhrases(slice, 1);
      if (best.length) {
        best[0].sentenceIndex += from;
        best[0].part = partOf(best[0].sentenceIndex);
        picked.push(best[0]);
      }
    }
    return picked;
  }
  function sleep(ms, signal) {
    return new Promise(function (resolve, reject) {
      var t = setTimeout(resolve, ms);
      if (signal) signal.addEventListener("abort", function () {
        clearTimeout(t);
        var e = new Error("cancelled"); e.name = "AbortError"; reject(e);
      }, { once: true });
    });
  }

  function gatherCompare() {
    var sources = compareSources.slice();
    var pasted = $("compareText").value.trim();
    if (pasted) sources.push({ id: "cmp-pasted", title: "Pasted comparison text", url: "", text: pasted });
    if (!sources.length)
      throw new Error("Add at least one file or paste comparison text in the Compare Scan panel first.");
    return Promise.resolve({
      sources: sources,
      note: "Compared in your browser against " + sources.length + " source(s) you provided. Nothing left your device."
    });
  }

  function fetchJson(url, signal) {
    return fetch(url, { signal: signal, headers: { "Accept": "application/json" } })
      .then(function (r) {
        if (!r.ok) throw new Error("HTTP " + r.status);
        return r.json();
      });
  }
  function stripTags(s) {
    var d = document.createElement("div");
    d.textContent = "";
    return String(s || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  }
  function openAlexAbstract(inv) {
    if (!inv) return "";
    var words = [];
    Object.keys(inv).forEach(function (w) {
      inv[w].forEach(function (pos) { words[pos] = w; });
    });
    return words.join(" ");
  }

  function gatherAcademic(phrases, signal, onStep, state) {
    state = state || { sources: [], seen: {}, failures: [], next: 0 };
    var sources = state.sources, seen = state.seen, failures = state.failures;
    function add(src) {
      if (!src.text || AC.wordCount(src.text) < 8) return;
      var key = src.url || src.title;
      if (seen[key]) return;
      seen[key] = true;
      src.id = "ac" + sources.length;
      sources.push(src);
    }
    var chain = Promise.resolve();
    phrases.slice(state.next).forEach(function (p, k) {
      var pi = state.next + k;
      chain = chain.then(function () {
        onStep(pi, phrases.length);
        var q = encodeURIComponent(p.phrase);
        var wikiSearch = function (q) {
          return fetchJson("https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=" +
            encodeURIComponent(q) + "&srlimit=3&format=json&origin=*", signal);
        };
        var wiki = wikiSearch('"' + p.phrase + '"')
          .then(function (data) {
            var hits = (data.query && data.query.search) || [];
            if (hits.length) return data;
            /* Exact-phrase search often misses edited articles; fall
               back to keyword search and let matching judge. */
            return wikiSearch(p.phrase);
          })
          .then(function (data) {
            var hits = (data.query && data.query.search) || [];
            if (!hits.length) return null;
            var titles = hits.map(function (h) { return h.title; }).join("|");
            return fetchJson("https://en.wikipedia.org/w/api.php?action=query&prop=extracts&explaintext=1&exlimit=max&titles=" +
              encodeURIComponent(titles) + "&format=json&origin=*", signal)
              .then(function (ex) {
                var pages = (ex.query && ex.query.pages) || {};
                Object.keys(pages).forEach(function (id) {
                  var pg = pages[id];
                  if (pg.extract) add({
                    title: pg.title + " — Wikipedia",
                    url: "https://en.wikipedia.org/wiki/" + encodeURIComponent(pg.title.replace(/ /g, "_")),
                    text: pg.extract.slice(0, 30000)
                  });
                });
              });
          })
          .catch(function (e) { if (e.name !== "AbortError") failures.push("Wikipedia"); });
        var crossref = fetchJson("https://api.crossref.org/works?rows=3&select=title,abstract,URL,DOI&query.bibliographic=" + q, signal)
          .then(function (data) {
            ((data.message && data.message.items) || []).forEach(function (it) {
              add({
                title: (it.title && it.title[0] || "Untitled work") + " — Crossref",
                url: it.URL || (it.DOI ? "https://doi.org/" + it.DOI : ""),
                text: ((it.title && it.title[0]) || "") + ". " + stripTags(it.abstract)
              });
            });
          })
          .catch(function (e) { if (e.name !== "AbortError") failures.push("Crossref"); });
        var openalex = fetchJson("https://api.openalex.org/works?per-page=3&select=title,abstract_inverted_index,doi,id&search=" + q, signal)
          .then(function (data) {
            (data.results || []).forEach(function (it) {
              add({
                title: (it.title || "Untitled work") + " — OpenAlex",
                url: it.doi || it.id || "",
                text: (it.title || "") + ". " + openAlexAbstract(it.abstract_inverted_index)
              });
            });
          })
          .catch(function (e) { if (e.name !== "AbortError") failures.push("OpenAlex"); });
        return Promise.all([wiki, crossref, openalex]).then(function () {
          state.next = pi + 1;
        });
      });
    });
    return chain.then(function () {
      var uniqFail = failures.filter(function (v, i) { return failures.indexOf(v) === i; });
      return {
        sources: sources.slice(0, 40),
        note: "Searched Wikipedia, Crossref and OpenAlex with " + phrases.length +
          " distinctive phrase(s) from your text. For journal papers only the title and abstract are public, " +
          "so full-text copying from paywalled papers cannot be detected here." +
          (uniqFail.length ? " Note: " + uniqFail.join(", ") + " did not respond, so those sources were not checked." : "")
      };
    });
  }

  function gatherWeb(phrases, signal, scanUnits, onStep, smart) {
    if (!CFG.workerUrl)
      return Promise.reject(new Error(
        "Web Scan is not set up on this site yet (no search Worker deployed), so no web search was run and no score was invented. " +
        "Use Academic Scan, Compare Scan or Manual Check — all three work now."));
    var scanId = "s" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    var batches = [];
    for (var i = 0; i < phrases.length; i += 3) batches.push(phrases.slice(i, i + 3));
    var allResults = [], failedParts = [], credits = 0;
    var chain = Promise.resolve();
    batches.forEach(function (batch, bi) {
      chain = chain.then(function () {
        var attempt = 0;
        function tryOnce() {
          attempt++;
          onStep("Searching the web — batch " + (bi + 1) + " of " + batches.length +
            (attempt > 1 ? " (retry " + (attempt - 1) + ", Web Scan is busy)" : "") + "…");
          var body = {
            phrases: batch.map(function (p) { return p.phrase; }),
            scanId: scanId, scanUnits: scanUnits
          };
          if (window.__acTurnstileToken) body.turnstileToken = window.__acTurnstileToken;
          return fetch(CFG.workerUrl.replace(/\/$/, "") + "/search", {
            method: "POST", signal: signal,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body)
          }).then(readJson).then(function (data) {
            credits += data.creditsUsed || 0;
            (data.results || []).forEach(function (r) { allResults.push(r); });
            (data.failedPhrases || []).forEach(function (fp) {
              batch.forEach(function (p) {
                if (p.phrase === fp && failedParts.indexOf(p.part) === -1) failedParts.push(p.part);
              });
            });
          }).catch(function (e) {
            if (e.name === "AbortError") throw e;
            var busy = e.status === 429 && (e.code === "search_busy" || e.code === "search_failed");
            if (busy && attempt <= 3) {
              var wait = Math.pow(2, attempt) * 1000 + Math.random() * 800;
              onStep("Web Scan is busy right now — retrying in " + Math.round(wait / 1000) +
                "s. Compare, Manual and Academic modes are unaffected.");
              return sleep(wait, signal).then(tryOnce);
            }
            if (e.status === 429 || e.status === 503) throw e; /* quota/setup: clear stop */
            /* other failure: mark this batch's parts Not checked, keep going */
            batch.forEach(function (p) {
              if (failedParts.indexOf(p.part) === -1) failedParts.push(p.part);
            });
          });
        }
        return tryOnce().then(function () {
          if (bi < batches.length - 1) return sleep(450, signal); /* stagger */
        });
      });
    });
    return chain.then(function () {
      var seenUrl = {}, sources = [];
      allResults.forEach(function (r) {
        if (seenUrl[r.url] || AC.wordCount(r.content || "") < 8) return;
        seenUrl[r.url] = true;
        sources.push({ id: "web" + sources.length, title: r.title || r.url, url: r.url, text: r.content || "" });
      });
      return {
        sources: sources, failedParts: failedParts,
        note: (smart
          ? "Smart check: searched the public web with " + phrases.length +
            " distinctive phrase(s) spread across the whole document — this is sampling, not full coverage of every sentence. "
          : "Searched the public web with " + phrases.length + " distinctive phrase(s). ") +
          sources.length + " page(s) returned and compared (" + credits + " search credit(s) used; cached phrases are free). " +
          "Pages search engines have not indexed, paywalled pages and books cannot be checked this way." +
          (failedParts.length
            ? " Some searches failed, so sentences in part(s) " +
              failedParts.map(function (x) { return x + 1; }).join(", ") +
              " are marked Not checked and excluded from the score."
            : "")
      };
    });
  }

  /* ---------- matching in a Web Worker (fallback: main thread) ---------- */
  function runCompare(sentences, sources, minMatch, onProg) {
    return new Promise(function (resolve, reject) {
      var id = ++scanSeq;
      try {
        if (!matchWorker)
          matchWorker = new Worker((document.body.getAttribute("data-base") || "") + "assets/match-worker.js");
        var handler = function (e) {
          if (e.data.id !== id) return;
          if (e.data.type === "progress") onProg(e.data.done, e.data.total);
          else {
            matchWorker.removeEventListener("message", handler);
            if (e.data.type === "result") resolve(e.data.results);
            else reject(new Error(e.data.message));
          }
        };
        matchWorker.addEventListener("message", handler);
        matchWorker.onerror = function () {
          matchWorker.removeEventListener("message", handler);
          resolve(AC.compareSentences(sentences, sources, { minMatchWords: minMatch }, onProg));
        };
        matchWorker.postMessage({ type: "compare", id: id, sentences: sentences, sources: sources, opts: { minMatchWords: minMatch } });
      } catch (e) {
        resolve(AC.compareSentences(sentences, sources, { minMatchWords: minMatch }, onProg));
      }
    });
  }

  /* ---------- main scan ---------- */
  function scan(subsetIdx) {
    showError("");
    var text = editor.value.trim();
    if (!text) { showError("Paste or type some text first, or use “Try sample text”."); return; }
    var prep = prepare();
    var meta = prep.meta, opts = prep.opts;
    var checkIdx = meta.map(function (m, i) { return m.skipReason ? -1 : i; }).filter(function (i) { return i >= 0; });
    if (subsetIdx) checkIdx = checkIdx.filter(function (i) { return subsetIdx.indexOf(i) !== -1; });
    if (!checkIdx.length) { showError("Nothing to check: every sentence is too short, quoted, in the bibliography, or over the word limit."); return; }

    if (mode === "manual") { renderManual(meta); return; }

    aborter = new AbortController();
    $("btnScan").disabled = true;
    $("btnCancel").hidden = false;
    var cancelled = false;
    $("btnCancel").onclick = function () {
      cancelled = true;
      if (aborter) aborter.abort();
      if (matchWorker) { matchWorker.terminate(); matchWorker = null; }
      if (mode === "academic" && resumeCtx && resumeCtx.state.next > 0 &&
          resumeCtx.state.next < resumeCtx.phrases.length) {
        $("btnResume").hidden = false;
        finish("Academic Scan paused after " + resumeCtx.state.next + " of " +
          resumeCtx.phrases.length + " searches. Press “Resume Academic Scan” to finish the remaining parts — completed parts are kept.");
      } else {
        finish("Scan cancelled. No result was produced.");
      }
    };
    function finish(msg) {
      hideProgress();
      $("btnScan").disabled = false;
      $("btnCancel").hidden = true;
      if (msg) setStatus(msg);
    }

    var sentencesToCheck = checkIdx.map(function (i) { return meta[i].sentence; });
    var pm = partMap(meta, checkIdx);
    var partOf = function (subsetIdx) { return pm.map[checkIdx[subsetIdx]] || 0; };
    var perPart = LIMITS.maxPhrasesPerWebScan || 6;
    var phraseParts = Math.max(1, Math.round(pm.words / MAX_WORDS));
    var phrases, scanUnits = 1, smart = false;
    if (mode === "academic") {
      phrases = selectPhrases(sentencesToCheck, perPart * phraseParts, partOf);
    } else if (mode === "web") {
      var planEl = document.querySelector('input[name="webPlan"]:checked');
      smart = !planEl || planEl.value === "smart";
      if (pm.words <= MAX_WORDS) {
        phrases = selectPhrases(sentencesToCheck, perPart, partOf);
        scanUnits = 1; smart = false;
      } else if (smart) {
        phrases = selectPhrases(sentencesToCheck, LIMITS.smartPhrases || 12, partOf);
        scanUnits = 2;
      } else {
        phrases = selectPhrases(sentencesToCheck, perPart * phraseParts, partOf);
        scanUnits = phraseParts;
      }
    } else {
      phrases = selectPhrases(sentencesToCheck, perPart, partOf);
    }
    progress(5, "Preparing " + sentencesToCheck.length + " sentence(s) in " + pm.parts + " part(s)…");

    var academicState = resumeCtx && resumeCtx.state ? resumeCtx.state : null;
    var gather;
    if (mode === "compare") { progress(15, "Loading your comparison sources…"); gather = gatherCompare(); }
    else if (mode === "academic") {
      academicState = academicState || { sources: [], seen: {}, failures: [], next: 0 };
      resumeCtx = { meta: meta, opts: opts, checkIdx: checkIdx, phrases: phrases, state: academicState };
      gather = gatherAcademic(phrases, aborter.signal, function (done, total) {
        var part = phrases[done] ? phrases[done].part + 1 : pm.parts;
        progress(10 + 55 * done / Math.max(1, total),
          "Academic Scan part " + part + " of " + pm.parts +
          " — searching Wikipedia, Crossref and OpenAlex (phrase " + (done + 1) + " of " + total + ")…");
      }, academicState);
    } else {
      gather = gatherWeb(phrases, aborter.signal, scanUnits, function (label) {
        progress(30, label);
      }, smart);
    }

    gather.then(function (g) {
      if (cancelled) return null;
      var sources = g.sources.filter(function (s) { return !domainExcluded(s.url, opts.excludeDomains); });
      var excludedCount = g.sources.length - sources.length;
      progress(70, "Comparing your sentences with " + sources.length + " source(s)…");
      return runCompare(sentencesToCheck, sources, opts.minMatch, function (done, total) {
        progress(70 + 28 * done / Math.max(1, total), "Comparing sentence " + done + " of " + total + "…");
      }).then(function (subResults) {
        if (cancelled) return;
        /* merge into full-document results */
        var full;
        if (subsetIdx && last && last.meta.length === meta.length) {
          full = last.results;
          checkIdx.forEach(function (docIdx, k) {
            var r = subResults[k]; r.index = docIdx;
            full[docIdx] = r;
          });
          /* keep previous sources plus any new ones */
          var known = {};
          last.sources.forEach(function (s) { known[s.id] = true; });
          sources.forEach(function (s) { if (!known[s.id]) last.sources.push(s); });
          last.note = g.note; last.date = new Date();
        } else {
          full = meta.map(function (m, i) {
            return { index: i, sentence: m.sentence, wordCount: m.wordCount,
              label: "notchecked", matches: [], matchedWords: 0, bestSourceId: null,
              skipReason: m.skipReason };
          });
          checkIdx.forEach(function (docIdx, k) {
            var r = subResults[k]; r.index = docIdx;
            full[docIdx] = r;
          });
          last = {
            meta: meta, results: full, sources: sources, mode: mode,
            note: g.note + (excludedCount ? " " + excludedCount + " source(s) on your exclude list were skipped." : ""),
            date: new Date(), excluded: new Set(),
            hashes: meta.map(function (m) { return AC.hash(m.sentence); })
          };
        }
        if (g.failedParts && g.failedParts.length) {
          var failedSet = {};
          g.failedParts.forEach(function (x) { failedSet[x] = true; });
          checkIdx.forEach(function (docIdx) {
            if (failedSet[pm.map[docIdx]]) {
              full[docIdx].label = "notchecked";
              full[docIdx].matches = [];
              full[docIdx].matchedWords = 0;
              full[docIdx].skipReason = "web search failed for this part";
            }
          });
        }
        resumeCtx = null;
        $("btnResume").hidden = true;
        progress(100, "Done.");
        renderResults();
        saveHistory();
        finish("Scan complete. Read the coverage note under the score — it says exactly what was checked.");
      });
    }).catch(function (e) {
      if (cancelled || e.name === "AbortError") return; /* cancel handler already reported */
      finish("");
      showError(e.message);
    });
  }
  $("btnScan").addEventListener("click", function () { resumeCtx = null; scan(null); });
  $("btnResume").addEventListener("click", function () {
    if (!resumeCtx) return;
    $("btnResume").hidden = true;
    mode = "academic";
    scan(null);
  });

  $("btnRescan").addEventListener("click", function () {
    if (!last) { ACUI.toast("Run a scan first."); return; }
    var prep = prepare();
    if (prep.meta.length !== last.meta.length) {
      ACUI.toast("The number of sentences changed — running a full scan instead.");
      scan(null); return;
    }
    var changed = [];
    prep.meta.forEach(function (m, i) {
      if (AC.hash(m.sentence) !== last.hashes[i] && !m.skipReason) changed.push(i);
    });
    if (!changed.length) { ACUI.toast("No edited sentences found since the last scan."); return; }
    last.hashes = prep.meta.map(function (m) { return AC.hash(m.sentence); });
    last.meta = prep.meta;
    setStatus("Re-scanning " + changed.length + " edited sentence(s) only…");
    scan(changed);
  });

  /* ---------- manual mode ---------- */
  var manualState = { meta: [], page: 0, filter: "all" };
  function renderManual(meta) {
    manualState = { meta: meta, page: 0, filter: "all" };
    renderManualPage();
    $("manualResults").hidden = false;
    $("manualResults").scrollIntoView({ behavior: "smooth", block: "start" });
    setStatus("Manual links ready for " + meta.length + " sentence(s).");
  }
  function renderManualPage() {
    var meta = manualState.meta;
    var box = $("manualResults");
    box.textContent = "";
    box.appendChild(ACUI.el("h2", null, "Manual check — search each sentence yourself"));
    box.appendChild(ACUI.el("p", null,
      "Each link searches the exact sentence in quotes. If a result shows your sentence word for word, " +
      "open it and compare. This mode is unlimited and uses no API, but you judge the results yourself."));
    var filterRow = ACUI.el("div", "toolbar");
    [["all", "All sentences"], ["check", "To check"], ["skipped", "Skipped"]].forEach(function (f) {
      var b = ACUI.el("button", "btn small " + (manualState.filter === f[0] ? "secondary" : "ghost"), f[1]);
      b.type = "button";
      b.addEventListener("click", function () {
        manualState.filter = f[0]; manualState.page = 0; renderManualPage();
      });
      filterRow.appendChild(b);
    });
    box.appendChild(filterRow);
    var items = meta.map(function (m, i) { return { m: m, i: i }; }).filter(function (x) {
      if (manualState.filter === "check") return !x.m.skipReason;
      if (manualState.filter === "skipped") return !!x.m.skipReason;
      return true;
    });
    var perPage = 50;
    var pages = Math.max(1, Math.ceil(items.length / perPage));
    if (manualState.page >= pages) manualState.page = pages - 1;
    var slice = items.slice(manualState.page * perPage, (manualState.page + 1) * perPage);
    slice.forEach(function (x) {
      var m = x.m, i = x.i;
      var row = ACUI.el("div", "sourceItem");
      var p = ACUI.el("p", null, (i + 1) + ". " + m.sentence);
      if (AC.isUrdu(m.sentence)) p.dir = "rtl";
      row.appendChild(p);
      if (m.skipReason) {
        row.appendChild(ACUI.el("div", "meta", "Skipped: " + m.skipReason));
      } else {
        var q = encodeURIComponent('"' + m.sentence.replace(/"/g, "") + '"');
        var g = ACUI.el("a", "btn small secondary", "Search on Google");
        g.href = "https://www.google.com/search?q=" + q;
        g.target = "_blank"; g.rel = "noopener";
        var b = ACUI.el("a", "btn small ghost", "Search on Bing");
        b.href = "https://www.bing.com/search?q=" + q;
        b.target = "_blank"; b.rel = "noopener";
        var tb = ACUI.el("div", "toolbar");
        tb.append(g, b);
        row.appendChild(tb);
      }
      box.appendChild(row);
    });
    if (pages > 1) {
      var nav = ACUI.el("div", "toolbar");
      var prev = ACUI.el("button", "btn small ghost", "Previous 50");
      prev.type = "button"; prev.disabled = manualState.page === 0;
      prev.addEventListener("click", function () { manualState.page--; renderManualPage(); });
      var info = ACUI.el("span", "hint",
        "Page " + (manualState.page + 1) + " of " + pages + " · " + items.length + " sentence(s)");
      var next = ACUI.el("button", "btn small ghost", "Next 50");
      next.type = "button"; next.disabled = manualState.page >= pages - 1;
      next.addEventListener("click", function () { manualState.page++; renderManualPage(); });
      nav.append(prev, info, next);
      box.appendChild(nav);
    }
  }

  /* ---------- results rendering (XSS-safe: textContent only) ---------- */
  function sourceById(id) {
    return (last.sources || []).filter(function (s) { return s.id === id; })[0];
  }
  function effectiveLabel(r) {
    if (r.label === "notchecked") return "notchecked";
    var usable = r.matches.filter(function (m) { return !last.excluded.has(m.sourceId); });
    if (!usable.length) return "none";
    var best = usable[0];
    return best.runLength >= Math.max(5, r.wordCount * 0.8) ? "exact" : "close";
  }
  function renderResults() {
    var totals = AC.totals(last.results, Array.from(last.excluded));
    $("results").hidden = false;
    $("manualResults").hidden = true;
    $("ringVal").textContent = totals.similarity + "%";
    var circ = 2 * Math.PI * 54;
    var ring = $("ringCircle");
    ring.style.strokeDasharray = circ;
    ring.style.strokeDashoffset = circ * (1 - Math.min(100, totals.similarity) / 100);
    ring.style.stroke = totals.similarity >= 40 ? "var(--exact-line)"
      : totals.similarity >= 15 ? "var(--close-line)" : "var(--green-2)";

    var facts = $("scoreFacts");
    facts.textContent = "";
    function fact(label, value) {
      var d = ACUI.el("div");
      d.append(ACUI.el("b", null, value + " "), document.createTextNode(label));
      facts.appendChild(d);
    }
    fact("similarity — matched words ÷ checked words", totals.similarity + "%");
    fact("no match found in checked text", (100 - totals.similarity).toFixed(1) + "%");
    fact("checked coverage (" + totals.checkedWords + " of " + totals.totalWords + " words)",
      totals.coverage + "%");
    fact("matched words", totals.matchedWords);
    var note = ACUI.el("p", "hint", last.note +
      " A similarity score is not proof of plagiarism: common phrases, quotes and references can match. " +
      "Always open the sources and judge in context.");
    facts.appendChild(note);

    /* highlighted document */
    var doc = $("docView");
    doc.textContent = "";
    doc.dir = AC.isUrdu(editor.value) ? "rtl" : "ltr";
    last.results.forEach(function (r) {
      var label = effectiveLabel(r);
      var span = ACUI.el("span", "sent " + label, r.sentence + " ");
      span.setAttribute("data-idx", r.index);
      if (label === "exact" || label === "close") {
        span.tabIndex = 0;
        span.setAttribute("role", "button");
        span.setAttribute("aria-label", (label === "exact" ? "Exact match" : "Close match") +
          " — activate to see the source");
        var tag = ACUI.el("span", "tag " + label, label === "exact" ? "exact" : "close");
        span.appendChild(tag);
        span.addEventListener("click", function () { showDetail(r); });
        span.addEventListener("keydown", function (e) {
          if (e.key === "Enter" || e.key === " ") { e.preventDefault(); showDetail(r); }
        });
      } else if (label === "notchecked") {
        span.title = "Not checked" + (r.skipReason ? ": " + r.skipReason : "");
        span.appendChild(ACUI.el("span", "tag notchecked", "not checked"));
      }
      doc.appendChild(span);
    });

    renderSources(totals);
    $("detailPane").hidden = true;
    $("results").scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function renderSources(totals) {
    var box = $("sourceList");
    box.textContent = "";
    var withMatches = last.sources.filter(function (s) {
      return last.results.some(function (r) {
        return r.matches.some(function (m) { return m.sourceId === s.id; });
      });
    });
    if (!withMatches.length) {
      box.appendChild(ACUI.el("p", null,
        "No matching sources were found among the sources checked in this scan. " +
        "That is not a guarantee of originality — see the coverage note above."));
      return;
    }
    withMatches.sort(function (a, b) {
      return (totals.perSource[b.id] || 0) - (totals.perSource[a.id] || 0);
    });
    withMatches.forEach(function (s) {
      var item = ACUI.el("div", "sourceItem" + (last.excluded.has(s.id) ? " excluded" : ""));
      item.appendChild(ACUI.el("h3", null, s.title));
      if (s.url) {
        var a = ACUI.el("a", "url", s.url);
        a.href = s.url; a.target = "_blank"; a.rel = "noopener nofollow";
        item.appendChild(a);
      }
      var matched = totals.perSource[s.id] || 0;
      var pct = totals.checkedWords ? Math.round(1000 * matched / totals.checkedWords) / 10 : 0;
      item.appendChild(ACUI.el("div", "meta",
        matched + " matched word(s) · " + pct + "% of checked text" +
        (last.excluded.has(s.id) ? " · excluded from score" : "")));
      var tb = ACUI.el("div", "toolbar");
      var exBtn = ACUI.el("button", "btn small ghost",
        last.excluded.has(s.id) ? "Include in score" : "Exclude from score");
      exBtn.type = "button";
      exBtn.addEventListener("click", function () {
        if (last.excluded.has(s.id)) last.excluded.delete(s.id);
        else last.excluded.add(s.id);
        renderResults();
      });
      var citeBtn = ACUI.el("button", "btn small secondary", "Add citation");
      citeBtn.type = "button";
      citeBtn.addEventListener("click", function () {
        var cite = makeCitation(s);
        var out = $("citationOut");
        out.value = (out.value ? out.value + "\n" : "") + cite;
        ACUI.copyText(cite, "Citation copied and added below.");
      });
      tb.append(exBtn, citeBtn);
      item.appendChild(tb);
      box.appendChild(item);
    });
  }

  function makeCitation(s) {
    var d = new Date();
    var months = ["January","February","March","April","May","June","July","August","September","October","November","December"];
    var date = months[d.getMonth()] + " " + d.getDate() + ", " + d.getFullYear();
    var title = s.title.replace(/ — (Wikipedia|Crossref|OpenAlex)$/, "");
    if (/wikipedia\.org/.test(s.url))
      return title + ". (n.d.). In Wikipedia. Retrieved " + date + ", from " + s.url;
    if (s.url) return title + ". (n.d.). Retrieved " + date + ", from " + s.url;
    return title + ". (n.d.). [Source provided by the author for comparison].";
  }

  function showDetail(r) {
    var usable = r.matches.filter(function (m) { return !last.excluded.has(m.sourceId); });
    if (!usable.length) return;
    var src = sourceById(usable[0].sourceId);
    var pane = $("detailPane");
    pane.textContent = "";
    pane.hidden = false;
    pane.appendChild(ACUI.el("h3", null,
      (effectiveLabel(r) === "exact" ? "Exact match" : "Close match") +
      " — " + usable[0].matchedWords + " of " + r.wordCount + " words matched"));
    var grid = ACUI.el("div", "sideBySide");
    var left = ACUI.el("div", "pane");
    left.appendChild(ACUI.el("h3", null, "Your sentence"));
    var lp = ACUI.el("p", null, r.sentence);
    if (AC.isUrdu(r.sentence)) lp.dir = "rtl";
    left.appendChild(lp);
    var right = ACUI.el("div", "pane");
    right.appendChild(ACUI.el("h3", null, "Source"));
    right.appendChild(ACUI.el("p", null, src ? src.title : "Unknown source"));
    if (src && src.url) {
      var a = ACUI.el("a", "url", src.url);
      a.href = src.url; a.target = "_blank"; a.rel = "noopener nofollow";
      right.appendChild(a);
    }
    right.appendChild(ACUI.el("p", null, src ? excerpt(src.text, r.sentence) : ""));
    var citeBtn = ACUI.el("button", "btn small secondary", "Add citation for this source");
    citeBtn.type = "button";
    citeBtn.addEventListener("click", function () {
      if (!src) return;
      var cite = makeCitation(src);
      var out = $("citationOut");
      out.value = (out.value ? out.value + "\n" : "") + cite;
      ACUI.copyText(cite, "Citation copied and added below.");
    });
    right.appendChild(citeBtn);
    grid.append(left, right);
    pane.appendChild(grid);
    pane.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
  function excerpt(sourceText, sentence) {
    var words = AC.words(sentence).slice(0, 6).join(" ");
    var idx = sourceText.toLowerCase().indexOf(words.toLowerCase());
    if (idx === -1) {
      var first = AC.words(sentence)[0] || "";
      idx = sourceText.toLowerCase().indexOf(first.toLowerCase());
    }
    if (idx === -1) return sourceText.slice(0, 400) + "…";
    var start = Math.max(0, idx - 160);
    return (start > 0 ? "…" : "") + sourceText.slice(start, idx + 420) + "…";
  }

  /* ---------- reports / summary / history ---------- */
  function summaryText() {
    var totals = AC.totals(last.results, Array.from(last.excluded));
    var lines = [
      (CFG.siteName || "AbsloCheck") + " plagiarism scan summary",
      "Date: " + last.date.toLocaleString(),
      "Mode: " + last.mode,
      "Similarity: " + totals.similarity + "% (" + totals.matchedWords + " matched of " +
        totals.checkedWords + " checked words)",
      "Checked coverage: " + totals.coverage + "% of " + totals.totalWords + " words",
      "What was checked: " + last.note,
      "",
      "Sources with matches:"
    ];
    last.sources.forEach(function (s) {
      var m = totals.perSource[s.id];
      if (m) lines.push("- " + s.title + (s.url ? " (" + s.url + ")" : "") + " — " + m + " matched words");
    });
    if (!Object.keys(totals.perSource).length) lines.push("- None found among checked sources.");
    lines.push("", "Limits: this scan only compared against the sources listed above. " +
      "It cannot prove a text is original, and a match is not by itself proof of plagiarism.");
    return lines.join("\n");
  }
  $("btnCopySummary").addEventListener("click", function () {
    if (!last) return;
    ACUI.copyText(summaryText(), "Summary copied.");
  });
  $("btnReportPdf").addEventListener("click", function () {
    if (!last) return;
    var lines = summaryText().split("\n").slice(1).map(function (t) { return { text: t }; });
    lines.push({ text: "Highlighted sentences", heading: true });
    last.results.forEach(function (r) {
      var label = effectiveLabel(r);
      lines.push({ text: "[" + label.toUpperCase() + "] " + r.sentence, spaceAfter: true });
    });
    if (AC.isUrdu(editor.value))
      lines.push({ text: "Note: Urdu text is included in the DOCX report; this PDF uses a Latin font." });
    ACUI.download(AC.makePdf((CFG.siteName || "AbsloCheck") + " Report", lines), "absloCheck-report.pdf");
  });
  $("btnReportDocx").addEventListener("click", function () {
    if (!last) return;
    var paras = [{ text: (CFG.siteName || "AbsloCheck") + " Plagiarism Report", style: "title" }];
    summaryText().split("\n").slice(1).forEach(function (t) {
      if (t) paras.push({ text: t, rtl: AC.isUrdu(t) });
    });
    paras.push({ text: "Sentences", style: "h1" });
    last.results.forEach(function (r) {
      paras.push({
        text: "[" + effectiveLabel(r).toUpperCase() + "] " + r.sentence,
        rtl: AC.isUrdu(r.sentence)
      });
    });
    ACUI.download(AC.makeDocx(paras), "absloCheck-report.docx");
  });

  function saveHistory() {
    var totals = AC.totals(last.results, Array.from(last.excluded));
    var hist = [];
    try { hist = JSON.parse(localStorage.getItem("ac-history") || "[]"); } catch (e) {}
    hist.unshift({
      date: last.date.toISOString(), mode: last.mode,
      similarity: totals.similarity, coverage: totals.coverage,
      words: totals.totalWords,
      snippet: editor.value.trim().slice(0, 90)
    });
    try { localStorage.setItem("ac-history", JSON.stringify(hist.slice(0, 10))); } catch (e) {}
    renderHistory();
  }
  function renderHistory() {
    var box = $("historyList");
    box.textContent = "";
    var hist = [];
    try { hist = JSON.parse(localStorage.getItem("ac-history") || "[]"); } catch (e) {}
    if (!hist.length) {
      box.appendChild(ACUI.el("p", "hint", "No scans yet. History is saved only in this browser."));
      return;
    }
    hist.forEach(function (h) {
      var row = ACUI.el("div", "sourceItem");
      row.appendChild(ACUI.el("div", "meta",
        new Date(h.date).toLocaleString() + " · " + h.mode + " · " +
        h.similarity + "% similarity · " + h.coverage + "% coverage · " + h.words + " words"));
      row.appendChild(ACUI.el("p", null, h.snippet + "…"));
      box.appendChild(row);
    });
  }
  $("btnClearHistory").addEventListener("click", function () {
    try { localStorage.removeItem("ac-history"); } catch (e) {}
    renderHistory();
    ACUI.toast("Scan history deleted from this browser.");
  });
  renderHistory();

  /* Turnstile (only if configured): load widget, store token */
  if (CFG.turnstileSiteKey && CFG.workerUrl) {
    ACUI.loadScript("https://challenges.cloudflare.com/turnstile/v0/api.js").then(function () {
      var host = $("turnstileHost");
      if (host && window.turnstile) {
        window.turnstile.render(host, {
          sitekey: CFG.turnstileSiteKey,
          callback: function (token) { window.__acTurnstileToken = token; }
        });
      }
    }).catch(function () {});
  }
})();
