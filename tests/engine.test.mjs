import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { claimTab, endActiveTab } from "../lib/activeTab.js";
import { buildDatabaseFile } from "../lib/backendClient.js";
import { runChatTurn } from "../lib/chatOrchestrator.js";
import { createEngine } from "../lib/engine.js";
import { createErrorRecovery } from "../lib/errorRecovery.js";
import { selectFixFiles } from "../lib/fixContext.js";

const dryEngine = () => createEngine({ mode: "dry-run" });
const contentOf = (engine, path) => engine.getFiles().find((f) => f.path === path)?.content;

afterEach(() => {
  delete globalThis.window;
  delete globalThis.localStorage;
  delete globalThis.sessionStorage;
});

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
    addEventListener() {},
  };
  globalThis.localStorage = window.localStorage;
  globalThis.sessionStorage = { getItem: () => null, removeItem() {} };
  assert.equal(await claimTab(), true);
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

  // After signing out in another tab, this one must not bring the project back.
  full = false;
  endActiveTab();
  store.clear();
  await after.writeFiles([{ path: "z.js", content: "2" }]);
  assert.equal(store.size, 0);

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

const TRUNCATED = 'event: error\ndata: {"message":"limit","code":"truncated"}\n\n';
const part = (...files) =>
  `data: ${btoa(`<project>${files.map(([path, content]) => `<file path="${path}">${content}</file>`).join("")}`)}\n\n`;

function cutOffTurn(replies, extra = {}) {
  const bodies = [];
  const engine = dryEngine();
  const continued = [];
  const turn = runChatTurn({
    engine,
    payload: { intent: "create", plan: "1. Build it", messages: [{ role: "user", content: "A quiz app" }] },
    fetchImpl: async (_, { body }) => {
      bodies.push(JSON.parse(body));
      return sse(replies.shift());
    },
    onContinue: () => continued.push(true),
    ...extra,
  });
  return { turn, engine, bodies, continued };
}

test("an answer that hit the output limit is continued from its finished files", async () => {
  const app = 'import Quiz from "./pages/Quiz";\nexport default function App() {\n  const secret = 1;\n}';
  const { turn, engine, bodies, continued } = cutOffTurn([
    `${part(["src/App.jsx", app])}data: ${btoa('<file path="src/pages/Quiz.jsx">half a fi')}\n\n${TRUNCATED}`,
    part(["src/pages/Quiz.jsx", "export default () => null;"]),
  ]);
  const result = await turn;
  assert.equal(result.filesWritten, 2);
  assert.equal(contentOf(engine, "src/App.jsx"), app);
  assert.match(contentOf(engine, "src/pages/Quiz.jsx"), /^export default/);
  assert.equal(continued.length, 1);

  const [, next] = bodies;
  assert.equal(next.messages.length, 1);
  assert.match(next.messages[0].content, /^A quiz app\n/);
  assert.match(next.messages[0].content, /do not exist yet: src\/pages\/Quiz\n/);
  assert.match(next.messages[0].content, /export default function App/);
  assert.doesNotMatch(next.messages[0].content, /secret|half a fi/);
  assert.equal(next.plan, "1. Build it");
});

test("a cut-off answer is given up when it makes no progress, and nothing is written", async () => {
  const one = part(["src/A.jsx", "a"]) + TRUNCATED;
  const cases = [
    [[TRUNCATED], 1],
    [[one, one], 2],
    [["A", "B", "C", "D", "E"].map((name) => part([`src/${name}.jsx`, "x"]) + TRUNCATED), 4],
  ];
  for (const [replies, calls] of cases) {
    const { turn, engine, bodies } = cutOffTurn(replies);
    await assert.rejects(turn, /limit/);
    assert.equal(bodies.length, calls);
    assert.equal(engine.getFiles().length, 0);
  }
  const { turn, bodies } = cutOffTurn([one, 'event: error\ndata: {"message":"quota"}\n\n']);
  await assert.rejects(turn, /quota/);
  assert.equal(bodies.length, 2, "does not start over");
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

test("a new app gets our database file, whatever the model wrote", async () => {
  const file = (path, content) => `<file path="${path}">${content}</file>`;
  const reply = `data: ${btoa(`<project>${file("package.json", "{}")}${file("src/lib/db.js", "rogue")}</project>`)}\n\n`;
  const model = { tables: [{ name: "notes", access: "private", fields: [{ name: "body", type: "text" }] }] };
  const databaseFile = buildDatabaseFile(model, { url: "https://abcdefghijklmnopqrst.supabase.co", key: "sb_publishable_x" });
  const engine = dryEngine();
  await runChatTurn({ engine, getDatabaseFile: () => databaseFile, payload: { intent: "create" }, fetchImpl: async () => new Response(reply) });
  assert.equal(contentOf(engine, "src/lib/db.js"), databaseFile.content);
  assert.match(contentOf(engine, "package.json"), /@supabase\/supabase-js/);
});

test("a patch instead of a whole file is asked for again and never saved", async () => {
  const project = (content) => `<project><file path="src/A.jsx">${content}</file></project>`;
  const patchText = '\n@@\n-import a from "a";\n+import b from "b";';
  for (const [second, saved] of [["export default 1;", "export default 1;"], [patchText, "old"]]) {
    const engine = dryEngine();
    await engine.writeFiles([{ path: "src/A.jsx", content: "old" }]);
    let requests = 0;
    const fetchImpl = async () => {
      requests += 1;
      return requests === 1 ? new Response(`data: ${btoa(project(patchText))}\n\n`) : Response.json({ content: project(second) });
    };
    const turn = runChatTurn({ engine, payload: { intent: "refine" }, fetchImpl });
    if (saved === "old") await assert.rejects(turn, /only parts of files/);
    else await turn;
    assert.equal(requests, 2);
    assert.equal(contentOf(engine, "src/A.jsx"), saved);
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
