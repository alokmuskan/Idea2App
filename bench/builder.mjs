// Starts the real builder and opens it in Chrome or Edge. Shared by the benchmark scripts.
import { spawn, spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const NEXT = join(ROOT, "node_modules/next/dist/bin/next");
const PORT = 3400;
export const ORIGIN = `http://localhost:${PORT}`;
const MINUTE = 60000;

export const wait = (ms) => new Promise((done) => setTimeout(done, ms));

export async function until(check, timeoutMs, what) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await wait(250);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

// env: settings for the server on top of the ones in .env.local.
export async function startServer({ skipBuild = false, env = {} } = {}) {
  if (await fetch(ORIGIN).catch(() => null)) throw new Error(`Port ${PORT} is already in use`);
  if (!skipBuild) {
    console.log("Building the app...");
    const build = spawnSync(process.execPath, [NEXT, "build"], { cwd: ROOT, encoding: "utf8" });
    if (build.status !== 0) throw new Error(`Build failed:\n${build.stdout}\n${build.stderr}`);
  }
  const server = spawn(process.execPath, [NEXT, "start", "-H", "127.0.0.1", "-p", String(PORT)], {
    cwd: ROOT,
    stdio: "ignore",
    env: {
      ...process.env,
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
      ...env,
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

export async function launchBrowser({ headed = false } = {}) {
  for (const channel of ["chrome", "msedge"]) {
    try {
      return await chromium.launch({ channel, headless: !headed });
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
  window.bench = { healing: [], layout: null, installFixes: 0, loads: 0 };
  window.addEventListener("builder:healing", (event) => window.bench.healing.push(event.detail.state));
  window.addEventListener("builder:layout", (event) => (window.bench.layout = event.detail));
  window.addEventListener("builder:error", (event) => {
    if (event.detail?.fixed) window.bench.installFixes += 1;
  });
  window.addEventListener("builder:preview-loaded", () => (window.bench.loads += 1));
}

// storage: localStorage of the builder page, which decides what it opens with.
export async function openBuilder(browser, storage) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => {
    // Only errors from the generated app count, not from the builder around it.
    if (!/webcontainer-api\.io/.test(error.stack || "")) return;
    if (/ResizeObserver loop/.test(error.message)) return;
    errors.push(error.message);
  });
  await page.addInitScript(prepareBuilder, storage);
  await page.goto(`${ORIGIN}/builder`);
  return { context, page, errors, bench: () => page.evaluate(() => window.bench) };
}
