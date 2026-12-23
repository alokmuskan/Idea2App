import { applyBrand } from "./brand.js";
import { consumeSSEStream } from "./consumeStream.js";
import { createStreamParser } from "./parser.js";

function parseOutputToEvents(text) {
  if (!text) return [];
  const parser = createStreamParser();
  const events = parser.push(text);
  return events.concat(parser.flush());
}

async function parseAndDispatch(text, handlers, accumulators) {
  const events = parseOutputToEvents(text);
  for (const event of events) {
    if (event.type === "plan") {
      accumulators.plans.push(...event.tasks);
      if (typeof handlers.onPlan === "function") {
        await handlers.onPlan(event.tasks);
      }
    }
    if (event.type === "file") {
      accumulators.files.push({ path: event.path, content: event.content });
      if (typeof handlers.onFile === "function") {
        await handlers.onFile(event);
      }
    }
    if (event.type === "shell") {
      accumulators.shellCommands.push(event.command);
      if (typeof handlers.onShell === "function") {
        await handlers.onShell(event);
      }
    }
  }
}

// Pull the readable answer out of an EXPLAIN response, with or without tags.
function extractExplanation(text) {
  const match = String(text || "").match(/<explain>([\s\S]*?)(<\/explain>|$)/i);
  return (match ? match[1] : String(text || "")).trim();
}

async function readError(response) {
  try {
    const data = await response.json();
    if (data?.error) return data.error;
  } catch {
    // Body was not JSON.
  }
  return `Chat request failed: ${response.status}`;
}

export async function runChatTurn({
  engine,
  endpoint = "/api/chat",
  payload,
  fetchImpl = fetch,
  onPlan,
  onFile: notifyFile,
  onShell: notifyShell,
  // When set, changes to any other file and all commands are ignored.
  onlyFile = "",
  ensureDevServer = true,
  fallbackOnEmpty = true,
}) {
  if (!engine) {
    throw new Error("runChatTurn requires an engine instance");
  }

  const isAllowed = (path) => !onlyFile || path.replace(/^(\.?\/)+/, "") === onlyFile;
  // The page must not hear about ignored files and commands either, or it would list them.
  const onFile = (event) => (isAllowed(event.path) ? notifyFile?.(event) : undefined);
  const onShell = (event) => (onlyFile ? undefined : notifyShell?.(event));

  const response = await fetchImpl(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload || {}),
  });

  if (!response.ok || !response.body) {
    throw new Error(await readError(response));
  }

  let intent = payload?.intent || response.headers?.get?.("X-Intent") || null;

  const files = [];
  const shellCommands = [];
  const plans = [];

  let text = "";
  let streamError = null;
  try {
    text = await consumeSSEStream(response.body, {
      onPlan: async (event) => {
        plans.push(...event.tasks);
        if (typeof onPlan === "function") {
          await onPlan(event.tasks);
        }
      },
      onFile: async (event) => {
        files.push({ path: event.path, content: event.content });
        if (typeof onFile === "function") {
          await onFile(event);
        }
      },
      onShell: async (event) => {
        shellCommands.push(event.command);
        if (typeof onShell === "function") {
          await onShell(event);
        }
      },
    });
  } catch (error) {
    streamError = error;
  }

  const expectFiles = payload?.expectFiles !== false && intent !== "explain";

  // A retry would hit the same output limit, so report truncation directly.
  if (streamError && (streamError.code === "truncated" || !fallbackOnEmpty)) throw streamError;

  if (fallbackOnEmpty && (streamError || (expectFiles && files.length === 0))) {
    // Discard partial output: the fallback returns the complete response.
    files.length = 0;
    shellCommands.length = 0;
    plans.length = 0;
    const fallbackResponse = await fetchImpl(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...payload, ...(intent ? { intent } : {}), stream: false }),
    });
    if (!fallbackResponse.ok) throw new Error(await readError(fallbackResponse));

    const data = await fallbackResponse.json();
    intent = data?.intent || intent;
    text = data?.content || "";
    const handlers = { onPlan, onFile, onShell };
    const accumulators = { plans, files, shellCommands };
    await parseAndDispatch(data?.plan, handlers, accumulators);
    await parseAndDispatch(text, handlers, accumulators);
  }

  if (!expectFiles) {
    return {
      intent,
      explanation: extractExplanation(text),
      plans,
      filesWritten: 0,
      shellCommands: [],
      shellResults: [],
      projectState: engine.getProjectState(),
    };
  }

  if (onlyFile) {
    const allowed = files.filter((file) => isAllowed(file.path));
    if (files.length && !allowed.length) {
      throw new Error(`The model tried to change other files than ${onlyFile}, so nothing was changed. Try rephrasing the request.`);
    }
    files.splice(0, files.length, ...allowed);
    shellCommands.length = 0;
  }
  if (files.length === 0) {
    throw new Error("The model returned no files. Try rephrasing the request.");
  }

  const normalizeCommand = (command) => String(command || "").trim().replace(/^[>$#]\s+/, "");
  const allowedCommand = (command) =>
    /^(npm|pnpm|yarn|npx|node|vite)\b/i.test(normalizeCommand(command));

  // Commands are spawned directly, without a shell, so "a && b" must be split.
  const safeShellCommands = shellCommands
    .flatMap((command) => String(command || "").split("&&"))
    .map((command) => normalizeCommand(command))
    .filter((command) => command && allowedCommand(command));

  const installCommand = safeShellCommands.find((command) =>
    /\b(npm|pnpm|yarn)\s+(install|i)\b/i.test(command)
  );

  const devIndex = safeShellCommands.findIndex((command) =>
    /\b(npm\s+run\s+dev|pnpm\s+dev|yarn\s+dev|vite\s+--host)\b/i.test(command)
  );
  const devCommand = devIndex >= 0 ? safeShellCommands[devIndex] : null;

  const blockingCommands = safeShellCommands.filter((_, index) => index !== devIndex);
  const filteredBlocking =
    installCommand && blockingCommands.includes(installCommand)
      ? blockingCommands.filter((command) => command !== installCommand)
      : blockingCommands;

  await engine.writeFiles(intent === "create" ? applyBrand(files, payload?.brand) : files);

  let shellResults = [];
  let installResult = null;
  if (typeof engine.ensureDependencies === "function") {
    if (installCommand) {
      installResult = await engine.ensureDependencies(installCommand);
    } else {
      installResult = await engine.ensureDependencies();
    }
  } else if (installCommand) {
    shellResults = await engine.runShell([installCommand]);
    installResult = shellResults?.[0] || null;
  }

  if (filteredBlocking.length > 0) {
    shellResults = await engine.runShell(filteredBlocking);
  }

  const installFailed =
    installResult &&
    typeof installResult.exitCode === "number" &&
    installResult.exitCode !== 0;
  const installSkipped = installResult?.skipped && installResult?.reason;

  if (!installFailed && !installSkipped) {
    if (devCommand && typeof engine.ensureDevServer === "function") {
      await engine.ensureDevServer(devCommand);
    } else if (ensureDevServer && typeof engine.ensureDevServer === "function") {
      await engine.ensureDevServer();
    }
  }

  return {
    intent,
    plans,
    filesWritten: files.length,
    shellCommands: safeShellCommands,
    shellResults,
    projectState: engine.getProjectState(),
  };
}
