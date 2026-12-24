// Main AI orchestration endpoint:
// - classify intent
// - optionally plan
// - stream generator output as SSE
import { DATABASE_FILE } from "../../../lib/backendClient.js";
import { databaseInstructions } from "../../../lib/backendPrompt.js";
import { dataModelOrNull } from "../../../lib/projectBackend.js";
import { selectFixFiles } from "../../../lib/fixContext.js";
import { SYSTEM_PROMPT } from "../../../lib/systemPrompt.js";
import { classifyIntent } from "../../../lib/intentClassifier.js";
import { sanitizeBrand } from "../../../lib/brand.js";
import { runPlanningStep } from "../../../lib/planningStep.js";
import { getDefaultProviderId, getProviderConfig, streamText } from "../../../lib/providers.js";
import { runNonStreaming } from "../../../lib/fallback.js";
import { authorize } from "../../../lib/auth.js";
import { startUsage } from "../../../lib/usageLimit.js";
import { meterUsage } from "../../../lib/usageLog.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const INTENTS = ["create", "refine", "debug", "explain"];

// Add a lightweight mode directive to steer the generator.
function getIntentDirective(intent) {
  switch (intent) {
    case "refine":
      return "MODE: REFINE. Output only the files that change, each with its complete new content, never a diff or a part. " +
        "Keep everything in them that the request does not mention.";
    case "debug":
      return "MODE: DEBUG. Output only a <fix> block with minimal changes to resolve the error.";
    case "explain":
      return "MODE: EXPLAIN. Output a single <explain> block. Do not output <project>, <file>, or <fix> tags.";
    case "create":
    default:
      return "MODE: CREATE. Produce a complete initial build with required files.";
  }
}

// Combine the locked system prompt, mode directive, and project state JSON.
// omitted: paths of files that were left out of files.
function buildSystemContext({ projectState, intent, plan, files, omitted, brand, dataModel }) {
  const state = projectState && typeof projectState === "object" ? projectState : {};
  const intentLine = getIntentDirective(intent);
  const sections = [SYSTEM_PROMPT, intentLine, `PROJECT STATE JSON:\n${JSON.stringify(state)}`];
  if (plan) sections.push(`APPROVED PLAN (implement this):\n${plan}`);
  if (brand && intent === "create") {
    sections.push(
      `BRAND:\nThe app is called "${brand.name}". Its logo already exists at /logo.svg. ` +
        `Show <img src="/logo.svg" alt="" /> next to the name in the navbar. Its colors are ${brand.from} and ${brand.to}: ` +
        "use them as the accent colors. Do not output public/logo.svg."
    );
  }
  if (dataModel) sections.push(databaseInstructions(dataModel));
  const fileContext = intent === "create" ? "" : buildFileContext(files, omitted);
  if (fileContext) sections.push(fileContext);
  return sections.join("\n\n");
}

// Current file contents, so refine/debug/explain work from real code instead of guessing.
const MAX_FILE_CONTEXT_CHARS = 120000;

// Room for the answer when more files than necessary are sent. With less, sending fewer files is better.
const COMFORTABLE_OUTPUT_TOKENS = 3500;

function buildFileContext(files, leftOut = []) {
  const included = [];
  const omitted = [...leftOut];
  let used = 0;
  for (const file of files) {
    // Documentation and images cost tokens without helping a code change.
    if (/(^|\/)readme\.md$|\.svg$/i.test(file.path)) {
      omitted.push(file.path);
      continue;
    }
    if (used + file.content.length > MAX_FILE_CONTEXT_CHARS) {
      omitted.push(file.path);
      continue;
    }
    used += file.content.length;
    included.push(`--- ${file.path} ---\n${file.content}`);
  }
  if (!included.length) return "";
  const note = omitted.length ? `\n\nThese files exist too, but are not shown, so never output them: ${omitted.join(", ")}` : "";
  return `CURRENT PROJECT FILES:\n${included.join("\n\n")}${note}`;
}

function sanitizeFiles(files) {
  if (!Array.isArray(files)) return [];
  return files.filter((file) => typeof file?.path === "string" && typeof file.content === "string");
}

// Ensure only user/assistant messages are sent to providers.
function sanitizeMessages(messages) {
  if (!Array.isArray(messages)) return [];
  return messages
    .filter((m) => m && typeof m.content === "string")
    .filter((m) => m.role === "user" || m.role === "assistant")
    .map((m) => ({ role: m.role, content: m.content }));
}

// SSE response headers (no buffering).
function sseHeaders() {
  return {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  };
}

// Send a data-only SSE event (one message per chunk, encoded to preserve whitespace).
function enqueueSSE(controller, encoder, text) {
  if (!text) return;
  // Base64-encode the chunk so newlines and leading spaces inside code are preserved.
  // The consumer must decode accordingly.
  const encoded = Buffer.from(text).toString("base64");
  controller.enqueue(encoder.encode(`data: ${encoded}\n\n`));
}

// Send a named SSE event (used for errors and new data models).
function enqueueEvent(controller, encoder, event, data) {
  controller.enqueue(encoder.encode(`event: ${event}\n`));
  const lines = String(data).split(/\r?\n/);
  for (const line of lines) {
    controller.enqueue(encoder.encode(`data: ${line}\n`));
  }
  controller.enqueue(encoder.encode("\n"));
}

// POST /api/chat
// Body: { messages, provider, projectState, stream, planOnly, previousPlan, plan, ... }
// planOnly returns just { plan, brand, dataModel } as JSON; withDatabase asks for a data model too.
// dataModel: what an app with a database stores; see lib/dataModel.js. With extendData, a plan made here may add
// to it; the answer then has the new model, in JSON or as a "data-model" event before the files. plan is a user-approved plan to build from.
// skipPlan saves a request for changes too small to need a plan.
// The model, its settings and the system prompt are not up to the caller: anyone who can sign in
// could otherwise use the server's keys for something else than building apps.
export async function POST(req) {
  const { user, rejected } = authorize(req);
  if (rejected) return rejected;

  let body = null;
  let requestText = "";
  try {
    requestText = await req.text();
    body = JSON.parse(requestText);
  } catch {
    // Handled below.
  }
  if (!body || typeof body !== "object") return Response.json({ error: "Invalid JSON body" }, { status: 400 });

  const rawMessages = body.messages || [];
  const messages = sanitizeMessages(rawMessages);
  if (!messages.length) {
    return Response.json({ error: "messages is required" }, { status: 400 });
  }

  let provider;
  try {
    provider = getProviderConfig(body.provider || getDefaultProviderId()).id;
  } catch (error) {
    return Response.json({ error: error.message }, { status: 400 });
  }

  const usage = await startUsage(user, requestText);
  if (usage.rejected) return usage.rejected;
  return meterUsage(usage.budget, async (totals) => {
    const finish = () => usage.finish(totals.tokens);
    let streaming = false;
    try {
      const response = await answer({ body, messages, provider, isLimited: usage.budget !== null, onStreamEnd: finish });
      streaming = response.headers.get("Content-Type").startsWith("text/event-stream");
      return response;
    } finally {
      // A stream is still using tokens, and calls finish itself.
      if (!streaming) await finish();
    }
  });
}

async function answer({ body, messages, provider, isLimited, onStreamEnd }) {
  const projectState = body.projectState || {};
  const stream = body.stream !== false;
  let dataModel = dataModelOrNull(body.dataModel);

  if (body.planOnly) {
    try {
      const planned = await runPlanningStep({
        messages,
        projectState,
        provider,
        previousPlan: typeof body.previousPlan === "string" ? body.previousPlan : "",
        withBrand: true,
        brandName: sanitizeBrand({ name: body.brandName })?.name,
        withData: body.withDatabase === true,
      });
      if (!planned.plan) throw new Error("The model returned an empty plan");
      return Response.json(planned);
    } catch (error) {
      const message = error instanceof Error ? error.message : "planning_error";
      return Response.json({ error: message }, { status: 502 });
    }
  }

  const allFiles = sanitizeFiles(body.files);
  // The AI cannot change the database file, and its instructions describe it in fewer words than its code.
  const files = dataModel ? allFiles.filter((file) => file.path !== DATABASE_FILE) : allFiles;
  let intent = body.intent;
  if (!INTENTS.includes(intent)) {
    intent = await classifyIntent({ messages, projectState, provider });
    // "Add a page" is often taken for "create", which would rewrite an existing app without seeing its code.
    if (intent === "create" && files.length) intent = "refine";
  }

  let plan = typeof body.plan === "string" ? body.plan : "";
  let extendedModel = null;
  // Planning step is only useful for create/refine flows.
  if (!plan && !body.skipPlan && (intent === "create" || intent === "refine")) {
    try {
      const extendData = body.extendData === true;
      const paths = intent === "refine" ? files.map((file) => file.path) : [];
      ({ plan, dataModel: extendedModel } = await runPlanningStep({
        messages,
        projectState,
        provider,
        dataModel,
        extendData,
        paths,
      }));
      dataModel = extendedModel ?? dataModel;
    } catch {
      plan = "";
    }
  }

  const systemFor = (context) =>
    buildSystemContext({ projectState, intent, plan, brand: sanitizeBrand(body.brand), dataModel, ...context });
  // For a provider plan that is too small for the whole app: first the files named in the plan or the
  // request and all those connected to them, then without the ones that only use them.
  const contexts = [{ files }];
  for (const withImporters of intent === "create" ? [] : [true, false]) {
    const focused = selectFixFiles(files, `${plan}\n${messages.at(-1).content}`, { withImporters });
    if (focused.files.length < contexts.at(-1).files.length) contexts.push(focused);
  }
  const attempts = contexts.map((context, index) => ({
    system: systemFor(context),
    // The last one has to do with whatever room is left.
    ...(index < contexts.length - 1 ? { minOutputTokens: COMFORTABLE_OUTPUT_TOKENS } : {}),
  }));
  const isTooLarge = (error, index) => error?.code === "too_large" && index < attempts.length - 1;

  // Non-streaming fallback returns JSON for easier debugging.
  if (!stream) {
    for (const [index, attempt] of attempts.entries()) {
      try {
        const content = await runNonStreaming({ provider, messages, ...attempt });
        return Response.json({ intent, plan, content, dataModel: extendedModel });
      } catch (error) {
        if (isTooLarge(error, index)) continue;
        const message = error instanceof Error ? error.message : "completion_error";
        return Response.json({ error: message }, { status: 502 });
      }
    }
  }

  async function* streamAnswer() {
    for (const [index, attempt] of attempts.entries()) {
      try {
        yield* streamText({ provider, messages, ...attempt });
        return;
      } catch (error) {
        // A request is refused as too large before any text arrives, so nothing is sent twice.
        if (!isTooLarge(error, index)) throw error;
      }
    }
  }

  const encoder = new TextEncoder();
  let clientLeft = false;

  // Streaming mode: emit <plan> first, then the generator stream.
  const responseStream = new ReadableStream({
    async start(controller) {
      try {
        if (extendedModel) enqueueEvent(controller, encoder, "data-model", JSON.stringify(extendedModel));
        if (plan) enqueueSSE(controller, encoder, plan);
        for await (const chunk of streamAnswer()) {
          // Only a complete answer reports its real size, so leaving early does not hide any usage.
          if (clientLeft && !isLimited) break;
          if (chunk && !clientLeft) enqueueSSE(controller, encoder, chunk);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "stream_error";
        if (!clientLeft) enqueueEvent(controller, encoder, "error", JSON.stringify({ message, code: error?.code }));
      } finally {
        // Before closing, because a server may stop working once the response is complete.
        await onStreamEnd();
        if (!clientLeft) controller.close();
      }
    },
    cancel() {
      clientLeft = true;
    },
  });

  return new Response(responseStream, { headers: { ...sseHeaders(), "X-Intent": intent } });
}
