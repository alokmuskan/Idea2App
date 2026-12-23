// Every outside service is replaced by stubFetch, so the tests need no keys and no internet.
import { afterEach } from "node:test";

const realFetch = globalThis.fetch;
const realEnv = { ...process.env };

afterEach(() => {
  globalThis.fetch = realFetch;
  for (const key of Object.keys(process.env)) if (!(key in realEnv)) delete process.env[key];
  Object.assign(process.env, realEnv);
});

// handler({ url, method, headers, body }) returns a Response. Returns the list of calls made.
export function stubFetch(handler) {
  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    const call = {
      url: new URL(String(input)),
      method: init.method || "GET",
      headers: new Headers(init.headers),
      body: init.body ? JSON.parse(init.body) : null,
    };
    calls.push(call);
    return handler(call);
  };
  return calls;
}

export const json = (data, status = 200) => Response.json(data, { status });

export function request(path, { method = "GET", host = "localhost:3000", headers = {}, body } = {}) {
  return new Request(`http://localhost:3000${path}`, {
    method,
    headers: { host, ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

export async function collect(stream) {
  let text = "";
  for await (const chunk of stream) text += chunk;
  return text;
}

export const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
