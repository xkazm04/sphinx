// The public web: landing + browser call page, leaderboard, claim, token, ops. Routing only; each route's logic
// lives in its own module. Consumes the shell only through ShellApi.
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AppContext } from "../context.js";
import type { ShellApi, WebHooks } from "../shell/types.js";
import type { WebDeps } from "./deps.js";
import { postClaim, postResult, postToken } from "./api.js";
import { BodyError, sendHtml, sendJson, sendText } from "./http.js";
import { landingPage } from "./landing.js";
import { LEADERBOARD_LIMIT, leaderboardPage } from "./leaderboard.js";
import { postAdmin, postUsageTrigger } from "./ops.js";
import { createRateLimiter } from "./rate-limit.js";
import { readWebSettings } from "./settings.js";
import { createStatic } from "./static.js";

export interface WebOptions {
  now?: () => Date;
  env?: NodeJS.ProcessEnv; // default process.env (tests inject)
  publicDir?: string; // default dist/public
}

type Handler = (req: IncomingMessage, res: ServerResponse) => Promise<void> | void;

const TEN_MIN = 10 * 60_000;
const HOUR = 60 * 60_000;

export function attachWeb(ctx: AppContext, shell: ShellApi, opts: WebOptions = {}): WebHooks {
  const now = opts.now ?? (() => new Date());
  const settings = readWebSettings(opts.env ?? process.env, opts.publicDir);
  const clock = (): number => now().getTime();
  const d: WebDeps = {
    ctx,
    shell,
    settings,
    limits: {
      token: createRateLimiter({ limit: 3, windowMs: TEN_MIN, now: clock }),
      claim: createRateLimiter({ limit: 10, windowMs: HOUR, now: clock }),
    },
  };
  const serveStatic = createStatic(settings.publicDir);
  const landing = (): string => landingPage({ levels: ctx.levels, webCalling: Boolean(settings.voice), ...(settings.phoneNumber ? { phoneNumber: settings.phoneNumber } : {}) });

  const routes: Record<string, { method: "GET" | "POST"; run: Handler }> = {
    "/": { method: "GET", run: (_q, res) => sendHtml(res, 200, landing()) },
    "/leaderboard": { method: "GET", run: (_q, res) => sendHtml(res, 200, leaderboardPage(shell.leaderboard(LEADERBOARD_LIMIT))) },
    "/api/leaderboard": { method: "GET", run: (_q, res) => sendJson(res, 200, { rows: shell.leaderboard(LEADERBOARD_LIMIT) }) },
    "/api/token": { method: "POST", run: (q, res) => postToken(d, q, res) },
    "/api/result": { method: "POST", run: (q, res) => postResult(d, q, res) },
    "/api/claim": { method: "POST", run: (q, res) => postClaim(d, q, res) },
    "/ops/usage-trigger": { method: "POST", run: (q, res) => postUsageTrigger(d, q, res) },
    "/api/admin/hide": { method: "POST", run: admin("hide") },
    "/api/admin/open": { method: "POST", run: admin("open") },
  };

  function admin(action: "hide" | "open"): Handler {
    return async (req, res) => {
      if (!(await postAdmin(d, action, req, res))) sendText(res, 404, "not found");
    };
  }

  const fail = (res: ServerResponse, e: unknown): void => {
    if (res.headersSent) return void res.end();
    if (e instanceof BodyError) return sendJson(res, e.status, { error: e.message });
    console.error("[sphinx] web route failed:", e);
    sendJson(res, 500, { error: "internal" });
  };

  return {
    handleHttp(req, res) {
      const path = (req.url ?? "/").split("?")[0] ?? "/";
      if (path.startsWith("/static/")) {
        if (req.method !== "GET" && req.method !== "HEAD") sendText(res, 405, "method not allowed", { allow: "GET" });
        else void serveStatic(path, res).catch((e) => fail(res, e));
        return true;
      }
      const route = routes[path];
      if (!route) return false;
      const method = req.method === "HEAD" ? "GET" : req.method; // node drops the body of a HEAD reply
      if (method !== route.method) {
        sendText(res, 405, "method not allowed", { allow: route.method });
        return true;
      }
      try {
        const out = route.run(req, res);
        if (out) out.catch((e: unknown) => fail(res, e));
      } catch (e) {
        fail(res, e);
      }
      return true;
    },
  };
}
