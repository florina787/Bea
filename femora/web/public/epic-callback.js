// See epic-callback.html. Runs before anything else can read the URL; keeps only what the app needs.
(function () {
  var q = new URLSearchParams(window.location.search);
  var out = { at: Date.now() };
  var code = q.get("code"), state = q.get("state"), error = q.get("error");
  if (code) out.code = code.slice(0, 2000);
  if (state) out.state = state.slice(0, 200);
  if (error) out.error = error.slice(0, 60);
  window.history.replaceState(null, "", window.location.pathname);
  try { window.sessionStorage.setItem("femora.epic.callback", JSON.stringify(out)); } catch (e) { /* storage blocked */ }
  window.location.replace(new URL("app/records", document.baseURI).href);
})();
