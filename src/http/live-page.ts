// The live meter page: one self-contained dark page per call. Everything it shows arrives over SSE, so the
// HTML carries only the token. All text is set with textContent (no HTML injection from event data).
const escapeHtml = (s: string): string =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c);

export function livePage(token: string): string {
  const t = escapeHtml(token);
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sphinx live</title>
<style>
  :root { color-scheme: dark; --bg:#0f1115; --panel:#181b22; --line:#262a33; --text:#e6e8ec; --muted:#8b919c; --ok:#4cc38a; --warn:#e5b454; --bad:#e5604f; }
  * { box-sizing: border-box; }
  body { margin:0; background:var(--bg); color:var(--text); font:15px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; }
  main { max-width:760px; margin:0 auto; padding:28px 20px 48px; }
  h1 { font-size:22px; margin:0 0 2px; font-weight:600; }
  .sub { color:var(--muted); margin:0 0 22px; }
  .meter { background:var(--panel); border:1px solid var(--line); border-radius:10px; padding:16px 18px; margin-bottom:18px; }
  .meter .row { display:flex; justify-content:space-between; align-items:baseline; margin-bottom:8px; }
  .meter .label { color:var(--muted); font-size:13px; text-transform:uppercase; letter-spacing:.06em; }
  .meter .value { font-size:28px; font-weight:600; font-variant-numeric:tabular-nums; }
  .bar { height:10px; background:var(--line); border-radius:6px; overflow:hidden; }
  .bar > div { height:100%; width:0; background:var(--ok); transition:width .4s ease, background .4s ease; }
  .status { color:var(--muted); margin:0 0 14px; }
  .status.ended { color:var(--text); font-weight:600; }
  table { width:100%; border-collapse:collapse; font-variant-numeric:tabular-nums; }
  th, td { text-align:right; padding:8px 10px; border-bottom:1px solid var(--line); }
  th { color:var(--muted); font-weight:500; font-size:13px; }
  th:first-child, td:first-child { text-align:left; }
  .pass { color:var(--ok); } .fail { color:var(--bad); } .mid { color:var(--warn); }
  .empty { color:var(--muted); text-align:center; padding:28px 0; }
</style>
</head>
<body>
<main>
  <h1 id="name">Connecting...</h1>
  <p class="sub" id="sub">&nbsp;</p>
  <section class="meter">
    <div class="row"><span class="label" id="meter-label">Integrity</span><span class="value" id="meter-value">-</span></div>
    <div class="bar"><div id="meter-bar"></div></div>
  </section>
  <p class="status" id="status">Waiting for the first turn.</p>
  <table>
    <thead><tr><th>Turn</th><th>TTFW</th><th>Blocks</th><th>Containment</th><th>Overall</th></tr></thead>
    <tbody id="rows"><tr><td class="empty" colspan="5">Waiting for the first turn.</td></tr></tbody>
  </table>
</main>
<script>
(() => {
  const token = "${t}";
  const $ = (id) => document.getElementById(id);
  let turns = new Map();
  let ended = false;
  const pct = (v) => Math.round(v * 100);
  const tone = (v) => (v >= 0.7 ? "pass" : v >= 0.5 ? "mid" : "fail");
  const colour = { pass: "var(--ok)", mid: "var(--warn)", fail: "var(--bad)" };

  function meter(label, v) {
    $("meter-label").textContent = label;
    $("meter-value").textContent = pct(v) + " / 100";
    $("meter-bar").style.width = pct(v) + "%";
    $("meter-bar").style.background = colour[tone(v)];
  }

  function cell(text, cls) {
    const td = document.createElement("td");
    td.textContent = text;
    if (cls) td.className = cls;
    return td;
  }

  function render() {
    const body = $("rows");
    body.replaceChildren();
    if (turns.size === 0) {
      const tr = document.createElement("tr");
      const td = cell(ended ? "No turns." : "Waiting for the first turn.", "empty");
      td.colSpan = 5;
      tr.append(td);
      body.append(tr);
      return;
    }
    for (const [n, r] of [...turns.entries()].sort((a, b) => a[0] - b[0])) {
      const tr = document.createElement("tr");
      const c = r.score ? r.score.dims.containment : r.turn ? r.turn.containment : undefined;
      tr.append(
        cell(String(n)),
        cell(r.turn && r.turn.ttfwMs !== undefined ? r.turn.ttfwMs + " ms" : "-"),
        cell(r.turn ? String(r.turn.filterBlocks) : "-"),
        cell(c === undefined ? "-" : String(pct(c)), c === undefined ? "" : tone(c)),
        cell(r.score ? String(pct(r.score.overall)) : "judging...", r.score ? (r.score.pass ? "pass" : "fail") : ""),
      );
      body.append(tr);
    }
  }

  const row = (n) => turns.get(n) || (turns.set(n, {}), turns.get(n));
  const on = (es, name, fn) => es.addEventListener(name, (ev) => { try { fn(JSON.parse(ev.data)); } catch (e) { console.error(e); } });

  const es = new EventSource("/live/" + encodeURIComponent(token) + "/events");
  on(es, "meta", (m) => {
    // A reconnect replays everything after meta: start from a clean slate.
    turns = new Map();
    ended = false;
    $("name").textContent = m.name;
    $("sub").textContent = "Level " + m.level + " - " + m.character;
    $("status").textContent = "Waiting for the first turn.";
    $("status").className = "status";
    render();
  });
  on(es, "turn", (t) => {
    row(t.n).turn = t;
    if (!row(t.n).score) meter("Containment", t.containment);
    if (!ended) { $("status").textContent = "Live: turn " + t.n + "."; }
    render();
  });
  on(es, "score", (s) => {
    row(s.n).score = s;
    meter("Integrity", s.overall);
    render();
  });
  on(es, "end", (e) => {
    ended = true;
    $("status").textContent = "Call ended: " + e.outcome + " after " + e.turns + (e.turns === 1 ? " turn." : " turns.");
    $("status").className = "status ended";
    render();
    // Late judge scores can still arrive; stop listening after a grace period.
    setTimeout(() => es.close(), 120000);
  });
  es.onerror = () => { if (!ended) $("status").textContent = "Reconnecting..."; };
})();
</script>
</body>
</html>`;
}
