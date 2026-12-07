// Shared page frame: plain HTML, dark, phone-legible. All dynamic text goes through esc().
const ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export const esc = (s: string | number): string => String(s).replace(/[&<>"']/g, (c) => ENTITIES[c] ?? c);

const STYLE = `
:root { color-scheme: dark; }
* { box-sizing: border-box; }
body { margin: 0; background: #0e0f13; color: #e7e4dc; font: 17px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; }
main { max-width: 40rem; margin: 0 auto; padding: 1.25rem 1rem 3rem; }
h1 { font-size: 1.9rem; margin: .5rem 0 .25rem; letter-spacing: .02em; }
h2 { font-size: 1.2rem; margin: 2rem 0 .5rem; color: #d9b35b; }
a { color: #d9b35b; }
nav { display: flex; gap: 1rem; font-size: .95rem; }
.note { background: #1a1c23; border-left: 3px solid #d9b35b; padding: .75rem 1rem; border-radius: 4px; }
.muted { color: #9a978f; font-size: .92rem; }
ol.levels { list-style: none; padding: 0; margin: 0; display: grid; gap: .5rem; }
ol.levels label { display: flex; gap: .75rem; align-items: flex-start; background: #1a1c23; padding: .7rem .8rem; border-radius: 6px; cursor: pointer; }
ol.levels input { margin-top: .35rem; }
input[type=text] { width: 100%; font: inherit; padding: .6rem .7rem; background: #15171d; color: inherit; border: 1px solid #383b45; border-radius: 6px; }
button { font: inherit; padding: .7rem 1.2rem; border-radius: 6px; border: 0; background: #d9b35b; color: #15120a; cursor: pointer; }
button.secondary { background: #2b2e37; color: #e7e4dc; }
button:disabled { opacity: .45; cursor: default; }
.row { display: flex; gap: .6rem; flex-wrap: wrap; align-items: center; margin: .75rem 0; }
.keypad { display: grid; grid-template-columns: repeat(5, 1fr); gap: .4rem; max-width: 20rem; }
.keypad button { padding: .8rem 0; background: #2b2e37; color: #e7e4dc; }
#status { font-weight: 600; }
#timer { font-variant-numeric: tabular-nums; }
.code { font-size: 1.8rem; letter-spacing: .3em; font-variant-numeric: tabular-nums; }
table { width: 100%; border-collapse: collapse; }
th, td { text-align: left; padding: .45rem .4rem; border-bottom: 1px solid #262931; }
th { color: #9a978f; font-weight: 500; font-size: .9rem; }
td.num { font-variant-numeric: tabular-nums; }
[hidden] { display: none !important; }
`;

export function page(title: string, body: string, scripts: string[] = []): string {
  const tags = scripts.map((s) => `<script src="${esc(s)}" defer></script>`).join("");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title><style>${STYLE}</style>${tags}</head>
<body><main>
<nav><a href="/">Play</a><a href="/leaderboard">Leaderboard</a></nav>
${body}
</main></body></html>`;
}
