// Fixes for common mistakes in generated apps that need no AI call.

// Models often import a package without adding it to package.json. Well-known ones are added
// here without an AI call. Other names are left to self-healing: installing whatever name a
// model makes up could pull in a malicious package.
// Versions work with React 18 and match the APIs that models usually write.
const KNOWN_PACKAGES = {
  "@dnd-kit/core": "^6.3.1",
  "@dnd-kit/sortable": "^10.0.0",
  "@dnd-kit/utilities": "^3.2.2",
  "@headlessui/react": "^2.2.0",
  "@heroicons/react": "^2.2.0",
  "@supabase/supabase-js": "^2.121.0",
  axios: "^1.7.0",
  "chart.js": "^4.4.0",
  classnames: "^2.5.1",
  clsx: "^2.1.1",
  "date-fns": "^4.1.0",
  dayjs: "^1.11.13",
  dompurify: "^3.2.0",
  "framer-motion": "^11.18.0",
  html2canvas: "^1.4.1",
  jspdf: "^4.2.1",
  lodash: "^4.17.21",
  "lucide-react": "^0.468.0",
  marked: "^15.0.0",
  nanoid: "^5.1.0",
  "prop-types": "^15.8.1",
  "react-chartjs-2": "^5.3.0",
  "react-hook-form": "^7.54.0",
  "react-hot-toast": "^2.5.0",
  "react-icons": "^5.4.0",
  "react-markdown": "^9.0.0",
  "react-router-dom": "^6.26.0",
  "react-toastify": "^11.0.0",
  recharts: "^2.15.0",
  uuid: "^11.1.0",
  zustand: "^5.0.0",
};

const IMPORT = /(?:\bfrom\s*|\bimport\s*\(?\s*)["']([^"'./][^"']*)["']/g;

function importedPackages(files) {
  const names = new Set();
  for (const { path, content } of files) {
    if (!/^src\/.*\.[jt]sx?$/.test(path)) continue;
    for (const [, specifier] of content.matchAll(IMPORT)) {
      names.add(specifier.split("/").slice(0, specifier.startsWith("@") ? 2 : 1).join("/"));
    }
  }
  return names;
}

// Without this script tag the page stays blank and reports no error.
// Returns index.html with the tag added, or null when nothing is missing.
export function addEntryScript(files) {
  const html = files.find((file) => file.path === "index.html");
  const entry = files.find((file) => /^src\/(main|index)\.[jt]sx?$/.test(file.path));
  if (!html || !entry || /<script\b[^>]*\bsrc\s*=\s*["'][^"']*src\//i.test(html.content)) return null;
  if (/import\s*\(?\s*["'][^"']*src\//.test(html.content)) return null;
  const tag = `<script type="module" src="/${entry.path}"></script>`;
  const content = /<\/body>/i.test(html.content)
    ? html.content.replace(/<\/body>/i, (end) => `  ${tag}\n  ${end}`)
    : `${html.content}\n${tag}\n`;
  return { path: "index.html", content };
}

// Returns package.json with missing well-known packages added, or null when nothing is missing.
export function addMissingPackages(files) {
  const manifest = files.find((file) => file.path === "package.json");
  if (!manifest) return null;
  let pkg;
  try {
    pkg = JSON.parse(manifest.content);
  } catch {
    return null;
  }
  const missing = [...importedPackages(files)].filter(
    (name) =>
      Object.hasOwn(KNOWN_PACKAGES, name) && !pkg.dependencies?.[name] && !pkg.devDependencies?.[name]
  );
  if (!missing.length) return null;
  pkg.dependencies = { ...pkg.dependencies };
  for (const name of missing.sort()) pkg.dependencies[name] = KNOWN_PACKAGES[name];
  return { path: "package.json", content: JSON.stringify(pkg, null, 2) };
}
