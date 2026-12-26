// Who is making a request. Login is optional on your own computer and required when hosted.
import { isLocalRequest, rejectCrossSite } from "./requestGuard.js";
import { openCookie } from "./session.js";

export const SESSION_COOKIE = "i2a_session";

// Without login, everything belongs to the one person using this computer.
const LOCAL_USER = { id: "local", login: null, token: null };

// "off", "on", or "broken" when only some of the settings are present.
export function getLoginMode() {
  const settings = [
    process.env.GITHUB_CLIENT_ID,
    process.env.GITHUB_CLIENT_SECRET,
    process.env.SESSION_SECRET,
  ];
  if (settings.every((value) => !value)) return "off";
  return settings.every(Boolean) && process.env.SESSION_SECRET.length >= 32 ? "on" : "broken";
}

// ALLOWED_GITHUB_USERS is an optional comma-separated list. Empty means any GitHub user.
export function isAllowedLogin(login) {
  const allowed = (process.env.ALLOWED_GITHUB_USERS || "")
    .split(",")
    .map((name) => name.trim().toLowerCase())
    .filter(Boolean);
  return !allowed.length || allowed.includes(login.toLowerCase());
}

export function getSessionUser(req) {
  const session = openCookie(req, SESSION_COOKIE);
  if (!session?.id || !session.login || !isAllowedLogin(session.login)) return null;
  return { id: session.id, login: session.login, token: session.token };
}

// Hosted servers run in production mode, where the Host header alone proves nothing:
// a proxy may send "localhost" for every visitor. So there it takes an explicit setting.
function canSkipLogin(req) {
  const allowed = process.env.NODE_ENV === "development" || process.env.ALLOW_NO_LOGIN === "1";
  return allowed && isLocalRequest(req);
}

const refuse = (status, error) => ({ rejected: Response.json({ error }, { status }) });

// Call first in every route that uses server keys or project data.
// Returns { user } or { rejected: Response }.
export function authorize(req) {
  const rejected = rejectCrossSite(req);
  if (rejected) return { rejected };

  const mode = getLoginMode();
  if (mode === "broken") {
    return refuse(
      500,
      "Login is only partly set up. Set GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET and a SESSION_SECRET of at least 32 characters."
    );
  }
  if (mode === "off") {
    if (canSkipLogin(req)) return { user: LOCAL_USER };
    return refuse(
      403,
      "Set up GitHub login first. To run a production build only on your own computer, set ALLOW_NO_LOGIN=1."
    );
  }
  const user = getSessionUser(req);
  return user ? { user } : refuse(401, "Sign in with GitHub to continue.");
}
