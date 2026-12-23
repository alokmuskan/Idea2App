// Server-only database access. SUPABASE_KEY is a secret key, so never import this in the browser.
import { createClient } from "@supabase/supabase-js";

let supabaseClient = null;

function getSupabaseClient() {
  if (supabaseClient) return supabaseClient;
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_KEY;
  if (!url || !key) return null;
  supabaseClient = createClient(url, key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
    // Next.js caches GET requests made with fetch, which would return outdated projects.
    global: { fetch: (url, init) => fetch(url, { ...init, cache: "no-store" }) },
  });
  return supabaseClient;
}

export function isSupabaseConfigured() {
  return Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_KEY);
}

// Return the data, or throw an error that says how to fix common setup mistakes.
function unwrap({ data, error }) {
  if (!error) return data;
  let message = error.message || "Database request failed";
  if (error.code === "PGRST205" || error.code === "42P01") {
    message = "The database tables are missing. Run supabase/schema.sql in the Supabase SQL Editor.";
  } else if (["PGRST202", "PGRST204", "42703"].includes(error.code)) {
    message = "The database tables are out of date. Run supabase/schema.sql in the Supabase SQL Editor again.";
  } else if (error.code === "42501") {
    message = "Supabase refused access. Set SUPABASE_KEY to the secret key and run supabase/schema.sql.";
  }
  const failure = new Error(message);
  failure.code = error.code;
  throw failure;
}

// ownerId comes from the session, never from the request body.
export async function listProjects(ownerId) {
  return unwrap(
    await getSupabaseClient()
      .from("projects")
      .select("id, name, updated_at")
      .eq("owner_id", ownerId)
      .order("updated_at", { ascending: false })
      .limit(20)
  );
}

// Returns null when this user has no such project.
export async function getProject(ownerId, id) {
  return unwrap(
    await getSupabaseClient()
      .from("projects")
      .select("*")
      .eq("id", id)
      .eq("owner_id", ownerId)
      .maybeSingle()
  );
}

// baseVersion is the version the caller last saved or loaded (0 for a new project).
// Returns the new version, or null when someone else changed or deleted the project.
export async function saveProject(ownerId, id, fields, baseVersion) {
  const projects = getSupabaseClient().from("projects");
  if (!baseVersion) {
    const { error } = await projects.insert({ ...fields, id, owner_id: ownerId, version: 1 });
    if (error?.code === "23505") return null;
    unwrap({ error });
    return 1;
  }
  const version = baseVersion + 1;
  const row = unwrap(
    await projects
      .update({ ...fields, version, updated_at: new Date().toISOString() })
      .eq("id", id)
      .eq("owner_id", ownerId)
      .eq("version", baseVersion)
      .select("version")
      .maybeSingle()
  );
  return row ? version : null;
}

// AI usage per person and day; see supabase/schema.sql. day: "2026-12-31" (UTC).
export const databaseUsageStore = {
  // Resolves to the number of tokens set aside, or -1 (person) or -2 (everyone) at a limit.
  async reserve({ ownerId, day, min, max, limit, totalLimit }) {
    return unwrap(
      await getSupabaseClient().rpc("reserve_ai_usage", {
        p_owner: ownerId,
        p_day: day,
        p_min: min,
        p_max: max,
        p_limit: limit,
        p_total_limit: totalLimit,
      })
    );
  },
  async adjust({ ownerId, day, tokens }) {
    unwrap(await getSupabaseClient().rpc("adjust_ai_usage", { p_owner: ownerId, p_day: day, p_tokens: tokens }));
  },
  async read({ ownerId, day }) {
    const row = unwrap(
      await getSupabaseClient().from("ai_usage").select("tokens").eq("owner_id", ownerId).eq("day", day).maybeSingle()
    );
    return row?.tokens || 0;
  },
};

// Keep the deployed files and links. The deploy already happened, so a failure is only logged.
export async function recordDeployment({
  ownerId,
  projectId,
  files,
  vercelUrl = null,
  githubUrl = null,
}) {
  if (!projectId || !isSupabaseConfigured() || (!vercelUrl && !githubUrl)) return;
  try {
    if (!(await getProject(ownerId, projectId))) throw new Error("Project not found");
    const client = getSupabaseClient();
    const snapshot = unwrap(
      await client.from("snapshots").insert({ project_id: projectId, files }).select("id").single()
    );
    unwrap(
      await client
        .from("deployments")
        .insert({ snapshot_id: snapshot.id, vercel_url: vercelUrl, github_url: githubUrl })
    );
  } catch (error) {
    console.error("Could not record the deployment:", error.message);
  }
}
