// One build of an app with a database by the real Groq model (about 10,000 tokens). Not part of
// "npm run test:browser". Every app is different, so it only checks sign-up; look at the rest in
// the screenshots and the saved code.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createFakeSupabase, SUPABASE_KEYS, SUPABASE_URL } from "./fakeSupabase.mjs";
import { builder, OUTPUT, runBrowserTest, wait } from "./setup.mjs";

const BRIEF = {
  problem: "I forget which books I want to read",
  audience: "People who read a lot",
  coreAction: "Save a book to my reading list and write public reviews",
  inspiration: "Goodreads",
};
const APP_FOLDER = join(OUTPUT, "real-app");

await runBrowserTest({ port: 3418, realAi: true }, async ({ app, browser, check, screenshot }) => {
  const supabase = await createFakeSupabase();
  const context = await browser.newContext({ viewport: { width: 1300, height: 1500 } });
  await supabase.connectTo(context);
  const page = await context.newPage();
  await page.addInitScript(
    ([brief, connection]) => {
      if (window.top !== window || localStorage.getItem("builder:brief")) return;
      localStorage.setItem("builder:brief", JSON.stringify(brief));
      // Any plan, so that the only one drafted is the one with a database.
      localStorage.setItem("builder:plan", JSON.stringify("1. Placeholder"));
      localStorage.setItem("builder:backend", JSON.stringify({ appId: crypto.randomUUID(), connection, model: null }));
    },
    [BRIEF, { url: SUPABASE_URL, key: SUPABASE_KEYS[0] }]
  );
  const { preview, files } = builder(page);
  const panel = page.locator(".panel", { hasText: "Real data and login" });

  await page.goto(`${app.url}/builder`);
  await page.getByRole("checkbox").click();
  await page.getByText("What the app stores").waitFor({ timeout: 90000 });
  console.log(await page.locator(".panel", { hasText: "What the app stores" }).innerText());
  await panel.getByText("Show SQL").click();
  await supabase.runSql(await panel.locator("pre").innerText());
  await page.getByRole("button", { name: "Confirm and build" }).click();
  await page.getByText("Build complete.").or(page.getByText(/^Error:/)).first().waitFor({ timeout: 150000 });
  // Time for errors to show up and for a repair to finish.
  await wait(8000);
  await page.getByText("Fixing an issue").waitFor({ state: "hidden", timeout: 60000 });

  rmSync(APP_FOLDER, { recursive: true, force: true });
  for (const { path, content } of await files()) {
    mkdirSync(dirname(join(APP_FOLDER, path)), { recursive: true });
    writeFileSync(join(APP_FOLDER, path), content);
  }
  console.log(`The code is in ${APP_FOLDER}`);
  await screenshot(page, "real-build");

  await page.getByRole("button", { name: "/login", exact: true }).click();
  await preview.locator("input[type=email]").first().waitFor();
  // The login page often opens in login mode, with a switch to sign up.
  await preview.getByRole("button", { name: /sign up|register|create/i }).or(preview.getByRole("link", { name: /sign up|register|create/i })).last().click();
  await preview.locator("input[type=email]").first().fill("ann@example.com");
  for (const input of await preview.locator("input[type=password]").all()) await input.fill("secret1");
  await preview.locator("form button").first().click();
  await wait(3000);
  check("someone can sign up", supabase.users.size === 1);
  await screenshot(page, "real-signed-up");
  console.log([...new Set(supabase.log)].join("\n"));
});
