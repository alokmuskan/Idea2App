// POST /api/design: { provider, images } -> { suggestions: [{ problem, change }] }
// images: a phone and a desktop screenshot of one page, as JPEG data URLs.
import { authorize } from "../../../lib/auth.js";
import { areScreenshots, reviewDesign } from "../../../lib/designReview.js";
import { getDefaultProviderId, getProviderConfig } from "../../../lib/providers.js";
import { startUsage } from "../../../lib/usageLimit.js";
import { meterUsage } from "../../../lib/usageLog.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req) {
  const { user, rejected } = authorize(req);
  if (rejected) return rejected;

  const body = await req.json().catch(() => null);
  if (!areScreenshots(body?.images)) return Response.json({ error: "Two screenshots are required" }, { status: 400 });
  let provider;
  try {
    provider = getProviderConfig(body.provider || getDefaultProviderId()).id;
  } catch (error) {
    return Response.json({ error: error.message }, { status: 400 });
  }

  const usage = await startUsage(user, "", { images: body.images.length });
  if (usage.rejected) return usage.rejected;
  return meterUsage(usage.budget, async (totals) => {
    try {
      return Response.json({ suggestions: await reviewDesign({ provider, images: body.images }) });
    } catch (error) {
      return Response.json({ error: error.message }, { status: 502 });
    } finally {
      await usage.finish(totals.tokens);
    }
  });
}
