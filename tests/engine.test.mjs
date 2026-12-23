import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { runChatTurn } from "../lib/chatOrchestrator.js";
import { createEngine } from "../lib/engine.js";
import { createErrorRecovery } from "../lib/errorRecovery.js";
import { selectFixFiles } from "../lib/fixContext.js";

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

test("adds well-known packages that the code imports, and only those", async () => {
  const engine = dryEngine();
  await engine.writeFiles([
    { path: "package.json", content: '{"dependencies":{"clsx":"^1.0.0"}}' },
    {
      path: "src/App.jsx",
      content: `import { FiPlus } from "react-icons/fi";\nimport { DndContext } from '@dnd-kit/core';\nimport clsx from "clsx";\nimport x from "made-up-package";\nimport "./index.css";\nimport y from "constructor";`,
    },
  ]);
  const deps = () => JSON.parse(contentOf(engine, "package.json")).dependencies;
  assert.ok(deps()["react-icons"] && deps()["@dnd-kit/core"]);
  assert.equal(deps().clsx, "^1.0.0");
  assert.equal(deps()["made-up-package"], undefined);
  assert.equal(Object.hasOwn(deps(), "constructor"), false);

  await engine.ensureDependencies();
  await engine.writeFiles([{ path: "src/B.jsx", content: 'import { v4 } from "uuid";' }]);
  assert.ok(deps().uuid, "also when only a source file changes");
  assert.ok(!(await engine.ensureDependencies()).skipped);
});

test("a fix gets the broken file and its neighbours, not the whole project", () => {
  const file = (path, content = "") => ({ path, content });
  const files = [
    file("package.json"),
    file("src/main.jsx", 'import App from "./App";'),
    file("src/App.jsx", 'import Home from "./pages/Home";\nimport About from "./pages/About.jsx";'),
    file("src/pages/Home.jsx", 'import { books } from "../data";\nimport Card from "../components/Card";'),
    file("src/pages/About.jsx"),
    file("src/data/index.js"),
    file("src/components/Card.jsx"),
    file("src/components/HomeCard.jsx"),
  ];
  const { files: sent, omitted } = selectFixFiles(files, "Error\n File: src/pages/Home.jsx:3:4");
  assert.equal(sent[0].path, "src/pages/Home.jsx");
  assert.deepEqual(omitted, ["src/pages/About.jsx", "src/components/HomeCard.jsx"]);
  assert.equal(selectFixFiles(files, "npm ERR! 404").files.length, files.length);
});

test("adds a missing entry script, and leaves working pages alone", async () => {
  const page = async (body) => {
    const engine = dryEngine();
    const content = `<html><body><div id="root"></div>${body}</body></html>`;
    await engine.writeFiles([{ path: "index.html", content }, { path: "src/main.jsx", content: "" }]);
    return [content, contentOf(engine, "index.html")];
  };
  const [, repaired] = await page("<script>theme()</script>");
  assert.match(repaired, /<script type="module" src="\/src\/main\.jsx"><\/script>\s*<\/body>/);
  for (const tag of ['<script type="module" src="/src/main.jsx"></script>', "<script type='module'>import './src/main.jsx'</script>"]) {
    const [before, after] = await page(tag);
    assert.equal(after, before);
  }
});
