// What every web handler is given: built once by attachWeb.
import type { AppContext } from "../context.js";
import type { ShellApi } from "../shell/types.js";
import type { RateLimiter } from "./rate-limit.js";
import type { WebSettings } from "./settings.js";

export interface WebDeps {
  ctx: AppContext;
  shell: ShellApi;
  settings: WebSettings;
  limits: { token: RateLimiter; claim: RateLimiter };
}
