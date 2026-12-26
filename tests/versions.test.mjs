import assert from "node:assert/strict";
import { test } from "node:test";
import { compareFiles, diffLines, shortenDiff } from "../lib/compareFiles.js";
import { createEngine } from "../lib/engine.js";
import { createVersionHistory, restoredLabel } from "../lib/versionHistory.js";

const file = (path, content) => ({ path, content });

function setup({ failing = false } = {}) {
  const saved = [];
  const project = { id: "p1", files: [] };
  const errors = [];
  const store = {
    list: async (projectId) => saved.filter((version) => version.projectId === projectId),
    add: async (version) => {
      if (failing) throw new Error("full");
      saved.push({ ...version, id: saved.length + 1 });
    },
    put: async (version) => {
      saved[saved.findIndex((other) => other.id === version.id)] = version;
    },
  };
  const create = () => {
    const history = createVersionHistory({
      store,
      getProjectId: () => project.id,
      ensureProjectId: () => (project.id ||= "new"),
      getFiles: () => project.files,
      onChange: ({ error }) => error && errors.push(error.message),
    });
    history.bind();
    return history;
  };
  return { create, project, saved, errors };
}

test("saves one version per change, with its automatic repairs", async () => {
  const { create, project, saved } = setup();
  const history = create();
  await history.open();
  assert.equal(saved.length, 0, "nothing to save yet");

  project.files = [file("a", "1")];
  void history.record("First build");
  project.files = [file("a", "2")];
  void history.amend();
  project.files = [file("a", "3")];
  await history.record("  Make it red  ");
  await history.record("no files changed");
  assert.deepEqual(saved.map((v) => [v.label, v.files[0].content]), [["First build", "2"], ["Make it red", "3"]]);
  assert.equal(history.get(1).files[0].content, "2");
});

test("continues the history after a reload", async () => {
  const { create, project, saved } = setup();
  project.files = [file("a", "1")];
  await create().open();
  await create().open();
  assert.deepEqual(saved.map((v) => v.label), ["Project as opened"]);
  project.files = [file("a", "changed elsewhere")];
  const history = create();
  await history.open();
  assert.equal(history.list().length, 2);
});

test("saves nothing after signing out or opening another project", async () => {
  for (const id of [null, "p2"]) {
    const { create, project, saved, errors } = setup();
    project.files = [file("a", "1")];
    const history = create();
    await history.open();
    project.id = id;
    project.files = [file("a", "2")];
    await history.amend();
    await history.record("late");
    assert.equal(project.id, id, "creates no new id");
    assert.deepEqual(saved.map((v) => [v.projectId, v.files[0].content]), [["p1", "1"]]);
    assert.equal(errors.length, 2);
  }
});

test("a first build does not end up in a project opened while it was running", async () => {
  for (const id of [null, "p2"]) {
    const { create, project, saved, errors } = setup();
    const history = create();
    await history.open();
    project.id = id;
    project.files = [file("a", "1")];
    await history.record("First build");
    assert.equal(saved.length, 0);
    assert.equal(project.id, id);
    assert.equal(errors.length, 1);
  }
});

test("follows a project that continues under a new id", async () => {
  const { create, project, saved } = setup();
  project.files = [file("a", "1")];
  const history = create();
  await history.open();
  project.id = "copy";
  saved[0].projectId = "copy";
  history.moved({ from: "p1", to: "copy" });
  project.files = [file("a", "2")];
  await history.amend();
  assert.deepEqual(saved.map((v) => [v.projectId, v.files[0].content]), [["copy", "2"]]);
});

test("a version that cannot be saved is reported and stops nothing", async () => {
  const { create, project, errors } = setup({ failing: true });
  project.files = [file("a", "1")];
  const history = create();
  await history.record("x");
  assert.deepEqual(errors, ["full"]);
  assert.equal(restoredLabel(restoredLabel("x")), "Restored: x");
});

test("replacing the files removes the others, with their routes and packages", async () => {
  const engine = createEngine({ mode: "dry-run" });
  const app = [file("package.json", "{}"), file("src/App.jsx", '<Route path="/" />')];
  await engine.writeFiles(app);
  const before = engine.getFiles();
  await engine.writeFiles([file("src/pages/Stats.jsx", 'import { Bar } from "recharts"; <Route path="/stats" />')]);
  assert.ok(engine.getProjectState().routes.includes("/stats"));
  await engine.replaceFiles(before);
  assert.deepEqual(engine.getFiles(), before);
  assert.deepEqual(engine.getProjectState().routes, ["/"]);
});

test("compares versions line by line", () => {
  const changes = compareFiles([file("a", "1"), file("b", "x"), file("same", "s")], [file("a", "2"), file("c", "y"), file("same", "s")]);
  assert.deepEqual(changes.map((c) => [c.path, c.status]), [["a", "changed"], ["b", "removed"], ["c", "added"]]);

  const show = (before, after) => diffLines(before, after).map((l) => `${{ same: " ", added: "+", removed: "-" }[l.type]}${l.text}`);
  assert.deepEqual(show("a\nb\nc\nd\n", "a\nX\nc\nY\nd\n"), [" a", "-b", "+X", " c", "+Y", " d"]);
  assert.deepEqual(show("", "a"), ["+a"]);
  assert.deepEqual(show("a\na", "a"), [" a", "-a"]);

  const long = Array.from({ length: 20 }, (_, i) => `line ${i}`);
  const short = shortenDiff(diffLines(long.join("\n"), long.with(10, "new").join("\n")));
  assert.deepEqual(short.map((l) => l.count || l.type), [8, "same", "same", "removed", "added", "same", "same", 7]);
});
