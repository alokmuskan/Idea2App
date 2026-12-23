// Records tokens, time and rate limits of each AI request when AI_USAGE_LOG names a file.
// Used by the benchmark (bench/run.mjs). It never records prompts, answers or keys.
import { appendFileSync } from "node:fs";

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
  return {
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
      const usage = readUsage(payload);
      if (usage?.input !== undefined) entry.input = usage.input;
      if (usage?.output !== undefined) entry.output = usage.output;
    },
    end() {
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
