// GitHub push endpoint. Creates a repo (if needed) and writes files via REST API.
import { normalizeFilesInput, pushToGitHub, sanitizeName } from "../../../lib/shipping.js";
import { authorize } from "../../../lib/auth.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// POST /api/github
// Body: { token, files, repo, owner, private, message }
export async function POST(req) {
  const { user, rejected } = authorize(req);
  if (rejected) return rejected;

  let body = {};
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const token = user.token || body.token || process.env.GITHUB_TOKEN;
  if (!token) {
    return Response.json({ error: "Missing GitHub OAuth token" }, { status: 400 });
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
    const result = await pushToGitHub({
      files,
      token,
      repoName: sanitizeName(body.repo || body.repoName || body.projectName),
      // Choosing an owner requires your own token, not the server's.
      owner: !user.token && body.token ? body.owner || null : null,
      isPrivate: body.private === true,
      message: body.message,
    });
    return Response.json(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : "github_push_failed";
    return Response.json({ error: message }, { status: 502 });
  }
}
