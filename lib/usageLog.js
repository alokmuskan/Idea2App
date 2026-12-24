// Counts the tokens of AI requests: for the daily limit (lib/usageLimit.js) and for the log below.
//
// Records tokens, time and rate limits of each AI request when AI_USAGE_LOG names a file.
// Used by the benchmark (bench/run.mjs). It never records prompts, answers or keys.
import { AsyncLocalStorage } from "node:async_hooks";
import { appendFileSync } from "node:fs";

const meters = new AsyncLocalStorage();

// Assumed for an answer whose size the provider did not report.
const UNKNOWN_OUTPUT_TOKENS = 4000;
const MIN_OUTPUT_TOKENS = 1000;
const MAX_OUTPUT_TOKENS = 32000;

// A careful estimate: words take about 4 characters per token, but digits and symbols can take one
// each, and other scripts more. Estimating too little would let a request pass the limit.
export function estimateTokens(text) {
  const symbols = text.match(/[\x21-\x40\x5b-\x60\x7b-\x7e]/g)?.length || 0;
  const otherScripts = text.replace(/[\x00-\x7f]+/g, "");
  const words = text.length - symbols - otherScripts.length;
  return Math.ceil(words / 4 + symbols + Buffer.byteLength(otherScripts) / 2);
}

// Groq counts 2,048 per image, and the others about the same for screenshots of this size.
const IMAGE_TOKENS = 2500;

export const estimateImages = (count) => count * IMAGE_TOKENS;

// The size of a request's messages in any provider's format. Images are recognized by their place in
// the request, never by their text: a user could write something that looks like one.
export function estimatePrompt(prompt) {
  let images = 0;
  const text = JSON.stringify(prompt, (key, value) => {
    const isImage = value?.type === "image_url" || value?.type === "image" || (key === "inlineData" && value?.mimeType);
    if (!isImage) return value;
    images += 1;
    return "image";
  });
  return estimateTokens(text) + estimateImages(images);
}

// Runs work(totals) and adds up the tokens of every AI request made in it, also in streams it starts.
// budget: the most they may use together, or null.
export function meterUsage(budget, work) {
  const totals = { tokens: 0, budget };
  return meters.run(totals, () => work(totals));
}

// The output limit for the next AI request, so that it stays within the budget.
// Throws when the prompt leaves no room for an answer.
export function limitOutput(maxTokens, ...prompt) {
  const totals = meters.getStore();
  if (!totals || totals.budget === null) return maxTokens;
  const left = totals.budget - totals.tokens - estimatePrompt(prompt);
  if (left < MIN_OUTPUT_TOKENS) {
    throw new Error("This request is too large for the AI tokens that are left for today. Try a smaller change.");
  }
  return Math.min(maxTokens ?? MAX_OUTPUT_TOKENS, left);
}

// Token counts from any provider's payload, or null when it has none.
export function readUsage(payload) {
  const usage = payload?.usage || payload?.x_groq?.usage || payload?.message?.usage;
  if (usage) {
    return {
      input: usage.prompt_tokens ?? usage.input_tokens,
      output: usage.completion_tokens ?? usage.output_tokens,
    };
  }
  const gemini = payload?.usageMetadata;
  if (!gemini) return null;
  return {
    input: gemini.promptTokenCount,
    output: (gemini.candidatesTokenCount || 0) + (gemini.thoughtsTokenCount || 0),
  };
}

export function trackUsage({ provider, model }) {
  const startedAt = Date.now();
  const entry = { provider, model, status: null, input: 0, output: 0 };
  const totals = meters.getStore();
  let answerTokens = 0;
  let sentPayload = null;
  let hitLimit = false;
  let outputReported = false;
  return {
    // Call right before sending. Without an answer, the provider may still have done the work.
    sent(payload) {
      sentPayload = payload;
      entry.status = null;
    },
    response(res) {
      entry.status = res.status;
      const limits = {};
      res.headers.forEach((value, name) => {
        if (name === "retry-after" || name.startsWith("x-ratelimit-")) limits[name] = value;
      });
      if (Object.keys(limits).length) entry.limits = limits;
    },
    // Streams repeat running totals, so the latest value replaces earlier ones.
    read(payload) {
      if (payload?.choices?.[0]?.finish_reason === "length") hitLimit = true;
      const usage = readUsage(payload);
      if (usage?.input !== undefined) entry.input = usage.input;
      if (usage?.output !== undefined) {
        entry.output = usage.output;
        outputReported = true;
      }
    },
    // Streams that stop early report no output or too little, so its length is counted too.
    text(delta) {
      answerTokens += estimateTokens(delta);
    },
    end() {
      // A provider that refuses a request does not charge for it.
      if (totals && sentPayload && (entry.status === null || entry.status === 200)) {
        const input = entry.input || estimatePrompt(sentPayload);
        const unreported = hitLimit ? sentPayload.max_completion_tokens : UNKNOWN_OUTPUT_TOKENS;
        const output = outputReported ? entry.output : unreported || UNKNOWN_OUTPUT_TOKENS;
        totals.tokens += input + Math.max(output, answerTokens);
      }
      if (!process.env.AI_USAGE_LOG) return;
      const line = JSON.stringify({ at: new Date(startedAt).toISOString(), ...entry, ms: Date.now() - startedAt });
      try {
        appendFileSync(process.env.AI_USAGE_LOG, `${line}\n`);
      } catch (error) {
        console.error("Could not write AI_USAGE_LOG:", error.message);
      }
    },
  };
}
