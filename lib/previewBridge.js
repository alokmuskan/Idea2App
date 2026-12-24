// Connects the builder with the generated app, which runs in an iframe on another origin.
// A small script inside the preview reports the element the user picked and blank pages.

// Runs inside the preview, so it cannot use anything from outside this function.
function previewScript(builderOrigin) {
  if (window.parent === window) return;
  const send = (message) => window.parent.postMessage({ idea2app: true, ...message }, builderOrigin);
  let selecting = false;
  let highlight = null;

  const fiberOf = (element) => {
    const key = Object.keys(element).find((name) => name.startsWith("__reactFiber$"));
    return key ? element[key] : null;
  };

  // React 18 development builds record the file; React 19 only leaves component names.
  function describe(element) {
    let file = "";
    const components = [];
    for (let fiber = fiberOf(element); fiber; fiber = fiber.return) {
      const path = fiber._debugSource?.fileName || "";
      if (!file && /\/src\//.test(path)) file = path.slice(path.indexOf("/src/") + 1);
      const name = typeof fiber.type === "function" ? fiber.type.displayName || fiber.type.name : "";
      if (name && components.length < 5) components.push(name);
    }
    return {
      file,
      components,
      tag: element.tagName.toLowerCase(),
      text: (element.innerText || element.getAttribute("placeholder") || element.getAttribute("alt") || "").trim().slice(0, 120),
      classes: (element.getAttribute("class") || "").slice(0, 300),
    };
  }

  // The closest element that React rendered, for clicks on injected or plain HTML.
  function pickable(target) {
    let element = target instanceof Element ? target : null;
    while (element && !fiberOf(element)) element = element.parentElement;
    return element;
  }

  function showHighlight(element) {
    if (!highlight) {
      highlight = document.createElement("div");
      highlight.style.cssText =
        "position:fixed;z-index:2147483647;pointer-events:none;border:2px solid #0f766e;background:rgba(15,118,110,.12);border-radius:4px";
      document.documentElement.append(highlight);
    }
    const box = element.getBoundingClientRect();
    Object.assign(highlight.style, {
      left: `${box.left}px`,
      top: `${box.top}px`,
      width: `${box.width}px`,
      height: `${box.height}px`,
    });
  }

  function setSelecting(on) {
    selecting = on;
    document.documentElement.style.cursor = on ? "crosshair" : "";
    if (!on) {
      highlight?.remove();
      highlight = null;
    }
  }

  // The part of an element's box that is not cut off by a scrolling or clipping parent.
  function visibleBox(box, element) {
    let { left, top, right, bottom } = box;
    for (let parent = element; parent && parent !== document.body; parent = parent.parentElement) {
      const style = getComputedStyle(parent);
      if (style.overflowX === "visible" && style.overflowY === "visible") continue;
      const clip = parent.getBoundingClientRect();
      left = Math.max(left, clip.left);
      top = Math.max(top, clip.top);
      right = Math.min(right, clip.right);
      bottom = Math.min(bottom, clip.bottom);
    }
    return { left, top, right, bottom, width: right - left, height: bottom - top };
  }

  const isShown = (element) =>
    element.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && !element.closest("[aria-hidden=true]");

  // Bars that stay in place while the page scrolls are meant to cover it.
  function isPinned(element) {
    for (let parent = element; parent; parent = parent.parentElement) {
      if (/fixed|sticky/.test(getComputedStyle(parent).position)) return true;
    }
    return false;
  }

  // Finds layout mistakes that a person would notice at the current page width.
  function measureLayout() {
    const problems = [];
    const add = (kind, elements) => {
      if (problems.length < 5) problems.push({ kind, elements: elements.map(describe) });
    };
    const pageWidth = document.documentElement.clientWidth;
    const scrollsSideways = (element) => /auto|scroll|hidden|clip/.test(getComputedStyle(element).overflowX);

    if (document.documentElement.scrollWidth > pageWidth + 4) {
      const wide = [...document.body.querySelectorAll("*")].filter((element) => {
        if (!isShown(element) || element.getBoundingClientRect().right <= pageWidth + 4) return false;
        for (let parent = element.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
          if (scrollsSideways(parent)) return false;
        }
        return true;
      });
      // The innermost elements are the ones that do not fit; their parents only follow.
      const culprits = wide.filter((element) => !wide.some((other) => other !== element && element.contains(other)));
      add("sideways-scroll", (culprits.length ? culprits : [document.body]).slice(0, 2));
    }

    const texts = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode() && texts.length < 400) {
      const element = walker.currentNode.parentElement;
      if (!walker.currentNode.data.trim() || !element || /^(SCRIPT|STYLE|OPTION)$/.test(element.tagName) || !isShown(element)) continue;
      const range = document.createRange();
      range.selectNodeContents(walker.currentNode);
      // One box per line, so a wrapped sentence does not claim the empty space beside it.
      const boxes = [...range.getClientRects()].map((box) => visibleBox(box, element)).filter((box) => box.width > 1 && box.height > 1);
      if (boxes.length) texts.push({ element, boxes, pinned: isPinned(element) });
    }

    const cutOff = new Set();
    for (const { element } of texts) {
      const style = getComputedStyle(element);
      const clips = /hidden|clip/.test(style.overflowX) && style.textOverflow !== "ellipsis";
      if (clips && element.clientWidth > 1 && element.scrollWidth > element.clientWidth + 4) cutOff.add(element);
    }
    for (const element of [...cutOff].slice(0, 2)) add("cut-off-text", [element]);

    const overlaps = (a, b) => {
      const width = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const height = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (width < 4 || height < 4) return false;
      return width * height > 0.2 * Math.min(a.width * a.height, b.width * b.height);
    };
    const reported = new Set();
    for (let i = 0; i < texts.length; i += 1) {
      for (let j = i + 1; j < texts.length; j += 1) {
        const [a, b] = [texts[i], texts[j]];
        if (a.pinned !== b.pinned || a.element === b.element) continue;
        if (a.element.contains(b.element) || b.element.contains(a.element)) continue;
        if (reported.has(a.element) || reported.has(b.element)) continue;
        if (!a.boxes.some((one) => b.boxes.some((other) => overlaps(one, other)))) continue;
        reported.add(a.element).add(b.element);
        add("overlap", [a.element, b.element]);
      }
    }
    return problems;
  }

  // Draws the page as an image, because a browser does not let the builder take a picture of another
  // origin. The page is copied into an SVG, which cannot load anything, so pictures are put inside it.
  async function drawPage() {
    const width = document.documentElement.clientWidth;
    const screenHeight = window.innerHeight;
    const height = Math.min(document.documentElement.scrollHeight, 2 * screenHeight);
    const copy = document.documentElement.cloneNode(true);
    const originals = [...document.querySelectorAll("img, canvas, input, textarea, select")];
    const copies = [...copy.querySelectorAll("img, canvas, input, textarea, select")];
    await Promise.all(
      originals.map(async (element, index) => {
        const twin = copies[index];
        const tag = element.tagName;
        if (tag === "INPUT") {
          twin.setAttribute("value", element.type === "password" ? "" : element.value);
          twin.toggleAttribute("checked", element.checked);
        }
        if (tag === "TEXTAREA") twin.textContent = element.value;
        if (tag === "SELECT") {
          [...twin.options].forEach((option, i) => option.toggleAttribute("selected", i === element.selectedIndex));
        }
        if (tag === "CANVAS") {
          const image = document.createElement("img");
          image.style.cssText = `width:${element.clientWidth}px;height:${element.clientHeight}px`;
          image.src = element.toDataURL();
          twin.replaceWith(image);
        }
        if (tag === "IMG") {
          twin.removeAttribute("srcset");
          twin.removeAttribute("loading");
          // Keeps its place even if the picture cannot be read.
          twin.style.width = `${element.clientWidth}px`;
          twin.style.height = `${element.clientHeight}px`;
          try {
            const response = await fetch(element.currentSrc, { signal: AbortSignal.timeout(5000) });
            const reader = new FileReader();
            const read = new Promise((resolve) => (reader.onloadend = resolve));
            reader.readAsDataURL(await response.blob());
            await read;
            twin.src = reader.result;
          } catch {
            twin.removeAttribute("src");
          }
        }
      })
    );
    for (const element of copy.querySelectorAll("script, noscript, iframe, video, link, vite-error-overlay")) element.remove();
    // The image is as high as the whole drawing, so heights relative to the screen need the real one.
    for (const style of copy.querySelectorAll("style")) {
      style.textContent = style.textContent.replace(/(\d*\.?\d+)[dsl]?vh\b/g, (_, value) => `${(value * screenHeight) / 100}px`);
    }
    const settle = document.createElement("style");
    // Shows animations as they look after they have run.
    settle.textContent = "*,*::before,*::after{animation-delay:-60s!important;transition:none!important}";
    copy.querySelector("head").append(settle);

    const page = new XMLSerializer().serializeToString(copy);
    const image = new Image();
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">` +
        `<foreignObject width="100%" height="100%">${page}</foreignObject></svg>`
    )}`;
    await image.decode();
    const scale = Math.min(1, 1000 / width);
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const context = canvas.getContext("2d");
    for (const color of ["#fff", getComputedStyle(document.documentElement).backgroundColor, getComputedStyle(document.body).backgroundColor]) {
      context.fillStyle = color;
      context.fillRect(0, 0, canvas.width, canvas.height);
    }
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.85);
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window.parent || event.origin !== builderOrigin) return;
    if (event.data?.type === "select") setSelecting(Boolean(event.data.on));
    if (event.data?.type === "measure") {
      const ready = hasStarted() && !isBlank();
      send({ type: "layout", id: event.data.id, ready, problems: ready ? measureLayout() : [] });
    }
    if (event.data?.type === "draw") {
      const { id } = event.data;
      drawPage().then(
        (image) => send({ type: "drawing", id, image }),
        () => send({ type: "drawing", id, image: "" })
      );
    }
  });

  window.addEventListener(
    "mousemove",
    (event) => {
      const element = selecting && pickable(event.target);
      if (element) showHighlight(element);
    },
    true
  );

  // While selecting, the app itself must not react to the click.
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click", "submit"]) {
    window.addEventListener(
      type,
      (event) => {
        if (!selecting) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (type !== "click") return;
        const element = pickable(event.target);
        if (!element) return;
        setSelecting(false);
        send({ type: "selected", element: describe(element) });
      },
      true
    );
  }

  window.addEventListener(
    "keydown",
    (event) => {
      if (!selecting || event.key !== "Escape") return;
      setSelecting(false);
      send({ type: "select-cancelled" });
    },
    true
  );

  // Blank pages throw no error, so nothing else would notice them.
  let failed = false;
  window.addEventListener("error", () => (failed = true));
  window.addEventListener("unhandledrejection", () => (failed = true));
  const isBlank = () =>
    !document.body.innerText.trim() &&
    !document.body.querySelector("img, svg, canvas, video, input, button, iframe, vite-error-overlay");
  const hasStarted = () => {
    const root = document.querySelector("#root");
    return Boolean(root) && Object.keys(root).some((name) => name.startsWith("__reactContainer$"));
  };
  let blankSeconds = 0;
  let seconds = 0;
  const watch = setInterval(() => {
    seconds += 1;
    if (failed || !isBlank()) return clearInterval(watch);
    if (hasStarted()) blankSeconds += 1;
    // An app that has not started may still be loading its packages.
    if (blankSeconds >= 3 || seconds >= 60) {
      clearInterval(watch);
      send({ type: "blank", route: window.location.pathname });
    }
  }, 1000);
}

export function buildPreviewScript(builderOrigin) {
  return `(${previewScript})(${JSON.stringify(builderOrigin)});`;
}

const MAX_IMAGE_CHARS = 2_000_000;

export const isDrawing = (value) =>
  typeof value === "string" && value.length <= MAX_IMAGE_CHARS && /^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(value);

const clip = (value, length) => (typeof value === "string" ? value.slice(0, length) : "");

const LAYOUT_PROBLEMS = ["sideways-scroll", "cut-off-text", "overlap"];

function readElement(data) {
  if (typeof data?.tag !== "string" || !/^[a-z][a-z0-9-]*$/.test(data.tag)) return null;
  const { file, components, tag, text, classes } = data;
  return {
    file: clip(file, 300),
    components: (Array.isArray(components) ? components : []).slice(0, 5).map((name) => clip(name, 100)),
    tag: clip(tag, 40),
    text: clip(text, 120),
    classes: clip(classes, 300),
  };
}

// The preview runs generated code, so its messages are checked before use. Returns null if unusable.
export function readPreviewMessage(data) {
  if (!data || data.idea2app !== true) return null;
  if (data.type === "select-cancelled") return { type: data.type };
  if (data.type === "blank") {
    return { type: data.type, route: typeof data.route === "string" && /^\/[^\s]*$/.test(data.route) ? clip(data.route, 200) : "/" };
  }
  if (data.type === "layout") {
    const problems = (Array.isArray(data.problems) ? data.problems : [])
      .slice(0, 5)
      .map((problem) => ({
        kind: problem?.kind,
        elements: (Array.isArray(problem?.elements) ? problem.elements : []).slice(0, 2).map(readElement).filter(Boolean),
      }))
      .filter((problem) => LAYOUT_PROBLEMS.includes(problem.kind) && problem.elements.length);
    return { type: data.type, id: Number(data.id), ready: data.ready === true, problems };
  }
  if (data.type === "drawing") return { type: data.type, id: Number(data.id), image: isDrawing(data.image) ? data.image : "" };
  const element = data.type === "selected" ? readElement(data.element) : null;
  return element && { type: data.type, element };
}

const isSourceFile = (path) => /^src\/.*\.[jt]sx?$/.test(path);

// The project file that renders a picked element, or "" if that cannot be told for certain.
export function findElementFile(element, files) {
  if (isSourceFile(element.file) && files.some((file) => file.path === element.file)) return element.file;
  for (const name of element.components) {
    if (!/^[A-Z]\w*$/.test(name)) continue;
    const defines = new RegExp(`\\b(function|const|let|var|class)\\s+${name}\\b`);
    const matches = files.filter((file) => isSourceFile(file.path) && defines.test(file.content));
    if (matches.length === 1) return matches[0].path;
  }
  return "";
}
