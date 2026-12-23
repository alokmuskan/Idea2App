// GET /api/projects: the most recently saved projects, without their contents.
import { rejectCrossSite } from "../../../lib/requestGuard.js";
import { isSupabaseConfigured, listProjects } from "../../../lib/supabase.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req) {
  const rejected = rejectCrossSite(req);
  if (rejected) return rejected;
  if (!isSupabaseConfigured()) return Response.json({ configured: false, projects: [] });
  try {
    return Response.json({ configured: true, projects: await listProjects() });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 502 });
  }
}
