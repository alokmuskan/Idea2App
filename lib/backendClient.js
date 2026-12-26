// Writes src/lib/db.js, the only file through which a generated app logs people in and reaches its
// database. The AI may use it but not change it. Data is protected by the rules from
// lib/backendSql.js, not by this file, because anyone can send requests of their own.
import { readDataModel } from "./dataModel.js";

export const DATABASE_FILE = "src/lib/db.js";
const HEADER = "// Written by Idea2App. Changes to this file are ignored.\n";

export const isDatabaseFile = (content) => typeof content === "string" && content.startsWith(HEADER);

function readJwt(key) {
  try {
    return JSON.parse(atob(key.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
  } catch {
    return null;
  }
}

// Returns { url, key } with only the parts that are safe in a browser, or throws an error for the user.
export function readConnection({ url, key } = {}) {
  const project = String(url ?? "").trim().match(/^https:\/\/([a-z0-9]{10,40})\.supabase\.co(\/|$)/i)?.[1].toLowerCase();
  if (!project) throw new Error("Enter the project URL from Supabase, like https://abcdefghijklmnopqrst.supabase.co.");

  const cleanKey = String(key ?? "").trim();
  // Older projects have JWT keys, where only the role inside tells the public key from the secret one.
  const isJwt = /^eyJ[\w-]+\.[\w-]+\.[\w-]+$/.test(cleanKey);
  const jwt = isJwt ? readJwt(cleanKey) : null;
  if (cleanKey.startsWith("sb_secret_") || jwt?.role === "service_role") {
    throw new Error("This is a secret key, which gives full access to your data. Use the publishable key instead.");
  }
  if (!/^sb_publishable_[\w-]+$/.test(cleanKey) && jwt?.role !== "anon") {
    throw new Error("Enter the publishable key from Supabase. It starts with sb_publishable_.");
  }
  if (jwt?.ref && jwt.ref !== project) throw new Error("This key belongs to a different Supabase project than the URL.");
  return { url: `https://${project}.supabase.co`, key: cleanKey };
}

// A page about the project in Supabase's dashboard. url: from readConnection().
export const dashboardUrl = (url, page) =>
  `https://supabase.com/dashboard/project/${new URL(url).hostname.split(".")[0]}/${page}`;

const CODE = `
const AUTOMATIC_FIELDS = ["id", "user_id", "created_at"];

function toError(error) {
  const offline = /Failed to fetch|NetworkError|Load failed/i.test(error.message);
  if (offline || !error.message) return new Error("The database could not be reached. Check your internet connection.");
  return new Error(error.message);
}

function fail(error, table) {
  if (["PGRST204", "PGRST205", "42P01", "42703"].includes(error.code)) {
    throw new Error(\`The database is not set up for "\${table}" yet. Run the setup SQL in Supabase.\`);
  }
  if (error.code === "42501") throw new Error("Please log in first.");
  if (error.code === "23502") throw new Error("Please fill in all required fields.");
  throw toError(error);
}

function convert(type, value) {
  if (type === "text" || value === null || value === undefined) return value;
  // An empty form field.
  if (value === "") return null;
  if (type === "date" && value instanceof Date) {
    const pad = (number) => String(number).padStart(2, "0");
    return \`\${value.getFullYear()}-\${pad(value.getMonth() + 1)}-\${pad(value.getDate())}\`;
  }
  if (type === "datetime") {
    // Form fields give local time without a time zone, which the database would take as UTC.
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) throw new Error(\`"\${value}" is not a valid date and time.\`);
    return date.toISOString();
  }
  return value;
}

function table(name, fields) {
  const check = (field, allowed) => {
    if (!allowed.includes(field)) throw new Error(\`"\${name}" has no field "\${field}". It has: \${allowed.join(", ")}.\`);
  };
  const allFields = [...AUTOMATIC_FIELDS, ...Object.keys(fields)];

  // The database sets the automatic fields, so they are left out when a whole row is passed back.
  const toRow = (values) => {
    const entries = Object.entries(values).filter(([field]) => !AUTOMATIC_FIELDS.includes(field));
    return Object.fromEntries(
      entries.map(([field, value]) => {
        check(field, Object.keys(fields));
        return [field, convert(fields[field], value)];
      })
    );
  };
  const run = async (query) => {
    const { data, error } = await query;
    if (error) fail(error, name);
    return data;
  };
  const notFound = () => new Error("This entry does not exist, or it belongs to someone else.");

  return {
    async list({ where = {}, orderBy = "created_at", ascending = false, limit = 1000 } = {}) {
      check(orderBy, allFields);
      let query = supabase.from(name).select("*");
      for (const [field, value] of Object.entries(where)) {
        check(field, allFields);
        const type = fields[field] || "text";
        if (Array.isArray(value)) {
          if (!value.length) return [];
          query = query.in(field, value.map((item) => convert(type, item)));
          continue;
        }
        const wanted = convert(type, value);
        // Without this, a filter by a user who is not known yet would return everything or fail.
        if (wanted === undefined) return [];
        query = wanted === null ? query.is(field, null) : query.eq(field, wanted);
      }
      return run(query.order(orderBy, { ascending }).limit(limit));
    },
    async get(id) {
      const [row] = await run(supabase.from(name).select("*").eq("id", id));
      return row ?? null;
    },
    async add(values) {
      return run(supabase.from(name).insert(toRow(values)).select().single());
    },
    async update(id, values) {
      const [row] = await run(supabase.from(name).update(toRow(values)).eq("id", id).select());
      if (!row) throw notFound();
      return row;
    },
    async remove(id) {
      const rows = await run(supabase.from(name).delete().eq("id", id).select("id"));
      if (!rows.length) throw notFound();
    },
  };
}

// Returns { user, needsConfirmation }. With needsConfirmation, the person has to open the link in
// an email before they can log in.
export async function signUp(email, password) {
  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: { emailRedirectTo: window.location.origin },
  });
  if (error) throw toError(error);
  return { user: data.user, needsConfirmation: !data.session };
}

// Returns { user }, like signUp.
export async function logIn(email, password) {
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) throw toError(error);
  return { user: data.user };
}

export async function logOut() {
  // Only this device, which also works offline.
  const { error } = await supabase.auth.signOut({ scope: "local" });
  if (error) throw toError(error);
}

// Calls callback(user) at the start and whenever someone logs in or out; user is null when logged out.
// Returns a function that stops it.
export function onUserChange(callback) {
  let current;
  let stopped = false;
  const { data } = supabase.auth.onAuthStateChange((event, session) => {
    const user = session?.user ?? null;
    // The same login is reported again whenever the tab gets focus.
    if (current !== undefined && current?.id === user?.id) return;
    current = user;
    // Supabase can lock up when the callback uses the database right away.
    setTimeout(() => {
      if (!stopped) callback(user);
    }, 0);
  });
  return () => {
    stopped = true;
    data.subscription.unsubscribe();
  };
}
`;

// Returns the file { path, content } for a data model and a Supabase connection.
export function buildDatabaseFile(data, connection) {
  const { url, key } = readConnection(connection);
  const { tables } = readDataModel(data);
  const entries = tables.map(({ name, fields }) => {
    const types = Object.fromEntries(fields.map((field) => [field.name, field.type]));
    return `  ${name}: table("${name}", ${JSON.stringify(types)}),`;
  });
  const content = `${HEADER}import { createClient } from "@supabase/supabase-js";

// This key is meant to be public. The access rules in the database protect the data.
const supabase = createClient("${url}", "${key}");
${CODE}
export const db = {
${entries.join("\n")}
};
`;
  return { path: DATABASE_FILE, content };
}
