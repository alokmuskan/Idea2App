// Version history: records changes, continued answers and repairs, and goes back to a version.
import { builder, FIRST_LOAD_MS, openWithProject, readFixture, runBrowserTest, wait } from "./setup.mjs";

await runBrowserTest({ port: 3413 }, async ({ app, browser, check, screenshot }) => {
  const page = await browser.newPage({ viewport: { width: 1300, height: 1500 } });
  await openWithProject(page, readFixture());
  await page.addInitScript(() => {
    if (window.top !== window) return;
    const watch = () => (window.continued ||= document.body?.innerText.includes("continuing it"));
    new MutationObserver(watch).observe(document, { subtree: true, childList: true, characterData: true });
  });
  const { preview, idle, send, files } = builder(page);
  const version = (label) => page.locator(`p[title="${label}"]`);
  const labels = () => page.locator("p[title]").allInnerTexts();
  const contentOf = async (path) => (await files()).find((file) => file.path === path)?.content;
  // The saved versions, read from the browser's database.
  const latestVersionApp = () =>
    page.evaluate(
      () =>
        new Promise((resolve) => {
          const opening = indexedDB.open("idea2app");
          opening.onsuccess = () => {
            const reading = opening.result.transaction("versions").objectStore("versions").getAll();
            reading.onsuccess = () => {
              opening.result.close();
              resolve(reading.result.at(-1).files.find((file) => file.path === "src/App.jsx").content);
            };
          };
        })
    );

  await page.goto(`${app.url}/builder`);
  await preview.getByText("Dune").waitFor({ timeout: FIRST_LOAD_MS });
  await version("Project as opened").waitFor();
  check("an existing project gets a first version", (await labels()).length === 1);

  await page.getByRole("button", { name: "Select" }).click();
  await preview.locator("h2").first().click();
  await page.getByText("in src/components/BookCard.jsx").waitFor();
  await send("Make the title red");
  await preview.getByText("Edited Dune").waitFor();
  await version("Make the title red").waitFor();
  await idle();
  await page.getByRole("button", { name: "What changed" }).first().click();
  const change = page.locator("li details");
  check("shows only the changed file", /^src\/components\/BookCard.jsx changed \(\+1 -1\)$/.test((await change.innerText()).trim()));
  await change.locator("summary").click();
  check("shows the changed line", /\+ .*text-red-600/.test(await change.innerText()));

  await send("toolong chart");
  await preview.getByText("Refined with clsx").waitFor({ timeout: 60000 });
  await version("toolong chart").waitFor();
  await idle();
  check("says that it continues a cut-off answer", await page.evaluate(() => window.continued));
  check("the new file and package exist", (await contentOf("src/Extra.jsx")) && (await contentOf("package.json")).includes("clsx"));

  await send("break it");
  await preview.getByText("App healed").waitFor({ timeout: 60000 });
  for (let i = 0; i < 30 && !(await latestVersionApp()).includes("App healed"); i += 1) await wait(500);
  check("an automatic repair updates its version", (await latestVersionApp()).includes("App healed") && (await labels()).length === 4);

  await idle();
  const row = page.locator("li", { has: version("Make the title red") });
  await row.getByRole("button", { name: "Restore" }).click();
  await version("Restored: Make the title red").waitFor({ timeout: 60000 });
  await preview.getByText("Edited Dune").waitFor({ timeout: 60000 });
  check("restoring removes later files and packages", !(await contentOf("src/Extra.jsx")) && !(await contentOf("package.json")).includes("clsx"));
  check("and keeps the later versions", (await labels()).length === 5);
  check("the chat says so", (await page.getByText("Went back to the version").count()) === 1);
  const state = await page.evaluate(() => JSON.parse(localStorage.getItem("builder:projectState")));
  check("the routes are back", state.routes.join() === "/,/add,/stats", state.routes.join());
  await screenshot(page, "versions");

  await page.reload();
  await preview.getByText("Edited Dune").waitFor({ timeout: FIRST_LOAD_MS });
  await version("Restored: Make the title red").waitFor();
  check("a refresh keeps the history without adding to it", (await labels()).length === 5);
});
