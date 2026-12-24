// Picks the files an automatic fix needs, so the request stays small and fast.
const ENTRY_FILES = ["package.json", "index.html", "src/main.jsx", "src/App.jsx"];
export const LOCAL_IMPORT = /(?:\bfrom\s*|\bimport\s*\(?\s*)["'](\.[^"']+)["']/g;

// "../data/books.js" relative to the importing file, as a project path.
export function importPath(from, specifier) {
  const parts = from.split("/").slice(0, -1);
  for (const part of specifier.split("/")) {
    if (part === "..") parts.pop();
    else if (part !== ".") parts.push(part);
  }
  return parts.join("/");
}

// The extension may be left out of an import.
export function resolveImport(from, specifier, paths) {
  const base = importPath(from, specifier);
  return ["", ".jsx", ".js", ".tsx", ".ts", "/index.jsx", "/index.js"]
    .map((ending) => base + ending)
    .find((path) => paths.has(path));
}

// Returns { files, omitted }: files named in the trace, everything they import or are
// imported by, and the entry files. Without a named file, the whole project is needed.
// withImporters: false leaves out the files that import a named one, for when space is short.
export function selectFixFiles(files, trace, { withImporters = true } = {}) {
  const paths = new Set(files.map((file) => file.path));
  const isNamed = (path) =>
    new RegExp(`(^|[^\\w/.-])${path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`).test(trace);
  const named = new Set([...paths].filter((path) => path.startsWith("src/") && isNamed(path)));
  if (!named.size) return { files, omitted: [] };

  const wanted = new Set([...named, ...ENTRY_FILES]);
  for (const { path, content } of files) {
    for (const [, specifier] of content.matchAll(LOCAL_IMPORT)) {
      const target = resolveImport(path, specifier, paths);
      if (!target) continue;
      if (named.has(path)) wanted.add(target);
      if (withImporters && named.has(target)) wanted.add(path);
    }
  }
  // Broken files come first, in case the server has to cut the list short.
  const selected = files.filter((file) => wanted.has(file.path));
  selected.sort((a, b) => Number(named.has(b.path)) - Number(named.has(a.path)));
  return { files: selected, omitted: [...paths].filter((path) => !wanted.has(path)) };
}
