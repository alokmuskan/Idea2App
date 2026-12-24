// Turns a data model into the SQL that creates its tables and access rules in a Supabase project.
// The AI never writes any of this: one wrong rule would show everyone's data to everyone.
import { readDataModel } from "./dataModel.js";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const MAX_TEXT_CHARS = 10000;

export const isAppId = (value) => typeof value === "string" && UUID.test(value);

const SQL_TYPES = {
  text: "text",
  number: "numeric",
  integer: "integer",
  boolean: "boolean",
  date: "date",
  datetime: "timestamptz",
  reference: "uuid",
};

function column({ name, type, required }) {
  const check = type === "text" ? ` check (char_length("${name}") <= ${MAX_TEXT_CHARS})` : "";
  return `  add column if not exists "${name}" ${SQL_TYPES[type]}${required ? " not null" : ""}${check}`;
}

// The marker shows which app a table belongs to. A project can already have a table with the same
// name, and changing the rules of that one could expose its data.
function ownershipCheck(tables, marker) {
  const names = tables.map(({ name }) => `'${name}'`).join(", ");
  return `do $$
declare
  taken text;
begin
  select string_agg(c.relname, ', ') into taken
    from pg_catalog.pg_class c
    where c.relnamespace = 'public'::regnamespace
      and c.relname in (${names})
      and pg_catalog.obj_description(c.oid, 'pg_class') is distinct from '${marker}';
  if taken is not null then
    raise exception 'Nothing was changed: this project already has something else called %. Use a new Supabase project.', taken;
  end if;
end $$;`;
}

// Fields are added one by one, so the same SQL also brings an existing table up to date.
function createTable({ name, fields }, marker) {
  return `create table if not exists public."${name}" (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public."${name}"
${fields.map(column).join(",\n")};
comment on table public."${name}" is '${marker}';
create index if not exists "${name}_user_id_idx" on public."${name}" (user_id);`;
}

// Added once all tables exist, because tables can refer to each other.
function references({ name, fields }) {
  return fields
    .filter((field) => field.type === "reference")
    .map((field) => {
      const constraint = `${name}_${field.name}_ref`;
      return `alter table public."${name}" drop constraint if exists "${constraint}";
alter table public."${name}" add constraint "${constraint}" foreign key ("${field.name}")
  references public."${field.table}" (id) on delete ${field.required ? "cascade" : "set null"};
create index if not exists "${name}_${field.name}_idx" on public."${name}" ("${field.name}");`;
    });
}

function accessRules({ name, access, fields }) {
  const table = `public."${name}"`;
  const columns = fields.map((field) => `"${field.name}"`).join(", ");
  const isOwner = "(select auth.uid()) = user_id";
  const rule = (action, roles, condition) => `drop policy if exists "idea2app_${action}" on ${table};
create policy "idea2app_${action}" on ${table} for ${action} to ${roles} ${condition};`;
  const isPublic = access === "public_read";
  return `alter table ${table} enable row level security;
-- Supabase can open new tables to everyone, so start from nothing. Without the right to set user_id,
-- nobody can add a row in someone else's name or give one away.
revoke all on ${table} from public, anon, authenticated;
grant select, delete, insert (${columns}), update (${columns}) on ${table} to authenticated;${
    isPublic ? `\ngrant select on ${table} to anon;` : ""
  }
grant all on ${table} to service_role;
${rule("select", isPublic ? "anon, authenticated" : "authenticated", isPublic ? "using (true)" : `using (${isOwner})`)}
${rule("insert", "authenticated", `with check (${isOwner})`)}
${rule("update", "authenticated", `using (${isOwner}) with check (${isOwner})`)}
${rule("delete", "authenticated", `using (${isOwner})`)}`;
}

// appId: a UUID that stays the same for this app. The SQL can be run again, and never deletes data.
export function buildBackendSql(data, appId) {
  if (!isAppId(appId)) throw new Error("Invalid app id");
  const { tables } = readDataModel(data);
  const marker = `idea2app:${appId.toLowerCase()}`;
  return `${[
    "-- Creates the tables of your app and the rules for who may see and change what.\n" +
      "-- Run it in your Supabase project: SQL Editor > New query > Run. Running it again is safe\n" +
      "-- and adds what is new, without changing or deleting data.",
    "begin;",
    ownershipCheck(tables, marker),
    ...tables.map((table) => createTable(table, marker)),
    ...tables.flatMap(references),
    ...tables.map(accessRules),
    "commit;",
  ].join("\n\n")}\n`;
}
