// Measures the layout of apps that a benchmark run saved. Uses no AI quota.
// node bench/layout.mjs --name baseline
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { describeProblems, groupProblems } from "../lib/layoutCheck.js";
import { launchBrowser, openBuilder, ORIGIN, ROOT, startServer, until } from "./builder.mjs";

const { values: options } = parseArgs({
  options: {
    name: { type: "string", default: "latest" },
    only: { type: "string" },
    "skip-build": { type: "boolean", default: false },
  },
});

const OUT = join(ROOT, "bench/results", options.name);
const APPS = join(OUT, "apps");
if (!existsSync(APPS)) throw new Error(`No saved apps in ${APPS}`);

// Runs in the builder page: the check normally starts after a build, so ask for it directly.
const requestCheck = () =>
  new Promise((resolve) => {
    window.addEventListener("builder:layout-measured", (event) => resolve(event.detail), { once: true });
    window.dispatchEvent(new CustomEvent("builder:measure-layout"));
  });

const only = options.only?.split(",");
const names = readdirSync(APPS)
  .filter((file) => file.startsWith("ideas-"))
  .map((file) => file.slice("ideas-".length, -".json".length))
  .filter((id) => !only || only.includes(id));

const server = await startServer({ skipBuild: options["skip-build"], env: { GROQ_API_KEY: "" } });
const browser = await launchBrowser();
const results = [];
try {
  for (const id of names) {
    const files = JSON.parse(readFileSync(join(APPS, `ideas-${id}.json`), "utf8"));
    if (!files.length) continue;
    const app = await openBuilder(browser, { "builder:files": JSON.stringify(files) });
    let problems = null;
    try {
      await until(async () => (await app.bench()).loads > 0, 180000, "the preview to start");
      const findings = await app.page.evaluate(requestCheck);
      problems = findings && groupProblems(findings, files);
    } catch (error) {
      console.log(`${id}: ${error.message}`);
    }
    await app.context.close();
    results.push({ id, problems: problems?.map(({ kind, width, routes }) => ({ kind, width, routes })) ?? null });
    console.log(`${id}: ${problems ? problems.length : "could not be measured"}`);
    if (problems?.length) console.log(describeProblems(problems).replace(/^/gm, "    "));
  }
} finally {
  await browser.close();
  server.kill();
}
const measured = results.filter((result) => result.problems);
const affected = measured.filter((result) => result.problems.length);
writeFileSync(join(OUT, "layout.json"), `${JSON.stringify(results, null, 2)}\n`);
console.log(`${affected.length} of ${measured.length} apps have layout problems (${ORIGIN})`);
