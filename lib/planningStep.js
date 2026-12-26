// Planning step to produce a <plan> block before generation.
import {
  DATA_INSTRUCTIONS,
  EXTENSION_INSTRUCTIONS,
  parseDataExtension,
  parseDataModel,
  plannerDatabaseRules,
} from "./backendPrompt.js";
import { parseBrand, SYMBOL_NAMES } from "./brand.js";
import { completeText, resolveModel } from "./providers.js";

// Extract a <plan> block or wrap raw text into one.
function extractPlan(output) {
  if (!output) return "";
  const text = output.replace(/<data>[\s\S]*?<\/data>/gi, "");
  const match = text.match(/<plan>[\s\S]*?<\/plan>/i);
  if (match) return match[0];
  // Drop stray or unclosed <plan> tags before wrapping.
  const trimmed = text.replace(/<\/?plan>|<brand\b[^>]*>|<\/brand>/gi, "").trim();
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

// Ask for a name and logo in the same call, so branding costs no extra request.
function brandInstructions(currentName) {
  return (
    "\n\nAfter the <plan> block, output one line that brands the app:\n" +
    '<brand name="..." symbol="..." from="#rrggbb" to="#rrggbb" />\n' +
    (currentName
      ? `The app is called "${currentName}". Keep that name unless the user asks for a different one.\n`
      : "name: a short, memorable product name of 1-2 words, unless the user gave one.\n") +
    `symbol: the best fit from this list: ${SYMBOL_NAMES.join(", ")}.\n` +
    "from and to: two rich colors for the logo gradient that suit the product."
  );
}

// Returns { plan, brand, dataModel }; brand is null unless withBrand is set and the model gave a usable one.
// withData: also plan what the app stores in its database; fails without a valid description of it.
// dataModel: the tables of an app that already has a database.
// extendData: the plan may add to them; the returned dataModel is then the extended one, or null if nothing is new.
// paths: the files of an app that exists already, so the plan can name the ones to change.
// Runs a fast planning model, with the main model as a fallback.
export async function runPlanningStep({
  messages,
  projectState,
  provider,
  model,
  previousPlan,
  withBrand = false,
  brandName = "",
  withData = false,
  dataModel = null,
  extendData = false,
  paths = [],
}) {
  const mayExtend = extendData && dataModel !== null;
  const plannerOverride = process.env.PLANNER_MODEL || null;
  // The user's choice of provider applies to planning too, unless PLANNER_PROVIDER is set.
  const providerId = process.env.PLANNER_PROVIDER || provider || "groq";

  const userMessage = lastUserMessage(messages);

  const system =
    "You are a planning assistant for an AI app builder. " +
    "Output a <plan> block with a short ordered list of tasks. " +
    "No commentary, and no tags the user did not ask for. " +
    "The app is a frontend-only React + Vite app with Tailwind CSS and React Router, running in the browser. " +
    (withData || dataModel
      ? plannerDatabaseRules(dataModel, mayExtend)
      : "Never plan a backend, database, server-side auth, email service, or deployment; " +
        "use realistic sample data and localStorage instead.") +
    " Each step is one concrete page, component, or feature to build, not research, design, or testing.";

  const prompt =
    "Create a concise implementation plan for the request.\n\n" +
    `Project State JSON:\n${JSON.stringify(projectState || {})}\n\n` +
    `User Request:\n${userMessage}\n\n` +
    (previousPlan ? `The user rejected this plan, so take a different approach:\n${previousPlan}\n\n` : "") +
    (paths.length
      ? `Files of the app:\n${paths.join("\n")}\n\nThe <plan> block has 1-5 steps for this request only, without code. ` +
        "Each step names the files it changes or adds by their full path. Change as few files as possible."
      : "The <plan> block has 3-7 steps.") +
    (withData ? DATA_INSTRUCTIONS : "") +
    (mayExtend ? EXTENSION_INSTRUCTIONS : "") +
    (withBrand ? brandInstructions(brandName) : "") +
    (withData || mayExtend || withBrand ? "" : " Return only the <plan> block.");

  let output = "";
  let lastError = null;
  let plannedData = null;
  let correction = "";
  // Try the fast model first, then the main one.
  const models = new Set(
    ["fast", "main"].map((kind) => resolveModel(providerId, plannerOverride || model, kind))
  );
  for (const candidate of models) {
    try {
      output = await completeText({
        provider: providerId,
        model: candidate,
        messages: [{ role: "user", content: prompt + correction }],
        system,
        // Room for reasoning models, which spend output tokens before answering.
        maxTokens: 8192,
      });
      if (output && withData) plannedData = parseDataModel(output);
      if (output && mayExtend) plannedData = parseDataExtension(output, dataModel);
    } catch (error) {
      lastError = error;
      // The error says what to correct, which helps the next model.
      if (output) correction = `\n\nAn earlier answer was refused: ${error.message}`;
      output = "";
    }
    if (output) break;
  }

  if (!output && lastError) throw lastError;
  return { plan: extractPlan(output), brand: withBrand ? parseBrand(output) : null, dataModel: plannedData };
}
