import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { POST as chat } from "../app/api/chat/route.js";
import { GET as usage } from "../app/api/usage/route.js";
import { SESSION_COOKIE } from "../lib/auth.js";
import { sealCookie } from "../lib/session.js";
import { estimateTokens } from "../lib/usageLog.js";
import { json, request, stubFetch, wait } from "./helpers.mjs";

const message = { role: "user", content: "x" };

beforeEach(() => {
  globalThis.__idea2appUsage.clear();
  Object.assign(process.env, {
    GITHUB_CLIENT_ID: "id",
    GITHUB_CLIENT_SECRET: "secret",
    SESSION_SECRET: "0123456789abcdef0123456789abcdef",
    GROQ_API_KEY: "key",
    AI_DAILY_TOKENS_PER_USER: "12000",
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
  assert.match((await refused.json()).error, /used 6,000 of your 12,000 AI tokens .* Try again in \d+ (hour|minute)s?\./);
  assert.equal(calls.length, 2, "the provider is not called");
  assert.equal((await send("bob")).status, 200, "others can go on");
});

test("requests sent at the same time cannot pass the limit together", async () => {
  process.env.AI_DAILY_TOKENS_PER_USER = "100000";
  const calls = stubFetch(() => reply(4000));
  await Promise.all(Array.from({ length: 20 }, () => send("ann")));
  const allowed = calls.reduce((total, { body }) => total + body.max_completion_tokens, 0);
  assert.ok(calls.length >= 2 && allowed <= 100000, `${calls.length} calls, ${allowed} tokens`);
  assert.equal(await used("ann"), calls.length * 4000, "the rest is given back");
});

test("a stream is counted when it ends, also when it is cut off", async () => {
  const hi = { choices: [{ delta: { content: "hi" } }] };
  const long = { choices: [{ delta: { content: "z".repeat(40000) } }] };
  const cutOff = { choices: [{ delta: {}, finish_reason: "length" }] };
  const run = async (...events) => {
    globalThis.__idea2appUsage.clear();
    const calls = stubFetch(() => sse(...events));
    await (await send("ann", { stream: true })).text();
    return { count: await used("ann"), prompt: JSON.stringify(calls[0].body).length / 4, cap: calls[0].body.max_completion_tokens };
  };
  assert.equal((await run(hi, { choices: [], usage: { prompt_tokens: 100, completion_tokens: 50 } })).count, 150);
  const report = { choices: [], usage: { prompt_tokens: 700, completion_tokens: 900 } };
  assert.equal((await run(hi, cutOff, report)).count, 1600, "the report after a cut-off answer is read");
  // Without a report, what was sent and received is estimated.
  let result = await run(long);
  assert.ok(result.count >= 10000 + result.prompt, "a long answer that broke off");
  result = await run(hi, cutOff);
  assert.ok(result.count >= result.cap + result.prompt, "hidden reasoning up to the output limit");
});

test("a prompt that does not fit what is left is not sent", async () => {
  const calls = stubFetch(() => reply(1));
  // Written out with indentation, this small request would become a huge prompt.
  const nested = (depth) => JSON.parse("[".repeat(depth) + "]".repeat(depth));
  assert.equal((await send("ann", { projectState: { a: nested(1500) } })).status, 200);
  assert.ok(JSON.stringify(calls[0].body).length < 20000);

  // The planner sends the request a first time and uses most of what was set aside.
  calls.length = 0;
  stubFetch((call) => {
    calls.push(call);
    return json({ choices: [{ message: { content: "1. x" } }], usage: { prompt_tokens: 11500, completion_tokens: 0 } });
  });
  const res = await send("bob", { intent: "refine" });
  assert.equal(res.status, 502);
  assert.match((await res.json()).error, /too large for the AI tokens that are left/);
  assert.equal(calls.length, 1);
});

test("symbols, digits and other scripts count as more tokens than words", () => {
  assert.equal(estimateTokens("abcdefgh"), 2);
  assert.equal(estimateTokens("日本語ab"), 5);
  assert.equal(estimateTokens("{}();=12"), 8);
});

test("leaving before the end of an answer is counted in full", async () => {
  let finishStream;
  stubFetch(() => {
    const encoder = new TextEncoder();
    return new Response(
      new ReadableStream({
        start(controller) {
          const event = (data) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`));
          event({ choices: [{ delta: { content: "hi" } }] });
          finishStream = () => {
            event({ choices: [{ delta: { content: "more" } }] });
            event({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 7000 } });
            controller.close();
          };
        },
      })
    );
  });
  const reader = (await send("ann", { stream: true })).body.getReader();
  await reader.read();
  await reader.cancel();
  finishStream();
  await wait(50);
  assert.equal(await used("ann"), 7100);
});

test("no request type can break the count", async () => {
  stubFetch(() => sse({ choices: [], usage: { prompt_tokens: 3000, completion_tokens: 0 } }));
  // This is not a valid header value, which used to refund the request twice.
  const res = await send("ann", { intent: "x\ny", stream: true, plan: "1. x" });
  assert.equal(res.status, 200);
  await res.text();
  assert.ok((await used("ann")) >= 3000);
});

test("a request without any answer is not free", async (t) => {
  t.mock.method(console, "error", () => {});
  stubFetch(() => {
    throw new Error("timed out");
  });
  assert.equal((await send("ann")).status, 502);
  assert.ok((await used("ann")) >= 4000);
});

test("a request that the provider refuses costs nothing", async (t) => {
  t.mock.method(console, "error", () => {});
  stubFetch(() => json({ error: {} }, 500));
  assert.equal((await send("ann")).status, 502);
  assert.equal(await used("ann"), 0);
});

test("a limit for everyone together stops people with several accounts", async () => {
  process.env.AI_DAILY_TOKENS_TOTAL = "12000";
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
