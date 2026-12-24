import { createStreamParser } from "./parser.js";

function extractSSEData(eventBlock) {
  return eventBlock
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => {
      const raw = line.slice(5); // Remove "data:" prefix
      // Attempt base64 decode (new format). Fall back to raw if not valid base64.
      try {
        // Use atob() for browser-compatible base64 decoding
        return decodeURIComponent(escape(atob(raw.trim())));
      } catch {
        // Fall back to raw if not valid base64 (e.g., legacy plain-text SSE)
        return raw;
      }
    })
    .join("");
}

// Returns the text of a named event, or null for other events.
function readNamedEvent(eventBlock, name) {
  if (eventBlock.match(/^event:[ \t]*(\S+)/m)?.[1] !== name) return null;
  return eventBlock
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trim())
    .join("\n");
}

// The server reports provider failures as a named "error" event with a JSON body.
function throwIfErrorEvent(eventBlock) {
  const raw = readNamedEvent(eventBlock, "error");
  if (raw === null) return;
  let detail = {};
  try {
    detail = JSON.parse(raw);
  } catch {
    detail = { message: raw };
  }
  const error = new Error(detail.message || "Generation failed");
  error.code = detail.code;
  throw error;
}

async function emitParsedEvents(events, handlers) {
  for (const event of events) {
    if (event.type === "file" && typeof handlers.onFile === "function") {
      await handlers.onFile(event);
    }
    if (event.type === "shell" && typeof handlers.onShell === "function") {
      await handlers.onShell(event);
    }
    if (event.type === "plan" && typeof handlers.onPlan === "function") {
      await handlers.onPlan(event);
    }
  }
}

export async function consumeSSEStream(readableStream, handlers = {}) {
  const parser = createStreamParser();
  const decoder = new TextDecoder();
  const reader = readableStream.getReader();
  let sseBuffer = "";
  let fullText = "";

  async function handleBlock(eventBlock) {
    throwIfErrorEvent(eventBlock);
    const dataModel = readNamedEvent(eventBlock, "data-model");
    if (dataModel !== null) {
      handlers.onDataModel?.(JSON.parse(dataModel));
      return;
    }
    const payload = extractSSEData(eventBlock);
    if (payload && payload !== "[DONE]") {
      fullText += payload;
      await emitParsedEvents(parser.push(payload), handlers);
    }
  }

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;

      sseBuffer += decoder.decode(value, { stream: true });

      let boundary = sseBuffer.search(/\r?\n\r?\n/);
      while (boundary !== -1) {
        const eventBlock = sseBuffer.slice(0, boundary);
        const separatorLength = sseBuffer[boundary] === "\r" ? 4 : 2;
        sseBuffer = sseBuffer.slice(boundary + separatorLength);

        await handleBlock(eventBlock);

        boundary = sseBuffer.search(/\r?\n\r?\n/);
      }
    }

    if (sseBuffer.trim()) await handleBlock(sseBuffer);

    await emitParsedEvents(parser.flush(), handlers);
    return fullText;
  } finally {
    reader.releaseLock();
  }
}