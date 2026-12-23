// Measures how often the builder produces a working app. See bench/README.md.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "playwright-core";
import { bugs, plantBug } from "./bugs.mjs";
import { ideas } from "./ideas.mjs";
import { buildReport, classify, isCounted } from "./report.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const NEXT = join(ROOT, "node_modules/next/dist/bin/next");
const PORT = 3400;
const ORIGIN = `http://localhost:${PORT}`;
const PREVIEW = 'iframe[title="Live preview"]';
const MINUTE = 60000;
const MAX_PASSES = 4;

const { values: options } = parseArgs({
  options: {
    suite: { type: "string", default: "all" },
    limit: { type: "string", default: "1000" },
    name: { type: "string", default: "latest" },
    only: { type: "string" },
    provider: { type: "string" },
    "skip-build": { type: "boolean", default: false },
    headed: { type: "boolean", default: false },
  },
});
if (!/^[\w-]+$/.test(options.name)) throw new Error("--name may only contain letters, digits, - and _");
if (!["all", "ideas", "bugs"].includes(options.suite)) throw new Error("--suite is ideas, bugs or all");
if (!(Number(options.limit) > 0)) throw new Error("--limit must be a positive number");

const OUT = join(ROOT, "bench/results", options.name);
const RESULTS = join(OUT, "results.json");
const USAGE = join(OUT, "usage.jsonl");

const wait = (ms) => new Promise((done) => setTimeout(done, ms));

async function until(check, timeoutMs, what) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await wait(250);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

function readFixture() {
  const base = join(ROOT, "bench/fixture");
  return readdirSync(base, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => {
      const path = join(entry.parentPath, entry.name);
      return {
        path: relative(base, path).replaceAll("\\", "/"),
        content: readFileSync(path, "utf8").replaceAll("\r\n", "\n"),
      };
    });
}

function readUsageLog() {
  if (!existsSync(USAGE)) return [];
  return readFileSync(USAGE, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

async function startServer() {
  if (await fetch(ORIGIN).catch(() => null)) throw new Error(`Port ${PORT} is already in use`);
  if (!options["skip-build"]) {
    console.log("Building the app...");
    const build = spawnSync(process.execPath, [NEXT, "build"], { cwd: ROOT, encoding: "utf8" });
    if (build.status !== 0) throw new Error(`Build failed:\n${build.stdout}\n${build.stderr}`);
  }
  const server = spawn(process.execPath, [NEXT, "start", "-H", "127.0.0.1", "-p", String(PORT)], {
    cwd: ROOT,
    stdio: "ignore",
    env: {
      ...process.env,
      AI_USAGE_LOG: USAGE,
      ALLOW_NO_LOGIN: "1",
      // Empty values override .env.local: test apps must not reach the real database or accounts.
      SUPABASE_URL: "",
      SUPABASE_KEY: "",
      GITHUB_CLIENT_ID: "",
      GITHUB_CLIENT_SECRET: "",
      SESSION_SECRET: "",
      GITHUB_TOKEN: "",
      VERCEL_TOKEN: "",
      APP_ORIGIN: "",
    },
  });
  try {
    await until(() => fetch(ORIGIN).then((res) => res.ok, () => false), MINUTE, "the server");
  } catch (error) {
    server.kill();
    throw error;
  }
  return server;
}

async function launchBrowser() {
  for (const channel of ["chrome", "msedge"]) {
    try {
      return await chromium.launch({ channel, headless: !options.headed });
    } catch (error) {
      if (!/not found|doesn't exist/i.test(error.message)) throw error;
    }
  }
  throw new Error("Install Chrome or Edge to run the benchmark");
}

// Runs in the builder page before its own code: fill in the saved project and record events.
function prepareBuilder(storage) {
  if (window.top !== window) return;
  for (const [key, value] of Object.entries(storage)) {
    if (localStorage.getItem(key) === null) localStorage.setItem(key, value);
  }
  window.bench = { healing: [], installFixes: 0, loads: 0 };
  window.addEventListener("builder:healing", (event) => window.bench.healing.push(event.detail.state));
  window.addEventListener("builder:error", (event) => {
    if (event.detail?.fixed) window.bench.installFixes += 1;
  });
  window.addEventListener("builder:preview-loaded", () => (window.bench.loads += 1));
}

async function openBuilder(browser, storage) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => {
    // Only errors from the generated app count, not from the builder around it.
    if (!/webcontainer-api\.io/.test(error.stack || "")) return;
    if (/ResizeObserver loop/.test(error.message)) return;
    errors.push(error.message);
  });
  if (options.provider) storage["builder:provider"] = options.provider;
  await page.addInitScript(prepareBuilder, storage);
  await page.goto(`${ORIGIN}/builder`);
  return { context, page, errors, bench: () => page.evaluate(() => window.bench) };
}

const isHealing = (bench) => bench.healing.at(-1) === "fixing";
const countFixes = (bench) => bench.healing.filter((state) => state === "fixing").length + bench.installFixes;

// What a person would see wrong on the page that is open now, or "".
async function inspectPreview({ page, errors }, expect) {
  const frame = await page.locator(PREVIEW).elementHandle().then((element) => element?.contentFrame());
  if (!frame) return "The preview is missing";
  const view = await frame
    .evaluate(() => {
      const root = document.querySelector("#root") || document.body;
      const overlay = document.querySelector("vite-error-overlay");
      return {
        overlay: overlay ? overlay.shadowRoot?.querySelector(".message")?.textContent || "Compile error" : "",
        text: root.innerText.trim(),
        hasContent: Boolean(root.querySelector("img, svg, canvas, input, button")),
      };
    })
    .catch((error) => ({ failure: error.message }));
  if (view.failure) return `The page could not be read: ${view.failure}`;
  if (view.overlay) return view.overlay;
  if (errors.length) return errors[0];
  if (!view.text && !view.hasContent) return "The page is blank";
  if (expect && !view.text.includes(expect)) return `The page no longer shows "${expect}"`;
  return "";
}

async function visitPage(app, route, expect) {
  const { page, errors, bench } = app;
  const before = await bench();
  errors.length = 0;
  await page.evaluate(
    (path) => window.dispatchEvent(new CustomEvent("builder:preview-reload", { detail: { route: path } })),
    route
  );
  try {
    await until(async () => (await bench()).loads > before.loads, MINUTE, "the page to load");
  } catch {
    return { route, problem: "The page did not load" };
  }
  // The first load can take most of a minute: Vite prepares large packages after the page has loaded.
  const isEmpty = (problem) => problem.startsWith("The page");
  let problem = await inspectPreview(app, expect);
  for (let i = 0; i < 120 && isEmpty(problem); i += 1) {
    await wait(500);
    problem = await inspectPreview(app, expect);
  }
  // Errors can follow shortly after the content appears.
  await wait(2500);
  problem = await inspectPreview(app, expect);
  if (!problem) return { route, problem };

  // Give self-healing time to notice the problem, then to finish.
  const started = async () => (await bench()).healing.length > before.healing.length;
  if (await until(started, 15000, "self-healing").catch(() => false)) {
    await until(async () => !isHealing(await bench()), 6 * MINUTE, "self-healing to finish");
  }
  return { route, problem };
}

// Opens every page, repeating while self-healing is still changing the app.
async function checkApp(app, expected = {}) {
  let pages = [];
  let brokeFirst = false;
  for (let pass = 1; pass <= MAX_PASSES; pass += 1) {
    await until(async () => !isHealing(await app.bench()), 6 * MINUTE, "self-healing to finish");
    const before = await app.bench();
    const state = await app.page.evaluate(() => JSON.parse(localStorage.getItem("builder:projectState") || "{}"));
    const routes = [...new Set(["/", ...(state.routes || [])])].filter((route) => !/[:*]/.test(route));
    pages = [];
    for (const route of routes) {
      pages.push(await visitPage(app, route, expected.route === route ? expected.expect : ""));
    }
    const after = await app.bench();
    if (pass === 1) brokeFirst = pages.some((page) => page.problem);
    // Nothing more will change: no repair ran in this pass, or the healer gave up.
    if (after.healing.length === before.healing.length || after.healing.at(-1) === "failed") break;
  }
  return { pages, brokeFirst, fixes: countFixes(await app.bench()) };
}

async function buildIdea(browser, idea) {
  const { id, ...brief } = idea;
  const app = await openBuilder(browser, { "builder:brief": JSON.stringify(brief) });
  const { page } = app;
  const confirm = page.getByRole("button", { name: "Confirm and build" });
  await until(
    async () => {
      if (await page.getByText("Planning failed", { exact: true }).count()) throw new Error("Planning failed");
      return (await confirm.count()) && confirm.isEnabled();
    },
    6 * MINUTE,
    "the plan"
  );
  await confirm.click();
  const reply = await until(
    () =>
      page.evaluate(() => {
        const last = JSON.parse(localStorage.getItem("builder:messages") || "[]").at(-1);
        return last?.role === "assistant" ? last.content : "";
      }),
    10 * MINUTE,
    "the build"
  );
  if (reply.startsWith("Error:")) throw new Error(reply);
  return app;
}

async function openBrokenApp(browser, bug) {
  const files = plantBug(readFixture(), bug);
  return openBuilder(browser, {
    "builder:files": JSON.stringify(files),
    "builder:projectState": JSON.stringify({ name: "shelfie", routes: ["/", "/add", "/stats"] }),
  });
}

async function runCase(browser, suite, item) {
  const usageBefore = readUsageLog().length;
  const startedAt = Date.now();
  let app = null;
  let check = { pages: [], fixes: 0, brokeFirst: false };
  let failure = "";
  try {
    app = await (suite === "ideas" ? buildIdea(browser, item) : openBrokenApp(browser, item));
    await until(async () => (await app.bench()).loads > 0, 3 * MINUTE, "the preview to start");
    check = await checkApp(app, item);
  } catch (error) {
    failure = error.message;
    if (app) check.fixes = await app.bench().then(countFixes, () => 0);
  }
  const files = await app?.page.evaluate(() => localStorage.getItem("builder:files") || "[]").catch(() => "");
  if (files) {
    mkdirSync(join(OUT, "apps"), { recursive: true });
    writeFileSync(join(OUT, "apps", `${suite}-${item.id}.json`), files);
  }
  await Promise.all(browser.contexts().map((context) => context.close().catch(() => {})));

  const requests = readUsageLog().slice(usageBefore);
  const sum = (key) => requests.reduce((total, request) => total + request[key], 0);
  const badPage = check.pages.find((page) => page.problem);
  return {
    suite,
    id: item.id,
    outcome: classify({
      ...check,
      suite,
      pages: failure ? [] : check.pages,
      // 413 means the request was too large for the plan. Trying again later would not help,
      // so it counts as the builder's failure.
      providerFailed: requests.some((request) => ![200, 413].includes(request.status)),
    }),
    fixes: check.fixes,
    pages: check.pages.length,
    seconds: Math.round((Date.now() - startedAt) / 1000),
    requests: requests.length,
    inputTokens: sum("input"),
    outputTokens: sum("output"),
    problem: failure || (badPage ? `${badPage.route}: ${badPage.problem}` : ""),
  };
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  const saved = existsSync(RESULTS)
    ? JSON.parse(readFileSync(RESULTS, "utf8"))
    : { startedAt: new Date().toISOString(), models: [], results: [] };

  const only = options.only?.split(",");
  const queue = [
    ...ideas.map((item) => ({ suite: "ideas", item })),
    ...bugs.map((item) => ({ suite: "bugs", item })),
  ]
    .filter(({ suite }) => options.suite === "all" || options.suite === suite)
    .filter(({ item }) => !only || only.includes(item.id))
    // Finished runs are kept; runs the provider refused are tried again.
    .filter(({ suite, item }) => !saved.results.some((r) => r.suite === suite && r.id === item.id && isCounted(r)))
    .slice(0, Number(options.limit));

  const server = await startServer();
  let browser;
  let providerErrors = 0;
  try {
    for (const { suite, item } of queue) {
      if (!browser?.isConnected()) browser = await launchBrowser();
      let result = await runCase(browser, suite, item);
      // A crashed tab is usually this computer running out of memory. A second crash counts.
      if (/crashed|has been closed/.test(result.problem)) {
        console.log(`${suite} ${item.id}: the browser crashed, trying once more`);
        await browser.close().catch(() => {});
        browser = await launchBrowser();
        result = await runCase(browser, suite, item);
      }
      saved.results = saved.results.filter((r) => r.suite !== suite || r.id !== item.id).concat(result);
      saved.models = [...new Set(readUsageLog().map((request) => request.model))];
      writeFileSync(RESULTS, `${JSON.stringify(saved, null, 2)}\n`);
      writeFileSync(join(OUT, "report.md"), buildReport(saved));
      console.log(
        `${suite} ${item.id}: ${result.outcome}, ${result.fixes} fixes, ${result.seconds}s, ` +
          `${result.inputTokens + result.outputTokens} tokens${result.problem ? ` - ${result.problem.slice(0, 200)}` : ""}`
      );
      providerErrors = result.outcome === "provider_error" ? providerErrors + 1 : 0;
      if (providerErrors === 2) {
        console.log("Stopped: the AI provider refused two runs in a row. Run the same command later to continue.");
        break;
      }
    }
  } finally {
    await browser?.close();
    server.kill();
  }
  console.log(`Report: ${join(OUT, "report.md")}`);
}

await main();
