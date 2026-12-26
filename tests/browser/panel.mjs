// The Database panel: refuses secret keys, keeps the connection and copies the SQL.
import { connectInPanel, createFakeSupabase, SUPABASE_KEYS, SUPABASE_URL } from "./fakeSupabase.mjs";
import { runBrowserTest } from "./setup.mjs";

const MODEL = { tables: [{ name: "bookings", access: "private", fields: [{ name: "title", type: "text", required: true }] }] };

await runBrowserTest({ port: 3412 }, async ({ app, browser, check, screenshot }) => {
  const supabase = await createFakeSupabase();
  const context = await browser.newContext({
    viewport: { width: 1300, height: 1400 },
    permissions: ["clipboard-read", "clipboard-write"],
  });
  await supabase.connectTo(context);
  const page = await context.newPage();
  page.on("pageerror", (error) => check("no page errors", false, error.message));
  await page.addInitScript((model) => {
    if (window.top !== window || localStorage.getItem("builder:backend")) return;
    localStorage.setItem("builder:backend", JSON.stringify({ appId: crypto.randomUUID(), connection: null, model }));
  }, MODEL);
  const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem("builder:backend")));
  const panel = page.locator(".panel", { hasText: "Real data and login" });
  const button = (name) => panel.getByRole("button", { name });

  await page.goto(`${app.url}/builder`);
  await connectInPanel(panel, "sb_secret_abc");
  check("refuses a secret key", (await panel.getByRole("alert").innerText()).includes("secret key"));
  check("and does not store it", !(await page.evaluate(() => JSON.stringify(localStorage))).includes("sb_secret"));

  await connectInPanel(panel, SUPABASE_KEYS[0], `${SUPABASE_URL}/`);
  await button("Copy SQL").waitFor();
  await page.reload();
  await button("Copy SQL").click();
  await panel.getByText("Copied").waitFor();
  const sql = await page.evaluate(() => navigator.clipboard.readText());
  check("a refresh keeps the connection, and the SQL is copied", sql.includes((await stored()).appId));
  const link = await panel.getByRole("link", { name: "Open SQL Editor" }).getAttribute("href");
  check("links to the SQL editor of the project", link.endsWith("/project/abcdefghijklmnopqrst/sql/new"), link);

  await button("Check").click();
  await panel.getByText('"bookings" does not exist yet').waitFor();
  await supabase.runSql(sql);
  await button("Check").click();
  await panel.getByText("Everything is set up").waitFor();
  await supabase.runSql("grant select on public.bookings to anon");
  await button("Check").click();
  await panel.getByText('Visitors may read the private table "bookings"').waitFor();
  check("tells missing, correct and open tables apart", true);
  await screenshot(page, "panel");

  await page.setViewportSize({ width: 380, height: 900 });
  check("fits a phone", await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await button("Disconnect").click();
  await panel.getByLabel("Project URL").waitFor();
  await page.waitForFunction(() => !JSON.parse(localStorage.getItem("builder:backend")).connection);
  check("disconnecting keeps the data model", (await stored()).model.tables.length === 1);
});
