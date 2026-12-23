// Intent classifier used to route requests into create/refine/debug/explain.
import { completeText, resolveModel } from "./providers.js";

// Pull the most recent user message for classification.
function lastUserMessage(messages) {
  if (!Array.isArray(messages)) return "";
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (msg?.role === "user" && typeof msg.content === "string") return msg.content;
  }
  return "";
}

// Heuristic signal: if we have prior structure, refinements are more likely.
function hasProjectState(projectState) {
  if (!projectState || typeof projectState !== "object") return false;
  // "routes" is excluded: it defaults to ["/"] even before anything is built.
  const keys = ["components", "dependencies", "recentFiles"];
  return keys.some((k) => Array.isArray(projectState[k]) && projectState[k].length > 0);
}

// Fallback heuristic when model-based classification fails.
export function heuristicIntent({ messages, projectState }) {
  const text = lastUserMessage(messages).toLowerCase();
  if (!text) return "create";

  if (/\b(errors?|exception|stack trace|crash(es|ed|ing)?|bugs?|fix(es)?|broken)\b/.test(text)) return "debug";
  if (/\b(explain|describe|how does|what does|why does)\b/.test(text)) return "explain";

  const hasState = hasProjectState(projectState);
  if (hasState && /(change|update|modify|add|remove|refine|tweak|improve|adjust)/.test(text)) {
    return "refine";
  }

  return "create";
}

// Model-backed classification with heuristic fallback.
export async function classifyIntent({
  messages,
  projectState,
  provider,
  model,
}) {
  const classifierProvider = process.env.CLASSIFIER_PROVIDER || (process.env.OPENAI_API_KEY ? "openai" : provider || "groq");
  const classifierModel = resolveModel(classifierProvider, model, "fast");
  const userMessage = lastUserMessage(messages);

  const system =
    "You are an intent classifier for an AI app builder. " +
    "Return exactly one word from: create, refine, debug, explain. " +
    "No punctuation or extra text.";

  const context = {
    projectState: projectState || {},
    message: userMessage,
  };

  const prompt =
    "Classify the user intent based on the latest message and project state.\n\n" +
    `Project State JSON:\n${JSON.stringify(context.projectState)}\n\n` +
    `User Message:\n${context.message}\n\n` +
    "Return only one word: create, refine, debug, or explain.";

  try {
    const output = await completeText({
      provider: classifierProvider,
      model: classifierModel,
      messages: [{ role: "user", content: prompt }],
      system,
      // Room for reasoning models, which spend output tokens before answering.
      maxTokens: 1024,
    });
    const match = String(output || "").toLowerCase().match(/\b(create|refine|debug|explain)\b/);
    if (match) return match[1];
  } catch {
    // Fall through to heuristic.
  }

  return heuristicIntent({ messages, projectState });
}
