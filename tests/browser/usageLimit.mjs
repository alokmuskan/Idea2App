// The daily AI limit per signed-in person.
import http from "node:http";
import { sealCookie } from "../../lib/session.js";
import { builder, FIRST_LOAD_MS, openWithProject, readFixture, runBrowserTest, wait } from "./setup.mjs";

// Only for this test, to sign in without GitHub.
process.env.SESSION_SECRET = "0123456789abcdef".repeat(2);
const COOKIE = "i2a_session";
const signIn = (id) => sealCookie(COOKIE, { id, login: id }, { maxAge: 3600 }).split(";")[0];
const env = {
  ALLOW_NO_LOGIN: "",
  GITHUB_CLIENT_ID: "test",
  GITHUB_CLIENT_SECRET: "test",
  SESSION_SECRET: process.env.SESSION_SECRET,
  AI_DAILY_TOKENS_PER_USER: "22000",
};

// Starts a build and disconnects at the first part of the answer.
function disconnectEarly(port, cookie) {
  return new Promise((resolve, reject) => {
    const headers = { host: `localhost:${port}`, "content-type": "application/json", cookie };
    const request = http.request({ host: "127.0.0.1", port, path: "/api/chat", method: "POST", headers }, (response) =>
      response.once("data", () => {
        request.destroy();
        resolve();
      })
    );
    request.on("error", reject);
    request.end(JSON.stringify({ intent: "create", plan: "1. x", messages: [{ role: "user", content: "hi" }] }));
  });
}

await runBrowserTest({ port: 3415, env }, async ({ app, browser, check, screenshot }) => {
  const usedBy = async (id) => (await (await fetch(`${app.url}/api/usage`, { headers: { cookie: signIn(id) } })).json()).used;
  check("starts at zero", (await usedBy("carl")) === 0);
  await disconnectEarly(app.port, signIn("dan"));
  await wait(1500);
  const counted = await usedBy("dan");
  check("leaving in the middle of an answer is still counted", counted >= 4000, String(counted));

  const context = await browser.newContext({ viewport: { width: 1300, height: 1000 } });
  await context.addCookies([{ name: COOKIE, value: signIn("ann").slice(COOKIE.length + 1), url: app.url }]);
  const page = await context.newPage();
  await openWithProject(page, readFixture());
  const { preview, idle, send } = builder(page);
  await page.goto(`${app.url}/builder`);
  await preview.getByText("Dune").waitFor({ timeout: FIRST_LOAD_MS });
  await page.getByText("AI today: 0%").waitFor();
  check("the header shows the usage", true);

  const refusal = page.getByText(/leaves too few/);
  let builds = 0;
  while (builds < 6) {
    await send(`chart ${builds}`);
    await page.getByText("Build complete.").nth(builds).or(refusal).first().waitFor({ timeout: 60000 });
    await idle();
    if (await refusal.count()) break;
    builds += 1;
  }
  const message = (await refusal.count()) ? await refusal.first().innerText() : "never refused";
  check("the chat explains the limit after some builds", builds > 0 && message.includes("Try again in"), `${builds} builds, ${message}`);
  await preview.getByText("Refined with clsx").waitFor();
  check("the app still runs", true);
  check("someone else can still use the AI", (await usedBy("bob")) === 0);
  check("the server reported no errors", !/unhandled|TypeError|ERR_/i.test(app.log), app.log.slice(-300));
  await screenshot(page, "usage-limit");
});
