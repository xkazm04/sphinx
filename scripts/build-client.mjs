// Bundles the browser call page (src/web/client/call.ts + @twilio/voice-sdk) into dist/public/call.js.
// `npm run build:client`; `npm run build` runs it after tsc. Served by GET /static/call.js.
import { build } from "esbuild";
import { statSync } from "node:fs";

const outfile = "dist/public/call.js";
await build({
  entryPoints: ["src/web/client/call.ts"],
  outfile,
  bundle: true,
  minify: true,
  format: "iife",
  platform: "browser",
  target: ["es2020"],
  legalComments: "none",
  sourcemap: false,
  logLevel: "warning",
});
console.log(`built ${outfile} (${(statSync(outfile).size / 1024).toFixed(1)} KB)`);
