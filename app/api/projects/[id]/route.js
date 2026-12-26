// Load (GET) or save (PUT) one of the user's projects.
import { authorize } from "../../../../lib/auth.js";
import { sanitizeBrand } from "../../../../lib/brand.js";
import { sanitizeBackend } from "../../../../lib/projectBackend.js";
import { getProject, isSupabaseConfigured, saveProject } from "../../../../lib/supabase.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const isObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);

// Keep only known fields with the expected types. Returns null if the body is unusable.
function readFields(body) {
  if (!isObject(body) || !Array.isArray(body.files) || !Array.isArray(body.messages)) return null;
  const isText = (value) => typeof value === "string";
  if (!body.files.every((f) => isText(f?.path) && isText(f.content))) return null;
  if (!body.messages.every((m) => isText(m?.role) && isText(m.content))) return null;
  return {
    name: String(body.name || "Untitled project").slice(0, 100),
    brief: isObject(body.brief) ? body.brief : null,
    plan: isText(body.plan) ? body.plan : "",
    brand: sanitizeBrand(body.brand),
    backend: sanitizeBackend(body.backend),
    messages: body.messages.map(({ role, content }) => ({ role, content })),
    files: body.files.map(({ path, content }) => ({ path, content })),
    project_state: isObject(body.projectState) ? body.projectState : {},
  };
}

export async function GET(req, { params }) {
  const { user, rejected } = authorize(req);
  if (rejected) return rejected;
  const { id } = await params;
  if (!UUID.test(id)) return Response.json({ error: "Invalid project id" }, { status: 400 });
  if (!isSupabaseConfigured()) return Response.json({ error: "Supabase is not set up" }, { status: 400 });
  try {
    const project = await getProject(user.id, id);
    if (!project) return Response.json({ error: "Project not found" }, { status: 404 });
    return Response.json({ project });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 502 });
  }
}

// Body: { name, brief, plan, brand, backend, messages, files, projectState, baseVersion }
export async function PUT(req, { params }) {
  const { user, rejected } = authorize(req);
  if (rejected) return rejected;
  const { id } = await params;
  if (!UUID.test(id)) return Response.json({ error: "Invalid project id" }, { status: 400 });
  if (!isSupabaseConfigured()) return Response.json({ configured: false });

  let body = null;
  try {
    body = await req.json();
  } catch {
    // Handled below: readFields rejects null.
  }
  const fields = readFields(body);
  if (!fields) return Response.json({ error: "Invalid project data" }, { status: 400 });
  const baseVersion = Number.isInteger(body.baseVersion) && body.baseVersion > 0 ? body.baseVersion : 0;

  try {
    const version = await saveProject(user.id, id, fields, baseVersion);
    if (!version) return Response.json({ error: "Changed elsewhere", conflict: true }, { status: 409 });
    return Response.json({ configured: true, version });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 502 });
  }
}
