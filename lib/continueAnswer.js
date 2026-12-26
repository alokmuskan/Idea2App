// Builds the request that finishes an answer which hit the output limit.
// Small plans count the prompt and the answer together, so sending the whole partial answer back
// would leave no room to continue. The finished files are summarized instead.
import { importPath, LOCAL_IMPORT, resolveImport } from "./fixContext.js";

const MAX_OUTLINE_CHARS = 6000;
// Lines that other files depend on: imports, exports, component props and context values.
const OUTLINE_LINE = /^\s*(import|export)\b|^\s*(async\s+)?function\s+\w|^\s*const\s+\w+\s*=\s*(async\s*)?\(|\bvalue=\{/;

const cleanPath = (path) => path.replace(/^(\.?\/)+/, "");

function outline({ path, content }) {
  if (!/\.[jt]sx?$/.test(path)) return "";
  return content
    .split(/\r?\n/)
    .filter((line) => OUTLINE_LINE.test(line))
    .map((line) => line.trim().slice(0, 200))
    .join("\n");
}

// Files that the finished ones import but that do not exist yet.
export function findMissingFiles(finished, existing = []) {
  const files = [...existing, ...finished].map((file) => ({ ...file, path: cleanPath(file.path) }));
  const paths = new Set(files.map((file) => file.path));
  const missing = new Set();
  for (const { path, content } of finished) {
    if (!/\.[jt]sx?$/.test(path)) continue;
    for (const [, specifier] of content.matchAll(LOCAL_IMPORT)) {
      if (!resolveImport(cleanPath(path), specifier, paths)) missing.add(importPath(cleanPath(path), specifier));
    }
  }
  return [...missing];
}

// finished: the complete files received so far. Returns the messages for the next request.
export function continueMessages(messages, finished, existing = []) {
  const missing = findMissingFiles(finished, existing);
  let room = MAX_OUTLINE_CHARS;
  const outlines = finished.map((file) => {
    const lines = outline(file);
    if (!lines || lines.length > room) return `--- ${file.path} ---`;
    room -= lines.length;
    return `--- ${file.path} ---\n${lines}`;
  });
  const note = [
    "Your previous answer to this request was cut off because it was too long. The files below are finished " +
      "and saved. Only their most important lines are shown.",
    outlines.join("\n"),
    missing.length ? `These files are imported but do not exist yet: ${missing.join(", ")}` : "",
    "Output only the files that are still missing to complete the request, in the same format as before. " +
      "Do not repeat finished files. Match the names, props and exports shown above. Keep the code short.",
  ]
    .filter(Boolean)
    .join("\n\n");
  // Added to the last message, because some providers expect user and assistant to take turns.
  const last = messages.at(-1);
  return [...messages.slice(0, -1), { ...last, content: `${last.content}\n\n${note}` }];
}
