// POST /api/auth/logout
import { SESSION_COOKIE } from "../../../../lib/auth.js";
import { getAppOrigin, rejectCrossSite } from "../../../../lib/requestGuard.js";
import { clearCookie } from "../../../../lib/session.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req) {
  const rejected = rejectCrossSite(req);
  if (rejected) return rejected;
  const secure = getAppOrigin(req).startsWith("https:");
  return Response.json({ ok: true }, { headers: { "Set-Cookie": clearCookie(SESSION_COOKIE, { secure }) } });
}
