// Runs the generated database file with the real Supabase client; only the network is simulated.
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { buildDatabaseFile, DATABASE_FILE, readConnection } from "../lib/backendClient.js";
import { createEngine } from "../lib/engine.js";
import { json, stubFetch, wait } from "./helpers.mjs";

const URL_ = "https://abcdefghijklmnopqrst.supabase.co";
const CONNECTION = { url: URL_, key: "sb_publishable_test" };
const MODEL = {
  tables: [
    {
      name: "bookings",
      access: "private",
      fields: [
        { name: "title", type: "text", required: true },
        { name: "guests", type: "integer" },
        { name: "day", type: "date" },
        { name: "starts_at", type: "datetime" },
      ],
    },
  ],
};
const jwt = (payload) => `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.sig`;

let count = 0;
async function loadClient() {
  const { content } = buildDatabaseFile(MODEL, CONNECTION);
  const code = content.replace('"@supabase/supabase-js"', JSON.stringify(import.meta.resolve("@supabase/supabase-js")));
  count += 1;
  return import(`data:text/javascript,${encodeURIComponent(`${code}// ${count}`)}`);
}

afterEach(() => {
  delete globalThis.window;
});

test("only a project URL and a public key are accepted", () => {
  assert.deepEqual(readConnection({ url: ` ${URL_}/rest/v1/ `, key: " sb_publishable_a-B_1 " }), { url: URL_, key: "sb_publishable_a-B_1" });
  const anon = jwt({ role: "anon", ref: "abcdefghijklmnopqrst" });
  assert.equal(readConnection({ url: URL_, key: anon }).key, anon);
  for (const [connection, message] of [
    [undefined, /project URL/],
    [{ url: "http://abcdefghijklmnopqrst.supabase.co" }, /project URL/],
    [{ url: "https://abcdefghijklmnopqrst.supabase.co.evil.com" }, /project URL/],
    [{ url: `https://evil.com/${URL_}` }, /project URL/],
    [{ url: URL_ }, /publishable key/],
    [{ url: URL_, key: "sb_secret_abc" }, /secret key/],
    [{ url: URL_, key: jwt({ role: "service_role" }) }, /secret key/],
    [{ url: URL_, key: jwt({ role: "authenticated" }) }, /publishable key/],
    [{ url: URL_, key: "eyJa.b.c" }, /publishable key/],
    [{ url: URL_, key: 'sb_publishable_"); alert(1); ("' }, /publishable key/],
    [{ url: URL_, key: jwt({ role: "anon", ref: "other" }) }, /different Supabase project/],
  ]) {
    assert.throws(() => readConnection(connection), message);
  }
});

test("rows are sent the way the database expects them", async () => {
  const { db } = await loadClient();
  const calls = stubFetch(({ method }) => json(method === "PATCH" ? [{ id: "1" }] : { id: "1" }));
  const row = { id: "1", user_id: "u", created_at: "x", title: "", guests: "", day: new Date(2026, 0, 5, 0, 30), starts_at: "2026-01-05T10:00" };
  await db.bookings.add(row);
  assert.deepEqual(await db.bookings.update("1", row), { id: "1" });
  for (const { body } of calls) {
    assert.deepEqual(body, { title: "", guests: null, day: "2026-01-05", starts_at: new Date(2026, 0, 5, 10).toISOString() });
  }
  assert.match(String(calls[1].url), /\/rest\/v1\/bookings\?id=eq\.1/);
  await assert.rejects(db.bookings.add({ titel: "x" }), /"bookings" has no field "titel"\. It has: title/);
  await assert.rejects(db.bookings.add({ starts_at: "soon" }), /not a valid date/);
  assert.equal(calls.length, 2);
});

test("lists can be filtered and sorted by known fields only", async () => {
  const { db } = await loadClient();
  const calls = stubFetch(() => json([]));
  await db.bookings.list({ where: { title: "a&b", guests: null, user_id: "u" }, orderBy: "day", ascending: true, limit: 5 });
  const params = new URL(String(calls[0].url)).searchParams;
  assert.deepEqual(Object.fromEntries(params), { select: "*", title: "eq.a&b", guests: "is.null", user_id: "eq.u", order: "day.asc", limit: "5" });
  // A page that asks before it knows the user must not get everyone's rows.
  assert.deepEqual(await db.bookings.list({ where: { user_id: undefined } }), []);
  assert.equal(calls.length, 1);
  assert.deepEqual(await db.bookings.list({ where: { id: [] } }), []);
  assert.equal(calls.length, 1);
  await db.bookings.list({ where: { id: ["a", "b"] } });
  assert.equal(new URL(String(calls[1].url)).searchParams.get("id"), "in.(a,b)");
  await assert.rejects(db.bookings.list({ where: { constructor: 1 } }), /no field "constructor"/);
  await assert.rejects(db.bookings.list({ orderBy: "x" }), /no field "x"/);
});

test("errors say what to do", async () => {
  const { db } = await loadClient();
  for (const [code, status, message] of [
    ["PGRST205", 404, /Run the setup SQL/],
    ["42501", 401, /Please log in first/],
    ["23502", 400, /required fields/],
    ["XX000", 400, /original message/],
  ]) {
    stubFetch(() => json({ code, message: "original message" }, status));
    await assert.rejects(db.bookings.add({ title: "a" }), message);
  }
  stubFetch(() => {
    throw new TypeError("Failed to fetch");
  });
  await assert.rejects(db.bookings.add({ title: "a" }), /could not be reached/);
  // Nothing matched: the access rules hide other people's rows.
  stubFetch(() => json([]));
  await assert.rejects(db.bookings.update("1", { title: "a" }), /belongs to someone else/);
  await assert.rejects(db.bookings.remove("1"), /belongs to someone else/);
  assert.equal(await db.bookings.get("1"), null);
});

test("sign up, log in and log out, reporting each change once", async () => {
  globalThis.window = { location: { origin: "https://app.example" } };
  const user = { id: "u1", email: "a@b.c" };
  const session = { access_token: jwt({ sub: "u1", exp: 4e9 }), refresh_token: "r", expires_in: 3600, token_type: "bearer", user };
  const calls = stubFetch(({ url }) => {
    if (String(url).includes("/signup")) return json(user);
    if (String(url).includes("/token")) return json(session);
    if (String(url).includes("/logout")) return new Response(null, { status: 204 });
    return json([]);
  });
  const { db, logIn, logOut, onUserChange, signUp } = await loadClient();
  const seen = [];
  const stop = onUserChange((next) => seen.push(next?.id ?? null));
  await wait(20);
  assert.deepEqual(seen, [null]);

  assert.equal((await signUp("a@b.c", "secret1")).needsConfirmation, true);
  assert.equal((await logIn("a@b.c", "secret1")).user.id, "u1");
  await logIn("a@b.c", "secret1");
  await wait(20);
  assert.deepEqual(seen, [null, "u1"]);
  await db.bookings.list();
  assert.equal(calls.at(-1).headers.get("authorization"), `Bearer ${session.access_token}`);

  await logOut();
  await wait(20);
  assert.deepEqual(seen, [null, "u1", null]);
  stop();

  stubFetch(() => json({ code: "invalid_credentials", message: "Invalid login credentials" }, 400));
  await assert.rejects(logIn("a@b.c", "x"), /Invalid login credentials/);
});

test("the AI cannot change the database file, but restoring a version can", async () => {
  const engine = createEngine({ mode: "dry-run" });
  const content = (path) => engine.getFiles().find((file) => file.path === path)?.content;
  // Without a database, an app may have its own file with this name.
  await engine.writeFiles([{ path: "package.json", content: "{}" }, { path: DATABASE_FILE, content: "own" }]);
  await engine.writeFiles([{ path: DATABASE_FILE, content: "own 2" }]);
  assert.equal(content(DATABASE_FILE), "own 2");

  const file = buildDatabaseFile(MODEL, CONNECTION);
  await engine.writeDatabaseFile(file);
  assert.ok(JSON.parse(content("package.json")).dependencies["@supabase/supabase-js"]);
  const paths = [DATABASE_FILE, `/${DATABASE_FILE}`, `./${DATABASE_FILE}`, "src//lib/./db.js", "src/pages/../lib/db.js"];
  await engine.writeFiles([...paths.map((path) => ({ path, content: "changed" })), { path: "src/A.jsx", content: "a" }]);
  assert.equal(content(DATABASE_FILE), file.content);
  assert.equal(content("src/A.jsx"), "a");

  const larger = structuredClone(MODEL);
  larger.tables.push({ name: "notes", access: "private", fields: [{ name: "body", type: "text" }] });
  const newer = buildDatabaseFile(larger, CONNECTION);
  await engine.writeDatabaseFile(newer);
  assert.equal(content(DATABASE_FILE), newer.content);
  await engine.replaceFiles([{ path: "package.json", content: "{}" }, file]);
  assert.equal(content(DATABASE_FILE), file.content);
  await engine.replaceFiles([{ path: "package.json", content: "{}" }]);
  assert.equal(content(DATABASE_FILE), undefined);
});
