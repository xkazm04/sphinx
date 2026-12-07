// npm run fixtures:export -- --db <path> [--since ISO] [--out data/fixtures]
// One JSON per ended call: {callSid, level, outcome, turns, callerLines}. Personal data: stays under data/.
import { exportMain, main } from "../src/attack/cli.js";

await main(() => exportMain(process.argv.slice(2)));
