// Stands in for a Supabase project: accounts in memory, data on a real Postgres inside Node, so our
// setup SQL and access rules are really used. The browser hands its requests over, without a network.
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";

export const SUPABASE_URL = "https://abcdefghijklmnopqrst.supabase.co";
export const SUPABASE_KEYS = ["sb_publishable_first", "sb_publishable_second"];

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "*, authorization",
  "access-control-allow-methods": "*",
};
const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
const quote = (name) => `"${name.replaceAll('"', "")}"`;

function session({ id, email }) {
  return {
    access_token: `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ sub: id, exp: 4e9 })}.c2lnbmF0dXJl`,
    refresh_token: `refresh-${id}`,
    expires_in: 3600,
    expires_at: 4e9,
    token_type: "bearer",
    user: { id, email, aud: "authenticated", identities: [{}] },
  };
}

function userIdFrom(headers) {
  try {
    return JSON.parse(Buffer.from(headers.authorization.split(".")[1], "base64url")).sub;
  } catch {
    return "";
  }
}

// Only what lib/backendClient.js and lib/backendCheck.js send.
function toSql({ method, table, params, body, headers }) {
  const values = [];
  const placeholder = (value) => `$${values.push(value)}`;
  const conditions = [];
  for (const [name, value] of params) {
    if (["select", "order", "limit", "columns"].includes(name)) continue;
    if (value.startsWith("in.(")) {
      const wanted = value.slice(4, -1).split(",").map((item) => placeholder(item.replaceAll('"', "")));
      conditions.push(`${quote(name)} in (${wanted.join(", ")})`);
      continue;
    }
    conditions.push(value === "is.null" ? `${quote(name)} is null` : `${quote(name)} = ${placeholder(value.replace(/^eq\./, ""))}`);
  }
  const where = conditions.length ? ` where ${conditions.join(" and ")}` : "";
  const selected = params.get("select") || "*";
  const columns = selected === "*" ? "*" : selected.split(",").map(quote).join(", ");
  const returning = headers.prefer?.includes("return=representation") ? ` returning ${columns}` : "";
  const target = `public.${quote(table)}`;
  if (method === "GET") {
    const [column, direction] = (params.get("order") || "").split(".");
    const order = column ? ` order by ${quote(column)} ${direction === "desc" ? "desc" : "asc"}` : "";
    return { sql: `select ${columns} from ${target}${where}${order} limit ${Number(params.get("limit")) || 1000}`, values };
  }
  if (method === "DELETE") return { sql: `delete from ${target}${where}${returning}`, values };
  const entries = Object.entries(body);
  if (method === "PATCH") {
    const changes = entries.map(([name, value]) => `${quote(name)} = ${placeholder(value)}`).join(", ");
    return { sql: `update ${target} set ${changes}${where}${returning}`, values };
  }
  const names = entries.map(([name]) => quote(name)).join(", ");
  return { sql: `insert into ${target} (${names}) values (${entries.map(([, value]) => placeholder(value)).join(", ")})${returning}`, values };
}

export async function createFakeSupabase() {
  const db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth, public to anon, authenticated, service_role;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  `);
  const users = new Map();
  const log = [];

  async function respond({ method, url, headers, body }) {
    if (!SUPABASE_KEYS.includes(headers.apikey)) return [401, { message: "Invalid API key" }];
    if (url.pathname === "/auth/v1/settings") return [200, { mailer_autoconfirm: true, external: { email: true } }];
    if (url.pathname === "/auth/v1/logout") return [204];
    if (url.pathname === "/auth/v1/signup") {
      if (users.has(body.email)) return [422, { code: "user_already_exists", message: "User already registered" }];
      const user = { id: randomUUID(), email: body.email, password: body.password };
      users.set(user.email, user);
      await db.query("insert into auth.users values ($1)", [user.id]);
      return [200, session(user)];
    }
    if (url.pathname === "/auth/v1/token") {
      const user = users.get(body.email);
      if (user?.password === body.password) return [200, session(user)];
      return [400, { code: "invalid_credentials", message: "Invalid login credentials" }];
    }
    const table = /^\/rest\/v1\/(\w+)$/.exec(url.pathname)?.[1];
    if (!table) return [404, { message: "Not found" }];

    const userId = userIdFrom(headers);
    const { sql, values } = toSql({ method, table, params: url.searchParams, body, headers });
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [userId]);
    await db.exec(`set role ${userId ? "authenticated" : "anon"}`);
    try {
      const { rows } = await db.query(sql, values);
      return [200, headers.accept?.includes("vnd.pgrst.object") ? rows[0] : rows];
    } catch (error) {
      return [400, { code: error.code === "42P01" ? "PGRST205" : error.code, message: error.message }];
    } finally {
      await db.exec("reset role");
    }
  }

  // One request at a time, because they share a database connection.
  let queue = Promise.resolve();
  function handle(route) {
    queue = queue.then(async () => {
      const request = route.request();
      const url = new URL(request.url());
      const method = request.method();
      if (method === "OPTIONS") return route.fulfill({ status: 200, headers: CORS });
      const [status, data] = await respond({ method, url, headers: request.headers(), body: request.postDataJSON() });
      log.push(`${method} ${url.pathname} ${status}`);
      const body = data === undefined ? "" : JSON.stringify(data);
      return route.fulfill({ status, headers: { ...CORS, "content-type": "application/json" }, body });
    });
    return queue;
  }

  return {
    log,
    users,
    // What a user does in the SQL Editor.
    runSql: (sql) => db.exec(sql),
    rows: async (table) => (await db.query(`select * from public.${quote(table)}`)).rows,
    connectTo: (context) => context.route(`${SUPABASE_URL}/**`, handle),
  };
}

// Fills in the Database panel of the builder.
export async function connectInPanel(panel, key, url = SUPABASE_URL) {
  await panel.getByLabel("Project URL").fill(url);
  await panel.getByLabel("Publishable key").fill(key);
  await panel.getByRole("button", { name: "Connect", exact: true }).click();
}
