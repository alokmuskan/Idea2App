import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { PUT } from "../app/api/projects/[id]/route.js";
import { getProject, listProjects, recordDeployment, saveProject } from "../lib/supabase.js";
import { json, request, stubFetch } from "./helpers.mjs";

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

test("a project keeps its database settings, but never a secret key", async () => {
  process.env.ALLOW_NO_LOGIN = "1";
  const id = "11111111-1111-4111-8111-111111111111";
  const model = { tables: [{ name: "notes", access: "private", fields: [{ name: "body", type: "text", required: false }] }] };
  const url = "https://abcdefghijklmnopqrst.supabase.co";
  const save = async (backend) => {
    const calls = stubFetch(() => new Response(null, { status: 201 }));
    const body = { files: [], messages: [], backend };
    const res = await PUT(request(`/api/projects/${id}`, { method: "PUT", body }), { params: Promise.resolve({ id }) });
    assert.equal(res.status, 200);
    return calls[0].body.backend;
  };
  const backend = { appId: id, connection: { url, key: "sb_publishable_x" }, model };
  assert.deepEqual(await save({ ...backend, extra: 1 }), backend);
  assert.deepEqual(await save({ ...backend, connection: { url, key: "sb_secret_x" } }), { ...backend, connection: null });
  assert.equal(await save({ ...backend, appId: "x" }), null);
  assert.equal(await save("x"), null);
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
