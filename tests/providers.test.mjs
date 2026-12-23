import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyIntent, heuristicIntent } from "../lib/intentClassifier.js";
import { runPlanningStep } from "../lib/planningStep.js";
import { getDefaultProviderId, listProviders, streamText } from "../lib/providers.js";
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
