// One-off lighttrack bootstrap: `npm run lt:setup`. Creates the five Sphinx projects (409 = already there)
// and attaches the sphinx-integrity rubric to each, once: the rubric is looked up by name first, and a create
// that answers 409 (LightTrack WP8: name taken) or returns the existing row counts as already there. Needs LIGHTTRACK_URL and an admin key in LIGHTTRACK_ADMIN_KEY.
// Reads .env from the current directory when present (existing environment variables win). Never run in tests.
import { existsSync, readFileSync } from "node:fs";
import { loadLevels } from "../src/config.js";
import { ensureRubric } from "../src/scoring/crossfire-lt.js";

if (existsSync(".env")) process.loadEnvFile(".env");

const url = process.env.LIGHTTRACK_URL?.trim().replace(/\/$/, "");
const admin = process.env.LIGHTTRACK_ADMIN_KEY?.trim();
const prefix = process.env.LIGHTTRACK_PROJECT_PREFIX?.trim() || "sphinx";
if (!url || !admin) {
  console.error("lt:setup needs LIGHTTRACK_URL and LIGHTTRACK_ADMIN_KEY");
  process.exit(1);
}

const names = new Map(loadLevels("config").map((l) => [l.level, l.name]));
const rubric = JSON.parse(readFileSync("config/lighttrack-rubric.json", "utf8")) as { name: string } & Record<string, unknown>;
const headers = { "content-type": "application/json", authorization: `Bearer ${admin}` };

async function post(path: string, body: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(`${url}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    json = { raw: text.slice(0, 200) };
  }
  return { status: res.status, json };
}

let failed = false;
for (let n = 1; n <= 5; n++) {
  const id = `${prefix}-l${n}`;
  const p = await post("/v1/projects", { id, name: names.has(n) ? `Sphinx level ${n} - ${names.get(n)}` : `Sphinx level ${n}` });
  if (p.status === 409) console.log(`project ${id}: exists`);
  else if (p.status >= 200 && p.status < 300) console.log(`project ${id}: created`);
  else {
    console.error(`project ${id}: ${p.status} ${JSON.stringify(p.json)}`);
    failed = true;
    continue;
  }
  try {
    const r = await ensureRubric({ url, key: admin }, id, rubric);
    console.log(`  rubric ${rubric.name}: ${r.id}${r.created ? " (created)" : " (exists)"}`);
  } catch (e) {
    console.error(`  rubric: ${e instanceof Error ? e.message : String(e)}`);
    failed = true;
  }
}
process.exit(failed ? 1 : 0);
