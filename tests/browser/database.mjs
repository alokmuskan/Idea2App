// An app with a real database, from the plan to two people using it.
import { DATABASE_FILE, isDatabaseFile } from "../../lib/backendClient.js";
import { connectInPanel, createFakeSupabase, SUPABASE_KEYS } from "./fakeSupabase.mjs";
import { builder, FIRST_LOAD_MS, runBrowserTest } from "./setup.mjs";

const BRIEF = { problem: "Keep notes", audience: "Me", coreAction: "Write a note", inspiration: "None" };

await runBrowserTest({ port: 3411 }, async ({ app, browser, check, screenshot }) => {
  const supabase = await createFakeSupabase();
  const context = await browser.newContext({ viewport: { width: 1300, height: 1500 } });
  await supabase.connectTo(context);
  const page = await context.newPage();
  page.on("pageerror", (error) => check("no page errors", false, error.message));
  await page.addInitScript((brief) => {
    if (window.top === window) localStorage.setItem("builder:brief", brief);
  }, JSON.stringify(BRIEF));

  const { preview, idle, send, files } = builder(page);
  const panel = page.locator(".panel", { hasText: "Real data and login" });
  const checkButton = panel.getByRole("button", { name: "Check" });
  const option = page.getByRole("checkbox");
  const confirm = page.getByRole("button", { name: "Confirm and build" });
  const contentOf = async (path) => (await files()).find((file) => file.path === path)?.content;
  const hasDatabase = async () =>
    isDatabaseFile(await contentOf(DATABASE_FILE)) && (await contentOf("package.json")).includes("@supabase/supabase-js");

  await page.goto(`${app.url}/builder`);
  await page.getByText("Second mock step").waitFor();
  check("without the option nothing changes", (await confirm.isEnabled()) && (await panel.count()) === 0);

  await option.click();
  await page.getByText("What the app stores").waitFor();
  const text = await page.locator("main").innerText();
  check("the plan shows what is stored", text.includes("notes (only visible to the person who added it): body, due"));
  check("building waits for a connection", await confirm.isDisabled());

  await connectInPanel(panel, "sb_publishable_wrong");
  await checkButton.click();
  await panel.getByText("does not accept this key").waitFor();
  check("a wrong key is noticed", true);
  await panel.getByRole("button", { name: "Disconnect" }).click();
  await connectInPanel(panel, SUPABASE_KEYS[0]);
  await checkButton.click();
  await panel.getByText('"notes" does not exist yet').waitFor();
  check("missing tables are noticed", true);

  // Building before running the SQL, as someone in a hurry would.
  await confirm.click();
  await preview.getByRole("button", { name: "Sign up" }).waitFor({ timeout: FIRST_LOAD_MS });
  await idle();
  check("the app has our database file and its package", await hasDatabase());

  const enter = async (email, button) => {
    await preview.locator("[name=email]").fill(email);
    await preview.locator("[name=password]").fill("secret1");
    await preview.getByRole("button", { name: button }).click();
    await preview.getByText(`Hello ${email}`).waitFor();
  };
  const logOut = () => preview.getByRole("button", { name: "Log out" }).click();
  const shown = (content) => preview.getByText(content).first().waitFor();

  await enter("ann@example.com", "Sign up");
  await shown("Run the setup SQL");
  check("without tables the app says what to do", true);
  await panel.getByText("Show SQL").click();
  await supabase.runSql(await panel.locator("pre").innerText());
  await checkButton.click();
  await panel.getByText("Everything is set up").waitFor();
  check("the check passes after the setup SQL", true);

  await preview.getByRole("button", { name: "Add body" }).click();
  await shown("body of ann@example.com");
  await preview.getByRole("button", { name: "Add title" }).click();
  await shown("title of ann@example.com");
  await logOut();
  await enter("bob@example.com", "Sign up");
  await shown("title of ann@example.com");
  check("others see a public post but not a private note", (await preview.getByText("body of ann").count()) === 0);
  await preview.getByRole("button", { name: "Delete title of ann@example.com" }).click();
  await shown("belongs to someone else");
  check("others cannot delete the post", (await supabase.rows("posts")).length === 1);
  await logOut();
  await enter("ann@example.com", "Log in");
  await shown("body of ann@example.com");
  check("the note is still there after logging in again", true);
  await screenshot(page, "database");

  await send("rogue database");
  await page.getByText("Build complete.").nth(1).waitFor();
  await idle();
  check("the AI cannot change the database file or drop its package", await hasDatabase());

  await send("add tags");
  await page.getByText("This change stores new data: notes.place, tags.").waitFor({ timeout: 60000 });
  await idle();
  await shown("Run the setup SQL");
  await checkButton.click();
  await panel.getByText('"tags" does not exist yet').waitFor();
  await panel.getByText('"notes" lacks some fields').waitFor();
  check("a change with new data says that the SQL must run again", true);
  await supabase.runSql(await panel.locator("pre").innerText());
  await checkButton.click();
  await panel.getByText("Everything is set up").waitFor();
  await preview.getByRole("button", { name: "Add label" }).click();
  await shown("label of ann@example.com");
  await preview.getByRole("button", { name: "Add place" }).click();
  await shown("place of ann@example.com");
  const notes = await supabase.rows("notes");
  check("new data is stored next to the old", notes.length === 2 && notes.some((note) => note.body === "body of ann@example.com" && note.place === null));

  await page.reload();
  await preview.getByText("Hello ann@example.com").waitFor({ timeout: FIRST_LOAD_MS });
  await shown("body of ann@example.com");
  await shown("label of ann@example.com");
  check("a refresh keeps the login and the data", true);

  await panel.getByRole("button", { name: "Disconnect" }).click();
  await connectInPanel(panel, SUPABASE_KEYS[1]);
  await page.waitForFunction((key) => localStorage.getItem("builder:files").includes(key), SUPABASE_KEYS[1]);
  check("another connection reaches the built app", true);
  check("nothing was sent to self-healing", !(await page.locator("main").innerText()).includes("Fixing an issue"));
});
