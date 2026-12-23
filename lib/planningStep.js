// Planning step to produce a <plan> block before generation.
import { completeText, resolveModel } from "./providers.js";

// Extract a <plan> block or wrap raw text into one.
function extractPlan(text) {
  if (!text) return "";
  const match = text.match(/<plan>[\s\S]*?<\/plan>/i);
  if (match) return match[0];
  // Drop stray or unclosed <plan> tags before wrapping.
  const trimmed = text.replace(/<\/?plan>/gi, "").trim();
  if (!trimmed) return "";
  return `<plan>\n${trimmed}\n</plan>`;
}

// Pull the most recent user message for planning context.
function lastUserMessage(messages) {
  if (!Array.isArray(messages)) return "";
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (msg?.role === "user" && typeof msg.content === "string") return msg.content;
  }
  return "";
}

// Runs a fast planning model, with the main model as a fallback.
export async function runPlanningStep({
  messages,
  projectState,
  provider,
  model,
  previousPlan,
}) {
  const plannerOverride = process.env.PLANNER_MODEL || null;
  // The user's choice of provider applies to planning too, unless PLANNER_PROVIDER is set.
  const providerId = process.env.PLANNER_PROVIDER || provider || "groq";

  const userMessage = lastUserMessage(messages);

  const system =
    "You are a planning assistant for an AI app builder. " +
    "Output ONLY a <plan> block with a short ordered list of tasks. " +
    "No commentary, no extra tags. " +
    "The app is a frontend-only React + Vite app with Tailwind CSS and React Router, running in the browser. " +
    "Never plan a backend, database, server-side auth, email service, or deployment; " +
    "use realistic sample data and localStorage instead. " +
    "Each step is one concrete page, component, or feature to build, not research, design, or testing.";

  const prompt =
    "Create a concise implementation plan for the request.\n\n" +
    `Project State JSON:\n${JSON.stringify(projectState || {})}\n\n` +
    `User Request:\n${userMessage}\n\n` +
    (previousPlan ? `The user rejected this plan, so take a different approach:\n${previousPlan}\n\n` : "") +
    "Return only a <plan> block with 3-7 steps.";

  let output = "";
  let lastError = null;
  // Try the fast model first, then the main one.
  const models = new Set(
    ["fast", "main"].map((kind) => resolveModel(providerId, plannerOverride || model, kind))
  );
  for (const candidate of models) {
    try {
      output = await completeText({
        provider: providerId,
        model: candidate,
        messages: [{ role: "user", content: prompt }],
        system,
        // Room for reasoning models, which spend output tokens before answering.
        maxTokens: 8192,
      });
    } catch (error) {
      lastError = error;
    }
    if (output) break;
  }

  if (!output && lastError) throw lastError;
  return extractPlan(output);
}
