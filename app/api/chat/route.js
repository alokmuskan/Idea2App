// Main AI orchestration endpoint:
// - classify intent
// - optionally plan
// - stream generator output as SSE
import { SYSTEM_PROMPT } from "../../../lib/systemPrompt.js";
import { classifyIntent } from "../../../lib/intentClassifier.js";
import { sanitizeBrand } from "../../../lib/brand.js";
import { runPlanningStep } from "../../../lib/planningStep.js";
import { getDefaultProviderId, getProviderConfig, streamText } from "../../../lib/providers.js";
import { runNonStreaming } from "../../../lib/fallback.js";
import { authorize } from "../../../lib/auth.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Add a lightweight mode directive to steer the generator.
function getIntentDirective(intent) {
  switch (intent) {
    case "refine":
      return "MODE: REFINE. Output only changed files (diff-only). Do not recreate unchanged files.";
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
function buildSystemContext({ systemPrompt, projectState, intent, plan, files, brand }) {
  const state = projectState && typeof projectState === "object" ? projectState : {};
  const intentLine = getIntentDirective(intent);
  const sections = [systemPrompt, intentLine, `PROJECT STATE JSON:\n${JSON.stringify(state, null, 2)}`];
  if (plan) sections.push(`APPROVED PLAN (implement this):\n${plan}`);
  if (brand && intent === "create") {
    sections.push(
      `BRAND:\nThe app is called "${brand.name}". Its logo already exists at /logo.svg. ` +
        `Show <img src="/logo.svg" alt="" /> next to the name in the navbar. Its colors are ${brand.from} and ${brand.to}: ` +
        "use them as the accent colors. Do not output public/logo.svg."
    );
  }
  const fileContext = intent === "create" ? "" : buildFileContext(files);
  if (fileContext) sections.push(fileContext);
  return sections.join("\n\n");
}

// Current file contents, so refine/debug/explain work from real code instead of guessing.
const MAX_FILE_CONTEXT_CHARS = 120000;

function buildFileContext(files) {
  if (!Array.isArray(files)) return "";
  const included = [];
  const omitted = [];
  let used = 0;
  for (const file of files) {
    if (typeof file?.path !== "string" || typeof file.content !== "string") continue;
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
  const note = omitted.length ? `\n\nNot included: ${omitted.join(", ")}` : "";
  return `CURRENT PROJECT FILES:\n${included.join("\n\n")}${note}`;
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

// Send a named SSE event (used for errors).
function enqueueEvent(controller, encoder, event, data) {
  controller.enqueue(encoder.encode(`event: ${event}\n`));
  const lines = String(data).split(/\r?\n/);
  for (const line of lines) {
    controller.enqueue(encoder.encode(`data: ${line}\n`));
  }
  controller.enqueue(encoder.encode("\n"));
}

// POST /api/chat
// Body: { messages, provider, model, projectState, stream, planOnly, previousPlan, plan, ... }
// planOnly returns just { plan, brand } as JSON; plan is a user-approved plan to build from.
// skipPlan saves a request for changes too small to need a plan.
export async function POST(req) {
  const { rejected } = authorize(req);
  if (rejected) return rejected;

  let body = {};
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 });
  }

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
  const model = body.model || null;
  const temperature = body.temperature;
  const maxTokens = body.maxTokens;
  const projectState = body.projectState || {};
  const systemPrompt = body.systemPrompt || SYSTEM_PROMPT;
  const stream = body.stream !== false;

  if (body.planOnly) {
    try {
      const { plan, brand } = await runPlanningStep({
        messages,
        projectState,
        provider,
        previousPlan: typeof body.previousPlan === "string" ? body.previousPlan : "",
        withBrand: true,
        brandName: sanitizeBrand({ name: body.brandName })?.name,
      });
      if (!plan) throw new Error("The model returned an empty plan");
      return Response.json({ plan, brand });
    } catch (error) {
      const message = error instanceof Error ? error.message : "planning_error";
      return Response.json({ error: message }, { status: 502 });
    }
  }

  const intent = body.intent || (await classifyIntent({ messages, projectState, provider }));

  let plan = typeof body.plan === "string" ? body.plan : "";
  // Planning step is only useful for create/refine flows.
  if (!plan && !body.skipPlan && (intent === "create" || intent === "refine")) {
    try {
      ({ plan } = await runPlanningStep({ messages, projectState, provider }));
    } catch {
      plan = "";
    }
  }

  const system = buildSystemContext({ systemPrompt, projectState, intent, plan, files: body.files, brand: sanitizeBrand(body.brand) });

  // Non-streaming fallback returns JSON for easier debugging.
  if (!stream) {
    try {
      const content = await runNonStreaming({
        provider,
        model,
        messages,
        system,
        temperature,
        maxTokens,
      });
      return Response.json({ intent, plan, content });
    } catch (error) {
      const message = error instanceof Error ? error.message : "completion_error";
      return Response.json({ error: message }, { status: 502 });
    }
  }

  const encoder = new TextEncoder();

  // Streaming mode: emit <plan> first, then the generator stream.
  const responseStream = new ReadableStream({
    async start(controller) {
      try {
        if (plan) enqueueSSE(controller, encoder, plan);
        for await (const chunk of streamText({
          provider,
          model,
          messages,
          system,
          temperature,
          maxTokens,
        })) {
          if (chunk) enqueueSSE(controller, encoder, chunk);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "stream_error";
        enqueueEvent(controller, encoder, "error", JSON.stringify({ message, code: error?.code }));
      } finally {
        controller.close();
      }
    },
  });

  return new Response(responseStream, { headers: { ...sseHeaders(), "X-Intent": intent } });
}
