import assert from "node:assert/strict";
import { test } from "node:test";
import { POST } from "../app/api/design/route.js";
import { parseSuggestions } from "../lib/designReview.js";
import { readPreviewMessage } from "../lib/previewBridge.js";
import { estimatePrompt } from "../lib/usageLog.js";
import { json, request, stubFetch } from "./helpers.mjs";

const IMAGE = `data:image/jpeg;base64,${"A".repeat(50000)}`;
const SUGGESTION = { problem: "The title is pale.", change: "Make the title darker." };
const ANSWER = JSON.stringify({ suggestions: [SUGGESTION] });
const review = (body) => POST(request("/api/design", { method: "POST", body }));

test("each provider gets the screenshots in its own form", async () => {
  process.env.ALLOW_NO_LOGIN = "1";
  const cases = {
    groq: ["GROQ_API_KEY", { choices: [{ message: { content: ANSWER } }] }, (body) => body.messages[1].content[1].image_url.url],
    anthropic: ["ANTHROPIC_API_KEY", { content: [{ type: "text", text: ANSWER }] }, (body) => body.messages[0].content[0].source.data],
    gemini: ["GEMINI_API_KEY", { candidates: [{ content: { parts: [{ text: ANSWER }] } }] }, (body) => body.contents[1].parts[0].inlineData.data],
  };
  for (const [provider, [key, answer, readImage]] of Object.entries(cases)) {
    process.env[key] = "x";
    const calls = stubFetch(() => json(answer));
    const response = await review({ provider, images: [IMAGE, IMAGE] });
    assert.deepEqual(await response.json(), { suggestions: [SUGGESTION] }, provider);
    assert.ok(IMAGE.endsWith(readImage(calls[0].body)), provider);
    assert.equal(calls[0].body.reasoning_effort, provider === "groq" ? "low" : undefined);
  }
});

test("only two JPEG images are accepted, and nothing else is sent to the AI", async () => {
  process.env.ALLOW_NO_LOGIN = "1";
  process.env.GROQ_API_KEY = "x";
  const calls = stubFetch(() => json({}));
  for (const images of [undefined, [IMAGE], [IMAGE, "https://example.com/a.jpg"], [IMAGE, "data:image/svg+xml,<svg/>"], [IMAGE, IMAGE, IMAGE]]) {
    assert.equal((await review({ provider: "groq", images })).status, 400);
  }
  assert.equal(calls.length, 0);
  assert.equal(readPreviewMessage({ idea2app: true, type: "drawing", id: 1, image: "javascript:alert(1)" }).image, "");
});

test("an image counts as one, but text that looks like an image counts in full", () => {
  const part = { type: "image_url", image_url: { url: IMAGE } };
  assert.ok(estimatePrompt([{ role: "user", content: [part, part] }]) < 6000);
  assert.ok(estimatePrompt([{ role: "user", content: IMAGE }]) > 12000);
  assert.ok(estimatePrompt([{ role: "user", content: JSON.stringify(part) }]) > 12000);
});

test("reads the review whatever surrounds it", () => {
  assert.deepEqual(parseSuggestions(`<think>{"a":1}</think>\n\`\`\`json\n${ANSWER}\n\`\`\``), [SUGGESTION]);
  assert.deepEqual(parseSuggestions('{"suggestions":[]}'), []);
  assert.equal(parseSuggestions(JSON.stringify({ suggestions: [null, { problem: "x" }, ...Array(9).fill(SUGGESTION)] })).length, 4);
  assert.throws(() => parseSuggestions("Looks great!"), /could not be read/);
});
