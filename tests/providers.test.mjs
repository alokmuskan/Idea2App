import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyIntent, heuristicIntent } from "../lib/intentClassifier.js";
import { runPlanningStep } from "../lib/planningStep.js";
import { completeText, getDefaultProviderId, listProviders, streamText } from "../lib/providers.js";
import { collect, json, stubFetch } from "./helpers.mjs";

const messages = [{ role: "user", content: "a booking app" }];

test("offers only providers with a real key and never lists the key", () => {
  assert.ok(listProviders().every((p) => !p.available));
  process.env.GROQ_API_KEY = "your_key";
  process.env.GEMINI_API_KEY = "secret-value";
  assert.equal(getDefaultProviderId(), "gemini");
  assert.ok(!JSON.stringify(listProviders()).includes("secret-value"));
});

test("planning and classifying use the chosen provider", async () => {
  process.env.OPENAI_API_KEY = "x";
  process.env.GROQ_API_KEY = "x";
  const calls = stubFetch(() => json({ choices: [{ message: { content: "refine" } }] }));
  await runPlanningStep({ provider: "groq", messages });
  assert.equal(await classifyIntent({ provider: "groq", messages }), "refine");
  assert.ok(calls.every((call) => call.url.host === "api.groq.com"));
});

test("a plan comes with a brand, and its tag stays out of the plan", async () => {
  process.env.GROQ_API_KEY = "x";
  const content = '1. Home page\n<brand name="Schedly" symbol="calendar" from="#6a11cb" to="#2575fc" />';
  stubFetch(() => json({ choices: [{ message: { content } }] }));
  const { plan, brand } = await runPlanningStep({ provider: "groq", messages, withBrand: true });
  assert.equal(plan, "<plan>\n1. Home page\n</plan>");
  assert.equal(brand.name, "Schedly");
});

test("falls back to keywords when classifying fails", () => {
  const classify = (content) =>
    heuristicIntent({ messages: [{ role: "user", content }], projectState: { routes: ["/"] } });
  assert.equal(classify("add a prefix field"), "create");
  assert.equal(classify("fix it"), "debug");
});

test("reads Gemini streams, which use CRLF", async () => {
  process.env.GEMINI_API_KEY = "x";
  const event = (text) =>
    `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] })}\r\n\r\n`;
  stubFetch(() => new Response(event("a") + event("b")));
  assert.equal(await collect(streamText({ provider: "gemini", messages })), "ab");
});

test("reports Claude errors that arrive mid-stream", async () => {
  process.env.ANTHROPIC_API_KEY = "x";
  const calls = stubFetch(() => new Response('data: {"type":"error","error":{"message":"overloaded"}}\n\n'));
  await assert.rejects(collect(streamText({ provider: "anthropic", messages })), /overloaded/);
  assert.equal(calls[0].body.max_tokens, 32000);
});

test("sends Groq an output limit big enough for a full app", async () => {
  process.env.GROQ_API_KEY = "x";
  const calls = stubFetch(() => new Response("data: [DONE]\n\n"));
  await collect(streamText({ provider: "groq", messages }));
  await collect(streamText({ provider: "groq", messages, maxTokens: 1024 }));
  assert.deepEqual(calls.map((call) => call.body.max_completion_tokens), [32000, 1024]);
});

const tooLarge = (requested) =>
  json({ error: { message: `Request too large in organization org_x: Limit 8000, Requested ${requested}` } }, 413);

test("a request over Groq's size limit is resent with less room for the answer", async () => {
  process.env.GROQ_API_KEY = "x";
  const calls = stubFetch(({ body }) =>
    body.max_completion_tokens > 6000 ? tooLarge(17171) : new Response("data: [DONE]\n\n")
  );
  await collect(streamText({ provider: "groq", system: "s".repeat(10200), messages: [] }));
  assert.deepEqual(calls.map((call) => call.body.max_completion_tokens), [32000, 5000]);
});

test("explains limits without showing the raw reply", async (t) => {
  t.mock.method(console, "error", () => {});
  process.env.GROQ_API_KEY = "x";
  const calls = stubFetch(() => tooLarge(40000));
  const request = { provider: "groq", system: "s".repeat(100000), messages: [] };
  await assert.rejects(completeText(request), (error) => /too large for your Groq plan/.test(error.message) && !/org_/.test(error.message));
  assert.equal(calls.length, 1, "nothing smaller would fit");
  stubFetch(() => new Response("", { status: 401 }));
  await assert.rejects(completeText(request), /Check GROQ_API_KEY/);
});

test("waits out a short rate limit once", async (t) => {
  t.mock.method(console, "error", () => {});
  process.env.GROQ_API_KEY = "x";
  const limited = () => new Response("", { status: 429, headers: { "retry-after": "0.01" } });
  let calls = 0;
  stubFetch(() => (++calls === 1 ? limited() : json({ choices: [{ message: { content: "ok" } }] })));
  assert.equal(await completeText({ provider: "groq", messages }), "ok");
  const all = stubFetch(limited);
  await assert.rejects(completeText({ provider: "groq", messages }), /limit was reached/);
  assert.equal(all.length, 2);
});
