// GET /api/providers: the providers to offer, and which ones have an API key set.
import { listProviders } from "../../../lib/providers.js";

export const runtime = "nodejs";
// Read the environment on each request instead of at build time.
export const dynamic = "force-dynamic";

export async function GET() {
  return Response.json({ providers: listProviders() });
}
