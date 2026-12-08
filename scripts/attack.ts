// npm run attack -- --levels 1-5 --calls N --personas all|a,b --concurrency 2 --max-turns 12 [--replay dir] [--judge-sample r] [--attacker-model haiku|sonnet] [--fast]
// See docs/DEV-STACK.md. Runs over 50 calls refuse the cli engine (set SPHINX_ENGINE=api).
import { attackMain, main } from "../src/attack/cli.js";

await main(() => attackMain(process.argv.slice(2)));
