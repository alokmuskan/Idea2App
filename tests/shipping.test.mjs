import assert from "node:assert/strict";
import { test } from "node:test";
import { deployToVercel, normalizeFilesInput, pushToGitHub, vercelName } from "../lib/shipping.js";
import { json, stubFetch } from "./helpers.mjs";

test("rejects file paths that could escape the project", () => {
  for (const path of ["../x", "a/../../x", "a//b", "a\\b"]) {
    assert.throws(() => normalizeFilesInput([{ path, content: "" }]), /Invalid file path/, path);
  }
  assert.equal(normalizeFilesInput([{ path: "./src/a.js", content: "" }])[0].path, "src/a.js");
});

// description: undefined means the repo does not exist yet.
async function push(description) {
  const calls = stubFetch(({ url, method }) => {
    if (url.pathname === "/user") return json({ login: "me" });
    if (url.pathname === "/user/repos") {
      return description === undefined ? json({ name: "app", owner: { login: "me" } }, 201) : json({}, 422);
    }
    if (url.pathname === "/repos/me/app") return json({ description });
    return method === "PUT" ? json({}) : json({ sha: "old" });
  });
  const run = pushToGitHub({ files: [{ path: "a.js", content: "1" }], token: "t", repoName: "app" });
  const error = await run.then(() => null, (err) => err.message);
  return { error, writes: calls.filter((c) => c.method === "PUT"), created: calls.find((c) => c.url.pathname === "/user/repos").body };
}

test("creates a repo, and later updates it", async () => {
  const first = await push(undefined);
  assert.equal(first.writes.length, 1);
  const second = await push(first.created.description);
  assert.equal(second.writes[0].body.sha, "old");
});

test("never writes to a repo this app did not create", async () => {
  for (const description of [null, "my thesis"]) {
    const { error, writes } = await push(description);
    assert.match(error, /nothing was pushed/);
    assert.equal(writes.length, 0);
  }
});

test("Vercel names never clash between users", () => {
  const ann = vercelName({ id: "github:1", login: "ann" }, "lee-shop");
  const annLee = vercelName({ id: "github:2", login: "ann-lee" }, "shop");
  assert.notEqual(ann, annLee);
});

test("deploys under a prefix and supports page links", async () => {
  const calls = stubFetch(() => json({ url: "x.vercel.app" }));
  await deployToVercel({ files: [], name: "a".repeat(200), token: "t" });
  assert.ok(calls[0].body.name.startsWith("idea2app-") && calls[0].body.name.length <= 100);
  assert.ok(calls[0].body.files.some((f) => f.file === "vercel.json"));
});
