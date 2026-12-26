// The access rules are tested by trying to break them, on a real Postgres that runs inside Node.
import assert from "node:assert/strict";
import { before, beforeEach, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { checkBackend } from "../lib/backendCheck.js";
import { buildBackendSql } from "../lib/backendSql.js";
import { extendDataModel, listAdditions, readDataModel } from "../lib/dataModel.js";
import { json, stubFetch } from "./helpers.mjs";

const APP = "11111111-1111-4111-8111-111111111111";
const OTHER_APP = "22222222-2222-4222-8222-222222222222";
const ANN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const BOB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

const text = (name, extra = {}) => ({ name, type: "text", ...extra });
const MODEL = {
  tables: [
    { name: "bookings", access: "private", fields: [text("title", { required: true }), { name: "post", type: "reference", table: "posts" }] },
    { name: "posts", access: "public_read", fields: [text("body"), { name: "likes", type: "integer" }] },
    { name: "comments", access: "public_read", fields: [{ name: "post", type: "reference", table: "posts", required: true }] },
  ],
};

let db;

// The parts of Supabase that the SQL relies on, with the open default rights of existing projects.
before(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth, public to anon, authenticated, service_role;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    insert into auth.users values ('${ANN}'), ('${BOB}');
  `);
});

const asAdmin = (sql) => db.exec(`reset role; ${sql}`);

// Runs one statement the way Supabase does for a request; user null is a signed-out visitor.
async function as(user, sql) {
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '${user || ""}', false); set role ${user ? "authenticated" : "anon"};`);
  try {
    const result = await db.query(sql);
    return result.rows.length ? result.rows : result.affectedRows;
  } finally {
    await db.exec("reset role");
  }
}
const refused = (user, sql) => assert.rejects(as(user, sql), /permission denied|row-level security/, sql);

beforeEach(async () => {
  await asAdmin("drop table if exists public.bookings, public.comments, public.posts cascade;");
  await asAdmin(buildBackendSql(MODEL, APP));
  await as(ANN, "insert into bookings (title) values ('ann''s')");
  await as(ANN, "insert into posts (body) values ('hello')");
});

test("private rows are visible to and changeable by their owner only", async () => {
  assert.equal((await as(ANN, "select * from bookings")).length, 1);
  assert.equal(await as(ANN, "update bookings set title = 'new'"), 1);
  assert.equal(await as(BOB, "select * from bookings"), 0);
  assert.equal(await as(BOB, "update bookings set title = 'x'"), 0);
  assert.equal(await as(BOB, "delete from bookings"), 0);
  assert.equal(await as(ANN, "delete from bookings"), 1);
});

test("signed-out visitors cannot touch private rows", async () => {
  for (const sql of ["select * from bookings", "insert into bookings (title) values ('x')", "update bookings set title = 'x'", "delete from bookings"]) {
    await refused(null, sql);
  }
});

test("everyone can read public rows, but only the owner can change them", async () => {
  assert.equal((await as(null, "select * from posts")).length, 1);
  assert.equal((await as(BOB, "select * from posts")).length, 1);
  assert.equal(await as(BOB, "update posts set body = 'x'"), 0);
  assert.equal(await as(BOB, "delete from posts"), 0);
  await refused(null, "insert into posts (body) values ('spam')");
  await refused(null, "update posts set body = 'x'");
  await refused(null, "delete from posts");
});

test("nobody can add a row in someone else's name, give one away or empty a table", async () => {
  await refused(BOB, `insert into bookings (title, user_id) values ('x', '${ANN}')`);
  await refused(ANN, `update bookings set user_id = '${BOB}'`);
  await refused(ANN, "update bookings set created_at = now()");
  for (const user of [ANN, null]) {
    await refused(user, "truncate bookings");
    await assert.rejects(as(user, "alter table bookings disable row level security"), /must be owner/);
  }
});

test("running the SQL again keeps the data and applies a stricter access level", async () => {
  await asAdmin(buildBackendSql(MODEL, APP));
  assert.equal((await as(ANN, "select * from bookings")).length, 1);

  const stricter = structuredClone(MODEL);
  for (const table of stricter.tables) table.access = "private";
  await asAdmin(buildBackendSql(stricter, APP));
  assert.equal((await as(ANN, "select * from posts")).length, 1);
  assert.equal(await as(BOB, "select * from posts"), 0);
  await refused(null, "select * from posts");
});

test("new tables and fields are added to a database in use, once and with the same rules", async () => {
  const model = readDataModel(MODEL);
  const extended = extendDataModel(model, {
    tables: [
      { name: "bookings", fields: [text("place", { required: true }), { name: "comment", type: "reference", table: "comments" }] },
      { name: "tags", access: "private", fields: [text("label", { required: true })] },
    ],
  });
  assert.deepEqual(listAdditions(model, extended), ["bookings.place", "bookings.comment", "tags"]);
  const constraints = async () =>
    (await db.query("select conrelid::regclass::text as t, conname from pg_constraint where connamespace = 'public'::regnamespace order by 1, 2")).rows;
  await asAdmin(buildBackendSql(extended, APP));
  const once = await constraints();
  await asAdmin(buildBackendSql(extended, APP));
  assert.deepEqual(await constraints(), once);

  const [booking] = await as(ANN, "select * from bookings");
  assert.deepEqual([booking.title, booking.place], ["ann's", null]);
  assert.equal(await as(ANN, "update bookings set place = 'Rome'"), 1);
  await assert.rejects(as(ANN, "update bookings set place = repeat('x', 10001)"), /check constraint/);
  await as(ANN, "insert into tags (label) values ('a')");
  await assert.rejects(as(ANN, "insert into tags (label) values (null)"), /not-null/);
  assert.equal(await as(BOB, "select * from tags"), 0);
  assert.equal(await as(BOB, "select * from bookings"), 0);
  await refused(null, "select * from tags");
  await asAdmin("drop table public.tags cascade");
});

test("what an app stores can only grow", () => {
  const model = readDataModel(MODEL);
  const extend = (...tables) => extendDataModel(model, { tables });
  // Repeating what exists is harmless.
  assert.deepEqual(extendDataModel(model, JSON.stringify(MODEL)), model);
  assert.deepEqual(extend({ name: "posts" }), model);
  for (const [table, message] of [
    [{ name: "bookings", access: "public_read" }, /access of the existing table "bookings" is private and cannot change/],
    [{ name: "posts", fields: [text("likes")] }, /"posts.likes" already exists/],
    [{ name: "comments", fields: [{ name: "post", type: "reference", table: "bookings" }] }, /"comments.post" already exists/],
    [{ name: "posts", fields: [{ name: "b", type: "reference", table: "bookings" }] }, /refers to the private table/],
    [{ name: "tags", fields: [text("a")] }, /has the access nothing/],
    [null, /not a valid table name/],
  ]) {
    assert.throws(() => extend(table), message);
  }
});

test("a table that is not part of this app is left alone", async () => {
  await assert.rejects(asAdmin(buildBackendSql(MODEL, OTHER_APP)), /Nothing was changed: .*bookings/);
  await db.exec("rollback");

  await asAdmin("drop table public.bookings; create table public.bookings (secret text); revoke all on public.bookings from anon, authenticated;");
  await assert.rejects(asAdmin(buildBackendSql(MODEL, APP)), /already has something else called bookings/);
  await db.exec("rollback");
  await refused(ANN, "select * from bookings");
});

test("references follow the deleted row, and long texts are refused", async () => {
  const [{ id }] = await as(ANN, "select id from posts");
  await as(BOB, `insert into comments (post) values ('${id}')`);
  await as(BOB, `insert into bookings (title, post) values ('b', '${id}')`);
  await as(ANN, "delete from posts");
  assert.equal(await as(null, "select * from comments"), 0);
  assert.equal((await as(BOB, "select * from bookings"))[0].post, null);
  await assert.rejects(as(ANN, "insert into bookings (title) values (repeat('x', 10001))"), /check constraint/);
});

test("the longest allowed names work, also in tables that refer to each other", async () => {
  const [a, b] = ["a", "b"].map((letter) => letter.repeat(28));
  const link = (table) => [1, 2].map((n) => ({ name: `${"f".repeat(27)}${n}`, type: "reference", table }));
  await asAdmin(buildBackendSql({ tables: [{ name: a, access: "private", fields: link(b) }, { name: b, access: "private", fields: link(a) }] }, APP));
  const { rows } = await db.query("select count(*)::int as n from pg_indexes where tablename in ($1, $2)", [a, b]);
  assert.equal(rows[0].n, 8);
  // Reserved words are fine too.
  await asAdmin(buildBackendSql({ tables: [{ name: "order", access: "private", fields: [text("select"), text("user")] }] }, APP));
});

// Answers like Supabase's data API, by running the matching SQL on the test database.
function serveTables(settings = { mailer_autoconfirm: true }) {
  return stubFetch(async ({ url, method, headers }) => {
    assert.equal(headers.get("apikey"), "sb_publishable_x");
    if (url.pathname === "/auth/v1/settings") return json(settings);
    const table = url.pathname.replace("/rest/v1/", "");
    const sql =
      method === "DELETE"
        ? `delete from ${table} where id = '${url.searchParams.get("id").replace("eq.", "")}'`
        : `select ${url.searchParams.get("select")} from ${table} limit 1`;
    try {
      await as(null, sql);
      return json([]);
    } catch (error) {
      return json({ code: error.code, message: error.message }, 400);
    }
  });
}
const CONNECTION = { url: "https://abcdefghijklmnopqrst.supabase.co", key: "sb_publishable_x" };

test("the check approves the setup SQL and notices missing or open tables", async () => {
  const model = readDataModel(MODEL);
  const problems = async (checked = model) => (await checkBackend(CONNECTION, checked)).problems.join(" ");
  serveTables();
  assert.deepEqual(await checkBackend(CONNECTION, model), { problems: [], notes: [] });
  assert.equal((await db.query("select * from posts")).rows.length, 1, "nothing was deleted");

  const larger = structuredClone(model);
  larger.tables[0].fields.push({ name: "extra", type: "text", required: false });
  assert.match(await problems(larger), /"bookings" lacks some fields/);
  await asAdmin("grant select on bookings to anon");
  assert.match(await problems(), /Visitors may read the private table "bookings"/);
  await asAdmin(`${buildBackendSql(MODEL, APP)} grant delete on posts to anon; revoke select on comments from anon;`);
  assert.match(await problems(), /may delete from the table "posts".*cannot read the public table "comments"/);
  await asAdmin("drop table bookings");
  assert.match(await problems(), /"bookings" does not exist yet/);
});

test("the check explains login settings and connection problems", async () => {
  const settings = async (value) => {
    serveTables(value);
    return checkBackend(CONNECTION, null);
  };
  assert.match((await settings({ mailer_autoconfirm: false })).notes[0], /must confirm their email/);
  assert.match((await settings({ disable_signup: true })).problems[0], /cannot sign up/);
  assert.match((await settings({ external: { email: false } })).problems[0], /email is turned off/);

  stubFetch(() => json({ message: "Invalid API key" }, 401));
  await assert.rejects(checkBackend(CONNECTION, null), /does not accept this key/);
  stubFetch(() => {
    throw new TypeError("Failed to fetch");
  });
  await assert.rejects(checkBackend(CONNECTION, null), /Could not reach the Supabase project/);
});

test("anything unusual in a data model is refused", () => {
  const table = (extra) => ({ tables: [{ name: "a", access: "private", fields: [text("b")], ...extra }] });
  for (const [model, message] of [
    ["{", /not valid JSON/],
    [null, /"tables" must be a list/],
    [{ tables: [] }, /at least one/],
    [{ tables: Array(13).fill({}) }, /at most 12/],
    [table({ name: 'a"; drop table users; --' }), /not a valid table name/],
    [table({ name: "a\n" }), /not a valid table name/],
    [table({ access: "public" }), /Use one of: private, public_read/],
    [table({ access: undefined }), /has the access nothing/],
    [table({ fields: [text("B")] }), /not a valid field name/],
    [table({ fields: [text("b"), text("b")] }), /listed twice/],
    [table({ fields: [text("id")] }), /needs a field besides/],
    [table({ fields: [{ name: "b", type: "constructor" }] }), /Use one of: text/],
    [table({ fields: [text("b", { required: "yes" })] }), /must be true or false/],
    [table({ fields: [{ name: "b", type: "reference", table: "users" }] }), /does not exist/],
    [
      { tables: [...table().tables, { name: "c", access: "public_read", fields: [{ name: "a", type: "reference", table: "a" }] }] },
      /"c" is public_read but refers to the private table "a"/,
    ],
    [{ tables: [...table().tables, ...table().tables] }, /The table "a" is listed twice/],
  ]) {
    assert.throws(() => readDataModel(model), message);
  }
  assert.throws(() => buildBackendSql(table(), "x'; --"), /Invalid app id/);
  const { tables } = readDataModel(JSON.stringify(table({ fields: [text("user_id"), text("b", { default: "now()" })], sql: "x" })));
  assert.deepEqual(tables, [{ name: "a", access: "private", fields: [{ name: "b", type: "text", required: false }] }]);
});
