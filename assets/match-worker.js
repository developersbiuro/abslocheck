/* Web Worker: heavy sentence/source matching off the main thread. */
importScripts("core.js");
self.onmessage = function (e) {
  var d = e.data;
  if (d.type !== "compare") return;
  try {
    var results = AC.compareSentences(d.sentences, d.sources, d.opts || {},
      function (done, total) {
        self.postMessage({ type: "progress", id: d.id, done: done, total: total });
      });
    self.postMessage({ type: "result", id: d.id, results: results });
  } catch (err) {
    self.postMessage({ type: "error", id: d.id, message: String(err && err.message || err) });
  }
};
