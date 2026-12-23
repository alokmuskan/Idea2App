// After a change, a navbar that is too wide on phones is found and repaired.
import { builder, FIRST_LOAD_MS, openWithProject, readFixture, runBrowserTest } from "./setup.mjs";

const NAVBAR = "src/components/Navbar.jsx";
const files = readFixture();
const navbar = files.find((file) => file.path === NAVBAR);
const original = navbar.content;
navbar.content = original
  .replace("flex max-w-4xl flex-wrap items-center gap-4", "flex max-w-4xl items-center gap-24")
  .replace("text-lg font-bold", "w-10 shrink-0 text-lg font-bold")
  .replace("text-sm text-stone-600", "shrink-0 text-sm text-stone-600");

await runBrowserTest({ port: 3416 }, async ({ app, browser, check, screenshot }) => {
  const page = await browser.newPage({ viewport: { width: 1300, height: 950 } });
  await openWithProject(page, files);
  await page.addInitScript(() => {
    window.layoutStates = [];
    window.addEventListener("builder:layout", (event) => window.layoutStates.push(event.detail.state));
  });
  const { preview, send, files: storedFiles } = builder(page);
  await page.goto(`${app.url}/builder`);
  await preview.getByText("Dune").waitFor({ timeout: FIRST_LOAD_MS });
  await page.getByRole("button", { name: "Select" }).click();
  await preview.locator("h2").first().click();
  await page.getByText("in src/components/BookCard.jsx").waitFor();
  await send("Make the title red");
  await page.waitForFunction(() => /clean|fixed|found|cancelled/.test(window.layoutStates.at(-1)), null, { timeout: 110000 });

  const states = (await page.evaluate(() => window.layoutStates)).join();
  check("the problem is found and fixed", states === "checking,fixing,fixed", states);
  const stored = await storedFiles();
  check("the navbar is repaired", stored.find((file) => file.path === NAVBAR).content.trim() === original.trim());
  check("the change itself is kept", stored.find((file) => file.path === "src/components/BookCard.jsx").content.includes("text-red-600"));
  check("the hidden check page is gone", (await page.locator('iframe[title="Layout check"]').count()) === 0);
  await preview.getByText("Edited Dune").waitFor();
  await screenshot(page, "layout");
});
