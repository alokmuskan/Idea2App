import assert from "node:assert/strict";
import { test } from "node:test";
import { createAppHealer } from "../lib/appHealer.js";
import { wait } from "./helpers.mjs";

const VITE_ERROR = [
  '2:27:37 AM [vite] Internal server error: Failed to resolve import "x" from "src/App.jsx"',
  "  File: /home/abc/src/App.jsx:1:2",
  "2:27:38 AM [vite] hmr update /src/B.jsx",
  "unrelated",
].join("\n");

function setup({ onFix, onReload, serverUp = true, loaded = true } = {}) {
  const states = [];
  const traces = [];
  const healer = createAppHealer({
    debounceMs: 10,
    settleMs: 20,
    requestFix: async (args) => {
      traces.push(args.trace);
      await onFix?.(args);
    },
    restartApp: async () => serverUp,
    reloadPreview: async (route) => {
      onReload?.(healer, route);
      return loaded;
    },
    onStatus: (status) => states.push(status.state),
  });
  return { healer, states, traces };
}

test("fixes a runtime error and rechecks the same page", async () => {
  const routes = [];
  const { healer, states, traces } = setup({ onReload: (_, route) => routes.push(route) });
  healer.addRuntimeError({
    message: "boom",
    stack: "Error: boom\n at A (https://h.io/src/A.jsx?t=1:3:4)\n at r (https://h.io/node_modules/react.js:1:1)",
    route: "/about?token=1",
  });
  await healer.whenIdle();
  assert.deepEqual(states, ["fixing", "fixed"]);
  assert.deepEqual(routes, ["/about?token=1"]);
  assert.match(traces[0], /page \/about:/);
  assert.match(traces[0], /src\/A\.jsx:3:4/);
  assert.doesNotMatch(traces[0], /node_modules/);
});

test("a compile error that clears on reload costs no AI call", async () => {
  const { healer, traces } = setup();
  healer.addServerOutput(VITE_ERROR);
  await healer.whenIdle();
  assert.equal(traces.length, 0);
});

test("sends the details of a lasting compile error", async () => {
  let reloads = 0;
  const { healer, states, traces } = setup({
    onReload(target) {
      reloads += 1;
      if (reloads === 1) target.addServerOutput(VITE_ERROR);
    },
  });
  healer.addServerOutput(VITE_ERROR);
  await healer.whenIdle();
  assert.deepEqual(states, ["fixing", "fixed"]);
  assert.match(traces[0], /File: src\/App\.jsx/);
  assert.doesNotMatch(traces[0], /unrelated/);
});

test("stops after three attempts until the next user message", async () => {
  const fail = (healer) => healer.addRuntimeError({ message: "bad", stack: "" });
  const { healer, states, traces } = setup({ onReload: fail });
  fail(healer);
  await healer.whenIdle();
  assert.equal(traces.length, 3);
  assert.equal(states.at(-1), "failed");
  fail(healer);
  await wait(80);
  assert.equal(traces.length, 3);
  healer.beginTurn();
  healer.endTurn();
  fail(healer);
  await healer.whenIdle();
  assert.ok(traces.length > 3);
});

test("a user message cancels a fix in progress", async () => {
  let cancelled;
  const { healer, states } = setup({
    onFix: async ({ isCancelled }) => {
      healer.beginTurn();
      await wait(10);
      cancelled = isCancelled();
    },
  });
  healer.addRuntimeError({ message: "x" });
  await healer.whenIdle();
  assert.equal(cancelled, true);
  assert.deepEqual(states, ["fixing", "cancelled"]);
});

test("never claims success when the server or preview is down", async () => {
  for (const options of [{ loaded: false }, { serverUp: false }]) {
    const { healer, states } = setup(options);
    healer.addRuntimeError({ message: "x" });
    await healer.whenIdle();
    assert.deepEqual(states, ["fixing", "failed"]);
  }
});

test("ignores network noise", async () => {
  const { healer, traces } = setup();
  healer.addRuntimeError({ message: "Failed to fetch" });
  await healer.whenIdle();
  assert.equal(traces.length, 0);
});
