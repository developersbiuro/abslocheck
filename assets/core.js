/* AbsloCheck core text engine — shared by pages and the match Web Worker.
   Pure functions only. No network, no DOM. */
(function (g) {
  "use strict";
  var AC = {};

  /* ---------- basic text handling ---------- */
  AC.isUrdu = function (text) {
    if (!text) return false;
    var urdu = (text.match(/[\u0600-\u06FF]/g) || []).length;
    var latin = (text.match(/[A-Za-z]/g) || []).length;
    /* Short Urdu text counts too; a small Urdu quote inside mostly
       English text does not flip the whole document. */
    return urdu >= 3 && urdu > latin;
  };
  AC.detectLang = function (text) {
    if (!text || !text.trim()) return "en";
    var urdu = (text.match(/[\u0600-\u06FF]/g) || []).length;
    var latin = (text.match(/[A-Za-z]/g) || []).length;
    if (urdu >= 3 && urdu >= latin) return "ur";
    return "en";
  };
  /* Words: letter sequences (incl. Urdu/Arabic script and combining
     marks, so a vowelled word like مُحَمَّد stays one word) and
     numbers (3.14 and 1,000 each count as one word). */
  AC.words = function (text) {
    if (!text) return [];
    return text.match(/[\p{N}]+(?:[.,][\p{N}]+)*|[\p{L}][\p{L}\p{M}\p{N}]*(?:['’\-][\p{L}\p{M}\p{N}]+)*/gu) || [];
  };
  AC.wordCount = function (text) { return AC.words(text).length; };

  AC.normalizeWord = function (w) {
    var s = String(w == null ? "" : w).toLowerCase()
      .replace(/[’‘]/g, "'").replace(/[“”]/g, '"')
      .replace(/[ً-ٰٟ]/g, "")            /* Arabic diacritics */
      .replace(/[\u200C\u200D]/g, "")          /* ZWNJ / ZWJ */
      .replace(/ي/g, "ی").replace(/ى/g, "ی")
      .replace(/ك/g, "ک").replace(/ة/g, "ہ")
      /* Arabic-Indic and Eastern Arabic-Indic digits -> ASCII, so
         ٣ / ۳ / 3 compare equal. */
      .replace(/[\u0660-\u0669]/g, function (d) { return String(d.charCodeAt(0) - 0x0660); })
      .replace(/[\u06F0-\u06F9]/g, function (d) { return String(d.charCodeAt(0) - 0x06F0); })
      .replace(/[^\p{L}\p{N}'.,]/gu, "")
      .replace(/^[.,']+|[.,']+$/g, "");
    if (/^[\d.,]+$/.test(s)) s = s.replace(/,/g, ""); /* 1,000 -> 1000 */
    return s;
  };
  AC.normWords = function (text) {
    return AC.words(text).map(AC.normalizeWord).filter(Boolean);
  };

  /* Sentence splitting: English . ! ? and Urdu ۔ ؟, protects common
     abbreviations and decimals. Returns trimmed non-empty sentences. */
  AC.sentences = function (text) {
    if (!text) return [];
    var t = String(text).replace(/\r\n?/g, "\n");
    var parts = [];
    var STARTERS = { The:1, He:1, She:1, It:1, They:1, We:1, You:1, This:1,
      That:1, Then:1, However:1, In:1, On:1, For:1, But:1, And:1, As:1,
      A:1, An:1, If:1, When:1, After:1, Before:1, There:1, Here:1,
      Tomorrow:1, Yesterday:1, Today:1, Tonight:1, Now:1, Later:1,
      Meanwhile:1, Finally:1, First:1, Second:1, Third:1, Also:1,
      Still:1, Yet:1, So:1, Thus:1, Therefore:1, Moreover:1,
      Furthermore:1, Instead:1, Otherwise:1, Overall:1, Indeed:1,
      Clearly:1, Recently:1, Currently:1, According:1, I:1 };
    t.split(/\n{2,}/).forEach(function (para) {
      var s = para.replace(/\s+/g, " ").trim();
      if (!s) return;
      var DOT = "\u0001";
      /* Decimals: 3.14 and Urdu-digit ۳۔۵ are not sentence ends. */
      s = s.replace(/([\d\u0660-\u0669\u06F0-\u06F9])\.([\d\u0660-\u0669\u06F0-\u06F9])/g, "$1" + DOT + "$2");
      s = s.replace(/([\u0660-\u0669\u06F0-\u06F9])۔([\u0660-\u0669\u06F0-\u06F9])/g, "$1\u0002$2");
      /* Ellipsis trailing into a lowercase continuation is not an end. */
      s = s.replace(/\.\.\.(?=\s+[a-z])/g, DOT + DOT + DOT);
      /* e.g. / i.e. (also spaced "e. g.") never end a sentence, so
         every dot is protected whatever word follows. */
      s = s.replace(/\b[eE]\.\s*[gG]\.|\b[iI]\.\s*[eE]\./g, function (m) {
        return m.replace(/\./g, DOT);
      });
      /* Domains: example.com / www.example.top are not sentence ends. */
      s = s.replace(/\b(?:www\.)?[\w-]+\.(?:com|org|net|edu|gov|io|top|pk|co|uk|info|biz|me|ai|dev|app)\b/gi,
        function (m) { return m.replace(/\./g, DOT); });
      /* Other multi-dot abbreviations: U.S. U.K. Ph.D. a.m. p.m.
         Internal dots are always protected; the final dot is also
         protected unless a typical sentence-starter follows, so
         "the U.S. economy" stays together but "in the U.S. It …"
         and "at 9 a.m. Tomorrow …" still split. */
      s = s.replace(/\b(?:[A-Za-z]{1,3}\.){2,}/g, function (m, offset, whole) {
        var next = whole.slice(offset + m.length).match(/^\s+([A-Z][a-z]+)/);
        var protectFinal = !(next && STARTERS[next[1]]);
        var seen = 0, total = (m.match(/\./g) || []).length;
        return m.replace(/\./g, function () {
          seen++;
          return (seen < total || protectFinal) ? DOT : ".";
        });
      });
      /* Initials: J. R. R. Tolkien / J. Tolkien (but not "option A. Then…").
         An initial before a lowercase word or punctuation is also an
         initial, not an end: "Smith, J. et al. (2020)…". */
      s = s.replace(/\b([A-Z])\.(?=\s+[A-Z]\.|\s+[a-z]|[,;:)\]])/g, "$1" + DOT);
      s = s.replace(/\b([A-Z])\.(?=\s+([A-Z][a-z]+))/g, function (m, letter, next, offset, whole) {
        /* A sentence-starter next word means this dot ends the
           sentence even after a protected dot: "in the U.S. It …". */
        if (STARTERS[next]) return m;
        var before = whole.slice(0, offset);
        if (new RegExp("[A-Z]" + DOT + "\\s*$").test(before)) return letter + DOT;
        return letter + DOT;
      });
      /* Titles / reference abbreviations before a name or number:
         Dr. Ahmed, Mr. Khan, Gen. Grant, vs. Team, Fig. 2, ch. 4. */
      s = s.replace(/\b(Dr|Mr|Mrs|Ms|Prof|Sr|Jr|St|Fig|Figs|No|Nos|Vol|Vols|pp|vs|approx|Dept|Univ|Assn|Bros|Gen|Sen|Rep|Gov|Capt|Lt|Col|Maj|Sgt|Rev|Hon|Pres|Supt|Det|Insp|Adm|Cmdr|Fr|ch|chap|sec|art|eq|ref|ed|eds|trans|dist|est)\.(?=\s+[\p{L}\p{N}])/giu,
        "$1" + DOT);
      /* Month / circa abbreviations only before a number: Jan. 5, ca. 1900. */
      s = s.replace(/\b(Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec|ca)\.(?=\s+\d)/gi,
        "$1" + DOT);
      /* "et al." continues before a lowercase word, number or citation
         year: "Smith et al. found…", "Smith et al. (2020)…". Before a
         capital it may end the sentence, so it is left to split. */
      /* (No /i flag here: it would make [a-z] match capitals too.) */
      s = s.replace(/\b[Ee]t\s+al\.(?=\s+(?:[a-z]|\d|\())/g, function (m) {
        return m.replace(/\.$/, DOT);
      });
      /* "etc." / "Inc." etc. only continue a sentence before a
         lowercase word or punctuation: "pens, etc., paper" stays,
         "pens, etc. Then…" splits. */
      s = s.replace(/\b([Ee]tc|Inc|Ltd|Corp|Co|inc|ltd|corp|co)\.(?=\s+[a-z]|[,;:)\]])/g,
        "$1" + DOT);
      var m = s.match(/[^.!?۔؟…]+[.!?۔؟…]+["'”’)]*\s*|[^.!?۔؟…]+$/g) || [s];
      m.forEach(function (x) {
        x = x.split(DOT).join(".").split("\u0002").join("۔").trim();
        if (x) parts.push(x);
      });
    });
    return parts;
  };
  /* ---------- similarity primitives ---------- */
  AC.shingles = function (normWords, n) {
    n = n || 5;
    var set = new Set();
    for (var i = 0; i + n <= normWords.length; i++)
      set.add(normWords.slice(i, i + n).join(" "));
    return set;
  };
  AC.jaccard = function (a, b) {
    if (!a.size && !b.size) return 0;
    var inter = 0;
    a.forEach(function (x) { if (b.has(x)) inter++; });
    return inter / (a.size + b.size - inter);
  };
  /* Longest run of consecutive words of `a` that appears consecutively in `b`.
     Returns {length, start} in a's coordinates. */
  AC.longestCommonRun = function (a, b) {
    if (!a.length || !b.length) return { length: 0, start: -1 };
    /* Suffix automaton of b: linear time even for highly repetitive
       text, where position-list scanning is quadratic. */
    var states = [{ next: Object.create(null), link: -1, len: 0 }];
    var last = 0;
    b.forEach(function (w) {
      var cur = states.length;
      states.push({ next: Object.create(null), link: 0, len: states[last].len + 1 });
      var p = last;
      while (p !== -1 && states[p].next[w] === undefined) {
        states[p].next[w] = cur; p = states[p].link;
      }
      if (p === -1) {
        states[cur].link = 0;
      } else {
        var q = states[p].next[w];
        if (states[p].len + 1 === states[q].len) {
          states[cur].link = q;
        } else {
          var clone = states.length;
          var nextCopy = Object.create(null);
          Object.keys(states[q].next).forEach(function (k) { nextCopy[k] = states[q].next[k]; });
          states.push({ next: nextCopy, link: states[q].link, len: states[p].len + 1 });
          while (p !== -1 && states[p].next[w] === q) {
            states[p].next[w] = clone; p = states[p].link;
          }
          states[q].link = states[cur].link = clone;
        }
      }
      last = cur;
    });
    var v = 0, l = 0, best = 0, bestStart = -1;
    for (var i = 0; i < a.length; i++) {
      var w = a[i];
      if (states[v].next[w] !== undefined) {
        v = states[v].next[w]; l++;
      } else {
        while (v !== -1 && states[v].next[w] === undefined) v = states[v].link;
        if (v === -1) { v = 0; l = 0; continue; }
        l = states[v].len + 1; v = states[v].next[w];
      }
      if (l > best) { best = l; bestStart = i - l + 1; }
    }
    return { length: best, start: bestStart };
  };
  /* Word-level LCS length (for close-match ratio on short sentences). */
  AC.lcsLength = function (a, b) {
    if (!a.length || !b.length) return 0;
    var prev = new Array(b.length + 1).fill(0), cur = new Array(b.length + 1).fill(0);
    for (var i = 1; i <= a.length; i++) {
      for (var j = 1; j <= b.length; j++)
        cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
      var tmp = prev; prev = cur; cur = tmp; cur.fill(0);
    }
    return prev[b.length];
  };

  /* LCS alignment: indexes into `a` matched, in order, against `b`.
     Only ever called on a sentence vs a ~2x-length candidate window,
     never vs a whole source, so matched words are real overlapping
     text from one passage — not words scattered across a document.
     Returns null when the DP table would be too large. */
  AC.lcsAlignment = function (a, b) {
    if (!a.length || !b.length) return [];
    if (a.length * b.length > 4000000) return null;
    var dp = [];
    for (var i = 0; i <= a.length; i++) dp.push(new Array(b.length + 1).fill(0));
    for (i = 1; i <= a.length; i++)
      for (var j = 1; j <= b.length; j++)
        dp[i][j] = a[i - 1] === b[j - 1] ? dp[i - 1][j - 1] + 1
          : Math.max(dp[i - 1][j], dp[i][j - 1]);
    var idx = [];
    i = a.length; j = b.length;
    while (i > 0 && j > 0) {
      if (a[i - 1] === b[j - 1]) { idx.push(i - 1); i--; j--; }
      else if (dp[i - 1][j] >= dp[i][j - 1]) i--;
      else j--;
    }
    return idx.reverse();
  };

  var STOP = new Set(("the a an and or but if then else of at by for with about into through after over between out against during without before under around among is are was were be been being have has had do does did will would shall should can could may might must i you he she it we they this that these those as to in on not no yes so such than too very").split(" "));
  AC.distinctiveScore = function (sentence) {
    var ws = AC.normWords(sentence);
    if (ws.length < 6) return -1;
    var rare = ws.filter(function (w) { return !STOP.has(w) && w.length > 3; }).length;
    var numbers = ws.filter(function (w) { return /\d/.test(w); }).length;
    return rare + numbers * 2 + Math.min(ws.length, 25) / 10;
  };
  /* Pick up to `max` distinctive sentences spread across the document. */
  AC.pickPhrases = function (sentences, max) {
    var scored = sentences.map(function (s, i) {
      return { s: s, i: i, score: AC.distinctiveScore(s) };
    }).filter(function (x) { return x.score > 0; });
    scored.sort(function (a, b) { return b.score - a.score; });
    var picked = [], usedIdx = [];
    for (var k = 0; k < scored.length && picked.length < max; k++) {
      var cand = scored[k];
      var tooClose = usedIdx.some(function (u) { return Math.abs(u - cand.i) < 2; });
      if (tooClose && scored.length > max * 2) continue;
      picked.push(cand); usedIdx.push(cand.i);
    }
    picked.sort(function (a, b) { return a.i - b.i; });
    return picked.map(function (x) {
      var ws = AC.words(x.s);
      /* Search phrase: first 14 words max, exact-phrase friendly. */
      return { sentenceIndex: x.i, phrase: ws.slice(0, 14).join(" ") };
    });
  };

  /* ---------- document comparison ----------
     userSentences: [string]
     sources: [{id,title,url,text}]
     opts: {minMatchWords} ("ignore matches shorter than N words";
           matchMinWords accepted as an alias)
     Returns per-sentence results. Matching is passage-based, never
     whole-source: candidate passages are found through shared
     3-word shingles, and a sentence is compared only against a
     window of ~2x its own length around each candidate. Words
     scattered across a long unrelated source therefore cannot add
     up to a match. A sentence is:
       exact  — a consecutive run >= minMatchWords and >= 80% of its
                words appears in a source window
       close  — a consecutive run of 4+ words AND >= 60% of the
                sentence's words align (LCS) inside one window,
                including >= half its content words; or a verbatim
                chunk of 8+ consecutive words (copied clause inside
                a longer sentence), counted as the chunk only
       none   — checked, no passage at/above the threshold
     matchedWords / matchedWordIndexes come from the real alignment
     inside the best window. Matches shorter than minMatchWords are
     ignored. Extra fields (matchedWordIndexes, windowStart/End in
     source normalised-word coordinates) are additive; the original
     fields keep their names and meanings for checker.js. */
  AC.compareSentences = function (userSentences, sources, opts, onProgress) {
    opts = opts || {};
    var minMatch = opts.minMatchWords != null ? opts.minMatchWords
      : (opts.matchMinWords != null ? opts.matchMinWords : 5);
    minMatch = Math.max(1, Math.floor(minMatch) || 1);
    function isContent(w) {
      if (/\d/.test(w)) return true;
      if (/[^\x00-\x7F]/.test(w)) return true; /* Urdu etc.: no stop list */
      return !STOP.has(w) && w.length > 2;
    }
    /* Index each source once: 3-word shingle -> positions, plus
       word -> positions for 1-2 word sentences. */
    var srcData = sources.map(function (s) {
      var norm = AC.normWords(s.text || "");
      var shingleIndex = new Map(), wordIndex = new Map();
      norm.forEach(function (w, i) {
        var wp = wordIndex.get(w);
        if (wp) wp.push(i); else wordIndex.set(w, [i]);
        if (i + 3 <= norm.length) {
          var key = norm[i] + " " + norm[i + 1] + " " + norm[i + 2];
          var sp = shingleIndex.get(key);
          if (sp) sp.push(i); else shingleIndex.set(key, [i]);
        }
      });
      return { id: s.id, title: s.title, url: s.url, norm: norm,
        shingleIndex: shingleIndex, wordIndex: wordIndex };
    });
    var results = userSentences.map(function (sentence, idx) {
      if (onProgress && idx % 10 === 0) onProgress(idx, userSentences.length);
      var ws = AC.normWords(sentence);
      var contentTotal = ws.filter(isContent).length;
      var runNeed = Math.min(ws.length, 4);
      var chunkNeed = Math.max(8, minMatch);
      var matches = [];
      srcData.forEach(function (src) {
        if (!src.norm.length || !ws.length) return;
        var bestForSource = null;
        function consider(entry) {
          if (!bestForSource || entry.matchedWords > bestForSource.matchedWords ||
              (entry.matchedWords === bestForSource.matchedWords &&
               entry.runLength > bestForSource.runLength))
            bestForSource = entry;
        }
        if (ws.length < 3) {
          /* Tiny sentence: only a verbatim contiguous occurrence
             counts, and only if it is not below minMatchWords. */
          if (ws.length < minMatch) return;
          var positions = src.wordIndex.get(ws[0]) || [];
          for (var p = 0; p < positions.length; p++) {
            var at = positions[p], ok = true;
            for (var k = 1; k < ws.length; k++)
              if (src.norm[at + k] !== ws[k]) { ok = false; break; }
            if (ok) {
              consider({ sourceId: src.id, runLength: ws.length, lcs: ws.length,
                matchedWords: ws.length, ratio: 1,
                matchedWordIndexes: ws.map(function (_, i2) { return i2; }),
                windowStart: at, windowEnd: at + ws.length });
              break;
            }
          }
          if (bestForSource) matches.push(bestForSource);
          return;
        }
        /* Candidate passages: shared 3-word shingles vote for an
           alignment offset (source position - sentence position).
           Shingles occurring >60 times in the source are boilerplate
           and do not seed candidates; if every shared shingle is
           that common, fall back to the rarest one's first hits. */
        var offsetHits = new Map(), rarest = null;
        for (var i = 0; i + 3 <= ws.length; i++) {
          var hits = src.shingleIndex.get(ws[i] + " " + ws[i + 1] + " " + ws[i + 2]);
          if (!hits) continue;
          if (!rarest || hits.length < rarest.hits.length)
            rarest = { at: i, hits: hits };
          if (hits.length > 60) continue;
          for (var h = 0; h < hits.length; h++) {
            var off = hits[h] - i;
            offsetHits.set(off, (offsetHits.get(off) || 0) + 1);
          }
        }
        var offsets = Array.from(offsetHits.entries())
          .sort(function (a, b) { return b[1] - a[1] || a[0] - b[0]; })
          .map(function (e) { return e[0]; });
        if (!offsets.length && rarest)
          offsets = rarest.hits.slice(0, 10).map(function (pos) { return pos - rarest.at; });
        /* Top windows only, suppressing near-duplicate offsets whose
           windows would overlap almost entirely. */
        var picked = [];
        for (var o = 0; o < offsets.length && picked.length < 10; o++) {
          var cand = offsets[o];
          if (picked.some(function (q) { return Math.abs(q - cand) < ws.length; }))
            continue;
          picked.push(cand);
        }
        picked.forEach(function (offset) {
          var start = Math.max(0, offset - Math.floor(ws.length / 2));
          var end = Math.min(src.norm.length,
            offset + ws.length + Math.ceil(ws.length / 2));
          var windowWords = src.norm.slice(start, end);
          var run = AC.longestCommonRun(ws, windowWords);
          if (run.length < runNeed) return;
          var alignment = AC.lcsAlignment(ws, windowWords);
          var lcs = alignment ? alignment.length : run.length;
          var runIndexes = [];
          for (var r = 0; r < run.length; r++) runIndexes.push(run.start + r);
          var matchedContent = (alignment || runIndexes)
            .filter(function (ix) { return isContent(ws[ix]); }).length;
          var runContent = runIndexes
            .filter(function (ix) { return isContent(ws[ix]); }).length;
          var contentOk = contentTotal < 4 ||
            (matchedContent >= Math.min(3, contentTotal) &&
             matchedContent / contentTotal >= 0.5);
          var closeOk = run.length >= runNeed && lcs / ws.length >= 0.6 &&
            lcs >= minMatch && contentOk;
          var chunkOk = run.length >= chunkNeed && run.length >= minMatch &&
            (contentTotal < 4 || runContent >= 4);
          if (!closeOk && !chunkOk) return;
          var matchedWords = closeOk ? lcs : run.length;
          consider({
            sourceId: src.id, runLength: run.length, lcs: lcs,
            matchedWords: Math.min(matchedWords, ws.length),
            ratio: Math.min(matchedWords, ws.length) / ws.length,
            matchedWordIndexes: closeOk && alignment ? alignment : runIndexes,
            windowStart: start, windowEnd: end
          });
        });
        if (bestForSource) matches.push(bestForSource);
      });
      matches.sort(function (a, b) {
        return b.matchedWords - a.matchedWords || b.runLength - a.runLength;
      });
      var best = matches[0] || null;
      var label = "none";
      if (best) label = (best.runLength >= Math.max(minMatch, ws.length * 0.8)) ? "exact" : "close";
      return {
        index: idx, sentence: sentence, wordCount: ws.length,
        label: label, matches: matches,
        matchedWords: best ? best.matchedWords : 0,
        bestSourceId: best ? best.sourceId : null
      };
    });
    if (onProgress) onProgress(userSentences.length, userSentences.length);
    return results;
  };

  /* Recompute totals from sentence results, honouring excluded sources
     and sentences marked not-checked. */
  AC.totals = function (results, excludedSourceIds) {
    var excluded = new Set(excludedSourceIds || []);
    var checkedWords = 0, matchedWords = 0, totalWords = 0;
    var perSource = {};
    results.forEach(function (r) {
      totalWords += r.wordCount;
      if (r.label === "notchecked") return;
      checkedWords += r.wordCount;
      var usable = r.matches.filter(function (m) { return !excluded.has(m.sourceId); });
      if (usable.length) {
        matchedWords += usable[0].matchedWords;
        var id = usable[0].sourceId;
        perSource[id] = (perSource[id] || 0) + usable[0].matchedWords;
      }
    });
    return {
      totalWords: totalWords, checkedWords: checkedWords, matchedWords: matchedWords,
      similarity: checkedWords ? Math.round(1000 * matchedWords / checkedWords) / 10 : 0,
      coverage: totalWords ? Math.round(1000 * checkedWords / totalWords) / 10 : 0,
      perSource: perSource
    };
  };

  /* Whole-document similarity for compare tools (shingle Jaccard + containment). */
  AC.docSimilarity = function (textA, textB) {
    var a = AC.normWords(textA), b = AC.normWords(textB);
    if (!a.length || !b.length) return { similarity: 0, jaccard: 0, containment: 0, wordsA: a.length, wordsB: b.length };
    var n = Math.min(5, a.length, b.length);
    var sa = AC.shingles(a, n), sb = AC.shingles(b, n);
    var jac = AC.jaccard(sa, sb);
    var inter = 0; sa.forEach(function (x) { if (sb.has(x)) inter++; });
    var containment = inter / Math.min(sa.size, sb.size);
    /* Sentence-level matched words is the headline number users understand. */
    var sents = AC.sentences(textA);
    /* minMatchWords 3 (not 5): a short sentence copied verbatim is a
       real match in a document comparison, and the 4-word-run /
       60%-window rules in compareSentences still stop scattered
       common words from counting. */
    var res = AC.compareSentences(sents, [{ id: "b", title: "B", url: "", text: textB }],
      { minMatchWords: Math.max(1, Math.min(3, a.length)) });
    var t = AC.totals(res, []);
    return {
      similarity: t.similarity, jaccard: Math.round(jac * 1000) / 10,
      containment: Math.round(containment * 1000) / 10,
      wordsA: a.length, wordsB: b.length, sentenceResults: res
    };
  };

  /* ---------- readability (English) ---------- */
  AC.syllables = function (word) {
    var w = word.toLowerCase().replace(/[^a-z]/g, "");
    if (!w) return 0;
    if (w.length <= 3) return 1;
    w = w.replace(/(?:[^laeiouy]e|ed|es)$/, "").replace(/^y/, "");
    var m = w.match(/[aeiouy]+/g);
    return Math.max(1, m ? m.length : 1);
  };
  AC.readability = function (text) {
    var sents = AC.sentences(text), ws = AC.words(text);
    if (!sents.length || !ws.length) return null;
    var syll = 0, complex = 0, poly = 0;
    ws.forEach(function (w) {
      var s = AC.syllables(w); syll += s;
      if (s >= 3) { complex++; poly++; }
    });
    var asl = ws.length / sents.length, asw = syll / ws.length;
    var flesch = 206.835 - 1.015 * asl - 84.6 * asw;
    var fk = 0.39 * asl + 11.8 * asw - 15.59;
    var fog = 0.4 * (asl + 100 * complex / ws.length);
    var smog = 1.043 * Math.sqrt(poly * 30 / sents.length) + 3.1291;
    function r1(x) { return Math.round(x * 10) / 10; }
    return {
      words: ws.length, sentences: sents.length, syllables: syll,
      avgSentenceWords: r1(asl), flesch: r1(Math.max(0, Math.min(100, flesch))), fleschKincaid: r1(fk),
      gunningFog: r1(fog), smog: r1(smog),
      readingMinutes: Math.max(1, Math.round(ws.length / 200)),
      speakingMinutes: Math.max(1, Math.round(ws.length / 130))
    };
  };

  /* ---------- minimal DOCX (stored-zip) + PDF writers ---------- */
  var CRC_TABLE = null;
  function crc32(bytes) {
    if (!CRC_TABLE) {
      CRC_TABLE = [];
      for (var n = 0; n < 256; n++) {
        var c = n;
        for (var k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
        CRC_TABLE[n] = c >>> 0;
      }
    }
    var crc = 0xFFFFFFFF;
    for (var i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }
  function zipStored(files) {
    var enc = new TextEncoder(), chunks = [], central = [], offset = 0;
    files.forEach(function (f) {
      var name = enc.encode(f.name), data = typeof f.data === "string" ? enc.encode(f.data) : f.data;
      var crc = crc32(data);
      var head = new DataView(new ArrayBuffer(30));
      head.setUint32(0, 0x04034b50, true); head.setUint16(4, 20, true);
      head.setUint32(14, crc, true);
      head.setUint32(18, data.length, true); head.setUint32(22, data.length, true);
      head.setUint16(26, name.length, true);
      chunks.push(new Uint8Array(head.buffer), name, data);
      var cen = new DataView(new ArrayBuffer(46));
      cen.setUint32(0, 0x02014b50, true); cen.setUint16(4, 20, true); cen.setUint16(6, 20, true);
      cen.setUint32(16, crc, true);
      cen.setUint32(20, data.length, true); cen.setUint32(24, data.length, true);
      cen.setUint16(28, name.length, true); cen.setUint32(42, offset, true);
      central.push(new Uint8Array(cen.buffer), name);
      offset += 30 + name.length + data.length;
    });
    var centralSize = central.reduce(function (a, c) { return a + c.length; }, 0);
    var end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
    end.setUint32(12, centralSize, true); end.setUint32(16, offset, true);
    return new Blob(chunks.concat(central, [new Uint8Array(end.buffer)]),
      { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" });
  }
  function xmlEsc(s) {
    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }
  /* paragraphs: [{text, style: 'title'|'h1'|'h2'|'normal'|'quote', rtl:bool}] */
  AC.makeDocx = function (paragraphs) {
    var body = paragraphs.map(function (p) {
      var size = p.style === "title" ? 36 : p.style === "h1" ? 28 : p.style === "h2" ? 24 : 22;
      var bold = p.style && p.style !== "normal" && p.style !== "quote";
      var rPr = "<w:rPr>" + (bold ? "<w:b/>" : "") +
        (p.style === "quote" ? "<w:i/>" : "") +
        '<w:sz w:val="' + size + '"/><w:szCs w:val="' + size + '"/></w:rPr>';
      var pPr = "<w:pPr>" + (p.rtl ? "<w:bidi/>" : "") +
        '<w:spacing w:after="140" w:line="320" w:lineRule="auto"/></w:pPr>';
      return "<w:p>" + pPr + "<w:r>" + rPr +
        '<w:t xml:space="preserve">' + xmlEsc(p.text) + "</w:t></w:r></w:p>";
    }).join("");
    var doc = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      "<w:body>" + body +
      '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>' +
      '<w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134"/></w:sectPr>' +
      "</w:body></w:document>";
    var types = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>';
    var rels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>';
    return zipStored([
      { name: "[Content_Types].xml", data: types },
      { name: "_rels/.rels", data: rels },
      { name: "word/document.xml", data: doc }
    ]);
  };

  /* Minimal text PDF. Latin text only (Urdu goes in DOCX; caller notes this). */
  AC.makePdf = function (title, lines) {
    function esc(s) {
      return String(s).replace(/[^\x20-\x7E]/g, "?")
        .replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
    }
    function wrap(line, width) {
      var out = [];
      String(line).split("\n").forEach(function (part) {
        if (!part) { out.push(""); return; }
        var words = part.split(/\s+/), cur = "";
        words.forEach(function (w) {
          while (w.length > width) { /* very long word / URL */
            if (cur.trim()) { out.push(cur.trim()); cur = ""; }
            out.push(w.slice(0, width)); w = w.slice(width);
          }
          if ((cur + " " + w).trim().length > width) { out.push(cur.trim()); cur = w; }
          else cur += " " + w;
        });
        if (cur.trim()) out.push(cur.trim());
      });
      return out;
    }
    var all = [];
    wrap(title, 62).forEach(function (l) { all.push({ t: l, size: 17, gap: 24 }); });
    all.push({ t: "", size: 11, gap: 10 });
    lines.forEach(function (l) {
      var size = l.heading ? 13 : 11;
      wrap(l.text, l.heading ? 72 : 92).forEach(function (w) {
        all.push({ t: w, size: size, gap: size + 5 });
      });
      if (l.spaceAfter) all.push({ t: "", size: 11, gap: 8 });
    });
    var pages = [], page = [], y = 800;
    all.forEach(function (l) {
      if (y - l.gap < 56) { pages.push(page); page = []; y = 800; }
      y -= l.gap;
      page.push({ t: l.t, size: l.size, y: y });
    });
    if (page.length) pages.push(page);
    var objects = [];
    function obj(s) { objects.push(s); return objects.length; }
    var fontId = obj("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
    var fontBoldId = obj("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>");
    var pageIds = [];
    pages.forEach(function (pg, pi) {
      var content = pg.map(function (l) {
        if (!l.t) return "";
        var font = l.size >= 13 ? "F2" : "F1";
        return "BT /" + font + " " + l.size + " Tf 56 " + l.y + " Td (" + esc(l.t) + ") Tj ET";
      }).join("\n");
      content += "\nBT /F1 9 Tf 56 36 Td (Page " + (pi + 1) + " of " + pages.length + ") Tj ET";
      var cid = obj("<< /Length " + content.length + " >>\nstream\n" + content + "\nendstream");
      pageIds.push({ cid: cid });
    });
    var pagesId = objects.length + pageIds.length + 1;
    pageIds.forEach(function (p) {
      p.id = obj("<< /Type /Page /Parent " + pagesId + " 0 R /MediaBox [0 0 595 842] " +
        "/Resources << /Font << /F1 " + fontId + " 0 R /F2 " + fontBoldId + " 0 R >> >> " +
        "/Contents " + p.cid + " 0 R >>");
    });
    obj("<< /Type /Pages /Kids [" + pageIds.map(function (p) { return p.id + " 0 R"; }).join(" ") +
      "] /Count " + pageIds.length + " >>");
    var catalogId = obj("<< /Type /Catalog /Pages " + pagesId + " 0 R >>");
    var out = "%PDF-1.4\n", offsets = [0];
    objects.forEach(function (body, i) {
      offsets.push(out.length);
      out += (i + 1) + " 0 obj\n" + body + "\nendobj\n";
    });
    var xref = out.length;
    out += "xref\n0 " + (objects.length + 1) + "\n0000000000 65535 f \n";
    for (var i = 1; i <= objects.length; i++)
      out += String(offsets[i]).padStart(10, "0") + " 00000 n \n";
    out += "trailer\n<< /Size " + (objects.length + 1) + " /Root " + catalogId +
      " 0 R >>\nstartxref\n" + xref + "\n%%EOF";
    return new Blob([out], { type: "application/pdf" });
  };

  /* ---------- external-service guards (pure, unit-testable) ---------- */
  AC.utf8Bytes = function (text) {
    var s = String(text == null ? "" : text);
    if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(s).length;
    return unescape(encodeURIComponent(s)).length;
  };
  /* LanguageTool public endpoint limits (dev.languagetool.org/
     public-http-api.html, verified 30 Dec 2026): 20 requests/IP/min
     (a peak value), 75KB text/IP/min, 20KB text/request, no
     availability guarantee, automated requests not allowed. We treat
     KB as 1,000 bytes (the stricter reading) and never chunk a long
     text into automated follow-up requests. */
  AC.LT_LIMITS = { perRequestBytes: 20000, perMinuteBytes: 75000, perMinuteRequests: 20 };
  /* history: [{t: epochMs, bytes}] of this session's checks.
     Returns {ok, reason, waitSeconds, history} with history pruned
     to the rolling minute; caller appends only when it sends. */
  AC.ltBudget = function (history, bytes, now) {
    now = now || Date.now();
    var recent = (history || []).filter(function (h) { return now - h.t < 60000; });
    var usedBytes = recent.reduce(function (a, h) { return a + h.bytes; }, 0);
    var wait = recent.length
      ? Math.max(1, Math.ceil((recent[0].t + 60000 - now) / 1000)) : 0;
    if (bytes > AC.LT_LIMITS.perRequestBytes)
      return { ok: false, reason: "too-large", waitSeconds: 0, history: recent,
        usedRequests: recent.length, usedBytes: usedBytes };
    if (recent.length >= AC.LT_LIMITS.perMinuteRequests)
      return { ok: false, reason: "too-many-requests", waitSeconds: wait, history: recent,
        usedRequests: recent.length, usedBytes: usedBytes };
    if (usedBytes + bytes > AC.LT_LIMITS.perMinuteBytes)
      return { ok: false, reason: "too-many-bytes", waitSeconds: wait, history: recent,
        usedRequests: recent.length, usedBytes: usedBytes };
    return { ok: true, reason: "", waitSeconds: 0, history: recent,
      usedRequests: recent.length, usedBytes: usedBytes };
  };
  AC.normalizeDoi = function (s) {
    var d = String(s == null ? "" : s).trim()
      .replace(/^doi:\s*/i, "")
      .replace(/^https?:\/\/(dx\.)?doi\.org\//i, "")
      .trim();
    return /^10\.\d{4,9}\/\S+$/.test(d) ? d : null;
  };
  /* Returns the bare ISBN (digits, X for ISBN-10) or null when the
     format or check digit is wrong. */
  AC.normalizeIsbn = function (s) {
    var d = String(s == null ? "" : s).trim()
      .replace(/^isbn(?:-1[03])?:?\s*/i, "").replace(/[-\s]/g, "").toUpperCase();
    var i, sum;
    if (/^\d{9}[\dX]$/.test(d)) {
      sum = 0;
      for (i = 0; i < 10; i++) sum += (10 - i) * (d[i] === "X" ? 10 : +d[i]);
      return sum % 11 === 0 ? d : null;
    }
    if (/^97[89]\d{10}$/.test(d)) {
      sum = 0;
      for (i = 0; i < 13; i++) sum += (+d[i]) * (i % 2 ? 3 : 1);
      return sum % 10 === 0 ? d : null;
    }
    return null;
  };
  /* Client-side check that a user-entered URL is a public http(s)
     address. This cannot see DNS, so the fetching Worker must repeat
     SSRF checks server-side; this stops obvious private targets and
     non-web schemes before anything is sent. */
  AC.publicHttpUrl = function (s) {
    var raw = String(s == null ? "" : s).trim();
    var u;
    try { u = new URL(raw); } catch (e) {
      return { ok: false, reason: "That is not a valid URL. Include https:// at the start." };
    }
    if (u.protocol !== "http:" && u.protocol !== "https:")
      return { ok: false, reason: "Only public http:// or https:// pages can be fetched." };
    if (u.username || u.password)
      return { ok: false, reason: "URLs with a username or password are not accepted." };
    var host = u.hostname.toLowerCase().replace(/\.$/, "").replace(/^\[|\]$/g, "");
    if (!host || host === "localhost" || /\.(local|internal|lan|home|intranet|corp)$/.test(host))
      return { ok: false, reason: "That looks like a local or private address, which cannot be fetched." };
    var v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (v4) {
      var a = +v4[1], b = +v4[2];
      if (v4.slice(1).some(function (x) { return +x > 255; }))
        return { ok: false, reason: "That is not a valid IP address." };
      if (a === 0 || a === 10 || a === 127 || a >= 224 ||
          (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
          (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19)) ||
          (a === 192 && b === 0) || (a === 198 && b === 51) || (a === 203 && b === 0))
        return { ok: false, reason: "That is a private or reserved IP address, which cannot be fetched." };
      return { ok: true, url: u.href };
    }
    if (host.indexOf(":") !== -1) { /* IPv6 literal */
      if (host === "::1" || host === "::" || /^fe[89ab]/.test(host) || /^f[cd]/.test(host))
        return { ok: false, reason: "That is a private or reserved IP address, which cannot be fetched." };
      return { ok: true, url: u.href };
    }
    if (host.indexOf(".") === -1 || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host))
      return { ok: false, reason: "Enter a full public web address, for example https://example.com/page." };
    return { ok: true, url: u.href };
  };
  /* Reject empty / runaway / garbled AI output instead of showing it
     as a paraphrase. Returns {ok, text} or {ok:false, reason}. */
  AC.validateAiText = function (output, input) {
    var text = String(output == null ? "" : output).trim();
    var src = String(input == null ? "" : input).trim();
    if (!text) return { ok: false, reason: "empty" };
    if (text.length > Math.max(2000, src.length * 3 + 500))
      return { ok: false, reason: "too-long" };
    var bad = (text.match(/[\uFFFD\u0000-\u0008\u000B\u000C\u000E-\u001F]/g) || []).length;
    if (bad > Math.max(2, text.length * 0.01)) return { ok: false, reason: "garbled" };
    if (AC.wordCount(src) >= 10 && AC.wordCount(text) < 3)
      return { ok: false, reason: "too-short" };
    if (AC.normWords(text).join(" ") === AC.normWords(src).join(" "))
      return { ok: false, reason: "unchanged" };
    return { ok: true, text: text };
  };

  AC.hash = function (s) {
    var h = 5381;
    for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
    return h.toString(36);
  };
  AC.escapeHtml = function (s) {
    return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;")
      .replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  };

  g.AC = AC;
  if (typeof module !== "undefined" && module.exports) module.exports = AC;
})(typeof self !== "undefined" ? self : this);
