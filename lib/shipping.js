// Shared GitHub push and Vercel deploy logic used by the /api shipping routes.
const DEFAULT_NAME = "ai-builder-app";

// Accept either array of {path, content} or object map { path: content }.
export function normalizeFilesInput(files) {
  const entries = Array.isArray(files)
    ? files.filter((f) => f && typeof f.path === "string").map((f) => [f.path, f.content])
    : Object.entries(files && typeof files === "object" ? files : {});
  return entries.map(([path, content]) => ({
    path: path.replace(/^\//, ""),
    content: String(content ?? ""),
  }));
}

// Vercel project and GitHub repo names must be URL-safe and at most 100 characters.
export function sanitizeName(name) {
  const cleaned = String(name || "")
    .toLowerCase()
    .replace(/[^a-z0-9-_]/g, "-")
    .replace(/-+/g, "-")
    .slice(0, 100)
    .replace(/^-|-$/g, "");
  return cleaned || DEFAULT_NAME;
}

// Encode path segments for the GitHub contents API.
function encodePath(path) {
  return path.split("/").map(encodeURIComponent).join("/");
}

// Minimal GitHub REST wrapper with required headers.
function githubRequest(path, token, options = {}) {
  return fetch(`https://api.github.com${path}`, {
    ...options,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2026-03-10",
      ...(options.body ? { "Content-Type": "application/json" } : {}),
    },
  });
}

async function assertOk(res, label) {
  if (!res.ok) throw new Error(`${label} failed (${res.status}): ${await res.text()}`);
}

// Create the repo if it doesn't exist; a 422 means the name is already taken by this user.
async function ensureRepo({ token, owner, repo, isPrivate }) {
  if (owner) return { owner, repo, created: false };
  const viewerRes = await githubRequest("/user", token);
  await assertOk(viewerRes, "GitHub user lookup");
  const { login } = await viewerRes.json();

  const res = await githubRequest("/user/repos", token, {
    method: "POST",
    body: JSON.stringify({ name: repo, private: Boolean(isPrivate) }),
  });
  if (res.status === 422) return { owner: login, repo, created: false };
  await assertOk(res, "GitHub repo create");
  const data = await res.json();
  return { owner: data.owner?.login || login, repo: data.name || repo, created: true };
}

// Updating an existing file requires its current SHA.
async function getFileSha({ token, url }) {
  const res = await githubRequest(url, token);
  if (res.status === 404) return null;
  await assertOk(res, "GitHub content lookup");
  return (await res.json()).sha || null;
}

export async function pushToGitHub({ files, token, repoName, owner, isPrivate, message }) {
  const target = await ensureRepo({ token, owner, repo: repoName, isPrivate });

  // One at a time: every write is a commit on the same branch, and GitHub
  // rejects concurrent contents writes with 409 conflicts.
  for (const file of files) {
    const url = `/repos/${target.owner}/${target.repo}/contents/${encodePath(file.path)}`;
    const sha = target.created ? null : await getFileSha({ token, url });
    const res = await githubRequest(url, token, {
      method: "PUT",
      body: JSON.stringify({
        message: message || "Initial commit",
        content: Buffer.from(file.content).toString("base64"),
        ...(sha ? { sha } : {}),
      }),
    });
    await assertOk(res, `GitHub file write (${file.path})`);
  }

  return {
    repoUrl: `https://github.com/${target.owner}/${target.repo}`,
    owner: target.owner,
    repo: target.repo,
  };
}

export async function deployToVercel({ files, name, target, teamId, token }) {
  const deployFiles = files.map((f) => ({ file: f.path, data: f.content }));
  // Generated apps use client-side routing, so deep links must serve index.html.
  if (!files.some((f) => f.path === "vercel.json")) {
    deployFiles.push({
      file: "vercel.json",
      data: JSON.stringify({ rewrites: [{ source: "/(.*)", destination: "/index.html" }] }),
    });
  }

  const query = teamId ? `?teamId=${encodeURIComponent(teamId)}` : "";
  const res = await fetch(`https://api.vercel.com/v13/deployments${query}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      name,
      files: deployFiles,
      target: target || "production",
      projectSettings: { framework: "vite" },
    }),
  });
  await assertOk(res, "Vercel deploy");
  const data = await res.json();
  return { url: data?.url ? `https://${data.url}` : null, deployment: data };
}
