// Provider registry and low-level streaming/completion helpers.
// This file normalizes OpenAI-compatible, Anthropic, and Gemini APIs into a single interface.
import { estimatePrompt, limitOutput, trackUsage } from "./usageLog.js";

const PROVIDERS = {
  groq: {
    id: "groq",
    label: "Groq",
    type: "openai",
    baseUrl: "https://api.groq.com/openai/v1",
    apiKeyEnv: "GROQ_API_KEY",
    defaultModel: process.env.GROQ_MODEL || "openai/gpt-oss-120b",
    fastModel: process.env.GROQ_FAST_MODEL || "openai/gpt-oss-20b",
    // The main models on Groq cannot see images.
    visionModel: process.env.GROQ_VISION_MODEL || "qwen/qwen3.8-27b",
    // Without thinking first, it reports design problems that are not there. More than "low" can pass
    // the 1,000 output tokens per minute of a free account.
    modelOptions: { "qwen/qwen3.8-27b": { reasoning_effort: "low", reasoning_format: "hidden" } },
    // Groq's default output limit cuts off full apps. Lower this for models or
    // plans with smaller limits.
    maxOutputTokens: Number(process.env.GROQ_MAX_OUTPUT_TOKENS) || 32000,
  },
  openai: {
    id: "openai",
    label: "OpenAI",
    type: "openai",
    baseUrl: "https://api.openai.com/v1",
    apiKeyEnv: "OPENAI_API_KEY",
    defaultModel: process.env.OPENAI_MODEL || "gpt-6-luna",
    fastModel: process.env.OPENAI_FAST_MODEL || "gpt-6-luna",
  },
  anthropic: {
    id: "anthropic",
    label: "Claude",
    type: "anthropic",
    baseUrl: "https://api.anthropic.com/v1",
    apiKeyEnv: "ANTHROPIC_API_KEY",
    defaultModel: process.env.ANTHROPIC_MODEL || "claude-sonnet-5-6",
    fastModel: process.env.ANTHROPIC_FAST_MODEL || "claude-haiku-5-5",
  },
  gemini: {
    id: "gemini",
    label: "Gemini",
    type: "gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    apiKeyEnv: "GEMINI_API_KEY",
    defaultModel: process.env.GEMINI_MODEL || "gemini-3.8-flash",
    fastModel: process.env.GEMINI_FAST_MODEL || "gemini-3.5-flash-lite",
  },
};

// Streaming: longest allowed gap between chunks. Non-streaming: total request time.
const STREAM_IDLE_TIMEOUT_MS = 120000;
const COMPLETION_TIMEOUT_MS = 300000;

// Anthropic requires max_tokens; a full app does not fit in a small budget.
const ANTHROPIC_DEFAULT_MAX_TOKENS = 32000;

export function getProviderConfig(providerId) {
  const key = (providerId || "").toLowerCase();
  const provider = PROVIDERS[key];
  if (!provider) {
    throw new Error(`Unsupported provider: ${providerId}`);
  }
  return provider;
}

export function resolveModel(providerId, requested, kind = "main") {
  if (requested) return requested;
  const provider = getProviderConfig(providerId);
  if (kind === "fast") return provider.fastModel || provider.defaultModel;
  if (kind === "vision") return provider.visionModel || provider.defaultModel;
  return provider.defaultModel;
}

// Placeholder values such as "your_key" count as missing.
function readApiKey(provider) {
  const apiKey = (process.env[provider.apiKeyEnv] || "").trim();
  return /^your[_-]/i.test(apiKey) ? "" : apiKey;
}

// What the provider picker shows. Never include the keys themselves.
export function listProviders() {
  return Object.values(PROVIDERS).map((provider) => ({
    id: provider.id,
    label: provider.label,
    model: provider.defaultModel,
    apiKeyEnv: provider.apiKeyEnv,
    available: Boolean(readApiKey(provider)),
  }));
}

// Used when a request does not name a provider.
export function getDefaultProviderId() {
  return listProviders().find((provider) => provider.available)?.id || "groq";
}

export function getApiKey(providerId) {
  const provider = getProviderConfig(providerId);
  const apiKey = readApiKey(provider);
  if (!apiKey) {
    throw new Error(`Missing API key for ${provider.id}. Set ${provider.apiKeyEnv}.`);
  }
  return apiKey;
}

// A message can have images: JPEG data URLs, which each provider takes in its own form.
const imageData = (dataUrl) => dataUrl.slice(dataUrl.indexOf(",") + 1);

// Normalize messages for OpenAI-compatible chat endpoints.
function buildOpenAIMessages({ system, messages }) {
  const cleaned = Array.isArray(messages) ? messages.filter(Boolean) : [];
  const filtered = cleaned
    .filter((m) => m.role === "user" || m.role === "assistant")
    .map(({ images, ...message }) =>
      images
        ? {
            ...message,
            content: [
              { type: "text", text: message.content },
              ...images.map((url) => ({ type: "image_url", image_url: { url } })),
            ],
          }
        : message
    );
  if (system) {
    return [{ role: "system", content: system }, ...filtered];
  }
  return filtered;
}

// Normalize messages for Anthropic Messages API.
function buildAnthropicMessages({ messages }) {
  const cleaned = Array.isArray(messages) ? messages.filter(Boolean) : [];
  return cleaned
    .filter((m) => m.role === "user" || m.role === "assistant")
    .map((m) => ({
      role: m.role,
      content: [
        ...(m.images || []).map((image) => ({
          type: "image",
          source: { type: "base64", media_type: "image/jpeg", data: imageData(image) },
        })),
        { type: "text", text: String(m.content || "") },
      ],
    }));
}

// Normalize messages for Gemini generateContent/streamGenerateContent.
function buildGeminiContents({ system, messages }) {
  const cleaned = Array.isArray(messages) ? messages.filter(Boolean) : [];
  const contents = [];
  if (system) {
    contents.push({
      role: "user",
      parts: [{ text: `SYSTEM:\n${system}` }],
    });
  }
  for (const m of cleaned) {
    if (m.role !== "user" && m.role !== "assistant") continue;
    contents.push({
      role: m.role === "assistant" ? "model" : "user",
      parts: [
        ...(m.images || []).map((image) => ({ inlineData: { mimeType: "image/jpeg", data: imageData(image) } })),
        { text: String(m.content || "") },
      ],
    });
  }
  return contents;
}

// Abort a request that stalls. Call touch() on activity to restart the timer.
function withTimeout(timeoutMs) {
  const controller = new AbortController();
  const abort = () =>
    controller.abort(new Error(`Provider timed out after ${timeoutMs / 1000}s without a response`));
  let timeout = setTimeout(abort, timeoutMs);
  return {
    signal: controller.signal,
    touch() {
      clearTimeout(timeout);
      timeout = setTimeout(abort, timeoutMs);
    },
    cleanup: () => clearTimeout(timeout),
  };
}

const MAX_RATE_LIMIT_WAIT_SECONDS = 60;
// Less room than this rarely fits a useful answer.
const MIN_OUTPUT_TOKENS = 1000;

function describeWait(seconds) {
  if (!(seconds > 0)) return "Try again later.";
  if (seconds < 90) return `Try again in ${Math.ceil(seconds)} seconds.`;
  if (seconds < 5400) return `Try again in ${Math.ceil(seconds / 60)} minutes.`;
  return `Try again in ${Math.ceil(seconds / 3600)} hours.`;
}

// A message the user can act on. The full reply, which can name the account, stays in the server log.
function providerError(providerId, res, body) {
  const { label, apiKeyEnv } = getProviderConfig(providerId);
  console.error(`${label} request failed (${res.status}): ${body}`);
  let detail = "";
  try {
    detail = JSON.parse(body).error?.message || "";
  } catch {
    // Not JSON.
  }
  let message = `${label} request failed (${res.status})${detail ? `: ${detail}` : ""}`;
  if (res.status === 413) {
    message = `This request is too large for your ${label} plan. Ask for a smaller change, or switch to another AI provider or plan.`;
  } else if (res.status === 429) {
    message = `${label}'s usage limit was reached. ${describeWait(Number(res.headers.get("retry-after")))}`;
  } else if (res.status === 401) {
    message = `${label} rejected the API key. Check ${apiKeyEnv} in .env.local.`;
  }
  const error = new Error(message);
  if (res.status === 413) error.code = "too_large";
  return error;
}

// Throw a readable error for non-2xx responses.
async function assertOk(res, providerId) {
  if (!res.ok) throw providerError(providerId, res, await res.text());
}

// Groq counts the prompt plus the room reserved for the answer against its limit per minute.
// Returns an answer size that fits, or null if this error is something else or nothing fits.
function fitOutputLimit(payload, body, minimum) {
  const match = /Limit (\d+), Requested (\d+)/.exec(body);
  if (!match || !payload.max_completion_tokens) return null;
  // Code averages under 4 characters per token; 3.4 leaves a margin.
  const countTokens = (content) =>
    typeof content === "string" ? content.length / 3.4 : estimatePrompt(content);
  const promptTokens = payload.messages.reduce((total, message) => total + countTokens(message.content), 0);
  const fits = Math.floor(Number(match[1]) - promptTokens);
  return fits >= minimum && fits < payload.max_completion_tokens ? fits : null;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Send a chat request, adapting once to a size limit and waiting out one short rate limit.
async function postOpenAICompatible({ providerId, payload, signal, usage, touch, minOutputTokens = MIN_OUTPUT_TOKENS }) {
  const { baseUrl } = getProviderConfig(providerId);
  let resized = false;
  let waited = false;
  while (true) {
    usage.sent(payload);
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${getApiKey(providerId)}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      signal,
    });
    usage.response(res);
    if (res.ok) return res;

    const body = await res.text();
    const smaller = res.status === 413 && !resized ? fitOutputLimit(payload, body, minOutputTokens) : null;
    const retryAfter = Number(res.headers.get("retry-after"));
    if (smaller) {
      resized = true;
      payload.max_completion_tokens = smaller;
    } else if (res.status === 429 && !waited && retryAfter > 0 && retryAfter <= MAX_RATE_LIMIT_WAIT_SECONDS) {
      waited = true;
      await sleep(retryAfter * 1000);
      touch?.();
    } else {
      throw providerError(providerId, res, body);
    }
  }
}

// Raised when the model hits its output limit: the last file would be incomplete.
function truncatedError() {
  const error = new Error(
    "The model hit its output token limit before finishing. Ask for a smaller change or use another model."
  );
  error.code = "truncated";
  return error;
}

async function fetchJson(providerId, url, options, usage) {
  const res = await fetch(url, options);
  usage.response(res);
  await assertOk(res, providerId);
  const data = await res.json();
  usage.read(data);
  return data;
}

// Parse a single SSE event into { event, data }.
function parseSSEEvent(raw) {
  const lines = raw.split(/\r?\n/);
  let event = "";
  let data = "";
  for (const line of lines) {
    if (line.startsWith("event:")) {
      event = line.slice(6).trim();
      continue;
    }
    if (line.startsWith("data:")) {
      const value = line.slice(5).replace(/^\s?/, "");
      data += value + "\n";
    }
  }
  if (data.endsWith("\n")) data = data.slice(0, -1);
  if (!event && !data) return null;
  return { event, data };
}

// Iterate over SSE events from a streaming response body.
async function* iterateSSE(response, onActivity) {
  if (!response.body) return;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    onActivity?.();
    buffer += decoder.decode(value, { stream: true });
    while (true) {
      // Gemini separates events with CRLF, the others with LF.
      const separator = buffer.match(/\r?\n\r?\n/);
      if (!separator) break;
      const rawEvent = buffer.slice(0, separator.index);
      buffer = buffer.slice(separator.index + separator[0].length);
      const parsed = parseSSEEvent(rawEvent);
      if (parsed) yield parsed;
    }
  }
  if (buffer.trim().length > 0) {
    const parsed = parseSSEEvent(buffer);
    if (parsed) yield parsed;
  }
}

// Extract incremental token deltas from OpenAI-compatible SSE payloads.
function extractOpenAIDelta(payload) {
  if (payload.error) throw new Error(payload.error.message || "Provider stream error");
  const delta = payload.choices?.[0]?.delta?.content;
  if (typeof delta === "string") return delta;
  return "";
}

// Extract final content from a non-streaming OpenAI-compatible response.
function extractOpenAIContent(payload) {
  if (payload.choices?.[0]?.finish_reason === "length") throw truncatedError();
  const content = payload.choices?.[0]?.message?.content;
  return typeof content === "string" ? content : "";
}

function assertAnthropicStop(stopReason) {
  if (stopReason === "max_tokens") throw truncatedError();
  if (stopReason === "refusal") throw new Error("The model declined this request.");
}

// Extract incremental token deltas from Anthropic SSE payloads.
function extractAnthropicDelta(payload) {
  if (payload.type === "error") {
    throw new Error(payload.error?.message || "Anthropic stream error");
  }
  if (payload.type === "message_delta") assertAnthropicStop(payload.delta?.stop_reason);
  if (payload.type === "content_block_delta") {
    const text = payload.delta?.text;
    return typeof text === "string" ? text : "";
  }
  return "";
}

// Extract final content from a non-streaming Anthropic response.
function extractAnthropicContent(payload) {
  assertAnthropicStop(payload.stop_reason);
  const parts = Array.isArray(payload.content) ? payload.content : [];
  return parts.map((p) => p.text || "").join("");
}

// Extract incremental token deltas from Gemini SSE payloads.
function extractGeminiDelta(payload) {
  if (payload.error) throw new Error(payload.error.message || "Gemini error");
  if (payload.candidates?.[0]?.finishReason === "MAX_TOKENS") throw truncatedError();
  const parts = payload.candidates?.[0]?.content?.parts || [];
  return parts.map((p) => p.text || "").join("");
}

// Extract final content from a non-streaming Gemini response.
function extractGeminiContent(payload) {
  if (payload.error) throw new Error(payload.error.message || "Gemini error");
  if (payload.candidates?.[0]?.finishReason === "MAX_TOKENS") throw truncatedError();
  const parts = payload.candidates?.[0]?.content?.parts || [];
  return parts.map((p) => p.text || "").join("");
}

// OpenAI-compatible streaming (OpenAI + Groq share this format).
async function* streamOpenAICompatible({
  providerId,
  model,
  messages,
  system,
  temperature,
  maxTokens,
  minOutputTokens,
}) {
  const provider = getProviderConfig(providerId);
  const usage = trackUsage({ provider: providerId, model });
  const payload = {
    model,
    messages: buildOpenAIMessages({ system, messages }),
    ...provider.modelOptions?.[model],
    stream: true,
    stream_options: { include_usage: true },
  };
  if (typeof temperature === "number") payload.temperature = temperature;
  const outputLimit = limitOutput(maxTokens ?? provider.maxOutputTokens, payload.messages);
  if (typeof outputLimit === "number") payload.max_completion_tokens = outputLimit;

  const { signal, touch, cleanup } = withTimeout(STREAM_IDLE_TIMEOUT_MS);
  try {
    const response = await postOpenAICompatible({ providerId, payload, signal, usage, touch, minOutputTokens });
    let truncated = false;
    for await (const evt of iterateSSE(response, touch)) {
      if (!evt?.data) continue;
      if (evt.data === "[DONE]") break;
      const payload = JSON.parse(evt.data);
      usage.read(payload);
      // The number of tokens used can follow in a later event, so read on.
      if (payload.choices?.[0]?.finish_reason === "length") truncated = true;
      const delta = extractOpenAIDelta(payload);
      if (!delta) continue;
      usage.text(delta);
      yield delta;
    }
    if (truncated) throw truncatedError();
  } finally {
    cleanup();
    usage.end();
  }
}

// OpenAI-compatible non-streaming completion.
async function completeOpenAICompatible({
  providerId,
  model,
  messages,
  system,
  temperature,
  maxTokens,
  minOutputTokens,
}) {
  const provider = getProviderConfig(providerId);
  const usage = trackUsage({ provider: providerId, model });
  const payload = {
    model,
    messages: buildOpenAIMessages({ system, messages }),
    ...provider.modelOptions?.[model],
  };
  if (typeof temperature === "number") payload.temperature = temperature;
  const outputLimit = limitOutput(maxTokens ?? provider.maxOutputTokens, payload.messages);
  if (typeof outputLimit === "number") payload.max_completion_tokens = outputLimit;

  const { signal, cleanup } = withTimeout(COMPLETION_TIMEOUT_MS);
  try {
    const res = await postOpenAICompatible({ providerId, payload, signal, usage, minOutputTokens });
    const data = await res.json();
    usage.read(data);
    return extractOpenAIContent(data);
  } finally {
    cleanup();
    usage.end();
  }
}

// Anthropic streaming via Messages API.
async function* streamAnthropic({
  model,
  messages,
  system,
  temperature,
  maxTokens,
}) {
  const apiKey = getApiKey("anthropic");
  const usage = trackUsage({ provider: "anthropic", model });
  const url = "https://api.anthropic.com/v1/messages";
  const payload = {
    model,
    messages: buildAnthropicMessages({ messages }),
    stream: true,
    max_tokens: limitOutput(typeof maxTokens === "number" ? maxTokens : ANTHROPIC_DEFAULT_MAX_TOKENS, system, messages),
  };
  if (system) payload.system = system;
  if (typeof temperature === "number") payload.temperature = temperature;

  const { signal, touch, cleanup } = withTimeout(STREAM_IDLE_TIMEOUT_MS);
  try {
    usage.sent(payload);
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      signal,
    });
    usage.response(response);
    await assertOk(response, "anthropic");
    for await (const evt of iterateSSE(response, touch)) {
      if (!evt?.data) continue;
      const payload = JSON.parse(evt.data);
      usage.read(payload);
      const delta = extractAnthropicDelta(payload);
      if (!delta) continue;
      usage.text(delta);
      yield delta;
    }
  } finally {
    cleanup();
    usage.end();
  }
}

// Anthropic non-streaming completion via Messages API.
async function completeAnthropic({
  model,
  messages,
  system,
  temperature,
  maxTokens,
}) {
  const apiKey = getApiKey("anthropic");
  const usage = trackUsage({ provider: "anthropic", model });
  const url = "https://api.anthropic.com/v1/messages";
  const payload = {
    model,
    messages: buildAnthropicMessages({ messages }),
    max_tokens: limitOutput(typeof maxTokens === "number" ? maxTokens : ANTHROPIC_DEFAULT_MAX_TOKENS, system, messages),
  };
  if (system) payload.system = system;
  if (typeof temperature === "number") payload.temperature = temperature;

  const { signal, cleanup } = withTimeout(COMPLETION_TIMEOUT_MS);
  try {
    usage.sent(payload);
    const res = await fetchJson("anthropic", url, {
      method: "POST",
      headers: {
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      signal,
    }, usage);
    return extractAnthropicContent(res);
  } finally {
    cleanup();
    usage.end();
  }
}

// Gemini streaming via streamGenerateContent (SSE).
async function* streamGemini({
  model,
  messages,
  system,
  temperature,
  maxTokens,
}) {
  const apiKey = getApiKey("gemini");
  const usage = trackUsage({ provider: "gemini", model });
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse`;
  const payload = {
    contents: buildGeminiContents({ system, messages }),
  };
  const outputLimit = limitOutput(maxTokens, payload.contents);
  if (typeof temperature === "number" || typeof outputLimit === "number") {
    payload.generationConfig = {};
    if (typeof temperature === "number") payload.generationConfig.temperature = temperature;
    if (typeof outputLimit === "number") payload.generationConfig.maxOutputTokens = outputLimit;
  }

  const { signal, touch, cleanup } = withTimeout(STREAM_IDLE_TIMEOUT_MS);
  try {
    usage.sent(payload);
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify(payload),
      signal,
    });
    usage.response(response);
    await assertOk(response, "gemini");
    for await (const evt of iterateSSE(response, touch)) {
      if (!evt?.data) continue;
      const payload = JSON.parse(evt.data);
      usage.read(payload);
      const delta = extractGeminiDelta(payload);
      if (!delta) continue;
      usage.text(delta);
      yield delta;
    }
  } finally {
    cleanup();
    usage.end();
  }
}

// Gemini non-streaming via generateContent.
async function completeGemini({
  model,
  messages,
  system,
  temperature,
  maxTokens,
}) {
  const apiKey = getApiKey("gemini");
  const usage = trackUsage({ provider: "gemini", model });
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
  const payload = {
    contents: buildGeminiContents({ system, messages }),
  };
  const outputLimit = limitOutput(maxTokens, payload.contents);
  if (typeof temperature === "number" || typeof outputLimit === "number") {
    payload.generationConfig = {};
    if (typeof temperature === "number") payload.generationConfig.temperature = temperature;
    if (typeof outputLimit === "number") payload.generationConfig.maxOutputTokens = outputLimit;
  }

  const { signal, cleanup } = withTimeout(COMPLETION_TIMEOUT_MS);
  try {
    usage.sent(payload);
    const res = await fetchJson("gemini", url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify(payload),
      signal,
    }, usage);
    return extractGeminiContent(res);
  } finally {
    cleanup();
    usage.end();
  }
}

// Unified streaming interface for all supported providers.
// minOutputTokens: fail with the code "too_large" when a small plan leaves less room than this for the answer.
export async function* streamText({
  provider,
  model,
  messages,
  system,
  temperature,
  maxTokens,
  minOutputTokens,
}) {
  const providerId = provider || "groq";
  const resolvedModel = resolveModel(providerId, model, "main");
  const config = getProviderConfig(providerId);

  if (config.type === "openai") {
    yield* streamOpenAICompatible({
      providerId,
      model: resolvedModel,
      messages,
      system,
      temperature,
      maxTokens,
      minOutputTokens,
    });
    return;
  }
  if (config.type === "anthropic") {
    yield* streamAnthropic({
      model: resolvedModel,
      messages,
      system,
      temperature,
      maxTokens,
    });
    return;
  }
  if (config.type === "gemini") {
    yield* streamGemini({
      model: resolvedModel,
      messages,
      system,
      temperature,
      maxTokens,
    });
    return;
  }

  throw new Error(`Streaming not supported for provider: ${providerId}`);
}

// Unified non-streaming interface for all supported providers.
// minOutputTokens: fail with the code "too_large" when a small plan leaves less room than this for the answer.
export async function completeText({
  provider,
  model,
  messages,
  system,
  temperature,
  maxTokens,
  minOutputTokens,
}) {
  const providerId = provider || "groq";
  const resolvedModel = resolveModel(providerId, model, "main");
  const config = getProviderConfig(providerId);

  if (config.type === "openai") {
    return completeOpenAICompatible({
      providerId,
      model: resolvedModel,
      messages,
      system,
      temperature,
      maxTokens,
      minOutputTokens,
    });
  }
  if (config.type === "anthropic") {
    return completeAnthropic({
      model: resolvedModel,
      messages,
      system,
      temperature,
      maxTokens,
    });
  }
  if (config.type === "gemini") {
    return completeGemini({
      model: resolvedModel,
      messages,
      system,
      temperature,
      maxTokens,
    });
  }

  throw new Error(`Completion not supported for provider: ${providerId}`);
}
