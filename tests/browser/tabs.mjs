// Only one tab may use the builder, and signing out ends it everywhere.
import { builder, FIRST_LOAD_MS, readFixture, runBrowserTest, wait } from "./setup.mjs";

// Holds back the AI's answer in this tab until release() is called.
async function holdAnswers(page) {
  const held = { calls: 0 };
  const released = new Promise((resolve) => (held.release = resolve));
  await page.route("**/api/chat", async (route) => {
    held.calls += 1;
    const response = await route.fetch();
    await released;
    // The tab may have been closed for this project meanwhile.
    await route.fulfill({ response }).catch(() => {});
  });
  return held;
}

await runBrowserTest({ port: 3414 }, async ({ app, browser, check }) => {
  const context = await browser.newContext({ viewport: { width: 1300, height: 1000 } });
  await context.route("**/api/auth/me", (route) => route.fulfill({ json: { status: "signed-in", user: {}, login: "tester" } }));
  await context.route("**/api/auth/logout", (route) => route.fulfill({ json: { ok: true } }));
  const first = await context.newPage();
  await first.goto(app.url);
  await first.evaluate((files) => {
    localStorage.setItem("builder:files", files);
    localStorage.setItem("builder:projectState", '{"name":"shelfie","routes":["/"]}');
  }, JSON.stringify(readFixture()));

  await first.goto(`${app.url}/builder`);
  await builder(first).preview.getByText("Dune").waitFor({ timeout: FIRST_LOAD_MS });
  await first.reload();
  await first.getByText("Builder chat").waitFor({ timeout: 5000 });
  await builder(first).preview.getByText("Dune").waitFor({ timeout: FIRST_LOAD_MS });
  check("one tab works, also after a reload", true);

  const firstAnswer = await holdAnswers(first);
  await builder(first).send("chart");
  const second = await context.newPage();
  await second.goto(`${app.url}/builder`);
  await second.getByText("open in another tab").waitFor();
  check("a second tab shows a notice", true);
  firstAnswer.release();
  await builder(first).preview.getByText("Refined with clsx").waitFor({ timeout: 60000 });
  await builder(first).idle();
  const saved = (await builder(first).files()).find((file) => file.path === "src/App.jsx").content;
  check("the build in the first tab finishes and is saved", saved.includes("Refined"));

  await second.getByRole("button", { name: "Continue here" }).click();
  await first.getByText("closed in this tab").waitFor();
  await builder(second).preview.getByText("Refined with clsx").waitFor({ timeout: FIRST_LOAD_MS });
  check("continuing in the second tab closes the first and has the latest project", true);

  const secondAnswer = await holdAnswers(second);
  await builder(second).send("break it");
  const landing = await context.newPage();
  await landing.goto(app.url);
  await landing.getByRole("button", { name: /sign out/i }).click();
  await second.getByText("closed in this tab").waitFor();
  check("signing out elsewhere hides the project", (await second.locator('iframe[title="Live preview"]').count()) === 0);
  secondAnswer.release();
  // Long enough for a repair to start, if there were one.
  await wait(9000);
  const left = await landing.evaluate(() =>
    Object.keys(localStorage).filter((key) => key.startsWith("builder:") && key !== "builder:provider")
  );
  check("a build that finishes afterwards leaves nothing behind", left.length === 0, left.join());
  check("and starts no repairs", secondAnswer.calls === 1, `${secondAnswer.calls} AI calls`);
  await landing.goto(`${app.url}/builder`);
  await landing.getByText("Builder chat").waitFor({ timeout: 5000 });
  check("the next person can use the builder at once", (await builder(landing).files()).length === 0);
});
