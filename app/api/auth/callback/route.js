// GET /api/auth/callback: GitHub sends the user back here after they sign in.
import { getLoginMode, isAllowedLogin, SESSION_COOKIE } from "../../../../lib/auth.js";
import { finishLogin, OAUTH_COOKIE, OAUTH_COOKIE_PATH } from "../../../../lib/githubLogin.js";
import { getAppOrigin } from "../../../../lib/requestGuard.js";
import { clearCookie, openCookie, sealCookie } from "../../../../lib/session.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req) {
  const origin = getAppOrigin(req);
  if (!origin || getLoginMode() !== "on") {
    return Response.json({ error: "GitHub login is not set up for this address." }, { status: 403 });
  }

  const secure = origin.startsWith("https:");
  const headers = new Headers();
  headers.append("Set-Cookie", clearCookie(OAUTH_COOKIE, { path: OAUTH_COOKIE_PATH, secure }));
  const redirect = (path) => {
    headers.set("Location", `${origin}${path}`);
    return new Response(null, { status: 302, headers });
  };

  const params = new URL(req.url).searchParams;
  const pending = openCookie(req, OAUTH_COOKIE);
  // The state proves this browser started the login.
  if (!pending || params.get("state") !== pending.state) return redirect("/?login_error=expired");
  if (params.get("error")) return redirect("/?login_error=cancelled");
  if (!params.get("code")) return redirect("/?login_error=failed");

  try {
    const { user, maxAge } = await finishLogin({
      code: params.get("code"),
      verifier: pending.verifier,
      origin,
    });
    if (!isAllowedLogin(user.login)) return redirect("/?login_error=not_allowed");
    headers.append("Set-Cookie", sealCookie(SESSION_COOKIE, user, { maxAge, secure }));
    return redirect(pending.next);
  } catch (error) {
    console.error("GitHub login failed:", error.message);
    return redirect("/?login_error=failed");
  }
}
