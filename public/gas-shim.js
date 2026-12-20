// שכבת תאימות: מחליפה את google.script.run של Apps Script בקריאות fetch ל-/api/rpc.
// כך כל הקוד הקיים ב-index.html ממשיך לעבוד בלי שינוי.
(function () {
  function runner(ok, fail) {
    return new Proxy({}, {
      get: function (_, name) {
        if (name === 'withSuccessHandler') return function (f) { return runner(f, fail); };
        if (name === 'withFailureHandler') return function (f) { return runner(ok, f); };
        if (name === 'withUserObject') return function () { return runner(ok, fail); };
        if (typeof name !== 'string') return undefined;
        return function () {
          var args = Array.prototype.slice.call(arguments);
          fetch('/api/rpc', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ fn: name, args: args })
          }).then(function (r) {
            return r.text().then(function (t) { return { r: r, t: t }; });
          }).then(function (x) {
            var j = null;
            try { j = JSON.parse(x.t); } catch (e) {}
            if (j && j.ok) { try { if (ok) ok(j.r); } catch (e) { console.error(e); } }
            else if (fail) fail(new Error((j && j.e) || ('HTTP ' + x.r.status)));
            else console.error(name, j && j.e);
          }, function (e) { if (fail) fail(e); else console.error(name, e); });
        };
      }
    });
  }
  window.google = { script: { run: runner(null, null) } };
})();
