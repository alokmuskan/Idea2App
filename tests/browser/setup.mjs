// Shared by the browser tests: starts the built app with a simulated AI, and Chrome.
import { spawn } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
export const FIRST_LOAD_MS = 150000;
const TIME_LIMIT_MS = 360000;
// Screenshots and other output, outside the project.
export const OUTPUT = join(tmpdir(), "idea2app-browser-tests");

export const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The sample app from the benchmark, as the builder stores it.
export function readFixture() {
  const base = join(ROOT, "bench", "fixture");
  return readdirSync(base, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => {
      const path = join(entry.parentPath, entry.name);
      return {
        path: path.slice(base.length + 1).replaceAll("\\", "/"),
        content: readFileSync(path, "utf8").replaceAll("\r\n", "\n"),
      };
    });
}

async function startApp({ port, env, realAi }) {
  const settings = {
    ...process.env,
    ALLOW_NO_LOGIN: "1",
    // Empty values keep the ones in .env.local from being used.
    SUPABASE_URL: "",
    SUPABASE_KEY: "",
    GITHUB_CLIENT_ID: "",
    GITHUB_CLIENT_SECRET: "",
    SESSION_SECRET: "",
    APP_ORIGIN: "",
    AI_DAILY_TOKENS_TOTAL: "",
    ...(realAi ? {} : { GROQ_API_KEY: "mock", NODE_OPTIONS: "--require ./tests/browser/mockAi.cjs" }),
    ...env,
  };
  const args = ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", String(port)];
  const server = spawn(process.execPath, args, { cwd: ROOT, env: settings });
  const app = { url: `http://localhost:${port}`, port, log: "", stop: () => server.kill() };
  for (const stream of [server.stdout, server.stderr]) stream.on("data", (data) => (app.log += data));
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (server.exitCode !== null) break;
    if (await fetch(app.url).catch(() => null)) return app;
    await wait(500);
  }
  app.stop();
  throw new Error(`The app did not start. Run "npm run build" first.\n${app.log.slice(-500)}`);
}

/**
 * Runs test({ app, browser, check, screenshot }) and sets the exit code.
 * check(name, passed, detail) prints one line. app is left out when no port is given.
 */
export async function runBrowserTest({ port, env, realAi = false }, test) {
  const started = Date.now();
  const seconds = () => `${Math.round((Date.now() - started) / 1000)}s`;
  let failed = 0;
  const check = (name, passed, detail = "") => {
    if (!passed) failed += 1;
    console.log(seconds(), passed ? "ok  " : "FAIL", name, passed ? "" : detail);
  };
  mkdirSync(OUTPUT, { recursive: true });
  const screenshot = (page, name) => page.screenshot({ path: join(OUTPUT, `${name}.png`), fullPage: true });

  let app;
  let browser;
  const stop = async () => {
    await browser?.close();
    app?.stop();
  };
  const timer = setTimeout(async () => {
    console.log("FAIL took too long");
    await Promise.race([stop(), wait(5000)]);
    process.exit(1);
  }, TIME_LIMIT_MS);
  try {
    if (port) app = await startApp({ port, env, realAi });
    browser = await chromium.launch({ channel: "chrome" });
    await test({ app, browser, check, screenshot });
  } catch (error) {
    check("run", false, error.message.slice(0, 600));
    const page = browser?.contexts().at(-1)?.pages().at(-1);
    if (page) await screenshot(page, `failed-${port}`).catch(() => {});
    console.log(`Screenshots are in ${OUTPUT}`);
  } finally {
    clearTimeout(timer);
    await stop();
  }
  process.exitCode = failed ? 1 : 0;
}

// Actions in the builder that several tests need.
export function builder(page) {
  const sendButton = page.getByRole("button", { name: "Send" });
  return {
    preview: page.frameLocator('iframe[title="Live preview"]'),
    idle: () => sendButton.waitFor({ timeout: 60000 }),
    async send(text) {
      await page.locator("form textarea").fill(text);
      await sendButton.click();
    },
    files: () => page.evaluate(() => JSON.parse(localStorage.getItem("builder:files") || "[]")),
  };
}

// Puts a project into the browser before the builder reads it. Keeps an existing one.
export function openWithProject(page, files, routes = ["/", "/add", "/stats"]) {
  return page.addInitScript(
    ([storedFiles, state]) => {
      if (window.top !== window || localStorage.getItem("builder:files")) return;
      localStorage.setItem("builder:files", storedFiles);
      localStorage.setItem("builder:projectState", state);
    },
    [JSON.stringify(files), JSON.stringify({ name: "shelfie", routes })]
  );
}
