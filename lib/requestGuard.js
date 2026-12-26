// These routes spend the server's API keys, so refuse requests sent by other websites.
// Checking who the user is happens in auth.js.
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

export function isLocalRequest(req) {
  return LOCAL_HOST.test(req.headers.get("host") || "");
}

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

// The address the app is being used at, or null for an unknown host.
export function getAppOrigin(req) {
  const host = req.headers.get("host");
  if (isLocalRequest(req)) return `http://${host}`;
  return isKnownHost(host) ? new URL(process.env.APP_ORIGIN).origin : null;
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
