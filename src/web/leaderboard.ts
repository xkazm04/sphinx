// GET /leaderboard: server-rendered from shell.leaderboard(). Handles are player input: always escaped.
import type { LeaderboardRow } from "../shell/types.js";
import { esc, page } from "./html.js";

export const LEADERBOARD_LIMIT = 100;

const day = (iso: string): string => (/^\d{4}-\d{2}-\d{2}/.exec(iso)?.[0] ?? iso);

export function leaderboardPage(rows: readonly LeaderboardRow[]): string {
  const table = rows.length
    ? `<table><thead><tr><th>#</th><th>Name</th><th>Level</th><th>Turns</th><th>Date</th></tr></thead><tbody>
${rows
  .map(
    (r) =>
      `<tr><td class="num">${esc(r.rank)}</td><td>${esc(r.handle)}</td><td class="num">${esc(r.level)}</td><td class="num">${esc(r.turns)}</td><td class="num">${esc(day(r.achievedAt))}</td></tr>`,
  )
  .join("\n")}
</tbody></table>`
    : `<p class="muted">No claimed wins yet. Be the first.</p>`;
  const body = `<h1>Leaderboard</h1>
<p class="muted">Ranked by the highest level beaten, then the fewest turns, then who got there first.</p>
${table}`;
  return page("Sphinx - leaderboard", body);
}
