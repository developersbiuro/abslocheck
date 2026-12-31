/* AbsloCheck shared app behaviour. Loaded on every page. */
(function () {
  "use strict";
  var CFG = window.ABSLOCHECK_CONFIG || {};
  window.AC_CFG = CFG;

  /* ---- apply one-config site name / domain everywhere ---- */
  function applyConfig() {
    if (CFG.siteName && CFG.siteName !== "AbsloCheck") {
      document.title = document.title.split("AbsloCheck").join(CFG.siteName);
      var walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      var nodes = [];
      while (walker.nextNode()) nodes.push(walker.currentNode);
      nodes.forEach(function (n) {
        if (n.nodeValue.indexOf("AbsloCheck") !== -1)
          n.nodeValue = n.nodeValue.split("AbsloCheck").join(CFG.siteName);
      });
    }
    document.querySelectorAll("[data-site-name]").forEach(function (el) {
      el.textContent = CFG.siteName || "AbsloCheck";
    });
    if (CFG.adsEnabled) document.body.classList.add("ads-on");
  }

  /* ---- theme ---- */
  /* Default is light on first visit (theme-init.js sets it before
     paint, ignoring the device setting). Only a saved toggle choice
     selects dark, and it is remembered on return visits. */
  function initTheme() {
    var saved = null;
    try { saved = localStorage.getItem("ac-theme"); } catch (e) {}
    document.documentElement.setAttribute("data-theme",
      saved === "dark" ? "dark" : "light");
    document.querySelectorAll("[data-theme-toggle]").forEach(function (btn) {
      btn.setAttribute("aria-label", saved === "dark" ?
        "Switch to light mode" : "Switch to dark mode");
      btn.addEventListener("click", function () {
        var dark = document.documentElement.getAttribute("data-theme") === "dark";
        document.documentElement.setAttribute("data-theme", dark ? "light" : "dark");
        try { localStorage.setItem("ac-theme", dark ? "light" : "dark"); } catch (e) {}
        btn.setAttribute("aria-label", dark ? "Switch to dark mode" : "Switch to light mode");
      });
    });
  }

  /* ---- Urdu toggle for main labels ---- */
  var I18N = {
    home: ["Home", "ہوم"], tools: ["All Tools", "تمام ٹولز"],
    how: ["How It Works", "طریقہ کار"], blog: ["Blog", "بلاگ"],
    faq: ["FAQ", "سوالات"], about: ["About", "ہمارے بارے میں"],
    check: ["Check for plagiarism", "سرقہ چیک کریں"],
    clear: ["Clear", "صاف کریں"], sample: ["Try sample text", "نمونہ متن آزمائیں"],
    copy: ["Copy", "کاپی کریں"], download: ["Download", "ڈاؤن لوڈ"],
    run: ["Run", "چلائیں"], result: ["Result", "نتیجہ"],
    web: ["Web Scan", "ویب اسکین"], academic: ["Academic Scan", "تعلیمی اسکین"],
    compare: ["Compare Scan", "موازنہ اسکین"], manual: ["Manual Check", "دستی جانچ"],
    sendChecker: ["Send this text to Plagiarism Checker", "یہ متن سرقہ چیکر کو بھیجیں"],
    freeNote: ["Free. No sign-up.", "مفت۔ سائن اپ نہیں۔"]
  };
  function initLang() {
    var lang = "en";
    try { lang = localStorage.getItem("ac-lang") || "en"; } catch (e) {}
    function apply() {
      document.querySelectorAll("[data-i18n]").forEach(function (el) {
        var pair = I18N[el.getAttribute("data-i18n")];
        if (pair) el.textContent = lang === "ur" ? pair[1] : pair[0];
      });
      document.querySelectorAll("[data-lang-toggle]").forEach(function (b) {
        b.textContent = lang === "ur" ? "English" : "اردو";
        b.setAttribute("aria-label", lang === "ur" ? "Switch labels to English" : "Switch main labels to Urdu");
      });
    }
    document.querySelectorAll("[data-lang-toggle]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        lang = lang === "ur" ? "en" : "ur";
        try { localStorage.setItem("ac-lang", lang); } catch (e) {}
        apply();
      });
    });
    apply();
  }

  /* ---- helpers ---- */
  window.ACUI = {
    toast: function (msg) {
      var t = document.createElement("div");
      t.className = "toast"; t.setAttribute("role", "status"); t.textContent = msg;
      document.body.appendChild(t);
      setTimeout(function () { t.remove(); }, 2600);
    },
    copyText: function (text, okMsg) {
      function done() { window.ACUI.toast(okMsg || "Copied to clipboard."); }
      if (navigator.clipboard && navigator.clipboard.writeText)
        return navigator.clipboard.writeText(text).then(done, function () { fallback(); });
      fallback();
      function fallback() {
        var ta = document.createElement("textarea");
        ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0";
        document.body.appendChild(ta); ta.select();
        try { document.execCommand("copy"); done(); }
        catch (e) { window.ACUI.toast("Copy failed — select the text and copy manually."); }
        ta.remove();
      }
      return Promise.resolve();
    },
    download: function (blob, filename) {
      var url = URL.createObjectURL(blob);
      var a = document.createElement("a");
      a.href = url; a.download = filename;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
    },
    downloadText: function (text, filename) {
      window.ACUI.download(new Blob([text], { type: "text/plain;charset=utf-8" }), filename);
    },
    el: function (tag, cls, text) {
      var e = document.createElement(tag);
      if (cls) e.className = cls;
      if (text != null) e.textContent = text;
      return e;
    },
    sendToChecker: function (text) {
      try { sessionStorage.setItem("ac-handoff", text); } catch (e) {}
      var base = document.body.getAttribute("data-base") || "";
      location.href = base + "index.html#checker";
    },
    loadScript: function (src) {
      return new Promise(function (resolve, reject) {
        if (document.querySelector('script[src="' + src + '"]')) return resolve();
        var s = document.createElement("script");
        s.src = src; s.onload = resolve;
        s.onerror = function () { reject(new Error("Could not load a required library. Check your internet connection and try again.")); };
        document.head.appendChild(s);
      });
    }
  };

  /* ---- file reading (lazy heavy libraries) ---- */
  var LIBS = {
    mammoth: "https://cdnjs.cloudflare.com/ajax/libs/mammoth/1.8.0/mammoth.browser.min.js",
    pdfjs: "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js",
    pdfWorker: "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js",
    tesseract: "https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js"
  };
  window.ACUI.LIBS = LIBS;

  function stripHtml(html) {
    var doc = new DOMParser().parseFromString(html, "text/html");
    doc.querySelectorAll("script,style,noscript,nav,header,footer").forEach(function (n) { n.remove(); });
    return (doc.body ? doc.body.textContent : "").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  }
  function stripRtf(rtf) {
    return rtf
      .replace(/\\par[d]?\b/g, "\n").replace(/\\tab\b/g, "\t")
      .replace(/\\'([0-9a-fA-F]{2})/g, function (_, h) { return String.fromCharCode(parseInt(h, 16)); })
      .replace(/\\u(-?\d+)\??/g, function (_, n) { return String.fromCharCode(parseInt(n, 10) & 0xffff); })
      .replace(/\{\\\*[^}]*\}/g, "").replace(/\\[a-zA-Z]+-?\d* ?/g, "")
      .replace(/[{}]/g, "").replace(/\n{3,}/g, "\n\n").trim();
  }
  /* Returns Promise<{name,text}>; throws Error with friendly message. */
  window.ACUI.readFileText = function (file) {
    var maxMB = (CFG.limits && CFG.limits.maxFileMB) || 10;
    if (file.size > maxMB * 1024 * 1024)
      return Promise.reject(new Error("“" + file.name + "” is larger than the " + maxMB + " MB limit."));
    var ext = (file.name.split(".").pop() || "").toLowerCase();
    if (["txt", "md", "markdown", "text"].indexOf(ext) !== -1)
      return file.text().then(function (t) { return { name: file.name, text: t }; });
    if (ext === "html" || ext === "htm")
      return file.text().then(function (t) { return { name: file.name, text: stripHtml(t) }; });
    if (ext === "rtf")
      return file.text().then(function (t) { return { name: file.name, text: stripRtf(t) }; });
    if (ext === "docx")
      return window.ACUI.loadScript(LIBS.mammoth).then(function () {
        return file.arrayBuffer();
      }).then(function (buf) {
        return window.mammoth.extractRawText({ arrayBuffer: buf });
      }).then(function (r) { return { name: file.name, text: r.value }; })
      .catch(function (e) {
        throw new Error("Could not read this DOCX file. It may be corrupted or password-protected. (" + e.message + ")");
      });
    if (ext === "pdf")
      return window.ACUI.loadScript(LIBS.pdfjs).then(function () {
        window.pdfjsLib.GlobalWorkerOptions.workerSrc = LIBS.pdfWorker;
        return file.arrayBuffer();
      }).then(function (buf) {
        return window.pdfjsLib.getDocument({ data: buf }).promise;
      }).then(function (pdf) {
        var pages = [];
        function next(i) {
          if (i > pdf.numPages) return Promise.resolve(pages.join("\n\n"));
          return pdf.getPage(i).then(function (page) { return page.getTextContent(); })
            .then(function (tc) {
              var line = "", out = [];
              tc.items.forEach(function (item) {
                line += item.str;
                if (item.hasEOL) { out.push(line); line = ""; } else line += " ";
              });
              if (line) out.push(line);
              pages.push(out.join("\n"));
              return next(i + 1);
            });
        }
        return next(1);
      }).then(function (text) {
        if (!text.trim())
          throw new Error("No selectable text found in this PDF. It may be a scanned image — try the Image to Text OCR tool on its pages.");
        return { name: file.name, text: text };
      }).catch(function (e) {
        if (/No selectable/.test(e.message)) throw e;
        throw new Error("Could not read this PDF. It may be corrupted or password-protected. (" + e.message + ")");
      });
    return Promise.reject(new Error("Unsupported file type “." + ext + "”. Supported: TXT, DOCX, PDF, MD, RTF, HTML."));
  };

  /* ---- cookie consent: only when ads/analytics enabled ---- */
  function initCookie() {
    if (!CFG.adsEnabled && !CFG.analyticsEnabled) return;
    var choice = null;
    try { choice = localStorage.getItem("ac-cookie-choice"); } catch (e) {}
    if (choice) return;
    var bar = window.ACUI.el("div", "cookieBar");
    bar.setAttribute("role", "region"); bar.setAttribute("aria-label", "Cookie consent");
    var p = window.ACUI.el("p", null,
      "We use cookies only for ads/analytics you can accept or reject. Checking tools work either way. See the Privacy Policy.");
    var ok = window.ACUI.el("button", "btn small", "Accept");
    var no = window.ACUI.el("button", "btn small ghost", "Reject");
    function pick(v) {
      try { localStorage.setItem("ac-cookie-choice", v); } catch (e) {}
      bar.remove();
    }
    ok.addEventListener("click", function () { pick("accepted"); });
    no.addEventListener("click", function () { pick("rejected"); });
    bar.append(p, ok, no);
    document.body.appendChild(bar);
  }

  /* ---- PWA ---- */
  function initPwa() {
    if (!("serviceWorker" in navigator)) return;
    if (location.protocol !== "https:" && location.hostname !== "localhost" &&
        location.hostname !== "127.0.0.1") return;
    var base = document.body.getAttribute("data-base") || "";
    navigator.serviceWorker.register(base + "sw.js").catch(function () {});
  }

  /* ---- mobile navigation (hamburger injected; no HTML edit needed) ----
     Desktop nav is untouched. Without JS the nav wraps and stays visible;
     the collapsed panel styles only apply once html.js-nav is set here. */
  function initNav() {
    var header = document.querySelector("header.site");
    var bar = header ? header.querySelector(".bar") : null;
    var nav = header ? header.querySelector("nav.main") : null;
    if (!header || !bar || !nav) return;
    if (!nav.id) nav.id = "mainNav";
    var btn = document.createElement("button");
    btn.type = "button";
    btn.className = "navToggle";
    btn.setAttribute("aria-expanded", "false");
    btn.setAttribute("aria-controls", nav.id);
    btn.setAttribute("aria-label", "Open menu");
    var bars = document.createElement("span");
    bars.className = "bars";
    bars.setAttribute("aria-hidden", "true");
    for (var i = 0; i < 3; i++) bars.appendChild(document.createElement("span"));
    var sr = document.createElement("span");
    sr.className = "srOnly";
    sr.textContent = "Menu";
    btn.appendChild(bars);
    btn.appendChild(sr);
    bar.appendChild(btn);
    document.documentElement.classList.add("js-nav");

    function isOpen() { return nav.classList.contains("open"); }
    function setOpen(open) {
      nav.classList.toggle("open", open);
      btn.setAttribute("aria-expanded", open ? "true" : "false");
      btn.setAttribute("aria-label", open ? "Close menu" : "Open menu");
    }
    btn.addEventListener("click", function () { setOpen(!isOpen()); });
    nav.addEventListener("click", function (e) {
      if (e.target.closest && e.target.closest("a")) setOpen(false);
    });
    document.addEventListener("click", function (e) {
      if (isOpen() && !header.contains(e.target)) setOpen(false);
    });
    document.addEventListener("keydown", function (e) {
      if ((e.key === "Escape" || e.key === "Esc") && isOpen()) {
        setOpen(false);
        btn.focus();
      }
    });
    /* Leaving the mobile breakpoint: reset so desktop nav shows normally. */
    if (window.matchMedia) {
      var mq = window.matchMedia("(min-width: 861px)");
      var onChange = function (ev) { if (ev.matches) setOpen(false); };
      if (mq.addEventListener) mq.addEventListener("change", onChange);
      else if (mq.addListener) mq.addListener(onChange);
    }
    /* Subtle shadow once the sticky header is scrolled under content. */
    var ticking = false;
    window.addEventListener("scroll", function () {
      if (ticking) return;
      ticking = true;
      window.requestAnimationFrame(function () {
        header.classList.toggle("scrolled", window.scrollY > 4);
        ticking = false;
      });
    }, { passive: true });
  }

  /* ---- scan mode tabs: keep the chosen tab in view in the mobile
     swipe row. Checker.js owns selection/panels; this only scrolls. ---- */
  function initModeTabs() {
    var tabs = document.querySelector(".modeTabs");
    if (!tabs) return;
    var reduced = window.matchMedia &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    function reveal(btn) {
      if (!btn || tabs.scrollWidth <= tabs.clientWidth + 4) return;
      btn.scrollIntoView({
        behavior: reduced ? "auto" : "smooth",
        block: "nearest", inline: "center"
      });
    }
    tabs.addEventListener("click", function (e) {
      var btn = e.target.closest ? e.target.closest("button") : null;
      if (btn) setTimeout(function () { reveal(btn); }, 0);
    });
    reveal(tabs.querySelector('button[aria-selected="true"]'));
  }

  /* ---- year + handoff buttons ---- */
  function initMisc() {
    document.querySelectorAll("[data-year]").forEach(function (e) {
      e.textContent = new Date().getFullYear();
    });
    document.querySelectorAll("[data-send-checker]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var src = document.querySelector(btn.getAttribute("data-send-checker"));
        var text = src ? (src.value != null ? src.value : src.textContent) : "";
        if (!text.trim()) { window.ACUI.toast("There is no text to send yet."); return; }
        window.ACUI.sendToChecker(text);
      });
    });
  }

  document.addEventListener("DOMContentLoaded", function () {
    applyConfig(); initTheme(); initLang(); initNav(); initModeTabs();
    initCookie(); initMisc(); initPwa();
  });
})();

/* All Tools search filter (kept here so CSP needs no inline scripts) */
document.addEventListener("DOMContentLoaded", function () {
  var input = document.getElementById("toolSearch");
  if (!input) return;
  input.addEventListener("input", function () {
    var q = input.value.toLowerCase().trim();
    var any = false;
    document.querySelectorAll(".toolcard").forEach(function (card) {
      var show = !q || card.textContent.toLowerCase().indexOf(q) !== -1;
      card.style.display = show ? "" : "none";
      if (show) any = true;
    });
    document.querySelectorAll("#toolGroups h2").forEach(function (h) {
      var grid = h.nextElementSibling, visible = false;
      grid.querySelectorAll(".toolcard").forEach(function (c) {
        if (c.style.display !== "none") visible = true;
      });
      h.style.display = visible ? "" : "none";
      grid.style.display = visible ? "" : "none";
    });
    var none = document.getElementById("noTools");
    if (none) none.hidden = any;
  });
});
