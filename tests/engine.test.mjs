import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { runChatTurn } from "../lib/chatOrchestrator.js";
import { createEngine } from "../lib/engine.js";
import { createErrorRecovery } from "../lib/errorRecovery.js";

const dryEngine = () => createEngine({ mode: "dry-run" });
const contentOf = (engine, path) => engine.getFiles().find((f) => f.path === path)?.content;

afterEach(() => delete globalThis.window);

test("keeps the generated Vite config and pins Tailwind 3", async () => {
  const engine = dryEngine();
  await engine.writeFiles([
    { path: "/vite.config.js", content: "export default defineConfig({ a: 1 })" },
    { path: "package.json", content: '{"dependencies":{"vite":"^3","tailwindcss":"^4"}}' },
  ]);
  assert.match(contentOf(engine, "vite.config.js"), /a: 1/);
  const pkg = JSON.parse(contentOf(engine, "package.json"));
  assert.match(pkg.devDependencies.tailwindcss, /^\^3\./);
  assert.equal(pkg.dependencies.vite, undefined);
});

test("installs again only when dependencies change", async () => {
  const engine = dryEngine();
  await engine.writeFiles([{ path: "package.json", content: '{"dependencies":{}}' }]);
  await engine.ensureDependencies();
  assert.ok((await engine.ensureDependencies()).skipped);
  await engine.writeFiles([{ path: "package.json", content: '{"dependencies":{"recharts":"^2"}}' }]);
  assert.ok(!(await engine.ensureDependencies()).skipped);
});

test("a failed command counts as fixed only when it succeeds afterwards", async () => {
  let reported = 0;
  const recovery = createErrorRecovery({ requestFix: async () => ({}), onFixed: () => (reported += 1) });
  recovery.addOutputLine("error x");
  assert.equal((await recovery.tryAutoFix({ verify: async () => false })).fixed, false);
  assert.equal(reported, 0);
  assert.equal((await recovery.tryAutoFix({ verify: async () => true })).fixed, true);
  assert.equal(reported, 1);
});

test("files survive a refresh; full or corrupt storage is handled", async () => {
  const store = new Map();
  let full = false;
  globalThis.window = {
    localStorage: {
      getItem: (key) => store.get(key) ?? null,
      setItem(key, value) {
        if (full && key === "builder:files") throw new Error("quota");
        store.set(key, value);
      },
      removeItem: (key) => store.delete(key),
    },
  };
  const before = dryEngine();
  assert.equal(await before.restoreProject(), false);
  await before.writeFiles([{ path: "package.json", content: '{"name":"x"}' }, { path: "src/A.jsx", content: "<A/>" }]);

  const after = dryEngine();
  assert.equal(await after.restoreProject(), true);
  assert.deepEqual(after.getFiles(), before.getFiles());

  let message = "";
  after.onError((error) => (message = error.message));
  full = true;
  await after.writeFiles([{ path: "z.js", content: "1" }]);
  assert.match(message, /too large/);

  store.set("builder:files", "{bad");
  assert.equal(await dryEngine().restoreProject(), false);
});

const sse = (text) => new Response(text, { headers: { "X-Intent": "create" } });

test("a broken stream is retried once, then the real error is shown", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return calls === 1
      ? sse('event: error\ndata: {"message":"x"}\n\n')
      : Response.json({ error: "down" }, { status: 502 });
  };
  await assert.rejects(runChatTurn({ engine: dryEngine(), payload: {}, fetchImpl }), /down/);
  assert.equal(calls, 2);
});

test("a reply that hit the output limit is not retried", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return sse('event: error\ndata: {"message":"limit","code":"truncated"}\n\n');
  };
  await assert.rejects(runChatTurn({ engine: dryEngine(), payload: {}, fetchImpl }), /limit/);
  assert.equal(calls, 1);
});

test("the logo is added to new apps but not to edits", async () => {
  const reply = `data: ${btoa('<project><file path="index.html"><html><head></head></html></file></project>')}\n\n`;
  const payload = { brand: { name: "Schedly", symbol: "calendar" } };
  for (const [intent, expected] of [["create", true], ["refine", false]]) {
    const engine = dryEngine();
    await runChatTurn({ engine, payload: { ...payload, intent }, fetchImpl: async () => new Response(reply) });
    assert.equal(Boolean(contentOf(engine, "public/logo.svg")), expected, intent);
    assert.equal(/<title>Schedly/.test(contentOf(engine, "index.html")), expected, intent);
  }
});
