/* AbsloCheck tools — one handler per tool page (data-tool on <main>). */
(function () {
  "use strict";
  var main = document.querySelector("main[data-tool]");
  if (!main) return;
  var tool = main.getAttribute("data-tool");
  var CFG = window.AC_CFG || {};
  var $ = function (id) { return document.getElementById(id); };
  var out = $("output"), extra = $("extra"), errBox = $("toolError");

  function setOut(text) { if (out) out.textContent = text; }
  function setError(msg) {
    if (!errBox) { if (msg) ACUI.toast(msg); return; }
    errBox.textContent = msg || "";
    errBox.hidden = !msg;
  }
  function val(id) { var e = $(id); return e ? e.value : ""; }
  function needText(id, label) {
    var t = val(id).trim();
    if (!t) throw new Error("Please add " + (label || "some text") + " first — or press “Try sample”.");
    return t;
  }
  function statGrid(items) {
    var g = ACUI.el("div", "statGrid");
    items.forEach(function (it) {
      var s = ACUI.el("div", "stat");
      s.append(ACUI.el("b", null, String(it[0])), ACUI.el("span", null, it[1]));
      g.appendChild(s);
    });
    return g;
  }
  function table(headers, rows, cls) {
    var wrap = ACUI.el("div", "tablewrap");
    var t = ACUI.el("table", cls || "");
    var thead = ACUI.el("thead"), tr = ACUI.el("tr");
    headers.forEach(function (h) { tr.appendChild(ACUI.el("th", null, h)); });
    thead.appendChild(tr); t.appendChild(thead);
    var tbody = ACUI.el("tbody");
    rows.forEach(function (r) {
      var row = ACUI.el("tr");
      r.forEach(function (c) {
        var td = ACUI.el("td");
        if (c && c.nodeType) td.appendChild(c);
        else td.textContent = String(c);
        if (c && c.cls) td.className = c.cls;
        row.appendChild(td);
      });
      tbody.appendChild(row);
    });
    t.appendChild(tbody); wrap.appendChild(t);
    return wrap;
  }
  /* word-level diff via LCS backtrack (capped for safety) */
  function diffRender(aText, bText) {
    var a = AC.words(aText), b = AC.words(bText);
    var box = ACUI.el("div", "docView");
    if (a.length > 1500 || b.length > 1500) {
      box.appendChild(ACUI.el("p", null,
        "Diff view is limited to 1,500 words per text. The similarity score above still covers the full texts."));
      return box;
    }
    var na = a.map(AC.normalizeWord), nb = b.map(AC.normalizeWord);
    var dp = [];
    for (var i = 0; i <= na.length; i++) dp.push(new Array(nb.length + 1).fill(0));
    for (i = na.length - 1; i >= 0; i--)
      for (var j = nb.length - 1; j >= 0; j--)
        dp[i][j] = na[i] === nb[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    i = 0; j = 0;
    function addWord(word, cls) {
      box.appendChild(ACUI.el("span", cls, word + " "));
    }
    while (i < na.length && j < nb.length) {
      if (na[i] === nb[j]) { addWord(b[j], ""); i++; j++; }
      else if (dp[i + 1][j] >= dp[i][j + 1]) { addWord(a[i], "diff-del"); i++; }
      else { addWord(b[j], "diff-add"); j++; }
    }
    while (i < na.length) addWord(a[i++], "diff-del");
    while (j < nb.length) addWord(b[j++], "diff-add");
    return box;
  }
  function compareReport(aText, bText, labelA, labelB) {
    var sim = AC.docSimilarity(aText, bText);
    var simBA = AC.docSimilarity(bText, aText);
    extra.textContent = "";
    extra.appendChild(statGrid([
      [sim.similarity + "%", labelA + " matched in " + labelB],
      [simBA.similarity + "%", labelB + " matched in " + labelA],
      [sim.jaccard + "%", "5-word phrase overlap (Jaccard)"],
      [sim.wordsA, "words in " + labelA],
      [sim.wordsB, "words in " + labelB]
    ]));
    extra.appendChild(ACUI.el("h3", null, "Difference view"));
    extra.appendChild(ACUI.el("p", "hint",
      "Green = only in " + labelB + ". Red struck-through = only in " + labelA + ". Plain = in both, in order."));
    extra.appendChild(diffRender(aText, bText));
    setOut(labelA + " vs " + labelB + ": " + sim.similarity + "% of " + labelA +
      " matches " + labelB + " (" + simBA.similarity + "% the other way). " +
      "Phrase overlap (Jaccard) " + sim.jaccard + "%.");
    return sim;
  }

  var SAMPLES = {
    "text-compare": function () {
      $("inputA").value = "The library opens at nine in the morning and closes at eight in the evening. Students can borrow up to four books at a time for two weeks.";
      $("inputB").value = "The library opens at nine in the morning and closes at nine in the evening. Students may borrow up to four books at a time for three weeks. A reading room is also available.";
    },
    "self-plagiarism-checker": function () {
      $("inputA").value = "In this essay I argue that school gardens help children learn science by doing. When students plant seeds themselves, they observe growth directly and remember the lesson longer.";
      $("inputB").value = "School gardens help children learn science by doing. When students plant seeds themselves, they observe growth directly. This paper also discusses water saving in dry regions.";
    },
    "duplicate-sentence-finder": function () {
      $("input").value = "Good writing is clear writing. Many students rush their first draft. Good writing is clear writing. Clear writing takes revision and patience. Many students rush their first draft, and it shows. Revision and patience make writing clear.";
    },
    "duplicate-content-checker": function () {
      $("textA").value = "Our bakery sells fresh bread every morning. We use stone-ground flour and bake in small batches so nothing sits on the shelf all day.";
      $("textB").value = "Our bakery sells fresh bread every morning. We use stone-ground flour and bake in small batches. Cakes can be ordered one day in advance.";
    },
    "grammar-checker": function () {
      $("input").value = "Their going to the libary tomorow because the the teacher asked them to bring there notebooks. She dont has a pen, so she borrowed one from her freind.";
    },
    "word-counter": function () {
      $("input").value = "Writing well takes practice. Short sentences are easy to read. Longer sentences, when they are built carefully with commas and clear structure, can carry more detail without confusing the reader.";
    },
    "readability-checker": function () {
      $("input").value = "The committee decided to postpone the implementation of the new regulations until additional consultations with stakeholders could be completed. This decision was communicated to all departments on Friday.";
    },
    "keyword-density": function () {
      $("input").value = "Local SEO helps a small business appear when nearby customers search. Good local SEO starts with an accurate Google Business Profile. Reviews, photos and local keywords all support local SEO, but the profile itself matters most for local search.";
    },
    "paraphrase-summarizer": function () {
      $("input").value = "Regular exercise improves heart health in several ways. It strengthens the heart muscle, lowers blood pressure, and helps control weight. Studies also show that active people sleep better and report less stress. Doctors recommend at least thirty minutes of moderate activity on most days of the week. Walking, cycling and swimming are simple options that need no special equipment. Even short walks after meals can help control blood sugar. The key is consistency: small daily effort beats one hard session each month.";
    },
    "writing-pattern-analyzer": function () {
      $("input").value = "The report was finished on Monday. The report was sent to the manager. The report was discussed in the meeting. Nobody asked questions. After a long silence, the manager slowly opened the folder, read the first page twice, and finally nodded at the team sitting around the table.";
    },
    "case-converter": function () { $("input").value = "the quick brown fox jumps over the lazy dog in Faisalabad"; },
    "text-cleaner": function () {
      $("input").value = "This  text   has    extra spaces.\n\n\n\nAnd too many blank lines.   \nTrailing spaces here.   ";
    },
    "hidden-character-detector": function () {
      $("input").value = "This sentence looks normal but hides a zero-width character\u200B and a Cyrillic \u0430 in the word bank, plus a non-breaking\u00A0space.";
    },
    "text-to-pdf-docx": function () {
      $("title").value = "My Document";
      $("input").value = "This is the first paragraph of my document.\n\nThis is the second paragraph. Download it as PDF or DOCX using the buttons below.";
    },
    "quote-paraphrase-guide": function () {
      $("quote").value = "Imagination is more important than knowledge.";
      $("qauthor").value = "Albert Einstein";
      $("qsource").value = "Interview, The Saturday Evening Post, 1929";
    },
    "citation-generator": function () {
      $("cAuthor").value = "Khan, Ayesha"; $("cTitle").value = "Local Search Habits in Punjab";
      $("cContainer").value = "Pakistan Journal of Media Studies"; $("cYear").value = "2024";
      $("cVolume").value = "12"; $("cIssue").value = "2"; $("cPages").value = "45-61";
      $("cUrl").value = ""; $("cDoi").value = "10.1000/example.2024.12";
      $("cPublisher").value = ""; $("cType").value = "journal";
    },
    "doi-isbn-lookup": function () { $("identifier").value = "10.1038/nature12373"; },
    "bibliography-builder": function () {
      $("bibPaste").value = "Khan, Ayesha | Local Search Habits in Punjab | 2024 | https://example.com/local-search\nSmith, John | Writing Clearly | 2021 |";
    }
  };

  /* ---------- citation formatting ---------- */
  function parseAuthors(s) {
    return String(s || "").split(/;|\band\b/).map(function (a) {
      a = a.trim(); if (!a) return null;
      if (a.indexOf(",") !== -1) {
        var p = a.split(",");
        return { last: p[0].trim(), first: (p[1] || "").trim() };
      }
      var parts = a.split(/\s+/);
      return { last: parts[parts.length - 1], first: parts.slice(0, -1).join(" ") };
    }).filter(Boolean);
  }
  function initials(first) {
    return first.split(/[\s-]+/).filter(Boolean)
      .map(function (w) { return w[0].toUpperCase() + "."; }).join(" ");
  }
  function formatCitation(style, d) {
    var authors = parseAuthors(d.author);
    var year = d.year || "n.d.";
    var title = d.title || "Untitled";
    var url = d.doi ? "https://doi.org/" + d.doi.replace(/^https?:\/\/doi\.org\//, "") : (d.url || "");
    function apaAuthors() {
      if (!authors.length) return "";
      var list = authors.map(function (a) { return a.last + ", " + initials(a.first); });
      if (list.length === 1) return list[0];
      return list.slice(0, -1).join(", ") + ", & " + list[list.length - 1];
    }
    function mlaAuthors() {
      if (!authors.length) return "";
      if (authors.length === 1) return authors[0].last + ", " + authors[0].first;
      if (authors.length === 2)
        return authors[0].last + ", " + authors[0].first + ", and " + authors[1].first + " " + authors[1].last;
      return authors[0].last + ", " + authors[0].first + ", et al";
    }
    var today = new Date();
    var accessed = today.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
    switch (style) {
      case "apa":
        if (d.type === "journal")
          return (apaAuthors() ? apaAuthors() + " " : "") + "(" + year + "). " + title + ". " +
            (d.container || "") + (d.volume ? ", " + d.volume : "") +
            (d.issue ? "(" + d.issue + ")" : "") + (d.pages ? ", " + d.pages : "") + "." +
            (url ? " " + url : "");
        if (d.type === "book")
          return (apaAuthors() ? apaAuthors() + " " : "") + "(" + year + "). " + title + ". " +
            (d.publisher || "") + ".";
        if (d.type === "video")
          return (apaAuthors() ? apaAuthors() + " " : "") + "(" + year + "). " + title +
            " [Video]. " + (d.container || "") + (url ? ". " + url : ".");
        return (apaAuthors() ? apaAuthors() + " " : "") + "(" + year + "). " + title + ". " +
          (d.container ? d.container + ". " : "") + url;
      case "mla":
        return (mlaAuthors() ? mlaAuthors() + ". " : "") + "“" + title + ".” " +
          (d.container ? d.container + ", " : "") +
          (d.volume ? "vol. " + d.volume + ", " : "") +
          (d.issue ? "no. " + d.issue + ", " : "") +
          (d.publisher && d.type === "book" ? d.publisher + ", " : "") +
          year + (d.pages ? ", pp. " + d.pages : "") + "." +
          (url ? " " + url.replace(/^https?:\/\//, "") + "." : "");
      case "chicago":
        return (mlaAuthors() ? mlaAuthors() + ". " : "") +
          (d.type === "book" ? title + ". " : "“" + title + ".” ") +
          (d.container ? d.container + " " : "") +
          (d.volume ? d.volume + (d.issue ? ", no. " + d.issue : "") + " " : "") +
          "(" + year + ")" + (d.pages ? ": " + d.pages : "") + "." +
          (d.publisher && d.type === "book" ? " " + d.publisher + "." : "") +
          (url ? " " + url + "." : "");
      case "harvard":
        return (apaAuthors() ? apaAuthors() + " " : "") + year + ", '" + title + "', " +
          (d.container ? d.container + ", " : "") +
          (d.volume ? "vol. " + d.volume + ", " : "") +
          (d.issue ? "no. " + d.issue + ", " : "") +
          (d.pages ? "pp. " + d.pages + ", " : "") +
          (d.publisher && d.type === "book" ? d.publisher + ", " : "") +
          (url ? "viewed " + accessed + ", <" + url + ">." : ".");
      case "ieee":
        var ieeeAuthors = authors.map(function (a) {
          return initials(a.first) + " " + a.last;
        }).join(", ");
        return (ieeeAuthors ? ieeeAuthors + ", " : "") + "“" + title + ",” " +
          (d.container ? d.container + ", " : "") +
          (d.volume ? "vol. " + d.volume + ", " : "") +
          (d.issue ? "no. " + d.issue + ", " : "") +
          (d.pages ? "pp. " + d.pages + ", " : "") + year + "." +
          (url ? " [Online]. Available: " + url : "");
    }
    return "";
  }
  var STYLE_NAMES = { apa: "APA 7th", mla: "MLA 9th", chicago: "Chicago (author-date/bibliography)", harvard: "Harvard", ieee: "IEEE" };

  /* ---------- handlers ---------- */
  var multiDocs = [];
  var bibEntries = [];
  var HANDLERS = {
    "text-compare": function () {
      compareReport(needText("inputA", "Text A"), needText("inputB", "Text B"), "Text A", "Text B");
    },
    "self-plagiarism-checker": function () {
      var fresh = needText("inputA", "your new draft");
      var old = needText("inputB", "your older work");
      var sim = compareReport(fresh, old, "New draft", "Older work");
      var note = ACUI.el("div", "notice");
      note.appendChild(ACUI.el("p", null,
        sim.similarity >= 25
          ? "A large part of the new draft matches your older work. Reusing your own published text without telling the reader is self-plagiarism in most universities and journals — rewrite it in fresh words or cite your earlier work."
          : "Only a small part matches your older work. Still cite your earlier publication if you reuse its ideas, data or figures, even in new words."));
      extra.appendChild(note);
    },
    "multi-file-compare": function () {
      if (multiDocs.length < 2)
        throw new Error("Upload at least two files (TXT, DOCX, PDF, MD, RTF or HTML) to compare them all against each other.");
      extra.textContent = "";
      var names = multiDocs.map(function (d) { return d.name; });
      var rows = multiDocs.map(function (a, i) {
        var row = [a.name + " (" + AC.wordCount(a.text) + " words)"];
        multiDocs.forEach(function (b, j) {
          if (i === j) { row.push("—"); return; }
          var s = AC.docSimilarity(a.text, b.text).similarity;
          var td = ACUI.el("span", null, s + "%");
          td.cls = s >= 50 ? "hot" : s >= 20 ? "warm" : "cool";
          row.push(td);
        });
        return row;
      });
      extra.appendChild(ACUI.el("h3", null, "Similarity matrix"));
      extra.appendChild(ACUI.el("p", "hint",
        "Each cell: how much of the row document matches the column document. High pairs deserve a closer look — shared assignment questions and references also raise scores."));
      extra.appendChild(table(["Document"].concat(names), rows, "matrix"));
      var pairs = [];
      for (var i = 0; i < multiDocs.length; i++)
        for (var j = i + 1; j < multiDocs.length; j++)
          pairs.push([names[i], names[j], AC.docSimilarity(multiDocs[i].text, multiDocs[j].text).similarity]);
      pairs.sort(function (a, b) { return b[2] - a[2]; });
      setOut("Highest pair: " + pairs[0][0] + " vs " + pairs[0][1] + " — " + pairs[0][2] + "%.\n" +
        pairs.map(function (p) { return p[0] + " vs " + p[1] + ": " + p[2] + "%"; }).join("\n"));
    },
    "duplicate-sentence-finder": function () {
      var text = needText("input");
      var sents = AC.sentences(text);
      var seen = {}, dups = [];
      sents.forEach(function (s, i) {
        var key = AC.normWords(s).join(" ");
        if (key.split(" ").length < 3) return;
        if (seen[key]) seen[key].push(i + 1);
        else seen[key] = [i + 1];
      });
      Object.keys(seen).forEach(function (k) {
        if (seen[k].length > 1)
          dups.push([sents[seen[k][0] - 1], seen[k].length + " times (sentences " + seen[k].join(", ") + ")"]);
      });
      var grams = {};
      var ws = AC.normWords(text);
      for (var n = 4; n <= 6; n++)
        for (var i = 0; i + n <= ws.length; i++) {
          var g = ws.slice(i, i + n).join(" ");
          grams[g] = (grams[g] || 0) + 1;
        }
      var phrases = Object.keys(grams)
        .filter(function (g) { return grams[g] >= 2; })
        .sort(function (a, b) { return grams[b] - grams[a] || b.length - a.length; })
        .slice(0, 25)
        .map(function (g) { return ["“" + g + "”", grams[g] + " times"]; });
      extra.textContent = "";
      extra.appendChild(statGrid([
        [sents.length, "sentences"], [dups.length, "duplicated sentences"],
        [phrases.length, "repeated phrases shown"]
      ]));
      extra.appendChild(ACUI.el("h3", null, "Duplicated sentences"));
      extra.appendChild(dups.length ? table(["Sentence", "Occurrences"], dups)
        : ACUI.el("p", null, "No sentence is repeated word for word."));
      extra.appendChild(ACUI.el("h3", null, "Repeated phrases (4–6 words)"));
      extra.appendChild(phrases.length ? table(["Phrase", "Occurrences"], phrases)
        : ACUI.el("p", null, "No 4–6 word phrase repeats."));
      setOut(dups.length + " duplicated sentence(s) and " + phrases.length +
        " repeated phrase(s) found in " + sents.length + " sentences.");
    },
    "duplicate-content-checker": function () {
      var a = val("textA").trim(), b = val("textB").trim();
      var urlA = val("urlA").trim(), urlB = val("urlB").trim();
      function go(ta, tb) { compareReport(ta, tb, "Page A", "Page B"); }
      if (a && b) { go(a, b); return; }
      if (urlA && urlB) {
        if (!CFG.workerUrl)
          throw new Error("Fetching pages by URL needs the site's Cloudflare Worker, which is not set up yet. Paste each page's text into the boxes instead — that works now.");
        setOut("Fetching both pages through the Worker…");
        function fetchPage(u) {
          return fetch(CFG.workerUrl.replace(/\/$/, "") + "/fetch-url", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ url: u })
          }).then(function (r) {
            return r.json().then(function (d) {
              if (!r.ok) throw new Error(d.error || "Fetch failed");
              return d.text;
            });
          });
        }
        return Promise.all([fetchPage(urlA), fetchPage(urlB)]).then(function (t) { go(t[0], t[1]); });
      }
      throw new Error("Paste the text of both pages, or enter both URLs.");
    },
    "citation-generator": function () {
      var d = {
        type: val("cType"), author: val("cAuthor"), title: val("cTitle").trim(),
        container: val("cContainer").trim(), year: val("cYear").trim(),
        volume: val("cVolume").trim(), issue: val("cIssue").trim(),
        pages: val("cPages").trim(), url: val("cUrl").trim(),
        doi: val("cDoi").trim(), publisher: val("cPublisher").trim()
      };
      if (!d.title) throw new Error("Add at least the title — or press “Try sample”.");
      var style = val("cStyle") || "apa";
      extra.textContent = "";
      extra.appendChild(ACUI.el("h3", null, "All five styles (check against your institution's guide)"));
      extra.appendChild(table(["Style", "Reference"],
        Object.keys(STYLE_NAMES).map(function (s) { return [STYLE_NAMES[s], formatCitation(s, d)]; })));
      setOut(formatCitation(style, d));
    },
    "doi-isbn-lookup": function () {
      var id = val("identifier").trim().replace(/^https?:\/\/doi\.org\//, "");
      if (!id) throw new Error("Enter a DOI (10.xxxx/…) or an ISBN — or press “Try sample”.");
      setOut("Looking up " + id + " …");
      var isDoi = /^10\.\d{4,9}\//.test(id);
      var url = isDoi
        ? "https://api.crossref.org/works/" + encodeURIComponent(id)
        : "https://openlibrary.org/isbn/" + encodeURIComponent(id.replace(/[-\s]/g, "")) + ".json";
      return fetch(url, { headers: { "Accept": "application/json" } })
        .then(function (r) {
          if (r.status === 404) throw new Error("No record found for “" + id + "”. Check the " + (isDoi ? "DOI" : "ISBN") + " and try again.");
          if (!r.ok) throw new Error("Lookup service returned HTTP " + r.status + ". Try again in a minute.");
          return r.json();
        })
        .then(function (data) {
          var d;
          if (isDoi) {
            var it = data.message;
            d = {
              type: it.type === "book" || it.type === "monograph" ? "book" : "journal",
              author: (it.author || []).map(function (a) {
                return (a.family || "") + ", " + (a.given || "");
              }).join("; "),
              title: (it.title && it.title[0]) || "",
              container: (it["container-title"] && it["container-title"][0]) || "",
              year: String(((it.published || it.issued || {})["date-parts"] || [[ "" ]])[0][0] || ""),
              volume: it.volume || "", issue: it.issue || "", pages: it.page || "",
              doi: it.DOI || id, url: "", publisher: it.publisher || ""
            };
          } else {
            d = {
              type: "book",
              author: (data.authors || []).map(function (a) { return a.name || ""; }).join("; "),
              title: data.title || "",
              container: "", year: (data.publish_date || "").match(/\d{4}/)?.[0] || "",
              volume: "", issue: "", pages: "", doi: "", url: "",
              publisher: (data.publishers || []).join(", ")
            };
          }
          extra.textContent = "";
          extra.appendChild(ACUI.el("h3", null, "Found record"));
          extra.appendChild(table(["Field", "Value"], [
            ["Title", d.title || "—"], ["Author(s)", d.author || "—"],
            ["Year", d.year || "—"],
            [d.type === "book" ? "Publisher" : "Journal", d.publisher || d.container || "—"]
          ]));
          extra.appendChild(ACUI.el("h3", null, "Citations"));
          extra.appendChild(table(["Style", "Reference"],
            Object.keys(STYLE_NAMES).map(function (s) { return [STYLE_NAMES[s], formatCitation(s, d)]; })));
          setOut(formatCitation("apa", d));
        });
    },
    "bibliography-builder": function () {
      var paste = val("bibPaste").trim();
      if (paste) {
        paste.split("\n").forEach(function (line) {
          var p = line.split("|").map(function (s) { return s.trim(); });
          if (p.length >= 2 && p[1])
            bibEntries.push({ author: p[0], title: p[1], year: p[2] || "", url: p[3] || "", type: "website", container: "" });
        });
        $("bibPaste").value = "";
      }
      if (!bibEntries.length)
        throw new Error("Add entries above (one per line: Author | Title | Year | URL) — or press “Try sample”, then Run.");
      var style = val("bibStyle") || "apa";
      var sorted = bibEntries.slice().sort(function (a, b) {
        return (a.author || a.title).localeCompare(b.author || b.title);
      });
      var lines = sorted.map(function (e) { return formatCitation(style, e); });
      extra.textContent = "";
      extra.appendChild(statGrid([[bibEntries.length, "entries"], [STYLE_NAMES[style], "style"]]));
      var clear = ACUI.el("button", "btn small ghost", "Clear all entries");
      clear.type = "button";
      clear.addEventListener("click", function () {
        bibEntries = []; setOut(""); extra.textContent = "";
        ACUI.toast("Bibliography cleared.");
      });
      extra.appendChild(clear);
      setOut(lines.join("\n\n"));
    },
    "quote-paraphrase-guide": function () {
      var quote = needText("quote", "a quote");
      var author = val("qauthor").trim() || "the author";
      var source = val("qsource").trim();
      var words = AC.wordCount(quote);
      var lastName = author.split(/\s+/).pop();
      var lines = [];
      lines.push("SHORT QUOTE (under 40 words, APA style):");
      lines.push(lastName + " wrote, “" + quote.replace(/[."”]+$/, "") + "”" +
        (source ? " (" + source + ")." : "."));
      lines.push("");
      lines.push("If the quote is 40 words or more, use a block quote: indent the whole passage, no quotation marks, citation after the final full stop.");
      lines.push("");
      lines.push("PARAPHRASE STARTER (rewrite in your own structure, then cite):");
      lines.push("According to " + lastName + (source ? " (" + source + ")" : "") +
        ", [your own words here — change the sentence structure, not just a few words].");
      lines.push("");
      lines.push("Checklist: 1) Read the original, then look away. 2) Write the idea from memory. " +
        "3) Compare: same meaning, different structure and wording? 4) Add the citation — a paraphrase still needs one. " +
        "5) Keep quotation marks only around exact phrases you could not reword.");
      extra.textContent = "";
      extra.appendChild(statGrid([[words, "words in quote"],
        [words >= 40 ? "Block quote" : "Short quote", "APA treatment"]]));
      setOut(lines.join("\n"));
    },
    "grammar-checker": function () {
      var text = needText("input");
      if (AC.detectLang(text) === "ur")
        throw new Error("Grammar checking is not available for Urdu text here. LanguageTool (the free service this tool uses) does not support Urdu. The plagiarism checker, word counter and other tools do handle Urdu.");
      if (text.length > 19000)
        throw new Error("Please check at most about 19,000 characters at a time (the free LanguageTool limit per request). Split longer text into parts.");
      setOut("Sending your text to LanguageTool for checking… (only when you press Run; nothing is stored by this site)");
      var body = new URLSearchParams({ text: text, language: "auto" });
      return fetch("https://api.languagetool.org/v2/check", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString()
      }).then(function (r) {
        if (r.status === 429)
          throw new Error("LanguageTool's free limit for your connection is reached (20 requests/minute). Wait a minute and try again.");
        if (!r.ok) throw new Error("LanguageTool returned HTTP " + r.status + ". Try again shortly.");
        return r.json();
      }).then(function (data) {
        var matches = data.matches || [];
        extra.textContent = "";
        extra.appendChild(statGrid([[matches.length, "issues found"],
          [(data.language && data.language.name) || "auto", "detected language"]]));
        if (!matches.length) {
          setOut("No grammar or spelling issues found by LanguageTool in this text. That is not a guarantee the text is perfect — read it once yourself too.");
          return;
        }
        var summary = [];
        matches.forEach(function (m, i) {
          var bad = text.substr(m.offset, m.length);
          var reps = (m.replacements || []).slice(0, 4).map(function (r) { return r.value; });
          summary.push((i + 1) + ". “" + bad + "” — " + m.message +
            (reps.length ? " Suggestions: " + reps.join(", ") : ""));
          var item = ACUI.el("div", "sourceItem");
          item.appendChild(ACUI.el("h3", null, "“" + bad + "”"));
          item.appendChild(ACUI.el("div", "meta", m.message));
          if (m.context && m.context.text)
            item.appendChild(ACUI.el("p", "hint", "…" + m.context.text + "…"));
          var tb = ACUI.el("div", "toolbar");
          reps.forEach(function (rep) {
            var b = ACUI.el("button", "btn small secondary", "Use: " + rep);
            b.type = "button";
            b.addEventListener("click", function () {
              var cur = $("input").value;
              var idx = cur.indexOf(bad, Math.max(0, m.offset - 5));
              if (idx === -1) idx = cur.indexOf(bad);
              if (idx === -1) { ACUI.toast("That text has already changed — run the check again."); return; }
              $("input").value = cur.slice(0, idx) + rep + cur.slice(idx + bad.length);
              ACUI.toast("Applied. Run the check again to refresh the list.");
            });
            tb.appendChild(b);
          });
          item.appendChild(tb);
          extra.appendChild(item);
        });
        setOut(matches.length + " issue(s) found:\n" + summary.join("\n"));
      }).catch(function (e) {
        if (e instanceof TypeError)
          throw new Error("Could not reach LanguageTool. Check your internet connection and try again.");
        throw e;
      });
    },
    "word-counter": function () {
      var text = needText("input");
      var ws = AC.words(text), sents = AC.sentences(text);
      var paras = text.split(/\n\s*\n/).filter(function (p) { return p.trim(); }).length;
      var charsNoSpace = text.replace(/\s/g, "").length;
      var uniq = new Set(AC.normWords(text)).size;
      extra.textContent = "";
      extra.appendChild(statGrid([
        [ws.length, "words"], [text.length, "characters"],
        [charsNoSpace, "characters (no spaces)"], [sents.length, "sentences"],
        [paras, "paragraphs"], [uniq, "unique words"],
        [Math.max(1, Math.round(ws.length / 200)) + " min", "reading time (200 wpm)"],
        [Math.max(1, Math.round(ws.length / 130)) + " min", "speaking time (130 wpm)"],
        [sents.length ? Math.round(ws.length / sents.length * 10) / 10 : 0, "avg words / sentence"]
      ]));
      setOut(ws.length + " words · " + text.length + " characters · " + sents.length +
        " sentences · reading time about " + Math.max(1, Math.round(ws.length / 200)) + " minute(s).");
    },
    "readability-checker": function () {
      var text = needText("input");
      if (AC.detectLang(text) === "ur")
        throw new Error("Readability formulas here (Flesch, Gunning Fog, SMOG) are built for English syllable patterns and do not work for Urdu. For Urdu, use the Word Counter for length and read the text aloud to judge clarity.");
      if (AC.wordCount(text) < 30)
        throw new Error("Add at least about 30 words — readability scores on very short text are meaningless.");
      var r = AC.readability(text);
      function band(f) {
        if (f >= 80) return "Easy — conversational English";
        if (f >= 60) return "Plain English — most readers cope well";
        if (f >= 50) return "Fairly difficult — college level";
        if (f >= 30) return "Difficult — academic level";
        return "Very difficult — specialist/academic";
      }
      extra.textContent = "";
      extra.appendChild(statGrid([
        [r.flesch, "Flesch Reading Ease (0–100)"],
        [r.fleschKincaid, "Flesch-Kincaid grade"],
        [r.gunningFog, "Gunning Fog index"],
        [r.smog, "SMOG grade"],
        [r.avgSentenceWords, "avg words / sentence"],
        [r.words, "words"]
      ]));
      extra.appendChild(ACUI.el("p", null, "Overall: " + band(r.flesch) +
        ". A grade of " + r.fleschKincaid + " means roughly that many years of schooling to read comfortably. " +
        "Shorter sentences and simpler words raise the Flesch score. These formulas measure surface features only — they cannot judge whether ideas are clear."));
      setOut("Flesch " + r.flesch + " (" + band(r.flesch) + ") · Grade " + r.fleschKincaid +
        " · Fog " + r.gunningFog + " · SMOG " + r.smog + ".");
    },
    "keyword-density": function () {
      var text = needText("input");
      var ws = AC.normWords(text);
      var stop = new Set(("the a an and or of to in is are was were for on with as by at from this that it be has have had not but").split(" "));
      var counts = {};
      [1, 2, 3].forEach(function (n) {
        for (var i = 0; i + n <= ws.length; i++) {
          var gram = ws.slice(i, i + n);
          if (n === 1 && (stop.has(gram[0]) || gram[0].length < 3)) continue;
          if (n > 1 && stop.has(gram[0]) && stop.has(gram[n - 1])) continue;
          var key = gram.join(" ");
          counts[key] = (counts[key] || 0) + 1;
        }
      });
      var rows = Object.keys(counts)
        .filter(function (k) { return counts[k] >= 2 || k.indexOf(" ") === -1; })
        .sort(function (a, b) { return counts[b] - counts[a]; })
        .slice(0, 30)
        .map(function (k) {
          return [k, counts[k], (Math.round(1000 * counts[k] * k.split(" ").length / ws.length) / 10) + "%"];
        });
      extra.textContent = "";
      extra.appendChild(ACUI.el("p", "hint",
        "Density = share of all words covered by the phrase. There is no magic percentage: write naturally for readers, and use this only to spot accidental repetition or missing topic words."));
      extra.appendChild(table(["Word / phrase", "Count", "Density"], rows));
      setOut("Top term: " + (rows[0] ? rows[0][0] + " (" + rows[0][1] + " times, " + rows[0][2] + ")" : "none") +
        " in " + ws.length + " words.");
    },
    "paraphrase-summarizer": function () {
      var text = needText("input");
      var sents = AC.sentences(text);
      if (sents.length < 3) throw new Error("Add at least 3 sentences to summarise.");
      var freq = {};
      AC.normWords(text).forEach(function (w) { if (w.length > 3) freq[w] = (freq[w] || 0) + 1; });
      var ratio = parseFloat(val("ratio") || "0.35");
      var keep = Math.max(1, Math.round(sents.length * ratio));
      var scored = sents.map(function (s, i) {
        var ws = AC.normWords(s);
        var score = ws.reduce(function (a, w) { return a + (freq[w] || 0); }, 0) / Math.max(1, ws.length);
        if (i === 0) score *= 1.3;
        return { s: s, i: i, score: score };
      });
      var chosen = scored.slice().sort(function (a, b) { return b.score - a.score; })
        .slice(0, keep).sort(function (a, b) { return a.i - b.i; });
      var summary = chosen.map(function (c) { return c.s; }).join(" ");
      extra.textContent = "";
      extra.appendChild(statGrid([
        [AC.wordCount(text), "original words"], [AC.wordCount(summary), "summary words"],
        [sents.length, "sentences"], [keep, "kept"]
      ]));
      extra.appendChild(ACUI.el("h3", null, "Paraphrase workspace"));
      extra.appendChild(ACUI.el("p", "hint",
        "Work sentence by sentence: read one, hide it, write the idea your way, then compare. " +
        "Synonym hints are only suggestions — check the meaning still fits, and always cite the original source."));
      var SYN = { important: "significant, key", show: "demonstrate, indicate", use: "apply, employ",
        help: "support, assist", get: "obtain, receive", make: "create, produce", big: "large, major",
        good: "effective, strong", many: "numerous, several", because: "since, as", but: "however, yet",
        also: "additionally, moreover", first: "initially", end: "conclude, finish", start: "begin",
        need: "require", think: "believe, consider", say: "state, argue", find: "discover, identify" };
      sents.forEach(function (s, i) {
        var item = ACUI.el("div", "sourceItem");
        item.appendChild(ACUI.el("p", null, (i + 1) + ". " + s));
        var hints = AC.normWords(s).filter(function (w) { return SYN[w]; })
          .map(function (w) { return w + " → " + SYN[w]; });
        if (hints.length) item.appendChild(ACUI.el("div", "meta", "Hints: " + hints.join(" · ")));
        var ta = ACUI.el("textarea");
        ta.rows = 2; ta.placeholder = "Your version of sentence " + (i + 1) + "…";
        ta.setAttribute("aria-label", "Your paraphrase of sentence " + (i + 1));
        item.appendChild(ta);
        extra.appendChild(item);
      });
      var aiBtn = ACUI.el("button", "btn secondary", "AI paraphrase (optional)");
      aiBtn.type = "button";
      aiBtn.addEventListener("click", function () {
        if (!CFG.workerUrl) {
          ACUI.toast("AI paraphrase needs the site's Cloudflare Worker with Workers AI enabled — not set up yet. The summariser and workspace above work now.");
          return;
        }
        aiBtn.disabled = true;
        fetch(CFG.workerUrl.replace(/\/$/, "") + "/paraphrase", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: text.slice(0, 4000) })
        }).then(function (r) {
          return r.json().then(function (d) {
            if (!r.ok) throw new Error(d.error || "AI paraphrase failed");
            return d;
          });
        }).then(function (d) {
          setOut("AI paraphrase (cite the original source):\n" + d.text);
        }).catch(function (e) { setError(e.message); })
          .then(function () { aiBtn.disabled = false; });
      });
      extra.appendChild(aiBtn);
      setOut("Summary (" + keep + " of " + sents.length + " sentences, extractive — sentences are taken from your text, not rewritten):\n" + summary);
    },
    "writing-pattern-analyzer": function () {
      var text = needText("input");
      var sents = AC.sentences(text), ws = AC.words(text);
      if (sents.length < 3) throw new Error("Add at least 3 sentences for pattern analysis.");
      var lengths = sents.map(function (s) { return AC.wordCount(s); });
      var avg = lengths.reduce(function (a, b) { return a + b; }, 0) / lengths.length;
      var variance = lengths.reduce(function (a, l) { return a + (l - avg) * (l - avg); }, 0) / lengths.length;
      var openings = {};
      sents.forEach(function (s) {
        var w = AC.normWords(s).slice(0, 2).join(" ");
        if (w) openings[w] = (openings[w] || 0) + 1;
      });
      var repeated = Object.keys(openings).filter(function (k) { return openings[k] >= 3; })
        .map(function (k) { return ["“" + k + "…”", openings[k] + " sentences"]; });
      var uniq = new Set(AC.normWords(text)).size;
      var ttr = ws.length ? Math.round(1000 * uniq / ws.length) / 10 : 0;
      extra.textContent = "";
      var warn = ACUI.el("div", "notice warn");
      warn.appendChild(ACUI.el("p", null,
        "Important: this tool describes writing patterns only. It CANNOT prove whether a text was written by a person or by AI, and it shows no “AI percentage” — no tool can measure that reliably. Teachers: use patterns as a reason to talk with the student, not as evidence."));
      extra.appendChild(warn);
      extra.appendChild(statGrid([
        [Math.round(avg * 10) / 10, "avg words / sentence"],
        [Math.round(Math.sqrt(variance) * 10) / 10, "sentence-length variety (std. dev.)"],
        [Math.min.apply(null, lengths) + "–" + Math.max.apply(null, lengths), "shortest–longest sentence"],
        [ttr + "%", "vocabulary richness (unique ÷ total)"],
        [repeated.length, "repeated openings (3+)"]
      ]));
      extra.appendChild(ACUI.el("h3", null, "Sentence lengths"));
      var chart = ACUI.el("div");
      lengths.forEach(function (l, i) {
        var row = ACUI.el("div");
        row.style.display = "flex"; row.style.alignItems = "center"; row.style.gap = "8px";
        var lab = ACUI.el("span", "hint", String(i + 1));
        lab.style.width = "2em"; lab.style.textAlign = "right";
        var bar = ACUI.el("div");
        bar.style.height = "12px"; bar.style.borderRadius = "3px";
        bar.style.background = "var(--green-2)";
        bar.style.width = Math.max(2, Math.min(100, l * 2.2)) + "%";
        var num = ACUI.el("span", "hint", l + " words");
        row.append(lab, bar, num);
        chart.appendChild(row);
      });
      extra.appendChild(chart);
      if (repeated.length) {
        extra.appendChild(ACUI.el("h3", null, "Repeated sentence openings"));
        extra.appendChild(table(["Opening", "Count"], repeated));
      }
      setOut("Average sentence " + Math.round(avg * 10) / 10 + " words, variety (std. dev.) " +
        Math.round(Math.sqrt(variance) * 10) / 10 + ", vocabulary richness " + ttr + "%. " +
        "Patterns only — this cannot prove AI or human authorship.");
    },
    "case-converter": function () {
      var text = needText("input");
      var modeC = val("caseMode") || "sentence";
      var result;
      switch (modeC) {
        case "upper": result = text.toUpperCase(); break;
        case "lower": result = text.toLowerCase(); break;
        case "title":
          result = text.toLowerCase().replace(/(^|\s)([a-z])/g, function (_, s, c) { return s + c.toUpperCase(); });
          break;
        case "sentence":
          result = text.toLowerCase().replace(/(^\s*[a-z]|[.!?۔؟]\s+[a-z])/g, function (m) { return m.toUpperCase(); });
          break;
        case "camel":
          result = text.toLowerCase().replace(/[^a-zA-Z0-9]+(.)/g, function (_, c) { return c.toUpperCase(); });
          break;
        case "pascal":
          result = text.toLowerCase().replace(/(^|[^a-zA-Z0-9]+)(.)/g, function (_, s, c) { return c.toUpperCase(); });
          break;
        case "snake": result = text.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_"); break;
        case "kebab": result = text.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-"); break;
        case "toggle":
          result = text.split("").map(function (c) {
            return c === c.toUpperCase() ? c.toLowerCase() : c.toUpperCase();
          }).join("");
          break;
        default: result = text;
      }
      extra.textContent = "";
      setOut(result);
    },
    "text-cleaner": function () {
      var text = val("input");
      if (!text) throw new Error("Paste some text first — or press “Try sample”.");
      var before = text.length;
      if ($("cleanSpaces").checked) text = text.replace(/[ \t]+/g, " ");
      if ($("cleanBlankLines").checked) text = text.replace(/\n{3,}/g, "\n\n");
      if ($("cleanLineBreaks").checked) text = text.replace(/([^\n])\n([^\n])/g, "$1 $2");
      if ($("cleanTrim").checked) text = text.split("\n").map(function (l) { return l.trim(); }).join("\n").trim();
      if ($("cleanHidden").checked)
        text = text.replace(/[\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/g, "").replace(/\u00A0/g, " ");
      if ($("cleanPunct").checked)
        text = text.replace(/\s+([,.!?;:])/g, "$1").replace(/([,.!?;:])([A-Za-z])/g, "$1 $2");
      extra.textContent = "";
      extra.appendChild(statGrid([[before, "characters before"], [text.length, "characters after"],
        [AC.wordCount(text), "words"]]));
      setOut(text);
    },
    "hidden-character-detector": function () {
      var text = val("input");
      if (!text) throw new Error("Paste some text first — or press “Try sample”.");
      var NAMES = {
        "\u200B": "Zero-width space", "\u200C": "Zero-width non-joiner",
        "\u200D": "Zero-width joiner", "\uFEFF": "Byte-order mark / zero-width no-break space",
        "\u00A0": "Non-breaking space", "\u202A": "Left-to-right embedding",
        "\u202B": "Right-to-left embedding", "\u202C": "Pop directional formatting",
        "\u202D": "Left-to-right override", "\u202E": "Right-to-left override",
        "\u2060": "Word joiner", "\u00AD": "Soft hyphen"
      };
      var LOOKALIKE = { "\u0430": "Cyrillic а (looks like Latin a)", "\u0435": "Cyrillic е (looks like e)",
        "\u043E": "Cyrillic о (looks like o)", "\u0440": "Cyrillic р (looks like p)",
        "\u0441": "Cyrillic с (looks like c)", "\u0445": "Cyrillic х (looks like x)",
        "\u0456": "Cyrillic і (looks like i)", "\u0458": "Cyrillic ј (looks like j)",
        "\u03B1": "Greek α (looks like a)", "\u03BF": "Greek ο (looks like o)" };
      var found = [];
      for (var i = 0; i < text.length; i++) {
        var ch = text[i];
        var name = NAMES[ch] || LOOKALIKE[ch];
        if (name)
          found.push([name, "U+" + ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0"),
            "position " + (i + 1), "…" + text.slice(Math.max(0, i - 15), i) + "[" + name.split(" ")[0] + "]" +
            text.slice(i + 1, i + 16) + "…"]);
      }
      var cleaned = text.replace(/[\u200B-\u200F\u202A-\u202E\u2060\uFEFF\u00AD]/g, "")
        .replace(/\u00A0/g, " ");
      Object.keys(LOOKALIKE).forEach(function (k) {
        var latin = { "\u0430": "a", "\u0435": "e", "\u043E": "o", "\u0440": "p", "\u0441": "c",
          "\u0445": "x", "\u0456": "i", "\u0458": "j", "\u03B1": "a", "\u03BF": "o" }[k];
        cleaned = cleaned.split(k).join(latin);
      });
      extra.textContent = "";
      extra.appendChild(statGrid([[found.length, "hidden / look-alike characters"],
        [text.length, "characters scanned"]]));
      if (found.length) {
        extra.appendChild(ACUI.el("div", "notice warn",
          )).appendChild(ACUI.el("p", null,
          "Hidden characters are sometimes inserted to fool plagiarism checkers. Removing them does not make copied text original — checkers and teachers can still spot copied wording, and using tricks like this is itself academic dishonesty. Use this tool to clean text you received, not to disguise copying."));
        extra.appendChild(table(["Character", "Code", "Where", "Context"], found));
      } else {
        extra.appendChild(ACUI.el("p", null, "No hidden or look-alike characters found in this text."));
      }
      setOut(cleaned);
    },
    "pdf-to-text": function () { return fileToText("pdf"); },
    "docx-to-text": function () { return fileToText("docx"); },
    "image-to-text-ocr": function () {
      var file = $("ocrFile").files[0];
      if (!file) throw new Error("Choose an image first (JPG, PNG, WebP…).");
      var lang = val("ocrLang") || "eng";
      setOut("Loading OCR engine (first use downloads a few MB)…");
      return ACUI.loadScript(ACUI.LIBS.tesseract).then(function () {
        setOut("Reading text from the image in your browser…");
        return window.Tesseract.recognize(file, lang, {
          logger: function (m) {
            if (m.status === "recognizing text")
              setOut("Recognising text… " + Math.round(m.progress * 100) + "%");
          }
        });
      }).then(function (r) {
        var text = (r.data.text || "").trim();
        extra.textContent = "";
        extra.appendChild(statGrid([
          [Math.round(r.data.confidence) + "%", "OCR confidence"],
          [AC.wordCount(text), "words recognised"]
        ]));
        if (!text) throw new Error("No text could be recognised in this image. Try a sharper, straighter photo with good light.");
        setOut(text);
        if (AC.isUrdu(text)) out.dir = "rtl";
      }).catch(function (e) {
        throw new Error("OCR failed: " + e.message + " Check your connection (the engine loads from a CDN) and try a clearer image.");
      });
    },
    "text-to-pdf-docx": function () {
      var text = needText("input");
      setOut(text);
      extra.textContent = "";
      extra.appendChild(ACUI.el("p", "hint",
        "Use “Download PDF” or “Download DOCX” below. PDF uses a Latin font; for Urdu text choose DOCX, which keeps right-to-left text correctly."));
    }
  };
  function fileToText(kind) {
    var file = $("fileInput").files[0];
    if (!file) throw new Error("Choose a " + kind.toUpperCase() + " file first.");
    setOut("Reading " + file.name + " in your browser…");
    return ACUI.readFileText(file).then(function (r) {
      extra.textContent = "";
      extra.appendChild(statGrid([[AC.wordCount(r.text), "words extracted"],
        [r.text.length, "characters"]]));
      setOut(r.text);
      if (AC.isUrdu(r.text)) out.dir = "rtl";
    });
  }

  /* multi-file input wiring */
  if (tool === "multi-file-compare") {
    $("multiFiles").addEventListener("change", function (e) {
      var files = Array.prototype.slice.call(e.target.files);
      setError("");
      var chain = Promise.resolve();
      files.forEach(function (f) {
        chain = chain.then(function () {
          return ACUI.readFileText(f).then(function (r) { multiDocs.push(r); })
            .catch(function (err) { setError(err.message); });
        });
      });
      chain.then(function () {
        var box = $("multiList");
        box.textContent = "";
        multiDocs.forEach(function (d, i) {
          var row = ACUI.el("div", "sourceItem");
          row.appendChild(ACUI.el("h3", null, d.name));
          row.appendChild(ACUI.el("div", "meta", AC.wordCount(d.text) + " words"));
          var rm = ACUI.el("button", "btn small ghost", "Remove");
          rm.type = "button";
          rm.addEventListener("click", function () {
            multiDocs.splice(i, 1);
            row.remove();
          });
          row.appendChild(rm);
          box.appendChild(row);
        });
        ACUI.toast(multiDocs.length + " document(s) loaded. Press Run to compare.");
      });
      e.target.value = "";
    });
  }

  /* live word counter */
  if (tool === "word-counter" && $("input")) {
    $("input").addEventListener("input", function () {
      if ($("input").value.trim()) {
        try { HANDLERS[tool](); setError(""); } catch (e) {}
      }
    });
  }

  /* common buttons */
  var runBtn = $("btnRun");
  if (runBtn) runBtn.addEventListener("click", function () {
    setError("");
    runBtn.disabled = true;
    Promise.resolve()
      .then(function () { return HANDLERS[tool] && HANDLERS[tool](); })
      .catch(function (e) { setError(e.message); })
      .then(function () { runBtn.disabled = false; });
  });
  var sampleBtn = $("btnSample");
  if (sampleBtn) sampleBtn.addEventListener("click", function () {
    setError("");
    if (SAMPLES[tool]) SAMPLES[tool]();
    if (runBtn && tool !== "doi-isbn-lookup") runBtn.click();
    else if (tool === "doi-isbn-lookup") ACUI.toast("Sample DOI filled — press Run to look it up.");
  });
  var copyBtn = $("btnCopyOut");
  if (copyBtn) copyBtn.addEventListener("click", function () {
    if (!out.textContent.trim()) { ACUI.toast("Nothing to copy yet — run the tool first."); return; }
    ACUI.copyText(out.textContent);
  });
  var dlBtn = $("btnDownloadOut");
  if (dlBtn) dlBtn.addEventListener("click", function () {
    if (!out.textContent.trim()) { ACUI.toast("Nothing to download yet — run the tool first."); return; }
    ACUI.downloadText(out.textContent, tool + "-result.txt");
  });
  var sendBtn = $("btnSendChecker");
  if (sendBtn) sendBtn.addEventListener("click", function () {
    var src = $("input") || $("inputA") || out;
    var text = src ? (src.value != null && src.value ? src.value : src.textContent) : "";
    if (!text.trim()) { ACUI.toast("There is no text to send yet."); return; }
    ACUI.sendToChecker(text);
  });
  /* bibliography DOCX + text-to-pdf/docx downloads */
  var bibDocx = $("btnBibDocx");
  if (bibDocx) bibDocx.addEventListener("click", function () {
    if (!out.textContent.trim()) { ACUI.toast("Build the bibliography first."); return; }
    var paras = [{ text: "Bibliography", style: "title" }];
    out.textContent.split(/\n\n+/).forEach(function (p) { paras.push({ text: p }); });
    ACUI.download(AC.makeDocx(paras), "bibliography.docx");
  });
  var pdfBtn = $("btnMakePdf"), docxBtn = $("btnMakeDocx");
  if (pdfBtn) pdfBtn.addEventListener("click", function () {
    var text = val("input").trim();
    if (!text) { setError("Add some text first — or press “Try sample”."); return; }
    var lines = text.split(/\n/).map(function (l) { return { text: l, spaceAfter: !l.trim() }; });
    ACUI.download(AC.makePdf(val("title").trim() || "Document", lines), "document.pdf");
  });
  if (docxBtn) docxBtn.addEventListener("click", function () {
    var text = val("input").trim();
    if (!text) { setError("Add some text first — or press “Try sample”."); return; }
    var paras = [{ text: val("title").trim() || "Document", style: "title" }];
    text.split(/\n\s*\n/).forEach(function (p) {
      paras.push({ text: p.replace(/\n/g, " "), rtl: AC.isUrdu(p) });
    });
    ACUI.download(AC.makeDocx(paras), "document.docx");
  });
})();
