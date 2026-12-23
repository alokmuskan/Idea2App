// These routes spend the server's API keys, so refuse requests sent by other websites.
// This is not a login: anyone who can open the app itself can still use them.
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

// Only known hosts, so a hostile domain pointed at this machine is refused too.
// Set APP_ORIGIN (for example https://builder.example.com) when hosting the app.
function isKnownHost(host) {
  if (LOCAL_HOST.test(host || "")) return true;
  try {
    return new URL(process.env.APP_ORIGIN).host === host;
  } catch {
    return false;
  }
}

export function rejectCrossSite(req) {
  const host = req.headers.get("host");
  const origin = req.headers.get("origin");
  const fetchSite = req.headers.get("sec-fetch-site");
  let sameHost = isKnownHost(host);
  if (sameHost && origin) {
    try {
      sameHost = new URL(origin).host === host;
    } catch {
      sameHost = false;
    }
  }
  if (sameHost && fetchSite !== "cross-site") return null;
  return Response.json({ error: "This request did not come from the app. If you host it, set APP_ORIGIN." }, { status: 403 });
}
