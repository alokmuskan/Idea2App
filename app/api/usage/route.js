// GET /api/usage: how much of today's AI limit the user has used.
import { authorize } from "../../../lib/auth.js";
import { getUsage } from "../../../lib/usageLimit.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req) {
  const { user, rejected } = authorize(req);
  if (rejected) return rejected;
  try {
    return Response.json(await getUsage(user));
  } catch (error) {
    return Response.json({ error: error.message }, { status: 502 });
  }
}
