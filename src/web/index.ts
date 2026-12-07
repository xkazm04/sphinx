// The public web: landing + browser call page, leaderboard, claim, token, ops (commit 0 stub). WP2 replaces it.
import type { AppContext } from "../context.js";
import type { ShellApi, WebHooks } from "../shell/types.js";

export interface WebOptions {
  now?: () => Date;
}

export function attachWeb(_ctx: AppContext, _shell: ShellApi, _opts: WebOptions = {}): WebHooks {
  return { handleHttp: () => false };
}
