// "Check design": real screenshots of the running app, suggestions, and a fix only on request.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { builder, FIRST_LOAD_MS, openWithProject, OUTPUT, readFixture, runBrowserTest } from "./setup.mjs";

// How many different colors a screenshot has, and how dark its darkest part is. An empty page has one color.
const inspect = async (source) => {
  const image = new Image();
  image.src = source;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = image.width;
  canvas.height = image.height;
  const context = canvas.getContext("2d");
  context.drawImage(image, 0, 0);
  const { data } = context.getImageData(0, 0, image.width, image.height);
  const colors = new Set();
  let darkest = 255;
  for (let i = 0; i < data.length; i += 4) {
    colors.add(`${data[i] >> 4},${data[i + 1] >> 4},${data[i + 2] >> 4}`);
    darkest = Math.min(darkest, (data[i] + data[i + 1] + data[i + 2]) / 3);
  }
  return { width: image.width, height: image.height, colors: colors.size, darkest };
};

await runBrowserTest({ port: 3419 }, async ({ app, browser, check, screenshot }) => {
  const page = await browser.newPage({ viewport: { width: 1300, height: 1500 } });
  await openWithProject(page, readFixture());
  const { preview, idle, files } = builder(page);
  const panel = page.locator(".panel", { hasText: "Check design" });
  await page.goto(`${app.url}/builder`);
  await preview.getByText("Dune").waitFor({ timeout: FIRST_LOAD_MS });
  await idle();
  const before = JSON.stringify(await files());

  await panel.getByRole("button", { name: "Check design" }).click();
  await panel.getByText("The title is plain.").waitFor({ timeout: 90000 });
  const sources = await panel.locator("img").evaluateAll((images) => images.map((image) => image.src));
  sources.forEach((source, index) => writeFileSync(join(OUTPUT, `design-${index}.jpg`), Buffer.from(source.split(",")[1], "base64")));
  const [phone, desktop] = await Promise.all(sources.map((source) => page.evaluate(inspect, source)));
  check("the screenshots have phone and desktop size", phone.width === 375 && desktop.width === 1000, JSON.stringify({ phone, desktop }));
  check("and show the page", [phone, desktop].every(({ colors, darkest }) => colors > 8 && darkest < 90), JSON.stringify({ phone, desktop }));
  check("nothing changes without a click", JSON.stringify(await files()) === before);
  check("the hidden page is gone", (await page.locator('iframe[title="Design check"]').count()) === 0);
  await screenshot(page, "design");

  await panel.getByRole("button", { name: "Fix this" }).click();
  await preview.getByText("Refined with clsx").waitFor({ timeout: 60000 });
  check("a suggestion can be sent to the chat", (await page.getByText("Improve the design of the page /: chart").count()) > 0);
  check("and is marked as sent", await panel.getByRole("button", { name: "Sent to chat" }).isDisabled());
});
