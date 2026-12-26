// Runs the browser tests, two at a time: npm run test:browser, or for some of them:
// npm run test:browser -- database tabs
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const TESTS = ["database", "panel", "versions", "tabs", "usageLimit", "layout", "layoutRules", "design"];
const AT_ONCE = 2;

const chosen = process.argv.slice(2);
const unknown = chosen.filter((name) => !TESTS.includes(name));
if (unknown.length) {
  console.error(`Unknown test: ${unknown.join(", ")}. Choose from: ${TESTS.join(", ")}`);
  process.exit(1);
}

const failed = [];
function run(name) {
  return new Promise((resolve) => {
    const path = fileURLToPath(new URL(`${name}.mjs`, import.meta.url));
    const child = spawn(process.execPath, ["--no-warnings", path]);
    let output = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (data) => (output += data));
    child.on("close", (code) => {
      if (code) failed.push(name);
      console.log(`\n${name}\n${output.trimEnd()}`);
      resolve();
    });
  });
}

const waiting = chosen.length ? chosen : [...TESTS];
await Promise.all(
  Array.from({ length: AT_ONCE }, async () => {
    while (waiting.length) await run(waiting.shift());
  })
);
console.log(failed.length ? `\nFailed: ${failed.join(", ")}` : "\nAll browser tests passed.");
process.exitCode = failed.length ? 1 : 0;
