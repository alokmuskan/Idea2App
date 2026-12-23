// Opens the generated app in a hidden frame at phone and desktop width and measures its layout.
import { findElementFile, readPreviewMessage } from "./previewBridge.js";

export const WIDTHS = [375, 1280];
const MAX_ROUTES = 6;
const LOAD_TIMEOUT_MS = 60000;
const MEASURE_TIMEOUT_MS = 3000;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Patterns such as "/post/:id" or "*" are not pages that can be opened.
export function openableRoutes(routes = []) {
  return [...new Set(["/", ...routes])].filter((route) => route.startsWith("/") && !/[:*]/.test(route));
}

const DESCRIPTIONS = {
  "sideways-scroll": "The page is wider than the screen and scrolls sideways. This does not fit:",
  "cut-off-text": "This text is cut off:",
  overlap: "These two texts are on top of each other:",
};

// The same mistake usually shows on several pages, for example in the navbar. List it once.
export function groupProblems(findings, files) {
  const groups = new Map();
  for (const { route, width, kind, elements } of findings) {
    const described = elements.map((element) => ({ ...element, file: findElementFile(element, files) }));
    const key = JSON.stringify([kind, width, described.map(({ file, tag, classes }) => [file, tag, classes])]);
    if (!groups.has(key)) groups.set(key, { key, kind, width, elements: described, routes: [] });
    groups.get(key).routes.push(route);
  }
  return [...groups.values()];
}

export function describeProblems(problems) {
  return problems
    .map(({ kind, width, elements, routes }) => {
      const list = elements.map(
        ({ file, tag, text, classes }) => `- ${JSON.stringify({ file: file || undefined, tag, text, classes })}`
      );
      return `At ${width}px wide, on ${routes.join(", ")}: ${DESCRIPTIONS[kind]}\n${list.join("\n")}`;
    })
    .join("\n\n");
}

let lastId = 0;

// Asks the script in a preview frame to measure its page. Resolves to null without an answer.
function measureFrame(frame, origin) {
  const id = (lastId += 1);
  return new Promise((resolve) => {
    const finish = (result) => {
      clearTimeout(timer);
      window.removeEventListener("message", handleMessage);
      resolve(result);
    };
    const handleMessage = (event) => {
      if (event.source !== frame.contentWindow || event.origin !== origin) return;
      const message = readPreviewMessage(event.data);
      if (message?.type === "layout" && message.id === id) finish(message);
    };
    const timer = setTimeout(() => finish(null), MEASURE_TIMEOUT_MS);
    window.addEventListener("message", handleMessage);
    frame.contentWindow?.postMessage({ type: "measure", id }, origin);
  });
}

async function waitForContent(frame, origin, isCancelled) {
  const deadline = Date.now() + LOAD_TIMEOUT_MS;
  while (!isCancelled() && Date.now() < deadline) {
    if ((await measureFrame(frame, origin))?.ready) return true;
    await wait(500);
  }
  return false;
}

// previewFrame: the visible preview. Resolves to [{ route, width, kind, elements }], or null when
// cancelled or when no page could be measured.
export async function measureApp({ url, routes, previewFrame, isCancelled = () => false }) {
  const { origin } = new URL(url);
  // Opening a second frame while Vite still prepares packages for the first can block both.
  if (!previewFrame || !(await waitForContent(previewFrame, origin, isCancelled))) return null;

  const frame = document.createElement("iframe");
  frame.title = "Layout check";
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  // Browsers slow down frames outside the window, so keep it inside, invisible and behind the page.
  frame.style.cssText = "position:fixed;left:0;top:0;height:800px;border:0;opacity:0;z-index:-1;pointer-events:none";

  const findings = [];
  let measured = 0;
  try {
    for (const route of openableRoutes(routes).slice(0, MAX_ROUTES)) {
      frame.style.width = `${WIDTHS[0]}px`;
      const loaded = new Promise((resolve) => {
        frame.onload = resolve;
        setTimeout(resolve, LOAD_TIMEOUT_MS);
      });
      frame.src = `${url.replace(/\/$/, "")}${route}`;
      if (!frame.isConnected) document.body.append(frame);
      await loaded;
      const ready = await waitForContent(frame, origin, isCancelled);
      if (isCancelled()) return null;
      if (!ready) continue;
      measured += 1;
      for (const width of WIDTHS) {
        frame.style.width = `${width}px`;
        // Let fonts, images and short animations settle at the new width.
        await wait(1000);
        const { problems = [] } = (await measureFrame(frame, origin)) || {};
        if (isCancelled()) return null;
        findings.push(...problems.map((problem) => ({ route, width, ...problem })));
      }
    }
  } finally {
    frame.remove();
  }
  return measured ? findings : null;
}
