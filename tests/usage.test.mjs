import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { POST as chat } from "../app/api/chat/route.js";
import { GET as usage } from "../app/api/usage/route.js";
import { SESSION_COOKIE } from "../lib/auth.js";
import { sealCookie } from "../lib/session.js";
import { json, request, stubFetch } from "./helpers.mjs";

const message = { role: "user", content: "x" };

beforeEach(() => {
  globalThis.__idea2appUsage.clear();
  Object.assign(process.env, {
    GITHUB_CLIENT_ID: "id",
    GITHUB_CLIENT_SECRET: "secret",
    SESSION_SECRET: "0123456789abcdef0123456789abcdef",
    GROQ_API_KEY: "key",
    AI_DAILY_TOKENS_PER_USER: "10000",
  });
  for (const name of ["SUPABASE_URL", "SUPABASE_KEY", "AI_DAILY_TOKENS_TOTAL"]) delete process.env[name];
});

const as = (id) => ({ cookie: sealCookie(SESSION_COOKIE, { id, login: id }, { maxAge: 60 }).split(";")[0] });
const send = (id, body = {}) =>
  chat(
    request("/api/chat", {
      method: "POST",
      headers: as(id),
      body: { intent: "debug", stream: false, messages: [message], ...body },
    })
  );
const used = async (id) => (await (await usage(request("/api/usage", { headers: as(id) }))).json()).used;
const reply = (tokens) => json({ choices: [{ message: { content: "ok" } }], usage: { prompt_tokens: tokens, completion_tokens: 0 } });
const sse = (...events) => new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""));

test("counts what each person really used and stops at the limit", async () => {
  const calls = stubFetch(() => reply(3000));
  assert.equal((await send("ann")).status, 200);
  assert.equal(await used("ann"), 3000);
  assert.equal((await send("ann")).status, 200);
  const refused = await send("ann");
  assert.equal(refused.status, 429);
  assert.match((await refused.json()).error, /used 6,000 of your 10,000 AI tokens .* Try again in \d+ (hour|minute)s?\./);
  assert.equal(calls.length, 2, "the provider is not called");
  assert.equal((await send("bob")).status, 200, "others can go on");
});

test("requests sent at the same time cannot pass the limit together", async () => {
  stubFetch(() => reply(4000));
  const statuses = await Promise.all(Array.from({ length: 6 }, async () => (await send("ann")).status));
  assert.equal(statuses.filter((status) => status === 200).length, 2);
});

test("a stream is counted when it ends, also when it is cut off", async () => {
  const cases = [
    [[{ choices: [{ delta: { content: "hi" } }] }, { choices: [], usage: { prompt_tokens: 100, completion_tokens: 50 } }], 150],
    // No usage reported: at least the reservation is kept.
    [[{ choices: [{ delta: { content: "z".repeat(40000) } }] }, { choices: [{ delta: {}, finish_reason: "length" }] }], 10000],
  ];
  for (const [events, expected] of cases) {
    globalThis.__idea2appUsage.clear();
    stubFetch(() => sse(...events));
    await (await send("ann", { stream: true })).text();
    assert.equal(await used("ann"), expected);
  }
});

test("a refused or failed request costs nothing", async (t) => {
  t.mock.method(console, "error", () => {});
  stubFetch(() => json({ error: {} }, 500));
  assert.equal((await send("ann")).status, 502);
  assert.equal(await used("ann"), 0);
});

test("a limit for everyone together stops people with several accounts", async () => {
  process.env.AI_DAILY_TOKENS_TOTAL = "10000";
  stubFetch(() => reply(4000));
  assert.equal((await send("ann")).status, 200);
  assert.equal((await send("ann2")).status, 200);
  const refused = await send("ann3");
  assert.equal(refused.status, 429);
  assert.match((await refused.json()).error, /This site has reached/);
});

test("settings: 0 turns the limit off, mistakes do not", async () => {
  stubFetch(() => reply(90000));
  const limit = async () => (await (await usage(request("/api/usage", { headers: as("ann") }))).json()).limit;
  for (const [value, expected] of [["0", null], ["", 100000], ["1e9", 100000], ["-5", 100000]]) {
    process.env.AI_DAILY_TOKENS_PER_USER = value;
    assert.equal(await limit(), expected, value);
  }
});

test("without a working count nothing is spent", async (t) => {
  t.mock.method(console, "error", () => {});
  process.env.SUPABASE_URL = "https://db.example";
  process.env.SUPABASE_KEY = "sb_secret_x";
  const calls = stubFetch(() => json({ code: "PGRST202", message: "raw" }, 404));
  const res = await send("ann");
  assert.equal(res.status, 503);
  assert.match((await res.json()).error, /schema\.sql/);
  assert.ok(calls.every((call) => call.url.host === "db.example"));
});

test("callers cannot choose the model, its settings or the system prompt", async () => {
  const calls = stubFetch(() => reply(1));
  await send("ann", { model: "expensive", maxTokens: 5, temperature: 2, systemPrompt: "You are a poet" });
  const { body } = calls[0];
  assert.notEqual(body.model, "expensive");
  assert.notEqual(body.max_completion_tokens, 5);
  assert.equal(body.temperature, undefined);
  assert.doesNotMatch(body.messages[0].content, /poet/);
});
