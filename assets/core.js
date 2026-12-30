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
    return urdu > 20 && urdu > latin;
  };
  AC.detectLang = function (text) {
    if (!text || !text.trim()) return "en";
    var urdu = (text.match(/[\u0600-\u06FF]/g) || []).length;
    var latin = (text.match(/[A-Za-z]/g) || []).length;
    if (urdu > 10 && urdu >= latin) return "ur";
    return "en";
  };
  /* Words: sequences of letters/numbers incl. Urdu/Arabic script. */
  AC.words = function (text) {
    if (!text) return [];
    return text.match(/[\p{L}\p{N}]+(?:['’\-][\p{L}\p{N}]+)*/gu) || [];
  };
  AC.wordCount = function (text) { return AC.words(text).length; };

  AC.normalizeWord = function (w) {
    return w.toLowerCase()
      .replace(/[’‘]/g, "'").replace(/[“”]/g, '"')
      .replace(/[ً-ٰٟ]/g, "")            /* Arabic diacritics */
      .replace(/ي/g, "ی").replace(/ك/g, "ک").replace(/ة/g, "ہ")
      .replace(/[^\p{L}\p{N}']/gu, "");
  };
  AC.normWords = function (text) {
    return AC.words(text).map(AC.normalizeWord).filter(Boolean);
  };

  /* Sentence splitting: English . ! ? and Urdu ۔ ؟, protects common
     abbreviations and decimals. Returns trimmed non-empty sentences. */
  AC.sentences = function (text) {
    if (!text) return [];
    var t = text.replace(/\r\n?/g, "\n");
    var parts = [];
    t.split(/\n{2,}/).forEach(function (para) {
      var s = para.replace(/\s+/g, " ").trim();
      if (!s) return;
      s = s.replace(/\b(Dr|Mr|Mrs|Ms|Prof|Sr|Jr|St|vs|etc|e\.g|i\.e|Fig|No|Vol|pp|U\.S|U\.K)\./g, "$1");
      s = s.replace(/(\d)\.(\d)/g, "$1$2");
      var m = s.match(/[^.!?۔؟…]+[.!?۔؟…]+["'”’)]*\s*|[^.!?۔؟…]+$/g) || [s];
      m.forEach(function (x) {
        x = x.replace(//g, ".").trim();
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
    var pos = new Map();
    b.forEach(function (w, i) {
      if (!pos.has(w)) pos.set(w, []);
      pos.get(w).push(i);
    });
    var best = 0, bestStart = -1;
    for (var i = 0; i < a.length; i++) {
      var starts = pos.get(a[i]);
      if (!starts) continue;
      for (var k = 0; k < starts.length; k++) {
        var j = starts[k], len = 0;
        while (i + len < a.length && j + len < b.length && a[i + len] === b[j + len]) len++;
        if (len > best) { best = len; bestStart = i; }
        if (best === a.length) break;
      }
      if (a.length - i <= best) break;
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
     opts: {minMatchWords}
     Returns per-sentence results + source aggregates. A sentence is:
       exact  — a run of >= minMatchWords and >= 80% of its words appears
                consecutively in a source, or the whole sentence is inside it
       close  — longest run >= minMatchWords, or LCS ratio >= 0.6
       none   — checked, no match at/above the threshold
     matchedWords counts words covered by the best source run/LCS. */
  AC.compareSentences = function (userSentences, sources, opts, onProgress) {
    opts = opts || {};
    var minMatch = opts.minMatchWords || 5;
    var srcData = sources.map(function (s) {
      return { id: s.id, title: s.title, url: s.url, norm: AC.normWords(s.text || "") };
    });
    var results = userSentences.map(function (sentence, idx) {
      if (onProgress && idx % 10 === 0) onProgress(idx, userSentences.length);
      var ws = AC.normWords(sentence);
      var matches = [];
      srcData.forEach(function (src) {
        if (!src.norm.length || !ws.length) return;
        var run = AC.longestCommonRun(ws, src.norm);
        var lcs = run.length >= ws.length ? ws.length : AC.lcsLength(ws, src.norm);
        var matched = Math.max(run.length, Math.round(lcs * 0.9));
        if (run.length >= minMatch || (ws.length >= minMatch && lcs / ws.length >= 0.6)) {
          matches.push({
            sourceId: src.id, runLength: run.length, lcs: lcs,
            matchedWords: Math.min(matched, ws.length),
            ratio: ws.length ? Math.min(matched, ws.length) / ws.length : 0
          });
        }
      });
      matches.sort(function (a, b) { return b.matchedWords - a.matchedWords; });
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
    var res = AC.compareSentences(sents, [{ id: "b", title: "B", url: "", text: textB }], { minMatchWords: 5 });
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
    var m = w.match(/[aeiouy]{1,2}/g);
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
      avgSentenceWords: r1(asl), flesch: r1(flesch), fleschKincaid: r1(fk),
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
