// GET /api/projects: the user's most recently saved projects, without their contents.
import { authorize } from "../../../lib/auth.js";
import { isSupabaseConfigured, listProjects } from "../../../lib/supabase.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req) {
  const { user, rejected } = authorize(req);
  if (rejected) return rejected;
  if (!isSupabaseConfigured()) return Response.json({ configured: false, projects: [] });
  try {
    return Response.json({ configured: true, projects: await listProjects(user.id) });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 502 });
  }
}
