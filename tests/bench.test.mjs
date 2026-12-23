import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { bugs, plantBug } from "../bench/bugs.mjs";
import { ideas } from "../bench/ideas.mjs";
import { buildReport, classify, confidenceRange, median } from "../bench/report.mjs";
import { completeText, streamText } from "../lib/providers.js";
import { readUsage } from "../lib/usageLog.js";
import { collect, stubFetch } from "./helpers.mjs";

const messages = [{ role: "user", content: "private prompt" }];

test("every planted bug changes exactly one place in the fixture", () => {
  const base = "bench/fixture";
  const files = readdirSync(base, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => {
      const path = join(entry.parentPath, entry.name).replaceAll("\\", "/");
      return { path: path.slice(base.length + 1), content: readFileSync(path, "utf8").replaceAll("\r\n", "\n") };
    });
  for (const bug of bugs) {
    const changed = plantBug(files, bug).filter((file, i) => file.content !== files[i].content);
    assert.deepEqual(changed.map((file) => file.path), [bug.file], bug.id);
  }
  assert.equal(new Set(bugs.map((bug) => bug.id)).size, bugs.length);
  assert.equal(new Set(ideas.map((idea) => idea.id)).size, 30);
});

test("outcomes do not flatter the builder", () => {
  const good = [{ route: "/", problem: "" }];
  const bad = [{ route: "/", problem: "blank" }];
  const outcome = (run) => classify({ suite: "ideas", providerFailed: false, fixes: 0, brokeFirst: false, ...run });
  assert.equal(outcome({ pages: good }), "first_try");
  assert.equal(outcome({ pages: good, fixes: 1 }), "healed");
  assert.equal(outcome({ pages: bad, fixes: 3 }), "failed");
  assert.equal(outcome({ pages: [] }), "failed");
  assert.equal(outcome({ pages: [], providerFailed: true }), "provider_error");
  assert.equal(outcome({ pages: good, providerFailed: true }), "first_try");
  assert.equal(outcome({ suite: "bugs", pages: good }), "not_triggered");
});

test("the report counts failures and leaves out refused runs", () => {
  const run = (id, outcome) => ({
    suite: "ideas", id, outcome, fixes: 0, seconds: 10, inputTokens: 1, outputTokens: 2, problem: "a | b",
  });
  const results = [run("a", "first_try"), run("b", "healed"), run("c", "failed"), run("d", "provider_error")];
  const report = buildReport({ startedAt: "2026-12-23T00:00:00Z", models: ["m"], results });
  assert.match(report, /Worked first time \| 1 of 3 \(33%\)/);
  assert.match(report, /after self-healing \| 2 of 3 \(67%\)/);
  assert.match(report, /Not counted: 1/);
  assert.doesNotMatch(report, /Layout check/);
  const checked = { ...run("e", "first_try"), layout: "fixed" };
  assert.match(
    buildReport({ startedAt: "2026-12-23T00:00:00Z", models: [], results: [checked] }),
    /0 clean, 1 fixed automatically, 0 with problems left/
  );
  const [low, high] = confidenceRange(27, 30);
  assert.ok(low > 0.74 && low < 0.75 && high > 0.96 && high < 0.97);
  assert.equal(median([3, 1, 2, 10]), 2.5);
});

test("reads token counts from every provider", () => {
  const cases = [
    { usage: { prompt_tokens: 1, completion_tokens: 2 } },
    { x_groq: { usage: { prompt_tokens: 1, completion_tokens: 2 } } },
    { usage: { input_tokens: 1, output_tokens: 2 } },
    { usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, thoughtsTokenCount: 1 } },
  ];
  for (const payload of cases) assert.deepEqual(readUsage(payload), { input: 1, output: 2 });
  assert.equal(readUsage({ choices: [] }), null);
});

test("logs tokens and refusals, but never prompts or keys", async (t) => {
  t.mock.method(console, "error", () => {});
  const dir = mkdtempSync(join(tmpdir(), "i2a-"));
  try {
    process.env.AI_USAGE_LOG = join(dir, "usage.jsonl");
    process.env.ANTHROPIC_API_KEY = "secret-key";
    process.env.GROQ_API_KEY = "secret-key";
    stubFetch(({ url }) =>
      url.host === "api.groq.com"
        ? new Response("slow down", { status: 429, headers: { "retry-after": "7200" } })
        : new Response(
            'data: {"type":"message_start","message":{"usage":{"input_tokens":5,"output_tokens":1}}}\n\n' +
              'data: {"type":"message_delta","delta":{},"usage":{"output_tokens":9}}\n\n'
          )
    );
    await collect(streamText({ provider: "anthropic", messages }));
    await assert.rejects(completeText({ provider: "groq", messages }), /limit was reached\. Try again in 2 hours/);
    const text = readFileSync(process.env.AI_USAGE_LOG, "utf8");
    const [claude, groq] = text.trim().split("\n").map((line) => JSON.parse(line));
    assert.deepEqual([claude.status, claude.input, claude.output], [200, 5, 9]);
    assert.deepEqual([groq.status, groq.limits], [429, { "retry-after": "7200" }]);
    assert.doesNotMatch(text, /private prompt|secret-key/);
  } finally {
    rmSync(dir, { recursive: true });
  }
});
