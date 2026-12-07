// GET /static/call.js: the esbuild bundle of src/web/client/call.ts (`npm run build:client`). Read once, then
// served from memory; a missing bundle is a 404 (re-checked on each request, so a later build is picked up).
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ServerResponse } from "node:http";
import { sendText } from "./http.js";

export const STATIC_FILES: Record<string, { file: string; type: string }> = {
  "/static/call.js": { file: "call.js", type: "text/javascript; charset=utf-8" },
};

export function createStatic(publicDir: string): (path: string, res: ServerResponse) => Promise<void> {
  const cache = new Map<string, Buffer>();
  return async (path, res) => {
    const entry = STATIC_FILES[path];
    if (!entry) return sendText(res, 404, "not found");
    let body = cache.get(entry.file);
    if (!body) {
      try {
        body = await readFile(join(publicDir, entry.file));
        cache.set(entry.file, body);
      } catch {
        return sendText(res, 404, "not found");
      }
    }
    res.writeHead(200, {
      "content-type": entry.type,
      "content-length": String(body.length),
      "cache-control": "public, max-age=300",
      "x-content-type-options": "nosniff",
    });
    res.end(body);
  };
}
