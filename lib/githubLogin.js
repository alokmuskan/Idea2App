// GitHub OAuth web flow with state and PKCE.
// https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps
import { createHash, randomBytes } from "node:crypto";

export const OAUTH_COOKIE = "i2a_oauth";
export const OAUTH_COOKIE_PATH = "/api/auth";

const SESSION_SECONDS = 7 * 24 * 60 * 60;

const callbackUrl = (origin) => `${origin}/api/auth/callback`;

export function createLogin(origin) {
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const url = new URL("https://github.com/login/oauth/authorize");
  url.search = new URLSearchParams({
    client_id: process.env.GITHUB_CLIENT_ID,
    redirect_uri: callbackUrl(origin),
    // Enough to create and update public repos; no access to private ones.
    scope: "public_repo",
    state,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
  }).toString();
  return { url: url.toString(), state, verifier };
}

// Trade the one-time code for a token, then ask GitHub whose token it is.
export async function finishLogin({ code, verifier, origin }) {
  const tokenRes = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: process.env.GITHUB_CLIENT_ID,
      client_secret: process.env.GITHUB_CLIENT_SECRET,
      code,
      redirect_uri: callbackUrl(origin),
      code_verifier: verifier,
    }),
    cache: "no-store",
  });
  const data = await tokenRes.json().catch(() => ({}));
  if (!data.access_token) {
    throw new Error(`GitHub did not return a token (${data.error || tokenRes.status})`);
  }

  const userRes = await fetch("https://api.github.com/user", {
    headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${data.access_token}` },
    cache: "no-store",
  });
  if (!userRes.ok) throw new Error(`GitHub user lookup failed (${userRes.status})`);
  const { id, login } = await userRes.json();
  if (!id || !login) throw new Error("GitHub returned an incomplete user");

  return {
    // The numeric id stays the same when someone renames their account.
    user: { id: `github:${id}`, login, token: data.access_token },
    // Tokens from newer GitHub apps expire, and the session must not outlive its token.
    maxAge: Math.min(SESSION_SECONDS, Number(data.expires_in) || SESSION_SECONDS),
  };
}
