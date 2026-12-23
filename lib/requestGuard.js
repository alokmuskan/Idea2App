// These routes spend the server's API keys, so refuse requests sent by other websites.
// This is not a login: anyone who can open the app itself can still use them.
export function rejectCrossSite(req) {
  const origin = req.headers.get("origin");
  const fetchSite = req.headers.get("sec-fetch-site");
  let sameHost = true;
  if (origin) {
    try {
      sameHost = new URL(origin).host === req.headers.get("host");
    } catch {
      sameHost = false;
    }
  }
  if (sameHost && fetchSite !== "cross-site") return null;
  return Response.json({ error: "Cross-site requests are not allowed" }, { status: 403 });
}
