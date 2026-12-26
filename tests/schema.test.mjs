// Runs Idea2App's own database setup on a real Postgres.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";

const DAY = "2026-12-23";

test("supabase/schema.sql: usage limits hold, and only the server can use them", async () => {
  const db = new PGlite();
  await db.exec("create role anon; create role authenticated; create role service_role bypassrls;");
  const schema = readFileSync(new URL("../supabase/schema.sql", import.meta.url), "utf8");
  await db.exec(schema);
  await db.exec(schema);
  await db.exec("grant usage on schema public to anon, authenticated, service_role; set role service_role;");

  const reserve = async (owner, min, max, limit, total = null) => {
    const { rows } = await db.query("select public.reserve_ai_usage($1, $2, $3, $4, $5, $6) as granted", [owner, DAY, min, max, limit, total]);
    return Number(rows[0].granted);
  };
  const adjust = (owner, tokens) => db.query("select public.adjust_ai_usage($1, $2, $3)", [owner, DAY, tokens]);
  const usage = async () => {
    const { rows } = await db.query("select owner_id, tokens from public.ai_usage");
    return Object.fromEntries(rows.map((row) => [row.owner_id, Number(row.tokens)]));
  };

  assert.equal(await reserve("a", 10, 60, 100), 60);
  assert.equal(await reserve("a", 10, 60, 100), 40, "grants what is left");
  assert.equal(await reserve("a", 10, 60, 100), -1);
  assert.equal(await reserve("b", 30, 60, 100, 120), -2);
  assert.deepEqual(await usage(), { "*": 100, a: 100, b: 0 });
  await adjust("a", -70);
  assert.deepEqual(await usage(), { "*": 30, a: 30, b: 0 });
  await adjust("a", -999);
  assert.equal((await usage()).a, 0);

  for (const role of ["anon", "authenticated"]) {
    await db.exec(`reset role; set role ${role};`);
    await assert.rejects(reserve("a", 1, 1, 1), /permission denied/);
    await assert.rejects(adjust("a", -5), /permission denied/);
    for (const table of ["ai_usage", "projects", "snapshots", "deployments"]) {
      await assert.rejects(db.query(`select * from public.${table}`), /permission denied/);
    }
  }
});
