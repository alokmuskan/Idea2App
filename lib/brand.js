// The generated app's name and logo. The AI picks a name, a symbol and two colors; the SVG is
// drawn here, so it always looks clean and can never contain AI-written markup.
const SYMBOLS = {
  bag: "M6 8h12l1 12H5L6 8zM9 8V7a3 3 0 0 1 6 0v1",
  bolt: "M13 3 5 14h6l-1 7 8-11h-6l1-7z",
  book: "M12 7c-2-2-5-2-8-2v13c3 0 6 0 8 2 2-2 5-2 8-2V5c-3 0-6 0-8 2zM12 7v13",
  calendar: "M4 7h16v13H4zM4 11h16M8 4v5M16 4v5",
  camera: "M4 8h4l2-3h4l2 3h4v11H4zM12 16a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
  chart: "M5 20v-7M12 20V4M19 20V9",
  chat: "M4 5h16v11h-9l-4 4v-4H4z",
  check: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM8 12l3 3 5-6",
  code: "M8 7l-5 5 5 5M16 7l5 5-5 5M13.5 5l-3 14",
  document: "M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6",
  food: "M7 3v7a2 2 0 0 0 2 2v9M5 3v5M9 3v9M17 21V3c-3 1-4 5-4 9h4",
  heart: "M12 20C5 15 3 12 3 9a4.5 4.5 0 0 1 9-1.500A4.5 4.5 0 0 1 21 9c0 3-2 6-9 11z",
  home: "M4 11l8-7 8 7v9h-5v-6H9v6H4z",
  leaf: "M5 19C4 10 9 4 20 4c0 11-6 16-15 15zM5 19l8-8",
  link: "M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1",
  map: "M12 21c5-5 7-8 7-11a7 7 0 0 0-14 0c0 3 2 6 7 11zM12 12a2 2 0 1 0 0-4 2 2 0 0 0 0 4z",
  music: "M9 18V6l10-2v12M9 18a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0zM19 16a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0z",
  people: "M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM3 20c0-4 2-6 6-6s6 2 6 6M16 5a3 3 0 0 1 0 6M18 14c2 1 3 3 3 6",
  star: "M12 3l2.7 5.8 6.3.8-4.6 4.3 1.2 6.2-5.6-3.1-5.6 3.1 1.2-6.200L3 9.600l6.3-.800z",
};
const DEFAULT_SYMBOL = "star";
const DEFAULT_COLORS = ["#0f766e", "#0e7490"];
const MAX_NAME_LENGTH = 30;

export const SYMBOL_NAMES = Object.keys(SYMBOLS);

// Contrast of a "#rrggbb" color against white (WCAG).
function contrastWithWhite(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const value = parseInt(hex.slice(i, i + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05);
}

// Darken a color until the white symbol stands out on it.
function toLogoColor(value, fallback) {
  let hex = /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : fallback;
  while (contrastWithWhite(hex) < 3) {
    const channels = [1, 3, 5].map((i) => Math.floor(parseInt(hex.slice(i, i + 2), 16) * 0.9));
    hex = `#${channels.map((c) => c.toString(16).padStart(2, "0")).join("")}`;
  }
  return hex;
}

// Accepts anything (AI output, request bodies, saved data). Returns null without a usable name.
export function sanitizeBrand(raw) {
  if (!raw || typeof raw !== "object") return null;
  const name = String(raw.name || "")
    .replace(/[^\p{L}\p{M}\p{N} &'.+-]/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_NAME_LENGTH)
    .trim();
  if (!name) return null;
  return {
    name,
    symbol: SYMBOL_NAMES.includes(raw.symbol) ? raw.symbol : DEFAULT_SYMBOL,
    from: toLogoColor(raw.from, DEFAULT_COLORS[0]),
    to: toLogoColor(raw.to, DEFAULT_COLORS[1]),
  };
}

// Read <brand name="..." symbol="..." from="#..." to="#..." /> from the planner's reply.
export function parseBrand(text) {
  const tag = String(text || "").match(/<brand\b[^>]*>/i)?.[0];
  if (!tag) return null;
  const attribute = (key) => tag.match(new RegExp(`\\b${key}\\s*=\\s*(["'])(.*?)\\1`, "i"))?.[2];
  return sanitizeBrand({
    name: attribute("name"),
    symbol: attribute("symbol")?.toLowerCase(),
    from: attribute("from"),
    to: attribute("to"),
  });
}

export function renderLogo(brand) {
  const { symbol, from, to } = sanitizeBrand(brand);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" width="48" height="48">
  <defs>
    <linearGradient id="logo-bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${from}" />
      <stop offset="1" stop-color="${to}" />
    </linearGradient>
  </defs>
  <rect width="48" height="48" rx="12" fill="url(#logo-bg)" />
  <path transform="translate(9 9) scale(1.25)" d="${SYMBOLS[symbol]}" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
</svg>
`;
}

const escapeHtml = (text) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;");

// Set the page title and icon, whatever the model wrote.
function brandIndexHtml(html, name) {
  const tags = `    <title>${escapeHtml(name)}</title>\n    <link rel="icon" type="image/svg+xml" href="/logo.svg" />\n`;
  const cleaned = html
    .replace(/[ \t]*<title>[\s\S]*?<\/title>\s*?\n?/gi, "")
    .replace(/[ \t]*<link\b[^>]*\brel=["'](?:shortcut )?icon["'][^>]*>\s*?\n?/gi, "");
  if (/<\/head>/i.test(cleaned)) return cleaned.replace(/[ \t]*<\/head>/i, () => `${tags}  </head>`);
  return cleaned.replace(/<html\b[^>]*>/i, (open) => `${open}\n  <head>\n${tags}  </head>`);
}

// Add the logo to a newly generated app and point index.html at it.
export function applyBrand(files, rawBrand) {
  const brand = sanitizeBrand(rawBrand);
  if (!brand) return files;
  const isLogo = (file) => /^(\.?\/)*public\/logo\.svg$/.test(file.path);
  const isIndex = (file) => /^(\.?\/)*index\.html$/.test(file.path);
  return files
    .filter((file) => !isLogo(file))
    .map((file) =>
      isIndex(file) ? { ...file, content: brandIndexHtml(file.content, brand.name) } : file
    )
    .concat({ path: "public/logo.svg", content: renderLogo(brand) });
}
