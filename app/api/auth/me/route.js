// GET /api/auth/me: whether login is used, and who is signed in. Never returns the token.
import { getLoginMode, getSessionUser } from "../../../../lib/auth.js";
import { rejectCrossSite } from "../../../../lib/requestGuard.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req) {
  const rejected = rejectCrossSite(req);
  if (rejected) return rejected;
  const mode = getLoginMode();
  if (mode !== "on") return Response.json({ status: mode });
  const user = getSessionUser(req);
  return Response.json(user ? { status: "signed-in", login: user.login } : { status: "signed-out" });
}
