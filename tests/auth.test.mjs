import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { beforeEach, test } from "node:test";
import { GET as callback } from "../app/api/auth/callback/route.js";
import { GET as login } from "../app/api/auth/login/route.js";
import { POST as logout } from "../app/api/auth/logout/route.js";
import { GET as me } from "../app/api/auth/me/route.js";
import { POST as chat } from "../app/api/chat/route.js";
import { POST as deploy } from "../app/api/deploy/route.js";
import { POST as github } from "../app/api/github/route.js";
import { GET as openProject, PUT as saveProject } from "../app/api/projects/[id]/route.js";
import { GET as listProjects } from "../app/api/projects/route.js";
import { POST as pushDeploy } from "../app/api/push-deploy/route.js";
import { GET as usage } from "../app/api/usage/route.js";
import { json, request, stubFetch } from "./helpers.mjs";

const PROTECTED = { chat, deploy, github, openProject, saveProject, listProjects, pushDeploy, usage };
const params = { params: Promise.resolve({ id: "11111111-1111-4111-8111-111111111111" }) };

function turnLoginOn() {
  process.env.GITHUB_CLIENT_ID = "id";
  process.env.GITHUB_CLIENT_SECRET = "secret";
  process.env.SESSION_SECRET = "0123456789abcdef0123456789abcdef";
}

const cookieFrom = (res, name) =>
  res.headers.getSetCookie().find((c) => c.startsWith(`${name}=`) && !c.startsWith(`${name}=;`));
const send = (route, options = {}) =>
  route(request("/api/x", { method: "POST", body: {}, ...options }), params);

async function startLogin(next = "/builder") {
  const res = await login(request(`/api/auth/login?next=${encodeURIComponent(next)}`));
  const url = new URL(res.headers.get("location"));
  return { query: url.searchParams, cookie: cookieFrom(res, "i2a_oauth").split(";")[0] };
}

function finish({ query, cookie }, { state = query.get("state"), extra = "code=c" } = {}) {
  return callback(request(`/api/auth/callback?${extra}&state=${state}`, { headers: { cookie } }));
}

async function signIn({ login: name = "ann", expiresIn } = {}) {
  const calls = stubFetch(({ url }) =>
    url.host === "github.com"
      ? json({ access_token: "gh-token", expires_in: expiresIn })
      : json({ id: 1, login: name })
  );
  const pending = await startLogin();
  const res = await finish(pending);
  return { res, pending, calls, cookie: cookieFrom(res, "i2a_session") };
}

beforeEach(turnLoginOn);

test("every route that spends keys or reads projects needs a session", async () => {
  for (const [name, route] of Object.entries(PROTECTED)) {
    assert.equal((await send(route)).status, 401, name);
  }
});

test("login asks for public repos only and uses PKCE", async () => {
  const { pending, calls, res } = await signIn();
  assert.equal(pending.query.get("scope"), "public_repo");
  const challenge = createHash("sha256").update(calls[0].body.code_verifier).digest("base64url");
  assert.equal(pending.query.get("code_challenge"), challenge);
  assert.equal(res.headers.get("location"), "http://localhost:3000/builder");
});

test("the session cookie hides the token and lasts no longer than it", async () => {
  const { cookie } = await signIn({ expiresIn: 28800 });
  assert.match(cookie, /Max-Age=28800; HttpOnly; SameSite=Lax/);
  assert.ok(!Buffer.from(cookie.split("=")[1], "base64url").toString("latin1").includes("gh-token"));
  const res = await me(request("/api/auth/me", { headers: { cookie: cookie.split(";")[0] } }));
  assert.deepEqual(await res.json(), { status: "signed-in", login: "ann" });
});

test("login cannot redirect to another site", async () => {
  stubFetch(({ url }) => json(url.host === "github.com" ? { access_token: "t" } : { id: 1, login: "a" }));
  const res = await finish(await startLogin("https://evil.example"));
  assert.equal(res.headers.get("location"), "http://localhost:3000/");
});

test("rejects a wrong state, a missing cookie and a cancelled login", async () => {
  const pending = await startLogin();
  const target = async (res) => (await res).headers.get("location");
  assert.match(await target(finish(pending, { state: "wrong" })), /expired/);
  assert.match(await target(finish({ ...pending, cookie: "" })), /expired/);
  assert.match(await target(finish(pending, { extra: "error=access_denied" })), /cancelled/);
});

test("ALLOWED_GITHUB_USERS also ends sessions of people removed from it", async () => {
  const { cookie } = await signIn();
  process.env.ALLOWED_GITHUB_USERS = "Bob";
  assert.equal((await signIn()).cookie, undefined);
  assert.ok((await signIn({ login: "bob" })).cookie);
  assert.equal((await send(listProjects, { method: "GET", body: undefined, headers: { cookie } })).status, 401);
});

test("altered cookies and cookies of another kind are not sessions", async () => {
  const { cookie, pending } = await signIn();
  const bytes = Buffer.from(cookie.split(";")[0].split("=")[1], "base64url");
  bytes[40] ^= 1;
  for (const value of ["abc", bytes.toString("base64url"), pending.cookie.split("=")[1]]) {
    assert.equal((await send(chat, { headers: { cookie: `i2a_session=${value}` } })).status, 401);
  }
});

test("other websites cannot use a signed-in session", async () => {
  const cookie = (await signIn()).cookie.split(";")[0];
  for (const headers of [{ origin: "https://evil.example" }, { "sec-fetch-site": "cross-site" }]) {
    assert.equal((await send(pushDeploy, { headers: { cookie, ...headers } })).status, 403);
    assert.equal((await send(logout, { headers })).status, 403);
  }
  assert.equal((await send(chat, { host: "evil.example", headers: { cookie } })).status, 403);
});

test("without login: allowed only locally, and in production only when opted in", async () => {
  for (const key of ["GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET", "SESSION_SECRET"]) delete process.env[key];
  const status = async (host) => (await send(listProjects, { method: "GET", body: undefined, host })).status;
  process.env.NODE_ENV = "production";
  assert.equal(await status(), 403);
  process.env.ALLOW_NO_LOGIN = "1";
  assert.equal(await status(), 200);
  process.env.APP_ORIGIN = "https://builder.example";
  assert.equal(await status("builder.example"), 403);
});

test("half-finished login settings refuse everything", async () => {
  delete process.env.GITHUB_CLIENT_SECRET;
  assert.equal((await send(chat)).status, 500);
});

test("hosted logins use https and Secure cookies", async () => {
  process.env.APP_ORIGIN = "https://builder.example";
  const res = await login(request("/api/auth/login", { host: "builder.example" }));
  const redirect = new URL(res.headers.get("location")).searchParams.get("redirect_uri");
  assert.equal(redirect, "https://builder.example/api/auth/callback");
  assert.match(cookieFrom(res, "i2a_oauth"), /; Secure/);
});
