// Vercel deployment endpoint. Accepts a file tree and returns a live URL.
import { deployToVercel, normalizeFilesInput, vercelName } from "../../../lib/shipping.js";
import { recordDeployment } from "../../../lib/supabase.js";
import { authorize } from "../../../lib/auth.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// POST /api/deploy
// Body: { files, name, target, teamId, projectId }
export async function POST(req) {
  const { user, rejected } = authorize(req);
  if (rejected) return rejected;

  let body = {};
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const token = process.env.VERCEL_TOKEN;
  if (!token) {
    return Response.json({ error: "Missing VERCEL_TOKEN" }, { status: 500 });
  }

  let files;
  try {
    files = normalizeFilesInput(body.files);
  } catch (error) {
    return Response.json({ error: error.message }, { status: 400 });
  }
  if (!files.length) {
    return Response.json({ error: "files is required" }, { status: 400 });
  }

  try {
    const { url, deployment } = await deployToVercel({
      files,
      name: vercelName(user, body.name || body.projectName),
      target: body.target,
      teamId: process.env.VERCEL_TEAM_ID,
      token,
    });
    await recordDeployment({ ownerId: user.id, projectId: body.projectId, files, vercelUrl: url });
    return Response.json({ url, deployment });
  } catch (error) {
    const message = error instanceof Error ? error.message : "vercel_deploy_failed";
    return Response.json({ error: message }, { status: 502 });
  }
}
