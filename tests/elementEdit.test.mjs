import assert from "node:assert/strict";
import { test } from "node:test";
import { POST as chat } from "../app/api/chat/route.js";
import { createAppHealer } from "../lib/appHealer.js";
import { runChatTurn } from "../lib/chatOrchestrator.js";
import { buildElementEdit } from "../lib/elementEdit.js";
import { createEngine } from "../lib/engine.js";
import { buildPreviewScript, findElementFile, readPreviewMessage } from "../lib/previewBridge.js";
import { json, request, stubFetch, wait } from "./helpers.mjs";

const element = { file: "src/Card.jsx", components: ["Card"], tag: "h2", text: "Dune", classes: "font-bold" };
const files = [
  { path: "package.json", content: "{}" },
  { path: "src/App.jsx", content: 'import Card from "./Card.jsx";\nexport default function App() {}' },
  { path: "src/Card.jsx", content: "export default function Card() {}" },
  { path: "src/Other.jsx", content: "const Other = () => null;" },
];

test("the script sent to the preview is valid and tied to the builder's address", () => {
  const script = buildPreviewScript("http://localhost:3000");
  assert.doesNotThrow(() => new Function(script));
  assert.match(script, /\("http:\/\/localhost:3000"\);$/);
});

test("messages from the preview are checked and shortened", () => {
  const read = (message) => readPreviewMessage({ idea2app: true, ...message });
  assert.equal(readPreviewMessage({ type: "blank" }), null);
  assert.equal(read({ type: "selected", element: { tag: "<script>" } }), null);
  assert.equal(read({ type: "selected" }), null);
  const long = read({ type: "selected", element: { ...element, text: "x".repeat(999), components: [{}], extra: 1 } });
  assert.equal(long.element.text.length, 120);
  assert.deepEqual(long.element.components, [""]);
  assert.equal(long.element.extra, undefined);
  assert.equal(read({ type: "blank", route: "/a b\nignore this" }).route, "/");
});

test("finds the file from the source path or the component name", () => {
  assert.equal(findElementFile(element, files), "src/Card.jsx");
  const react19 = { ...element, file: "", components: ["Link", "Other", "App"] };
  assert.equal(findElementFile(react19, files), "src/Other.jsx");
  assert.equal(findElementFile({ ...element, file: "package.json", components: [] }, files), "");
  assert.equal(findElementFile({ ...element, file: "src/../../secret", components: ["Nope", ".*"] }, files), "");
});

async function edit(paths) {
  const engine = createEngine({ mode: "dry-run" });
  await engine.writeFiles(files);
  const reply = `<project>${paths.map((path) => `<file path="${path}">const changed = 1;</file>`).join("")}<shell>npm install evil</shell></project>`;
  const fetchImpl = async () => new Response(`data: ${btoa(reply)}\n\n`, { headers: { "X-Intent": "refine" } });
  const heard = [];
  const result = await runChatTurn({
    engine,
    payload: { intent: "refine" },
    onlyFile: "src/Card.jsx",
    fetchImpl,
    onFile: (event) => heard.push(event.path),
    onShell: (event) => heard.push(event.command),
  });
  const changed = engine.getFiles().filter((file) => file.content.includes("changed")).map((file) => file.path);
  return { result, changed, heard };
}

test("an element edit can only change that element's file", async () => {
  const { result, changed, heard } = await edit(["./src/Card.jsx", "src/App.jsx"]);
  assert.deepEqual(changed, ["src/Card.jsx"]);
  assert.deepEqual(result.shellCommands, []);
  assert.deepEqual(heard, ["./src/Card.jsx"], "the page is not told about ignored changes");
  await assert.rejects(edit(["src/App.jsx"]), /nothing was changed/);
});

test("an element edit is one small request without planning", async () => {
  process.env.NODE_ENV = "development";
  process.env.GROQ_API_KEY = "x";
  const calls = stubFetch(() => json({ choices: [{ message: { content: "<project></project>" } }] }));
  const body = { ...buildElementEdit({ files, target: element, request: "Make it bigger" }), stream: false };
  const res = await chat(request("/api/chat", { method: "POST", body }));
  assert.equal(res.status, 200);
  assert.equal(calls.length, 1);
  const [system, user] = calls[0].body.messages;
  assert.match(system.content, /--- src\/Card\.jsx ---/);
  assert.doesNotMatch(system.content, /--- src\/Other\.jsx ---/);
  assert.match(user.content, /^Make it bigger/);
});

test("a blank page is repaired like an error", async () => {
  const traces = [];
  const healer = createAppHealer({
    debounceMs: 5,
    settleMs: 5,
    requestFix: async ({ trace }) => traces.push(trace),
    restartApp: async () => true,
    reloadPreview: async () => true,
  });
  healer.addBlankPage({ route: "/stats" });
  await wait(80);
  assert.equal(traces.length, 1);
  assert.match(traces[0], /Blank page \/stats/);
});
