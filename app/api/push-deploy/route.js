// Combined GitHub push + Vercel deploy endpoint.
import {
  deployToVercel,
  normalizeFilesInput,
  pushToGitHub,
  sanitizeName,
} from "../../../lib/shipping.js";
import { insertDeployment, fireAndForget } from "../../../lib/supabase.js";
import { rejectCrossSite } from "../../../lib/requestGuard.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// POST /api/push-deploy
// Body: { files, name, repo, githubToken, teamId, target, snapshotId }
export async function POST(req) {
  const rejected = rejectCrossSite(req);
  if (rejected) return rejected;

  let body = {};
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 });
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

  const vercelToken = process.env.VERCEL_TOKEN;
  const githubToken = body.githubToken || body.token || process.env.GITHUB_TOKEN;

  if (!vercelToken && !githubToken) {
    return Response.json({ error: "Missing Vercel and GitHub tokens" }, { status: 400 });
  }

  const name = sanitizeName(body.name || body.projectName);
  const repoName = sanitizeName(body.repo || body.repoName || body.projectName);
  const teamId = process.env.VERCEL_TEAM_ID;
  const target = body.target;
  // Choosing an owner requires your own token, not the server's.
  const owner = body.githubToken || body.token ? body.owner || null : null;
  const isPrivate = body.private === true;
  const message = body.message || "Initial commit";

  const results = await Promise.allSettled([
    vercelToken
      ? deployToVercel({ files, name, target, teamId, token: vercelToken })
      : Promise.resolve({ url: null, deployment: null }),
    githubToken
      ? pushToGitHub({ files, token: githubToken, repoName, owner, isPrivate, message })
      : Promise.resolve({ repoUrl: null, owner: null, repo: null }),
  ]);

  const vercelResult = results[0].status === "fulfilled" ? results[0].value : { error: results[0].reason?.message };
  const githubResult = results[1].status === "fulfilled" ? results[1].value : { error: results[1].reason?.message };

  if (body.snapshotId && (vercelResult.url || githubResult.repoUrl)) {
    fireAndForget(() => insertDeployment({ snapshotId: body.snapshotId, vercelUrl: vercelResult.url || null, githubUrl: githubResult.repoUrl || null }));
  }

  return Response.json({
    vercel: vercelResult,
    github: githubResult,
  });
}
