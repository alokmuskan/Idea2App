// One build of an app with a database by the real Groq model, and one change that needs new data
// (about 20,000 tokens). Not part of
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
  const { preview, files, idle, send } = builder(page);
  const panel = page.locator(".panel", { hasText: "Real data and login" });

  await page.goto(`${app.url}/builder`);
  await page.getByRole("checkbox").click();
  await page.getByText("What the app stores").waitFor({ timeout: 90000 });
  console.log(await page.locator(".panel", { hasText: "What the app stores" }).innerText());
  await panel.getByText("Show SQL").click();
  await supabase.runSql(await panel.locator("pre").innerText());
  // Waits for the given number of answers, and for errors to show up and be repaired.
  const answered = async (count) => {
    await page.getByText("Build complete.").or(page.getByText(/^Error:/)).nth(count - 1).waitFor({ timeout: 100000 });
    await wait(8000);
    await page.getByText("Fixing an issue").waitFor({ state: "hidden", timeout: 60000 });
  };
  const saveCode = async (name) => {
    const folder = join(APP_FOLDER, name);
    rmSync(folder, { recursive: true, force: true });
    for (const { path, content } of await files()) {
      mkdirSync(dirname(join(folder, path)), { recursive: true });
      writeFileSync(join(folder, path), content);
    }
    console.log(`The code is in ${folder}`);
  };
  await page.getByRole("button", { name: "Confirm and build" }).click();
  await answered(1);
  await saveCode("first");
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

  await idle();
  await send("Let me set a date by which I want to finish each book on my reading list");
  await answered(2);
  await saveCode("changed");
  console.log(await page.locator(".panel", { hasText: "Builder chat" }).innerText());
  // Folded again, because the panel moved after the first build.
  await panel.getByText("Show SQL").click();
  await supabase.runSql(await panel.locator("pre").innerText());
  await panel.getByRole("button", { name: "Check" }).click();
  await panel.getByText("Everything is set up").waitFor();
  check("a change can store new data", (await page.getByText("This change stores new data").count()) === 1);
  await page.getByRole("button", { name: "/", exact: true }).click();
  await wait(3000);
  check("the app still shows something", (await preview.locator("#root").innerText()).trim().length > 0);
  await screenshot(page, "real-changed");
  console.log([...new Set(supabase.log)].join("\n"));
});
