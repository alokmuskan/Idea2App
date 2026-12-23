import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { getProject, listProjects, recordDeployment, saveProject } from "../lib/supabase.js";
import { json, stubFetch } from "./helpers.mjs";

const FIELDS = { name: "a", files: [] };

beforeEach(() => {
  process.env.SUPABASE_URL = "https://db.example";
  process.env.SUPABASE_KEY = "sb_secret_x";
});

test("every read and update is limited to the owner", async () => {
  const calls = stubFetch(({ method }) => json(method === "PATCH" ? [{ version: 2 }] : []));
  await listProjects("u1");
  await getProject("u1", "p1");
  await saveProject("u1", "p1", FIELDS, 1);
  assert.equal(calls.length, 3);
  for (const call of calls) assert.equal(call.url.searchParams.get("owner_id"), "eq.u1", call.method);
});

test("a new project belongs to the session user, whatever the data says", async () => {
  const calls = stubFetch(() => new Response(null, { status: 201 }));
  assert.equal(await saveProject("u1", "p1", { ...FIELDS, owner_id: "u2", id: "p2" }, 0), 1);
  assert.equal(calls[0].body.owner_id, "u1");
  assert.equal(calls[0].body.id, "p1");
});

test("reports a conflict instead of overwriting newer work", async () => {
  const calls = stubFetch(({ method }) =>
    method === "PATCH"
      ? json({ code: "PGRST116", details: "The result contains 0 rows", message: "no row" }, 406)
      : json({ code: "23505", message: "duplicate" }, 409)
  );
  assert.equal(await saveProject("u1", "p1", FIELDS, 3), null);
  assert.equal(calls[0].url.searchParams.get("version"), "eq.3");
  assert.equal(await saveProject("u1", "p1", FIELDS, 0), null);
});

test("explains common setup mistakes", async () => {
  for (const [code, message] of [
    ["PGRST205", /tables are missing/],
    ["PGRST204", /out of date/],
    ["42501", /secret key/],
  ]) {
    stubFetch(() => json({ code, message: "raw" }, 400));
    await assert.rejects(listProjects("u1"), message);
  }
});

test("does not record a deploy for someone else's project", async (t) => {
  t.mock.method(console, "error", () => {});
  const calls = stubFetch(() => json([]));
  await recordDeployment({ ownerId: "u2", projectId: "p1", files: [], vercelUrl: "https://x" });
  assert.ok(calls.every((call) => call.method === "GET"));
});
