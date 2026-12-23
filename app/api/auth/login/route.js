// GET /api/auth/login?next=/builder: send the user to GitHub to sign in.
import { getLoginMode } from "../../../../lib/auth.js";
import { createLogin, OAUTH_COOKIE, OAUTH_COOKIE_PATH } from "../../../../lib/githubLogin.js";
import { getAppOrigin } from "../../../../lib/requestGuard.js";
import { sealCookie } from "../../../../lib/session.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req) {
  const origin = getAppOrigin(req);
  if (!origin) return Response.json({ error: "Unknown host. Set APP_ORIGIN." }, { status: 403 });
  if (getLoginMode() !== "on") {
    return Response.json({ error: "GitHub login is not set up." }, { status: 500 });
  }

  const { url, state, verifier } = createLogin(origin);
  // Only known pages, so the link cannot be used to redirect people elsewhere.
  const next = new URL(req.url).searchParams.get("next") === "/builder" ? "/builder" : "/";
  const cookie = sealCookie(
    OAUTH_COOKIE,
    { state, verifier, next },
    { maxAge: 600, path: OAUTH_COOKIE_PATH, secure: origin.startsWith("https:") }
  );
  return new Response(null, { status: 302, headers: { Location: url, "Set-Cookie": cookie } });
}
