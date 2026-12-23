// Compares two versions of a project, line by line.
const CONTEXT_LINES = 2;
// Above this, finding the smallest difference would freeze the page.
const MAX_CELLS = 4_000_000;

const splitLines = (text) => (text ? text.replace(/\r?\n$/, "").split(/\r?\n/) : []);

// Returns [{ type: "same" | "added" | "removed", text }].
export function diffLines(before, after) {
  const a = splitLines(before);
  const b = splitLines(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a.at(-1 - end) === b.at(-1 - end)) end += 1;

  const oldPart = a.slice(start, a.length - end);
  const newPart = b.slice(start, b.length - end);
  const lines = a.slice(0, start).map((text) => ({ type: "same", text }));
  let i = 0;
  let j = 0;
  if (oldPart.length * newPart.length <= MAX_CELLS) {
    // common[i][j]: how many lines the rest of both parts have in common.
    const common = Array.from({ length: oldPart.length + 1 }, () => new Uint32Array(newPart.length + 1));
    for (let x = oldPart.length - 1; x >= 0; x -= 1) {
      for (let y = newPart.length - 1; y >= 0; y -= 1) {
        common[x][y] =
          oldPart[x] === newPart[y] ? common[x + 1][y + 1] + 1 : Math.max(common[x + 1][y], common[x][y + 1]);
      }
    }
    while (i < oldPart.length && j < newPart.length) {
      if (oldPart[i] === newPart[j]) {
        lines.push({ type: "same", text: oldPart[i] });
        i += 1;
        j += 1;
      } else if (common[i + 1][j] >= common[i][j + 1]) {
        lines.push({ type: "removed", text: oldPart[i] });
        i += 1;
      } else {
        lines.push({ type: "added", text: newPart[j] });
        j += 1;
      }
    }
  }
  lines.push(...oldPart.slice(i).map((text) => ({ type: "removed", text })));
  lines.push(...newPart.slice(j).map((text) => ({ type: "added", text })));
  lines.push(...a.slice(a.length - end).map((text) => ({ type: "same", text })));
  return lines;
}

// Keeps the changed lines and a little around them; { type: "skipped", count } marks the gaps.
export function shortenDiff(lines) {
  const keep = new Set();
  lines.forEach((line, index) => {
    if (line.type === "same") return;
    for (let near = index - CONTEXT_LINES; near <= index + CONTEXT_LINES; near += 1) keep.add(near);
  });
  const short = [];
  lines.forEach((line, index) => {
    if (keep.has(index)) short.push(line);
    else if (short.at(-1)?.type === "skipped") short.at(-1).count += 1;
    else short.push({ type: "skipped", count: 1 });
  });
  return short;
}

// Returns [{ path, status: "added" | "changed" | "removed", before, after }], sorted by path.
export function compareFiles(before, after) {
  const old = new Map(before.map((file) => [file.path, file.content]));
  const current = new Map(after.map((file) => [file.path, file.content]));
  return [...new Set([...old.keys(), ...current.keys()])]
    .filter((path) => old.get(path) !== current.get(path))
    .sort()
    .map((path) => ({
      path,
      status: !old.has(path) ? "added" : !current.has(path) ? "removed" : "changed",
      before: old.get(path) || "",
      after: current.get(path) || "",
    }));
}
