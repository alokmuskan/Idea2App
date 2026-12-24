// Opens the generated app in a hidden frame at phone and desktop width, to measure its layout or draw it.
import { findElementFile, readPreviewMessage } from "./previewBridge.js";

export const WIDTHS = [375, 1280];
const MAX_ROUTES = 6;
const LOAD_TIMEOUT_MS = 60000;
const MEASURE_TIMEOUT_MS = 3000;
const DRAW_TIMEOUT_MS = 20000;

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

// Sends a request to the script in a preview frame. Resolves to its answer, or null without one.
function askFrame(frame, origin, { type, answer, timeoutMs }) {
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
      if (message?.type === answer && message.id === id) finish(message);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    window.addEventListener("message", handleMessage);
    frame.contentWindow?.postMessage({ type, id }, origin);
  });
}

const measureFrame = (frame, origin) =>
  askFrame(frame, origin, { type: "measure", answer: "layout", timeoutMs: MEASURE_TIMEOUT_MS });

async function waitForContent(frame, origin, isCancelled) {
  const deadline = Date.now() + LOAD_TIMEOUT_MS;
  while (!isCancelled() && Date.now() < deadline) {
    if ((await measureFrame(frame, origin))?.ready) return true;
    await wait(500);
  }
  return false;
}

// Calls visit(frame, width) for each page at each width, once it shows something. Returns how many pages
// were opened, or null when cancelled or when the app itself did not load.
async function visitPages({ url, routes, title, previewFrame, isCancelled }, visit) {
  const { origin } = new URL(url);
  // Opening a second frame while Vite still prepares packages for the first can block both.
  if (!previewFrame || !(await waitForContent(previewFrame, origin, isCancelled))) return null;

  const frame = document.createElement("iframe");
  frame.title = title;
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  // Browsers slow down frames outside the window, so keep it inside, invisible and behind the page.
  frame.style.cssText = "position:fixed;left:0;top:0;height:800px;border:0;opacity:0;z-index:-1;pointer-events:none";

  let opened = 0;
  try {
    for (const route of routes) {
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
      opened += 1;
      for (const width of WIDTHS) {
        frame.style.width = `${width}px`;
        // Let fonts, images and short animations settle at the new width.
        await wait(1000);
        await visit({ frame, origin, route, width });
        if (isCancelled()) return null;
      }
    }
  } finally {
    frame.remove();
  }
  return opened;
}

// previewFrame: the visible preview. Resolves to [{ route, width, kind, elements }], or null when
// cancelled or when no page could be measured.
export async function measureApp({ url, routes, previewFrame, isCancelled = () => false }) {
  const findings = [];
  const pages = { url, routes: openableRoutes(routes).slice(0, MAX_ROUTES), title: "Layout check", previewFrame, isCancelled };
  const measured = await visitPages(pages, async ({ frame, origin, route, width }) => {
    const { problems = [] } = (await measureFrame(frame, origin)) || {};
    findings.push(...problems.map((problem) => ({ route, width, ...problem })));
  });
  return measured ? findings : null;
}

// Resolves to one image per width (data URLs). Web fonts and some pictures can be missing in them.
export async function drawApp({ url, route, previewFrame }) {
  const images = [];
  const pages = { url, routes: [route], title: "Design check", previewFrame, isCancelled: () => false };
  await visitPages(pages, async ({ frame, origin }) => {
    const answer = await askFrame(frame, origin, { type: "draw", answer: "drawing", timeoutMs: DRAW_TIMEOUT_MS });
    if (answer?.image) images.push(answer.image);
  });
  if (images.length < WIDTHS.length) throw new Error("This page could not be drawn. Check that it opens in the preview.");
  return images;
}
